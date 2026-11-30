namespace YiqiMusic.Windows;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        using var singleInstance = new Mutex(true, "Local\\YiqiListenWindowsDesktop", out var isFirstInstance);
        if (!isFirstInstance)
        {
            MessageBox.Show("一起听已经在运行，请从任务栏或系统托盘打开。", "一起听", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.ThreadException += (_, eventArgs) => LogFailure(eventArgs.Exception);
        AppDomain.CurrentDomain.UnhandledException += (_, eventArgs) =>
        {
            if (eventArgs.ExceptionObject is Exception error) LogFailure(error);
        };
        try
        {
            // 默认进入 W2 影院版（无边框软件窗口）；--classic 回退到旧的 ToolStrip 经典界面。
            // 两者共用同一个单实例 Mutex，避免两个播放主机抢同一首歌。
            var classic = args.Contains("--classic", StringComparer.OrdinalIgnoreCase);
            Form mainForm = classic ? new MainForm(args) : new CinemaForm(args);
            Application.Run(mainForm);
        }
        catch (Exception error)
        {
            LogFailure(error);
            MessageBox.Show($"一起听启动失败：{error.Message}", "一起听", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static void LogFailure(Exception error)
    {
        try
        {
            var path = Path.Combine(AppContext.BaseDirectory, "desktop-crash.log");
            File.AppendAllText(path, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {error}\r\n\r\n");
        }
        catch { }
    }
}
