using System.Text.Json;

namespace YiqiMusic.Windows;

internal sealed class DesktopSettings
{
    public bool ShowDesktopLyrics { get; set; }
    public bool LyricsLocked { get; set; }
    public float LyricsFontSize { get; set; } = 34;
    public int LyricsX { get; set; } = int.MinValue;
    public int LyricsY { get; set; } = int.MinValue;
    public DateTimeOffset? ScheduledShutdownAt { get; set; }

    public static DesktopSettings Load(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                return JsonSerializer.Deserialize<DesktopSettings>(File.ReadAllText(path)) ?? new DesktopSettings();
            }
        }
        catch { }
        return new DesktopSettings();
    }

    public void Save(string path)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch { }
    }
}
