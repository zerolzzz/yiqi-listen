using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;
using System.Drawing.Drawing2D;

namespace YiqiMusic.Windows;

internal sealed class MainForm : Form
{
    private const string StartupValueName = "YiqiListenWindowsDesktop";
    private const string StartupKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private readonly string[] _arguments;
    private readonly WebView2 _webView;
    private readonly ToolStripButton _lyricsButton;
    private readonly ToolStripButton _lockButton;
    private readonly ToolStripLabel _statusLabel;
    private readonly ToolStripDropDownButton _shutdownButton;
    private readonly NotifyIcon _trayIcon;
    private readonly ToolStripMenuItem _trayLyrics;
    private readonly ToolStripMenuItem _trayLock;
    private readonly ToolStripMenuItem _trayStartup;
    private readonly ToolStripMenuItem _trayShutdown;
    private readonly System.Windows.Forms.Timer _shutdownTimer;
    private readonly List<ToolStripItem> _cancelShutdownItems = [];
    private readonly CancellationTokenSource _startupCancellation = new();
    private readonly Icon _appIcon;
    private RoomServer? _roomServer;
    private LyricsForm? _lyricsForm;
    private DesktopSettings _settings = new();
    private string _settingsPath = string.Empty;
    private bool _isExiting;
    private bool _shutdownSyncInFlight;

    public MainForm(string[] arguments)
    {
        _arguments = arguments;
        Text = "一起听 · Windows 音乐";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1180, 820);
        MinimumSize = new Size(920, 650);
        BackColor = Color.FromArgb(244, 244, 251);
        _appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? (Icon)SystemIcons.Application.Clone();
        Icon = _appIcon;
        _shutdownTimer = new System.Windows.Forms.Timer { Interval = 1000 };
        _shutdownTimer.Tick += ShutdownTimerTick;

