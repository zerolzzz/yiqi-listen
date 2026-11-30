using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.NetworkInformation;
using System.Text.Json;

namespace YiqiMusic.Windows;

internal sealed record RoomConnection(Uri BaseUri, string HostUrl, string VisitorUrl, string DataDirectory, bool StartedHere);
internal sealed record ShutdownScheduleResult(bool Success, DateTimeOffset? ScheduledAt);

internal sealed class RoomServer : IAsyncDisposable
{
    private readonly Process? _process;
    private readonly string _hostToken;
    private readonly RoomConnection _connection;

    private RoomServer(Process? process, string hostToken, RoomConnection connection)
    {
        _process = process;
        _hostToken = hostToken;
        _connection = connection;
    }

    public RoomConnection Connection => _connection;

    // 影院版（W2 软件版）主页：同一个 host 令牌，只是换成 /cinema.html
    public string CinemaUrl => $"{_connection.BaseUri}cinema.html?host={Uri.EscapeDataString(_hostToken)}&desktop=1";

    public static async Task<RoomServer> ConnectAsync(CancellationToken cancellationToken)
    {
        var contentRoot = FindContentRoot();
        var nodePath = ResolveNodePath(contentRoot);
        var serverPath = Path.Combine(contentRoot, "lan", "server.mjs");
        var dataDirectory = Path.Combine(contentRoot, "lan", "data");
        if (!File.Exists(serverPath))
        {
            throw new FileNotFoundException("桌面版组件不完整：缺少 lan/server.mjs。");
        }

        Directory.CreateDirectory(dataDirectory);
        var (bindIp, preferredPort) = ReadLauncherSettings(Path.Combine(dataDirectory, "launcher-settings.json"));
        var tokenPath = Path.Combine(dataDirectory, "host-token.txt");
        var token = File.Exists(tokenPath) ? File.ReadAllText(tokenPath).Trim() : string.Empty;

        for (var port = preferredPort; port <= Math.Min(65535, preferredPort + 10); port++)
        {
            var localHost = bindIp == "0.0.0.0" ? "127.0.0.1" : bindIp;
            var baseUri = new Uri($"http://{localHost}:{port}/");
            var state = await TryGetStateAsync(baseUri, cancellationToken);
            if (state is not null && !string.IsNullOrWhiteSpace(token) && await TokenWorksAsync(baseUri, token, cancellationToken))
            {
                var visitorUrl = ReadVisitorUrl(state.RootElement, baseUri);
                var hostUrl = $"{baseUri}?host={Uri.EscapeDataString(token)}&desktop=1";
                return new RoomServer(null, token, new RoomConnection(baseUri, hostUrl, visitorUrl, dataDirectory, false));
            }
            if (state is not null || PortIsListening(port)) continue;

            var processInfo = new ProcessStartInfo(nodePath)
            {
                WorkingDirectory = contentRoot,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            processInfo.ArgumentList.Add(serverPath);
            processInfo.ArgumentList.Add("--no-open");
            processInfo.Environment["YIQI_LAN_BIND"] = bindIp;
            processInfo.Environment["YIQI_LAN_PORT"] = port.ToString();
            processInfo.Environment["YIQI_LAN_DATA_DIR"] = dataDirectory;
            var process = Process.Start(processInfo) ?? throw new InvalidOperationException("点歌服务启动失败。");

            JsonDocument? startedState = null;
            for (var attempt = 0; attempt < 48 && !process.HasExited; attempt++)
            {
                await Task.Delay(250, cancellationToken);
                startedState = await TryGetStateAsync(baseUri, cancellationToken);
                if (startedState is not null) break;
            }
            if (startedState is null)
            {
                if (!process.HasExited) process.Kill(true);
                continue;
            }

            token = File.Exists(tokenPath) ? File.ReadAllText(tokenPath).Trim() : string.Empty;
            if (string.IsNullOrWhiteSpace(token))
            {
                if (!process.HasExited) process.Kill(true);
                throw new InvalidOperationException("主机授权信息生成失败。");
            }
            var visitor = ReadVisitorUrl(startedState.RootElement, baseUri);
            var url = $"{baseUri}?host={Uri.EscapeDataString(token)}&desktop=1";
            return new RoomServer(process, token, new RoomConnection(baseUri, url, visitor, dataDirectory, true));
        }

        throw new InvalidOperationException("可用端口不足，请关闭占用端口的软件后重试。");
    }

    private static string FindContentRoot()
    {
        var configured = Environment.GetEnvironmentVariable("YIQI_CONTENT_ROOT");
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(Path.Combine(configured, "lan", "server.mjs")))
            return Path.GetFullPath(configured);

        var current = new DirectoryInfo(AppContext.BaseDirectory);
        for (var level = 0; level < 12 && current is not null; level++, current = current.Parent)
        {
            // 打包发行版带 runtime/node.exe；源码开发树没有，改用系统 Node，所以这里只校验 server.mjs
            if (File.Exists(Path.Combine(current.FullName, "lan", "server.mjs"))) return current.FullName;
        }
        throw new DirectoryNotFoundException("没有找到一起听的运行目录。");
    }

