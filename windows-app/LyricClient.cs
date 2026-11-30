using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace YiqiMusic.Windows;

// Progress 是当前句已经唱到的比例（0~1），歌词窗用它做「唱到哪儿亮到哪儿」。
// 没有逐字时间轴时按「行内线性推进」估算，与 Electron 版 desktop-lyrics.js
// 的 lineProgress 是同一个口径。
internal sealed record LyricSnapshot(string Title, string Previous, string Current, string Next, bool HasSong, double Progress);
internal sealed record TimedLyric(double Time, string Text);

internal sealed class LyricClient : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    private static readonly Regex StampPattern = new(@"\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]", RegexOptions.Compiled);
    private static readonly Regex TagPattern = new(@"\[[^\]]+\]", RegexOptions.Compiled);
    private static readonly Regex OffsetPattern = new(@"\[offset\s*:\s*([+-]?\d+)\]", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private readonly HttpClient _http;
    private readonly CancellationTokenSource _cancellation = new();
    private readonly object _sync = new();
    private Task? _pollTask;
    private Task? _lyricLoadTask;
    private CancellationTokenSource? _lyricLoadCancellation;
    private PlaybackState _playback = new();
    private List<TimedLyric> _lines = [];
    private string _itemKey = string.Empty;
    private string _title = "等待点歌";
    private long _anchorTimestamp = Stopwatch.GetTimestamp();
    private double _anchorPosition;
    private long _lastPlaybackUpdatedAt;
    private bool _lyricLoading;
    private int _lyricAttempts;
    private DateTime _lastLyricAttemptUtc = DateTime.MinValue;

    public LyricClient(Uri baseUri)
    {
        _http = new HttpClient { BaseAddress = baseUri, Timeout = TimeSpan.FromSeconds(12) };
    }

    public event Action? Changed;

    public void Start() => _pollTask ??= Task.Run(PollLoopAsync);

    public LyricSnapshot Snapshot()
    {
        lock (_sync)
        {
            if (_playback.Current.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
                return new LyricSnapshot(string.Empty, string.Empty, "等待点歌", string.Empty, false, 0);
            if (_lines.Count == 0)
                return new LyricSnapshot(_title, string.Empty, _playback.CurrentType == "bilibili" ? "bilibili 音频播放中" : "暂无同步歌词", string.Empty, true, 0);

            var position = _anchorPosition;
            if (_playback.Status == "playing")
                position += Stopwatch.GetElapsedTime(_anchorTimestamp).TotalSeconds;
            if (_playback.Duration > 0) position = Math.Min(position, _playback.Duration);
            var active = _lines.FindLastIndex(line => line.Time <= position + 0.15);
            if (active < 0) active = 0;

            // 当前句的进度：本行起点 → 下一行起点（最后一行没有下一行，
            // 用 5 秒的兜底阅读时长，和 lyrics.js 给末行的 5 秒一致）。
            var start = _lines[active].Time;
            var end = active + 1 < _lines.Count ? _lines[active + 1].Time : start + 5;
            var span = end - start;
            var progress = span > 0.05 ? Math.Clamp((position - start) / span, 0, 1) : 0;

            return new LyricSnapshot(
                _title,
                active > 0 ? _lines[active - 1].Text : string.Empty,
                _lines[active].Text,
                active + 1 < _lines.Count ? _lines[active + 1].Text : string.Empty,
                true,
                progress);
        }
    }

    private async Task PollLoopAsync()
    {
        var consecutiveFailures = 0;
        while (!_cancellation.IsCancellationRequested)
        {
            try
            {
                using var pollCancellation = CancellationTokenSource.CreateLinkedTokenSource(_cancellation.Token);
                pollCancellation.CancelAfter(TimeSpan.FromSeconds(4));
                var state = await _http.GetFromJsonAsync<RoomState>("api/state", JsonOptions, pollCancellation.Token);
                if (state?.Playback is not null)
                {
                    var newKey = ItemKey(state.Playback.Current);
                    var shouldLoad = false;
                    var cancelPreviousLyrics = false;
                    lock (_sync)
                    {
                        var itemChanged = newKey != _itemKey;
                        _playback = state.Playback;
                        _title = ItemTitle(state.Playback.Current);
                        if (itemChanged)
                        {
                            _itemKey = newKey;
                            _lines = [];
                            _lyricAttempts = 0;
                            _lyricLoading = false;
                            cancelPreviousLyrics = true;
                            shouldLoad = state.Playback.Current.ValueKind == JsonValueKind.Object
                                && state.Playback.CurrentType == "music";
                        }
                        else if (state.Playback.Current.ValueKind == JsonValueKind.Object
                            && state.Playback.CurrentType == "music"
                            && _lines.Count == 0
                            && !_lyricLoading
                            && _lyricAttempts < 3
                            && DateTime.UtcNow - _lastLyricAttemptUtc >= TimeSpan.FromSeconds(8))
                        {
                            shouldLoad = true;
                        }

                        if (itemChanged || state.Playback.UpdatedAt != _lastPlaybackUpdatedAt)
                        {
                            _anchorPosition = Math.Max(0, state.Playback.Position);
                            _anchorTimestamp = Stopwatch.GetTimestamp();
                            _lastPlaybackUpdatedAt = state.Playback.UpdatedAt;
                        }
                    }
                    if (cancelPreviousLyrics) CancelLyricsLoad();
                    Changed?.Invoke();
                    if (shouldLoad) QueueLyricsLoad(state.Playback.Current, newKey);
                }
                consecutiveFailures = 0;
            }
            catch (OperationCanceledException) when (_cancellation.IsCancellationRequested) { break; }
            catch { consecutiveFailures = Math.Min(consecutiveFailures + 1, 6); }

            var delay = consecutiveFailures == 0 ? 400 : Math.Min(2_000, 300 * (1 << consecutiveFailures));
            try { await Task.Delay(delay, _cancellation.Token); }
            catch (OperationCanceledException) { break; }
        }
    }

    private void QueueLyricsLoad(JsonElement item, string expectedKey)
    {
        CancellationTokenSource cancellation;
        lock (_sync)
        {
            if (_itemKey != expectedKey || _lyricLoading) return;
            _lyricLoading = true;
            _lyricAttempts += 1;
            _lastLyricAttemptUtc = DateTime.UtcNow;
            cancellation = CancellationTokenSource.CreateLinkedTokenSource(_cancellation.Token);
            cancellation.CancelAfter(TimeSpan.FromSeconds(10));
            _lyricLoadCancellation = cancellation;
        }
        _lyricLoadTask = LoadLyricsAsync(item.Clone(), expectedKey, cancellation);
    }

    private void CancelLyricsLoad()
    {
        var cancellation = Interlocked.Exchange(ref _lyricLoadCancellation, null);
        if (cancellation is null) return;
        try { cancellation.Cancel(); } catch { }
        cancellation.Dispose();
    }

    private async Task LoadLyricsAsync(JsonElement item, string expectedKey, CancellationTokenSource cancellation)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync("api/lyrics", new { item }, cancellation.Token);
            response.EnsureSuccessStatusCode();
            using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellation.Token));
            var lyric = document.RootElement.TryGetProperty("lyric", out var value) ? value.GetString() : string.Empty;
            var parsed = ParseLyrics(lyric);
            lock (_sync)
            {
                if (_itemKey == expectedKey) _lines = parsed;
            }
            Changed?.Invoke();
        }
        catch (OperationCanceledException) { }
        catch { }
        finally
        {
            lock (_sync)
            {
                if (_itemKey == expectedKey) _lyricLoading = false;
            }
            if (ReferenceEquals(Interlocked.CompareExchange(ref _lyricLoadCancellation, null, cancellation), cancellation))
                cancellation.Dispose();
        }
    }

    private static List<TimedLyric> ParseLyrics(string? text)
    {
        var result = new List<TimedLyric>();
        var source = text ?? string.Empty;
        var offsetMilliseconds = OffsetPattern.Match(source) is { Success: true } offsetMatch
            && double.TryParse(offsetMatch.Groups[1].Value, out var parsedOffset) ? parsedOffset : 0;
        foreach (var rawLine in source.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
        {
            var stamps = StampPattern.Matches(rawLine);
            var line = TagPattern.Replace(rawLine, string.Empty).Trim();
            if (line.Length == 0 || stamps.Count == 0) continue;
            if (line.Length > 300) line = line[..300];
            foreach (Match stamp in stamps)
            {
                if (double.TryParse(stamp.Groups[1].Value, out var minutes)
                    && double.TryParse(stamp.Groups[2].Value, System.Globalization.NumberStyles.Float,
                        System.Globalization.CultureInfo.InvariantCulture, out var seconds))
                    result.Add(new TimedLyric(Math.Max(0, minutes * 60 + seconds + offsetMilliseconds / 1000), line));
            }
        }
        return result
            .OrderBy(line => line.Time)
            .GroupBy(line => Math.Round(line.Time, 2))
            .Select(group => new TimedLyric(group.Min(line => line.Time), string.Join("  ·  ", group.Select(line => line.Text).Distinct().Take(2))))
            .Take(5_000)
            .ToList();
    }

    private static string ItemKey(JsonElement item)
    {
        if (item.ValueKind != JsonValueKind.Object) return string.Empty;
        return string.Join(":", Property(item, "type"), Property(item, "sourceKey"),
            Property(item, "id"), Property(item, "bvid"));
    }

    private static string ItemTitle(JsonElement item)
    {
        if (item.ValueKind != JsonValueKind.Object) return "等待点歌";
        var title = Property(item, "title");
        var artist = Property(item, "artist");
        return string.IsNullOrWhiteSpace(artist) ? title : $"{title}  ·  {artist}";
    }

    private static string Property(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) ? value.ToString() : string.Empty;

    public void Dispose()
    {
        _cancellation.Cancel();
        CancelLyricsLoad();
        try { _pollTask?.Wait(TimeSpan.FromSeconds(1)); } catch { }
        try { _lyricLoadTask?.Wait(TimeSpan.FromSeconds(1)); } catch { }
        _http.Dispose();
        _cancellation.Dispose();
    }

    private sealed class RoomState
    {
        public PlaybackState Playback { get; set; } = new();
    }

    private sealed class PlaybackState
    {
        public JsonElement Current { get; set; }
        public string Status { get; set; } = "idle";
        public long StartedAt { get; set; }
        public double Position { get; set; }
        public double Duration { get; set; }
        public long UpdatedAt { get; set; }
        public string CurrentType => Current.ValueKind == JsonValueKind.Object ? Property(Current, "type") : string.Empty;
    }
}