        var toolbar = new ToolStrip
        {
            AutoSize = false,
            Height = 54,
            GripStyle = ToolStripGripStyle.Hidden,
            BackColor = Color.FromArgb(249, 249, 254),
            Padding = new Padding(14, 7, 14, 7),
            ImageScalingSize = new Size(28, 28),
            Renderer = new MonetToolStripRenderer(),
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular),
        };
        toolbar.Items.Add(new ToolStripLabel("一起听  ·  WINDOWS STUDIO", new Bitmap(_appIcon.ToBitmap(), new Size(28, 28)))
        {
            Font = new Font("Microsoft YaHei UI", 10, FontStyle.Bold),
            ForeColor = Color.FromArgb(42, 39, 72),
            Margin = new Padding(0, 0, 10, 0),
        });
        toolbar.Items.Add(new ToolStripSeparator());
        _lyricsButton = new ToolStripButton("桌面歌词：关") { CheckOnClick = true, Checked = false, Margin = new Padding(6, 2, 2, 2) };
        _lyricsButton.Click += (_, _) => SetLyricsVisible(_lyricsButton.Checked);
        toolbar.Items.Add(_lyricsButton);
        _lockButton = new ToolStripButton("锁定歌词") { CheckOnClick = true, Margin = new Padding(2) };
        _lockButton.Click += (_, _) => SetLyricsLocked(_lockButton.Checked);
        toolbar.Items.Add(_lockButton);
        var copyButton = new ToolStripButton("复制局域网地址") { Margin = new Padding(2) };
        copyButton.Click += (_, _) => CopyVisitorAddress();
        toolbar.Items.Add(copyButton);
        var trayButton = new ToolStripButton("最小化到托盘") { Margin = new Padding(2) };
        trayButton.Click += (_, _) => HideToTray();
        toolbar.Items.Add(trayButton);
        _shutdownButton = new ToolStripDropDownButton("定时关闭") { Margin = new Padding(2) };
        _shutdownButton.Enabled = false;
        PopulateShutdownMenu(_shutdownButton.DropDownItems);
        toolbar.Items.Add(_shutdownButton);
        _statusLabel = new ToolStripLabel("正在启动点歌服务…")
        {
            Alignment = ToolStripItemAlignment.Right,
            TextAlign = ContentAlignment.MiddleRight,
        };
        toolbar.Items.Add(_statusLabel);

        _webView = new WebView2 { Dock = DockStyle.Fill, BackColor = Color.White };
        Controls.Add(_webView);
        Controls.Add(toolbar);

        _trayLyrics = new ToolStripMenuItem("显示桌面歌词") { CheckOnClick = true, Checked = false };
        _trayLyrics.Click += (_, _) => SetLyricsVisible(_trayLyrics.Checked);
        _trayLock = new ToolStripMenuItem("锁定歌词（鼠标穿透）") { CheckOnClick = true };
        _trayLock.Click += (_, _) => SetLyricsLocked(_trayLock.Checked);
        _trayStartup = new ToolStripMenuItem("开机后台启动") { CheckOnClick = true, Checked = StartupEnabled() };
        _trayStartup.Click += (_, _) => SetStartup(_trayStartup.Checked);
        _trayShutdown = new ToolStripMenuItem("定时关闭");
        _trayShutdown.Enabled = false;
        PopulateShutdownMenu(_trayShutdown.DropDownItems);
        var trayMenu = new ContextMenuStrip { Renderer = new MonetToolStripRenderer() };
        trayMenu.Items.Add("打开一起听", null, (_, _) => RestoreWindow());
        trayMenu.Items.Add(_trayLyrics);
        trayMenu.Items.Add(_trayLock);
        trayMenu.Items.Add(_trayStartup);
        trayMenu.Items.Add(_trayShutdown);
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("复制局域网地址", null, (_, _) => CopyVisitorAddress());
        trayMenu.Items.Add("退出", null, async (_, _) => await ExitApplicationAsync());
        _trayIcon = new NotifyIcon
        {
            Text = "一起听 · Windows 音乐",
            Icon = _appIcon,
            Visible = true,
            ContextMenuStrip = trayMenu,
        };
        _trayIcon.DoubleClick += (_, _) => RestoreWindow();

        Shown += async (_, _) => await InitializeDesktopAsync();
        Resize += (_, _) =>
        {
            if (WindowState == FormWindowState.Minimized && _arguments.Contains("--background", StringComparer.OrdinalIgnoreCase)) HideToTray();
        };
        FormClosing += MainFormClosing;
    }

    private async Task InitializeDesktopAsync()
    {
        try
        {
            _roomServer = await RoomServer.ConnectAsync(_startupCancellation.Token);
            _settingsPath = Path.Combine(_roomServer.Connection.DataDirectory, "desktop-settings.json");
            _settings = DesktopSettings.Load(_settingsPath);
            SaveSettings();
            _shutdownButton.Enabled = true;
            _trayShutdown.Enabled = true;
            await RestoreScheduledShutdownAsync();
            _lyricsForm = new LyricsForm(_roomServer.Connection.BaseUri, _settings);
            _lyricsForm.PreferencesChanged += SaveSettings;
            _lyricsForm.VisibilityRequested += SetLyricsVisible;
            _lyricsButton.Checked = _settings.ShowDesktopLyrics;
            _trayLyrics.Checked = _settings.ShowDesktopLyrics;
            _lockButton.Checked = _settings.LyricsLocked;
            _trayLock.Checked = _settings.LyricsLocked;
            if (_settings.ShowDesktopLyrics) _lyricsForm.Show();

            var webViewData = Path.Combine(_roomServer.Connection.DataDirectory, "webview2");
            var options = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required --disable-session-crashed-bubble");
            var environment = await CoreWebView2Environment.CreateAsync(null, webViewData, options);
            await _webView.EnsureCoreWebView2Async(environment);
            _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
            _webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
            _webView.CoreWebView2.Settings.IsZoomControlEnabled = true;
            _webView.CoreWebView2.NewWindowRequested += (_, eventArgs) =>
            {
                eventArgs.Handled = true;
                try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(eventArgs.Uri) { UseShellExecute = true }); } catch { }
            };
            _webView.Source = new Uri(_roomServer.Connection.HostUrl);
            _statusLabel.Text = $"局域网：{_roomServer.Connection.VisitorUrl}";

            if (_arguments.Contains("--background", StringComparer.OrdinalIgnoreCase))
                BeginInvoke(HideToTray);
        }
        catch (Exception error)
        {
            _statusLabel.Text = "启动失败";
            var message = error.Message.Contains("WebView2", StringComparison.OrdinalIgnoreCase)
                ? "没有找到 Microsoft Edge WebView2 运行环境，请先安装 WebView2 Runtime 后重试。"
                : error.Message;
            MessageBox.Show(message, "一起听启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void SetLyricsVisible(bool visible)
    {
        if (_lyricsForm is null) return;
        _settings.ShowDesktopLyrics = visible;
        _lyricsButton.Checked = visible;
        _lyricsButton.Text = visible ? "桌面歌词：开" : "桌面歌词：关";
        _trayLyrics.Checked = visible;
        if (visible)
        {
            if (!_lyricsForm.Visible) _lyricsForm.Show();
            _lyricsForm.BringToFront();
        }
        else _lyricsForm.Hide();
        SaveSettings();
    }

    private void SetLyricsLocked(bool locked)
    {
        if (_lyricsForm is null) return;
        _lyricsForm.SetLocked(locked);
        _lockButton.Checked = locked;
        _trayLock.Checked = locked;
        SaveSettings();
    }

    private void CopyVisitorAddress()
    {
        var address = _roomServer?.Connection.VisitorUrl;
        if (string.IsNullOrWhiteSpace(address)) return;
        try
        {
            Clipboard.SetText(address);
            _statusLabel.Text = $"地址已复制：{address}";
            _trayIcon.ShowBalloonTip(1600, "一起听", "局域网访问地址已复制", ToolTipIcon.Info);
        }
        catch { }
    }

    private void HideToTray()
    {
        Hide();
        ShowInTaskbar = false;
        _trayIcon.ShowBalloonTip(1400, "一起听仍在运行", "音乐播放和局域网点歌服务已转入后台。", ToolTipIcon.Info);
    }

    private void RestoreWindow()
    {
        ShowInTaskbar = true;
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private static bool StartupEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(StartupKeyPath);
            return !string.IsNullOrWhiteSpace(key?.GetValue(StartupValueName)?.ToString());
        }
        catch { return false; }
    }

    private void SetStartup(bool enabled)
    {
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(StartupKeyPath);
            if (enabled)
            {
                var executable = Environment.ProcessPath ?? Application.ExecutablePath;
                key.DeleteValue("YiqiListenRoom", false);
                key.SetValue(StartupValueName, $"\"{executable}\" --background");
            }
            else key.DeleteValue(StartupValueName, false);
        }
        catch (Exception error)
        {
            _trayStartup.Checked = !enabled;
            MessageBox.Show(error.Message, "开机启动设置失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void PopulateShutdownMenu(ToolStripItemCollection items)
    {
        foreach (var minutes in new[] { 15, 30, 45, 60, 75, 90 })
        {
            var value = minutes;
            items.Add($"{value} 分钟后关闭", null, (_, _) => _ = ScheduleShutdownAsync(DateTimeOffset.Now.AddMinutes(value)));
        }
        items.Add(new ToolStripSeparator());
        items.Add("自定义分钟…", null, (_, _) => ShowShutdownMinutesDialog());
        items.Add("设置关闭时间…", null, (_, _) => ShowShutdownTimeDialog());
        var cancel = items.Add("取消定时关闭", null, (_, _) => _ = CancelScheduledShutdownAsync(true));
        cancel.Enabled = false;
        _cancelShutdownItems.Add(cancel);
    }

    private void ShowShutdownTimeDialog()
    {
        using var dialog = new Form
        {
            Text = "设置定时关闭",
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(330, 150),
            MaximizeBox = false,
            MinimizeBox = false,
            ShowInTaskbar = false,
            Icon = _appIcon,
            BackColor = Color.FromArgb(248, 247, 253),
        };
        var label = new Label
        {
            Text = "选择关闭软件的时间（若时间已过，将安排到明天）",
            AutoSize = true,
            Location = new Point(22, 20),
            ForeColor = Color.FromArgb(71, 66, 103),
        };
        var picker = new DateTimePicker
        {
            Format = DateTimePickerFormat.Custom,
            CustomFormat = "HH:mm",
            ShowUpDown = true,
            Width = 130,
            Location = new Point(22, 56),
            Value = DateTime.Now.AddHours(1),
        };
        var confirm = new Button
        {
            Text = "确定",
            DialogResult = DialogResult.OK,
            Location = new Point(164, 102),
            Size = new Size(68, 32),
        };
        var cancel = new Button
        {
            Text = "取消",
            DialogResult = DialogResult.Cancel,
            Location = new Point(240, 102),
            Size = new Size(68, 32),
        };
        dialog.Controls.AddRange([label, picker, confirm, cancel]);
        dialog.AcceptButton = confirm;
        dialog.CancelButton = cancel;
        if (dialog.ShowDialog() != DialogResult.OK) return;
        var selected = DateTime.Today.Add(picker.Value.TimeOfDay);
        if (selected <= DateTime.Now) selected = selected.AddDays(1);
        _ = ScheduleShutdownAsync(new DateTimeOffset(selected));
    }

    private void ShowShutdownMinutesDialog()
    {
        using var dialog = new Form
        {
            Text = "自定义关闭分钟",
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(340, 154),
            MaximizeBox = false,
            MinimizeBox = false,
            ShowInTaskbar = false,
            Icon = _appIcon,
            BackColor = Color.FromArgb(248, 247, 253),
        };
        var label = new Label
        {
            Text = "输入几分钟后关闭软件（1–10080 分钟）",
            AutoSize = true,
            Location = new Point(22, 20),
            ForeColor = Color.FromArgb(71, 66, 103),
        };
        var minutes = new NumericUpDown
        {
            Minimum = 1,
            Maximum = 10_080,
            Value = 120,
            Width = 150,
            Location = new Point(22, 56),
            ThousandsSeparator = true,
        };
        var confirm = new Button { Text = "确定", DialogResult = DialogResult.OK, Location = new Point(174, 106), Size = new Size(68, 32) };
        var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, Location = new Point(250, 106), Size = new Size(68, 32) };
        dialog.Controls.AddRange([label, minutes, confirm, cancel]);
        dialog.AcceptButton = confirm;
        dialog.CancelButton = cancel;
        if (dialog.ShowDialog() == DialogResult.OK) _ = ScheduleShutdownAsync(DateTimeOffset.Now.AddMinutes((double)minutes.Value));
    }

    private async Task ScheduleShutdownAsync(DateTimeOffset scheduledAt)
    {
        _settings.ScheduledShutdownAt = scheduledAt;
        SaveSettings();
        _shutdownTimer.Start();
        UpdateScheduledShutdownUi();
        try
        {
            if (_roomServer is not null) await _roomServer.SetScheduledShutdownAsync(scheduledAt, _startupCancellation.Token);
            var text = $"软件将在 {ShutdownTimeText(scheduledAt)} 自动关闭";
            _trayIcon.ShowBalloonTip(1800, "一起听 · 定时关闭", text, ToolTipIcon.Info);
        }
        catch (Exception error)
        {
            _trayIcon.ShowBalloonTip(1800, "定时关闭同步失败", error.Message, ToolTipIcon.Warning);
        }
    }

    private async Task RestoreScheduledShutdownAsync()
    {
        var local = _settings.ScheduledShutdownAt is { } saved && saved > DateTimeOffset.Now ? saved : (DateTimeOffset?)null;
        if (_roomServer is not null)
        {
            var remote = await _roomServer.GetScheduledShutdownAsync(_startupCancellation.Token);
            if (remote.Success)
            {
                if (remote.ScheduledAt is not null) local = remote.ScheduledAt;
                else if (local is not null) await _roomServer.SetScheduledShutdownAsync(local.Value, _startupCancellation.Token);
            }
        }
        _settings.ScheduledShutdownAt = local;
        SaveSettings();
        // 即使当前没有任务也保持轮询，以接收管理员网页新建或取消的计划。
        _shutdownTimer.Start();
        UpdateScheduledShutdownUi();
    }

    private async Task CancelScheduledShutdownAsync(bool notify)
    {
        var hadSchedule = _settings.ScheduledShutdownAt is not null;
        _settings.ScheduledShutdownAt = null;
        SaveSettings();
        UpdateScheduledShutdownUi();
        try
        {
            if (_roomServer is not null) await _roomServer.CancelScheduledShutdownAsync(_startupCancellation.Token);
        }
        catch (Exception error)
        {
            if (notify) _trayIcon.ShowBalloonTip(1500, "取消定时关闭失败", error.Message, ToolTipIcon.Warning);
            return;
        }
        if (notify && hadSchedule)
            _trayIcon.ShowBalloonTip(1500, "一起听", "已取消定时关闭", ToolTipIcon.Info);
    }

    private void UpdateScheduledShutdownUi()
    {
        var scheduledAt = _settings.ScheduledShutdownAt;
        _shutdownButton.Text = scheduledAt is null ? "定时关闭" : $"定时关闭 {scheduledAt.Value.ToLocalTime():HH:mm}";
        _trayShutdown.Text = scheduledAt is null ? "定时关闭" : $"定时关闭 · {ShutdownTimeText(scheduledAt.Value)}";
        foreach (var item in _cancelShutdownItems) item.Enabled = scheduledAt is not null;
    }

    private static string ShutdownTimeText(DateTimeOffset scheduledAt)
    {
        var local = scheduledAt.ToLocalTime();
        var day = local.Date == DateTime.Today ? "今天" : local.Date == DateTime.Today.AddDays(1) ? "明天" : local.ToString("MM-dd");
        return $"{day} {local:HH:mm}";
    }

    private async void ShutdownTimerTick(object? sender, EventArgs eventArgs)
    {
        if (_shutdownSyncInFlight || _roomServer is null) return;
        _shutdownSyncInFlight = true;
        try
        {
            var remote = await _roomServer.GetScheduledShutdownAsync(_startupCancellation.Token);
            if (remote.Success && remote.ScheduledAt != _settings.ScheduledShutdownAt)
            {
                _settings.ScheduledShutdownAt = remote.ScheduledAt;
                SaveSettings();
                UpdateScheduledShutdownUi();
            }
            if (_settings.ScheduledShutdownAt is not { } scheduledAt || DateTimeOffset.Now < scheduledAt) return;
            await _roomServer.CancelScheduledShutdownAsync(_startupCancellation.Token);
            _settings.ScheduledShutdownAt = null;
            SaveSettings();
            await ExitApplicationAsync();
        }
        catch { }
        finally { _shutdownSyncInFlight = false; }
    }

    private void SaveSettings() => _settings.Save(_settingsPath);

    private void MainFormClosing(object? sender, FormClosingEventArgs eventArgs)
    {
        if (_isExiting || eventArgs.CloseReason is CloseReason.WindowsShutDown or CloseReason.ApplicationExitCall) return;
        eventArgs.Cancel = true;
        HideToTray();
    }

    private async Task ExitApplicationAsync()
    {
        if (_isExiting) return;
        _isExiting = true;
        _shutdownTimer.Stop();
        try { if (_roomServer is not null) await _roomServer.CancelScheduledShutdownAsync(); } catch { }
        _startupCancellation.Cancel();
        _settings.ScheduledShutdownAt = null;
        SaveSettings();
        _lyricsForm?.Dispose();
        _webView.Dispose();
        if (_roomServer is not null) await _roomServer.DisposeAsync();
        _trayIcon.Visible = false;
        _trayIcon.Dispose();
        Close();
        Application.Exit();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _shutdownTimer.Dispose();
            _startupCancellation.Dispose();
        }
        base.Dispose(disposing);
    }

    private sealed class MonetToolStripRenderer : ToolStripProfessionalRenderer
    {
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs eventArgs)
        {
            using var brush = new LinearGradientBrush(eventArgs.AffectedBounds,
                Color.FromArgb(253, 250, 255), Color.FromArgb(239, 246, 255), LinearGradientMode.Horizontal);
            eventArgs.Graphics.FillRectangle(brush, eventArgs.AffectedBounds);
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs eventArgs)
        {
            using var pen = new Pen(Color.FromArgb(218, 218, 239));
            eventArgs.Graphics.DrawLine(pen, 0, eventArgs.ToolStrip.Height - 1, eventArgs.ToolStrip.Width, eventArgs.ToolStrip.Height - 1);
        }

        protected override void OnRenderButtonBackground(ToolStripItemRenderEventArgs eventArgs)
        {
            if (eventArgs.Item is not ToolStripButton button || (!button.Selected && !button.Checked)) return;
            var bounds = new Rectangle(1, 1, button.Width - 3, button.Height - 3);
            if (bounds.Width < 4 || bounds.Height < 4) return;
            using var path = RoundedRectangle(bounds, 12);
            using Brush brush = button.Checked
                ? new LinearGradientBrush(bounds, Color.FromArgb(111, 98, 232), Color.FromArgb(84, 153, 229), LinearGradientMode.Horizontal)
                : new SolidBrush(Color.FromArgb(234, 231, 251));
            eventArgs.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            eventArgs.Graphics.FillPath(brush, path);
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs eventArgs)
        {
            if (eventArgs.Item is ToolStripButton button)
                eventArgs.TextColor = button.Checked ? Color.White : Color.FromArgb(73, 66, 126);
            base.OnRenderItemText(eventArgs);
        }

        private static GraphicsPath RoundedRectangle(Rectangle bounds, int radius)
        {
            var diameter = Math.Max(2, Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height)));
            var path = new GraphicsPath();
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }
    }
}
