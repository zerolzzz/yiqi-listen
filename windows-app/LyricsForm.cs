using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace YiqiMusic.Windows;

internal sealed class LyricsForm : Form
{
    private const int GwlExStyle = -20;
    private const int WsExTransparent = 0x20;
    private readonly LyricClient _client;
    private readonly System.Windows.Forms.Timer _paintTimer;
    private readonly System.Threading.Timer _watchdogTimer;
    private readonly ContextMenuStrip _menu;
    private readonly DesktopSettings _settings;
    private bool _locked;
    private float _fontSize;
    private bool _positionReady;
    private int _repaintQueued;

    public LyricsForm(Uri roomUri, DesktopSettings settings)
    {
        _settings = settings;
        _locked = settings.LyricsLocked;
        _fontSize = Math.Clamp(settings.LyricsFontSize, 24, 54);
        Text = "一起听 · 桌面歌词";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = Color.FromArgb(1, 2, 3);
        TransparencyKey = BackColor;
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.UserPaint, true);
        AutoScaleMode = AutoScaleMode.Dpi;
        Width = 980;
        Height = 220;
        MinimumSize = new Size(640, 190);
        MaximumSize = new Size(1500, 320);
        StartPosition = FormStartPosition.Manual;

        var workArea = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1280, 720);
        var x = settings.LyricsX == int.MinValue ? workArea.Left + Math.Max(0, (workArea.Width - Width) / 2) : settings.LyricsX;
        var y = settings.LyricsY == int.MinValue ? workArea.Bottom - Height - 64 : settings.LyricsY;
        Location = EnsureVisible(new Point(x, y));

        _menu = new ContextMenuStrip();
        _menu.Items.Add("歌词字号 +", null, (_, _) => ChangeFont(2));
        _menu.Items.Add("歌词字号 -", null, (_, _) => ChangeFont(-2));
        _menu.Items.Add(new ToolStripSeparator());
        _menu.Items.Add("锁定歌词（鼠标穿透）", null, (_, _) => SetLocked(true));
        _menu.Items.Add("隐藏桌面歌词", null, (_, _) =>
        {
            Hide();
            VisibilityRequested?.Invoke(false);
        });
        ContextMenuStrip = _menu;

        _client = new LyricClient(roomUri);
        _client.Changed += RequestRepaint;
        _client.Start();
        _paintTimer = new System.Windows.Forms.Timer { Interval = 100 };
        _paintTimer.Tick += (_, _) =>
        {
            if (Visible && IsHandleCreated && !IsDisposed) Invalidate();
        };
        _paintTimer.Start();
        _watchdogTimer = new System.Threading.Timer(_ => RequestRepaint(), null, 500, 500);

        Shown += (_, _) =>
        {
            _positionReady = true;
            ApplyClickThrough();
        };
        LocationChanged += (_, _) =>
        {
            if (!_positionReady || _locked) return;
            _settings.LyricsX = Left;
            _settings.LyricsY = Top;
            PreferencesChanged?.Invoke();
        };
        MouseDown += (_, eventArgs) =>
        {
            if (_locked || eventArgs.Button != MouseButtons.Left) return;
            ReleaseCapture();
            SendMessage(Handle, 0xA1, 0x2, 0);
        };
    }

    public event Action? PreferencesChanged;
    public event Action<bool>? VisibilityRequested;
    public bool IsLocked => _locked;

    protected override bool ShowWithoutActivation => true;

    public void SetLocked(bool locked)
    {
        _locked = locked;
        _settings.LyricsLocked = locked;
        ApplyClickThrough();
        PreferencesChanged?.Invoke();
    }

    public void SetFontSize(float size)
    {
        _fontSize = Math.Clamp(size, 24, 54);
        _settings.LyricsFontSize = _fontSize;
        PreferencesChanged?.Invoke();
        Invalidate();
    }

    private void ChangeFont(float delta) => SetFontSize(_fontSize + delta);

    private void ApplyClickThrough()
    {
        if (!IsHandleCreated) return;
        var style = GetWindowLong(Handle, GwlExStyle);
        style = _locked ? style | WsExTransparent : style & ~WsExTransparent;
        SetWindowLong(Handle, GwlExStyle, style);
        ContextMenuStrip = _locked ? null : _menu;
    }

    private Point EnsureVisible(Point desired)
    {
        var screen = Screen.FromPoint(desired).WorkingArea;
        return new Point(
            Math.Clamp(desired.X, screen.Left, Math.Max(screen.Left, screen.Right - Width)),
            Math.Clamp(desired.Y, screen.Top, Math.Max(screen.Top, screen.Bottom - Height)));
    }

    private void RequestRepaint()
    {
        if (System.Threading.Interlocked.Exchange(ref _repaintQueued, 1) != 0) return;
        try
        {
            if (IsHandleCreated && !IsDisposed)
            {
                BeginInvoke((Action)(() =>
                {
                    System.Threading.Interlocked.Exchange(ref _repaintQueued, 0);
                    if (Visible && !IsDisposed) Invalidate();
                }));
                return;
            }
        }
        catch { }
        System.Threading.Interlocked.Exchange(ref _repaintQueued, 0);
    }

    protected override void OnPaint(PaintEventArgs eventArgs)
    {
        base.OnPaint(eventArgs);
        var snapshot = _client.Snapshot();
        var graphics = eventArgs.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;

        // 单行模式：整块客户区只画当前句，上下句与「桌面歌词」标题都不再画。
        // 字号按窗口高度反推（0.52 倍，与 Electron 版 measure() 一致），
        // 再用 DrawOutlinedText 内部的自适应缩放兜住超长句。
        //
        // _fontSize 在这里当「倍率」用：settings 里存的是 24..54 的老值（默认 34），
        // 直接当绝对字号会让 220px 高的窗口里出现一个 34px 的小字。改成以 34 为
        // 基准算出倍率，菜单上的「字号 ±」就还是同样的手感，但字会跟着窗口铺满。
        var contentWidth = Math.Max(80, ClientSize.Width - 40);
        var bounds = new RectangleF(20, 0, contentWidth, Math.Max(24, ClientSize.Height));
        var fontScale = Math.Clamp(_fontSize / 34f, 0.5f, 2.2f);
        var size = Math.Clamp(ClientSize.Height * 0.52f * fontScale, 16f, 200f);
        DrawOutlinedText(graphics, snapshot.Current, bounds, size, true, 1f, snapshot.Progress);
    }

    /// <summary>
    /// 画一行「描边 + 填充」的歌词。
    ///
    /// 配色：纯白单色，不再用黄→粉渐变（那个在浅色桌面上发脏、字号一大更刺眼）。
    /// 靠亮度差区分「唱到 / 没唱到」——没唱到是 46% 白，唱到是纯白，
    /// 由 progress 控制从左往右露出的比例，等价于 Electron 版的 --lg-scan。
    ///
    /// 描边只留 2~3px 的半透明黑：以前 6px + (18,20,38,220) 的粗深边会在
    /// 字形外糊出一圈黑轮廓，浅色壁纸上尤其难看。
    /// </summary>
    private static void DrawOutlinedText(Graphics graphics, string text, RectangleF bounds, float size, bool active, float opacity, double progress = 0)
    {
        if (string.IsNullOrWhiteSpace(text)) return;
        using var path = new GraphicsPath();
        using var format = (StringFormat)StringFormat.GenericTypographic.Clone();
        format.FormatFlags |= StringFormatFlags.NoWrap;
        FontFamily family;
        try { family = new FontFamily("Microsoft YaHei UI"); }
        catch { family = FontFamily.GenericSansSerif; }
        using (family)
        {
            path.AddString(text, family, active ? (int)FontStyle.Bold : (int)FontStyle.Regular, size, PointF.Empty, format);
        }
        var textBounds = path.GetBounds();
        var safeBounds = RectangleF.Inflate(bounds, -8, -4);
        if (textBounds.Width <= 0 || textBounds.Height <= 0 || safeBounds.Width <= 0 || safeBounds.Height <= 0) return;
        var scale = Math.Min(1f, Math.Min(safeBounds.Width / textBounds.Width, safeBounds.Height / textBounds.Height));
        var offsetX = safeBounds.Left + (safeBounds.Width - textBounds.Width * scale) / 2 - textBounds.Left * scale;
        var offsetY = safeBounds.Top + (safeBounds.Height - textBounds.Height * scale) / 2 - textBounds.Top * scale;
        using (var transform = new Matrix(scale, 0, 0, scale, offsetX, offsetY)) path.Transform(transform);

        var finalBounds = path.GetBounds();
        // 细描边：只负责把白字从浅色壁纸里「托」出来，不参与塑形。
        using (var outline = new Pen(Color.FromArgb((int)(130 * opacity), 0, 0, 0), active ? 3f : 2f) { LineJoin = LineJoin.Round })
        {
            graphics.DrawPath(outline, path);
        }

        // 未唱到的部分：46% 白（--lg-muted 同款）。
        using (var muted = new SolidBrush(Color.FromArgb((int)(118 * opacity), 255, 255, 255)))
        {
            graphics.FillPath(muted, path);
        }

        // 已唱到的部分：纯白，按 progress 从左裁出来。
        var ratio = Math.Clamp(progress, 0, 1);
        if (ratio > 0)
        {
            var clipWidth = finalBounds.Left + finalBounds.Width * (float)ratio;
            var previousClip = graphics.Clip;
            try
            {
                graphics.SetClip(new RectangleF(finalBounds.Left - 4, finalBounds.Top - 8,
                    Math.Max(0, clipWidth - finalBounds.Left + 4), finalBounds.Height + 16),
                    CombineMode.Intersect);
                using var bright = new SolidBrush(Color.FromArgb((int)(255 * opacity), 255, 255, 255));
                graphics.FillPath(bright, path);
            }
            finally
            {
                graphics.Clip = previousClip;
            }
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs eventArgs)
    {
        if (eventArgs.CloseReason == CloseReason.UserClosing)
        {
            eventArgs.Cancel = true;
            Hide();
            VisibilityRequested?.Invoke(false);
            return;
        }
        base.OnFormClosing(eventArgs);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _paintTimer.Dispose();
            _watchdogTimer.Dispose();
            _client.Dispose();
            _menu.Dispose();
        }
        base.Dispose(disposing);
    }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr handle, int message, int wParam, int lParam);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr handle, int index);

    [DllImport("user32.dll")]
    private static extern int SetWindowLong(IntPtr handle, int index, int newStyle);
}
