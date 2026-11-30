using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace YiqiMusic.Windows;

/// <summary>
/// W2「影院版」桌面宿主：系统边框窗口 + WebView2。
/// 网页只保留一条顶栏（品牌 + 导航分组），最小化 / 最大化 / 关闭交给 Windows 系统标题栏，
/// 不再自绘标题栏（v8 起 cinema.html 已删除 .titlebar 与 min/max/close 按钮）。
/// 网页仍通过 window.chrome.webview.postMessage 发置顶 / 桌面歌词 / 复制地址 / 打开经典界面等指令。
/// 与经典 MainForm 共用 RoomServer、DesktopSettings、LyricsForm。
/// </summary>
internal sealed class CinemaForm : Form
{
    private const string StartupValueName = "YiqiListenWindowsDesktop";
    private const string StartupKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";

    private const int WmNcHitTest = 0x0084;
    private const int WmNcLButtonDown = 0x00A1;
    private const int HtCaption = 2;
    private const int HtClient = 1;
    private const int HtLeft = 10, HtRight = 11, HtTop = 12;
    private const int HtTopLeft = 13, HtTopRight = 14, HtBottom = 15;
    private const int HtBottomLeft = 16, HtBottomRight = 17;
    private const int ResizeBorder = 7;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    private readonly string[] _arguments;
    private readonly WebView2 _webView;
    private readonly Label _errorLabel;
    private readonly NotifyIcon _trayIcon;
    private readonly ToolStripMenuItem _trayLyrics;
    private readonly ToolStripMenuItem _trayLock;
    private readonly ToolStripMenuItem _trayStartup;
    private readonly ToolStripMenuItem _trayShutdown;
    private readonly ToolStripMenuItem _trayCancelShutdown;
    private readonly System.Windows.Forms.Timer _shutdownTimer;
    private readonly CancellationTokenSource _startupCancellation = new();
    private readonly Icon _appIcon;

    private RoomServer? _roomServer;
    private LyricsForm? _lyricsForm;
    private DesktopSettings _settings = new();
    private string _settingsPath = string.Empty;
    private bool _isExiting;
    private bool _shutdownSyncInFlight;

    public CinemaForm(string[] arguments)
    {
        _arguments = arguments;
        Text = "一起听 · 影院版";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1440, 900);
        MinimumSize = new Size(960, 600);
        FormBorderStyle = FormBorderStyle.Sizable;
        BackColor = Color.FromArgb(5, 8, 12);
        DoubleBuffered = true;
        _appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? (Icon)SystemIcons.Application.Clone();
        Icon = _appIcon;

        _webView = new WebView2 { Dock = DockStyle.Fill, BackColor = Color.FromArgb(5, 8, 12) };
        _errorLabel = new Label
        {
            Dock = DockStyle.Fill,
            Visible = false,
            ForeColor = Color.FromArgb(240, 244, 246),
            BackColor = Color.FromArgb(5, 8, 12),
            Font = new Font("Microsoft YaHei UI", 12f, FontStyle.Regular),
            TextAlign = ContentAlignment.MiddleCenter,
            Padding = new Padding(40),
        };
        Controls.Add(_webView);
        Controls.Add(_errorLabel);

        _trayLyrics = new ToolStripMenuItem("显示桌面歌词") { CheckOnClick = true };
        _trayLyrics.Click += (_, _) => SetLyricsVisible(_trayLyrics.Checked);
        _trayLock = new ToolStripMenuItem("锁定歌词（鼠标穿透）") { CheckOnClick = true };
        _trayLock.Click += (_, _) => SetLyricsLocked(_trayLock.Checked);
        _trayStartup = new ToolStripMenuItem("开机后台启动") { CheckOnClick = true, Checked = StartupEnabled() };
        _trayStartup.Click += (_, _) => SetStartup(_trayStartup.Checked);
        _trayShutdown = new ToolStripMenuItem("定时关闭") { Enabled = false };
        foreach (var minutes in new[] { 15, 30, 60, 90 })
        {
            var value = minutes;
            _trayShutdown.DropDownItems.Add($"{value} 分钟后关闭", null, (_, _) =>
                _ = ScheduleShutdownAsync(DateTimeOffset.Now.AddMinutes(value)));
        }
        _trayCancelShutdown = new ToolStripMenuItem("取消定时关闭", null, (_, _) => _ = CancelScheduledShutdownAsync(true))
        {
            Enabled = false,
        };
        _trayShutdown.DropDownItems.Add(new ToolStripSeparator());
        _trayShutdown.DropDownItems.Add(_trayCancelShutdown);