    private static string ResolveNodePath(string contentRoot)
    {
        var bundled = Path.Combine(contentRoot, "runtime", "node.exe");
        if (File.Exists(bundled)) return bundled;
        var configured = Environment.GetEnvironmentVariable("YIQI_NODE_PATH");
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(configured)) return Path.GetFullPath(configured);
        foreach (var candidate in new[]
        {
            @"C:\Program Files\nodejs\node.exe",
            @"C:\Program Files (x86)\nodejs\node.exe",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
        })
        {
            if (File.Exists(candidate)) return candidate;
        }
        // 交给 PATH 解析；找不到时 Process.Start 会抛错，由启动流程统一提示
        return "node";
    }

    private static (string BindIp, int Port) ReadLauncherSettings(string path)
    {
        var bindIp = "0.0.0.0";
        var port = 3000;
        try
        {
            if (!File.Exists(path)) return (bindIp, port);
            using var document = JsonDocument.Parse(File.ReadAllText(path));
            if (document.RootElement.TryGetProperty("ip", out var ip) && IPAddress.TryParse(ip.GetString(), out var parsed)
                && parsed.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork) bindIp = parsed.ToString();
            if (document.RootElement.TryGetProperty("port", out var number) && number.TryGetInt32(out var savedPort)
                && savedPort is >= 1024 and <= 65535) port = savedPort;
        }
        catch { }
        return (bindIp, port);
    }

    private static bool PortIsListening(int port) => IPGlobalProperties.GetIPGlobalProperties()
        .GetActiveTcpListeners().Any(endpoint => endpoint.Port == port);

    private static async Task<JsonDocument?> TryGetStateAsync(Uri baseUri, CancellationToken cancellationToken)
    {
        try
        {
            using var client = new HttpClient { BaseAddress = baseUri, Timeout = TimeSpan.FromSeconds(1.5) };
            using var response = await client.GetAsync("api/state", cancellationToken);
            if (!response.IsSuccessStatusCode) return null;
            return JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        }
        catch { return null; }
    }

    private static async Task<bool> TokenWorksAsync(Uri baseUri, string token, CancellationToken cancellationToken)
    {
        try
        {
            using var client = new HttpClient { BaseAddress = baseUri, Timeout = TimeSpan.FromSeconds(1.5) };
            client.DefaultRequestHeaders.Add("x-host-token", token);
            using var response = await client.GetAsync("api/host/source", cancellationToken);
            return response.IsSuccessStatusCode;
        }
        catch { return false; }
    }

    private static string ReadVisitorUrl(JsonElement state, Uri fallback)
    {
        if (state.TryGetProperty("lanUrls", out var urls) && urls.ValueKind == JsonValueKind.Array)
        {
            foreach (var value in urls.EnumerateArray())
            {
                var url = value.GetString();
                if (!string.IsNullOrWhiteSpace(url)) return url;
            }
        }
        return fallback.ToString();
    }

    public async Task<ShutdownScheduleResult> GetScheduledShutdownAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            using var client = new HttpClient { BaseAddress = _connection.BaseUri, Timeout = TimeSpan.FromSeconds(2) };
            client.DefaultRequestHeaders.Add("x-host-token", _hostToken);
            using var response = await client.GetAsync("api/host/shutdown-schedule", cancellationToken);
            if (!response.IsSuccessStatusCode) return new ShutdownScheduleResult(false, null);
            using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
            if (!document.RootElement.TryGetProperty("scheduledShutdownAt", out var value) || value.ValueKind != JsonValueKind.Number)
                return new ShutdownScheduleResult(true, null);
            return new ShutdownScheduleResult(true, DateTimeOffset.FromUnixTimeMilliseconds(value.GetInt64()));
        }
        catch { return new ShutdownScheduleResult(false, null); }
    }

    public async Task SetScheduledShutdownAsync(DateTimeOffset scheduledAt, CancellationToken cancellationToken = default)
    {
        using var client = new HttpClient { BaseAddress = _connection.BaseUri, Timeout = TimeSpan.FromSeconds(3) };
        client.DefaultRequestHeaders.Add("x-host-token", _hostToken);
        using var response = await client.PutAsJsonAsync("api/host/shutdown-schedule", new { scheduledAt = scheduledAt.ToUnixTimeMilliseconds() }, cancellationToken);
        response.EnsureSuccessStatusCode();
    }

    public async Task CancelScheduledShutdownAsync(CancellationToken cancellationToken = default)
    {
        using var client = new HttpClient { BaseAddress = _connection.BaseUri, Timeout = TimeSpan.FromSeconds(3) };
        client.DefaultRequestHeaders.Add("x-host-token", _hostToken);
        using var response = await client.DeleteAsync("api/host/shutdown-schedule", cancellationToken);
        response.EnsureSuccessStatusCode();
    }

    public async ValueTask DisposeAsync()
    {
        if (_process is null || _process.HasExited) return;
        try
        {
            using var client = new HttpClient { BaseAddress = _connection.BaseUri, Timeout = TimeSpan.FromSeconds(2) };
            client.DefaultRequestHeaders.Add("x-host-token", _hostToken);
            await client.PostAsJsonAsync("api/host/shutdown", new { });
            await _process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
        }
        catch
        {
            try { if (!_process.HasExited) _process.Kill(true); } catch { }
        }
        _process.Dispose();
    }
}