        var trayMenu = new ContextMenuStrip();
        trayMenu.Items.Add("打开一起听 · 影院版", null, (_, _) => RestoreWindow());
        trayMenu.Items.Add(_trayLyrics);
        trayMenu.Items.Add(_trayLock);
        trayMenu.Items.Add(_trayStartup);
        trayMenu.Items.Add(_trayShutdown);
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("复制局域网点歌地址", null, (_, _) => CopyVisitorAddress());
        trayMenu.Items.Add("打开经典界面（浏览器）", null, (_, _) => OpenClassicInBrowser());
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("退出", null, async (_, _) => await ExitApplicationAsync());
        _trayIcon = new NotifyIcon
        {
            Text = "一起听 · 影院版",
            Icon = _appIcon,
            Visible = true,
            ContextMenuStrip = trayMenu,
        };
        _trayIcon.DoubleClick += (_, _) => RestoreWindow();

        _shutdownTimer = new System.Windows.Forms.Timer { Interval = 1000 };
        _shutdownTimer.Tick += ShutdownTimerTick;

        Shown += async (_, _) => await InitializeAsync();
        Resize += (_, _) =>
        {
            if (WindowState == FormWindowState.Minimized && _arguments.Contains("--background", StringComparer.OrdinalIgnoreCase))
                HideToTray();
            PostWindowState();
        };
        FormClosing += CinemaFormClosing;
    }

    /* ---------------- 启动 ---------------- */
    private async Task InitializeAsync()
    {
        TryRoundCorners();
        try
        {
            _roomServer = await RoomServer.ConnectAsync(_startupCancellation.Token);
            _settingsPath = Path.Combine(_roomServer.Connection.DataDirectory, "desktop-settings.json");
            _settings = DesktopSettings.Load(_settingsPath);
            SaveSettings();
            TopMost = false;

            _lyricsForm = new LyricsForm(_roomServer.Connection.BaseUri, _settings);
            _lyricsForm.PreferencesChanged += SaveSettings;
            _lyricsForm.VisibilityRequested += SetLyricsVisible;
            _trayLyrics.Checked = _settings.ShowDesktopLyrics;
            _trayLock.Checked = _settings.LyricsLocked;
            if (_settings.ShowDesktopLyrics) _lyricsForm.Show();

            _trayShutdown.Enabled = true;
            await RestoreScheduledShutdownAsync();
            _shutdownTimer.Start();

            var webViewData = Path.Combine(_roomServer.Connection.DataDirectory, "webview2-cinema");
            // 影院版自己持有 <audio>，自动播放策略必须与经典版一致，否则第一首会被拦
            var options = new CoreWebView2EnvironmentOptions(
                "--autoplay-policy=no-user-gesture-required --disable-session-crashed-bubble");
            var environment = await CoreWebView2Environment.CreateAsync(null, webViewData, options);
            await _webView.EnsureCoreWebView2Async(environment);
            var core = _webView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsZoomControlEnabled = true;
            core.NewWindowRequested += (_, eventArgs) =>
            {
                eventArgs.Handled = true;
                try
                {
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(eventArgs.Uri)
                    {
                        UseShellExecute = true,
                    });
                }
                catch { }
            };
            core.WebMessageReceived += OnWebMessageReceived;
            _webView.Source = new Uri(_roomServer.CinemaUrl);
            PostWindowState();
            PostLyricsState();
            PostWebMessage(new { type = "hello", desktop = true, classic = false });

            if (_arguments.Contains("--background", StringComparer.OrdinalIgnoreCase))
                BeginInvoke(HideToTray);
        }
        catch (Exception error)
        {
            var message = error.Message.Contains("WebView2", StringComparison.OrdinalIgnoreCase)
                ? "没有找到 Microsoft Edge WebView2 运行环境，请先安装 WebView2 Runtime 后重试。"
                : error.Message;
            _webView.Visible = false;
            _errorLabel.Visible = true;
            _errorLabel.Text = $"影院版启动失败\r\n\r\n{message}\r\n\r\n" +
                "也可以用 installer\\影院版.cmd 直接以 Edge 应用模式启动（不需要编译）。";
        }
    }

    private void TryRoundCorners()
    {
        try
        {
            var preference = 2; // DWMWCP_ROUND
            DwmSetWindowAttribute(Handle, 33, ref preference, sizeof(int));
        }
        catch { }
    }

    /* ---------------- 网页 → 宿主 消息 ---------------- */
    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs eventArgs)
    {
        try
        {
            using var document = JsonDocument.Parse(eventArgs.WebMessageAsJson);
            var root = document.RootElement;
            if (!root.TryGetProperty("type", out var typeNode)) return;
            var type = typeNode.GetString() ?? "";
            var action = root.TryGetProperty("action", out var actionNode) ? actionNode.GetString() ?? "" : "";
            var hasValue = root.TryGetProperty("value", out var valueNode)
                && valueNode.ValueKind is JsonValueKind.True or JsonValueKind.False;
            var value = hasValue && valueNode.ValueKind == JsonValueKind.True;

            switch (type)
            {
                case "window": HandleWindowAction(action, value); break;
                case "lyrics": HandleLyricsAction(action, value, hasValue); break;
                case "shell": HandleShellAction(action, root); break;
            }
        }
        catch { /* 网页消息一律当不可信数据，坏帧直接丢 */ }
    }

    private void HandleWindowAction(string action, bool value)
    {
        switch (action)
        {
            case "min":
                WindowState = FormWindowState.Minimized;
                break;
            case "max":
                WindowState = WindowState == FormWindowState.Maximized
                    ? FormWindowState.Normal : FormWindowState.Maximized;
                PostWindowState();
                break;
            case "close":
                // 「✕」与经典版一致：收进托盘，音乐和点歌服务继续跑
                HideToTray();
                break;
            case "drag":
                BeginInvoke(() =>
                {
                    ReleaseCapture();
                    SendMessage(Handle, WmNcLButtonDown, (IntPtr)HtCaption, IntPtr.Zero);
                });
                break;
            case "topmost":
                TopMost = value;
                PostWindowState();
                break;
        }
    }

    private void HandleLyricsAction(string action, bool value, bool hasValue)
    {
        switch (action)
        {
            case "toggle": SetLyricsVisible(hasValue ? value : !(_settings.ShowDesktopLyrics)); break;
            case "show": SetLyricsVisible(true); break;
            case "hide": SetLyricsVisible(false); break;
        }
        PostLyricsState();
    }

    private void HandleShellAction(string action, JsonElement root)
    {
        switch (action)
        {
            case "copy-address":
                if (root.TryGetProperty("value", out var addressNode))
                {
                    var address = addressNode.GetString() ?? "";
                    if (!string.IsNullOrWhiteSpace(address)) TrySetClipboard(address);
                }
                else CopyVisitorAddress();
                break;
            case "open-classic":
                MessageBox.Show(
                    "经典界面请用启动参数 --classic 重新打开一起听。\r\n\r\n" +
                    "（两个界面同时作为播放主机会抢同一首歌，所以这里不直接切换。）",
                    "一起听 · 影院版", MessageBoxButtons.OK, MessageBoxIcon.Information);
                break;
            case "open-admin":
                OpenClassicInBrowser();
                break;
        }
    }

    /* ---------------- 宿主 → 网页 回传 ---------------- */
    private void PostWebMessage(object payload)
    {
        try { _webView.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(payload)); }
        catch { }
    }
    private void PostWindowState() => PostWebMessage(new
    {
        type = "window-state",
        maximized = WindowState == FormWindowState.Maximized,
        topmost = TopMost,
    });
    private void PostLyricsState() => PostWebMessage(new
    {
        type = "lyrics-state",
        visible = _settings.ShowDesktopLyrics,
    });

    /* ---------------- 无边框八向缩放 ---------------- */
    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmNcHitTest && WindowState == FormWindowState.Normal)
        {
            var point = PointToClient(new Point(unchecked((int)(long)message.LParam) & 0xffff,
                (unchecked((int)(long)message.LParam) >> 16) & 0xffff));
            var left = point.X <= ResizeBorder;
            var right = point.X >= ClientSize.Width - ResizeBorder;
            var top = point.Y <= ResizeBorder;
            var bottom = point.Y >= ClientSize.Height - ResizeBorder;
            var hit = (left, right, top, bottom) switch
            {
                (true, _, true, _) => HtTopLeft,
                (_, true, true, _) => HtTopRight,
                (true, _, _, true) => HtBottomLeft,
                (_, true, _, true) => HtBottomRight,
                (true, _, _, _) => HtLeft,
                (_, true, _, _) => HtRight,
                (_, _, true, _) => HtTop,
                (_, _, _, true) => HtBottom,
                _ => HtClient,
            };
            if (hit != HtClient)
            {
                message.Result = (IntPtr)hit;
                return;
            }
        }
        base.WndProc(ref message);
    }

    /* ---------------- 托盘 / 桌面歌词 / 地址 ---------------- */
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
        PostWindowState();
    }

    private void SetLyricsVisible(bool visible)
    {
        if (_lyricsForm is null) return;
        _settings.ShowDesktopLyrics = visible;
        _trayLyrics.Checked = visible;
        if (visible)
        {
            if (!_lyricsForm.Visible) _lyricsForm.Show();
            _lyricsForm.BringToFront();
        }
        else _lyricsForm.Hide();
        SaveSettings();
        PostLyricsState();
    }

    private void SetLyricsLocked(bool locked)
    {
        if (_lyricsForm is null) return;
        _lyricsForm.SetLocked(locked);
        _trayLock.Checked = locked;
        SaveSettings();
    }

    private void CopyVisitorAddress()
    {
        var address = _roomServer?.Connection.VisitorUrl;
        if (string.IsNullOrWhiteSpace(address)) return;
        TrySetClipboard(address);
        _trayIcon.ShowBalloonTip(1600, "一起听", "局域网点歌地址已复制", ToolTipIcon.Info);
    }

    private static void TrySetClipboard(string text)
    {
        try
        {
            var thread = new Thread(() => Clipboard.SetText(text));
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join();
        }
        catch { try { Clipboard.SetText(text); } catch { } }
    }

    private void OpenClassicInBrowser()
    {
        var address = _roomServer?.Connection.VisitorUrl;
        if (string.IsNullOrWhiteSpace(address)) return;
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(address)
            {
                UseShellExecute = true,
            });
        }
        catch { }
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

    /* ---------------- 定时关闭 ---------------- */
    private async Task ScheduleShutdownAsync(DateTimeOffset scheduledAt)
    {
        if (_roomServer is null) return;
        try { await _roomServer.SetScheduledShutdownAsync(scheduledAt); }
        catch (Exception error) { MessageBox.Show(error.Message, "定时关闭设置失败"); return; }
        _settings.ScheduledShutdownAt = scheduledAt;
        SaveSettings();
        UpdateShutdownUi();
        _trayIcon.ShowBalloonTip(1400, "一起听", $"将在 {scheduledAt:HH:mm} 关闭", ToolTipIcon.Info);
    }

    private async Task CancelScheduledShutdownAsync(bool notify)
    {
        if (_roomServer is not null)
        {
            try { await _roomServer.CancelScheduledShutdownAsync(); } catch { }
        }
        _settings.ScheduledShutdownAt = null;
        SaveSettings();
        UpdateShutdownUi();
        if (notify) _trayIcon.ShowBalloonTip(1200, "一起听", "定时关闭已取消", ToolTipIcon.Info);
    }

    private async Task RestoreScheduledShutdownAsync()
    {
        if (_roomServer is null) return;
        try
        {
            var remote = await _roomServer.GetScheduledShutdownAsync(_startupCancellation.Token);
            if (remote.Success && remote.ScheduledAt != _settings.ScheduledShutdownAt)
            {
                _settings.ScheduledShutdownAt = remote.ScheduledAt;
                SaveSettings();
            }
        }
        catch { }
        UpdateShutdownUi();
    }

    private void UpdateShutdownUi() => _trayCancelShutdown.Enabled = _settings.ScheduledShutdownAt is not null;

    private void ShutdownTimerTick(object? sender, EventArgs e)
    {
        if (_shutdownSyncInFlight || _settings.ScheduledShutdownAt is not { } scheduledAt) return;
        if (DateTimeOffset.Now < scheduledAt) return;
        _shutdownSyncInFlight = true;
        _ = CancelScheduledShutdownAsync(false).ContinueWith(_ =>
        {
            _shutdownSyncInFlight = false;
            BeginInvoke(() => _ = ExitApplicationAsync());
        });
    }

    /* ---------------- 退出 ---------------- */
    private void SaveSettings() => _settings.Save(_settingsPath);

    private void CinemaFormClosing(object? sender, FormClosingEventArgs eventArgs)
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
}
