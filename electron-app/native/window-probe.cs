// ============================================================
// 一起听 · 桌面歌词宿主探针（原生）
// ------------------------------------------------------------
// 为什么需要它：
//   1) 「全屏让位」必须知道当前前台窗口是谁、属于哪个进程、盖住了
//      哪块屏幕。Electron / Node 都没有 GetForegroundWindow 这类能力。
//   2) 「材质背景」在 Windows 10 上要靠 SetWindowCompositionAttribute
//      开 ACCENT_ENABLE_ACRYLICBLURBEHIND / ACCENT_ENABLE_BLURBEHIND，
//      同样没有 JS 通路。
//   3) 亚克力的着色是「矩形」的，要让圆角窗口不出四个方角，得给窗口
//      设一个圆角 region（SetWindowRgn）。
//
// 形态：单个 exe，常驻后台，stdin 收一行命令、stdout 回一行结果。
//   协议（| 分隔，纯 ASCII）：
//     probe                                  -> F|<hwnd>|<pid>|<class>|<L>|<T>|<R>|<B>|<mL>|<mT>|<mR>|<mB>|<visible>|<zoomed>
//     monitor|<hwnd>                          -> M|<L>|<T>|<R>|<B>
//     material|<hwnd>|<state>|<a>|<r>|<g>|<b> -> OK | ERR:<reason>
//     clear|<hwnd>                            -> OK | ERR:<reason>
//     region|<hwnd>|<w>|<h>|<radius>          -> OK | ERR:<reason>
//     popup|<hwnd>                            -> OK | ERR:<reason>
//     ping                                    -> PONG
//     quit                                    -> (exit)
//
//   矩形一律是**物理像素**（Win32 原始值），宿主侧不要混用 Electron 的
//   DIP —— 两边换算必然在缩放显示器上错位。这就是 probe 顺手把「前台
//   窗口所在显示器的完整矩形」一起返回的原因：宿主只用同一坐标系比较。
//
// 编译：scripts/make-probe.ps1
//   csc /target:exe /out:build/yiqi-window-probe.exe native/window-probe.cs
//   （.NET Framework 4.x，Windows 10/11 自带运行时，用户机无需装任何东西）
// ============================================================

using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

internal static class WindowProbe
{
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AccentPolicy
    {
        public int AccentState;
        public int AccentFlags;
        public int GradientColor;
        public int AnimationId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WindowCompositionAttributeData
    {
        public int Attribute;
        public IntPtr Data;
        public int SizeOfData;
    }

    private const int WCA_ACCENT_POLICY = 19;
    private const int ACCENT_DISABLED = 0;
    private const int ACCENT_ENABLE_BLURBEHIND = 3;
    private const int ACCENT_ENABLE_ACRYLICBLURBEHIND = 4;
    private const int ACCENT_FLAG_DRAW_ALL_BORDERS = 0x20;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);

    [DllImport("user32.dll")]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO info);

    [DllImport("user32.dll")]
    private static extern int SetWindowCompositionAttribute(IntPtr hWnd, ref WindowCompositionAttributeData data);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder buffer, int maxCount);

    [DllImport("user32.dll")]
    private static extern int SetWindowRgn(IntPtr hWnd, IntPtr region, bool redraw);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr newValue);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int ellipseWidth, int ellipseHeight);

    private const uint MONITOR_DEFAULTTONEAREST = 2;
    private const uint GA_ROOT = 2;

    private static int Main()
    {
        Console.OutputEncoding = Encoding.UTF8;
        // 每行一条命令，读到 EOF 自然退出。
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;
            string result;
            try
            {
                result = Dispatch(line);
            }
            catch (Exception error)
            {
                result = "ERR:" + error.GetType().Name;
            }
            if (result == "__QUIT__")
            {
                Console.Out.Flush();
                return 0;
            }
            Console.Out.WriteLine(result);
            Console.Out.Flush();
        }
        return 0;
    }

    private static string Dispatch(string line)
    {
        string[] parts = line.Split('|');
        string command = parts[0].ToLowerInvariant();
        if (command == "quit") return "__QUIT__";
        if (command == "ping") return "PONG";
        if (command == "probe") return Probe();
        if (command == "monitor") return Monitor(parts);
        if (command == "material") return Material(parts);
        if (command == "clear") return Clear(parts);
        if (command == "region") return Region(parts);
        if (command == "popup") return Popup(parts);
        return "ERR:unknown-command";
    }

    /// <summary>
    /// 返回前台窗口的矩形、进程 id、类名，以及它所在显示器的完整矩形。
    /// 判定「是否真的盖满显示器」交给宿主，阈值与白名单留在主进程里便于调。
    /// </summary>
    private static string Probe()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return "F|0|0||0|0|0|0|0|0|0|0|0|0";

        IntPtr root = GetAncestor(fg, GA_ROOT);
        if (root != IntPtr.Zero) fg = root;

        RECT rect;
        if (!GetWindowRect(fg, out rect)) rect = new RECT();

        MONITORINFO info = ReadMonitor(fg);
        if (info.cbSize == 0) info.rcMonitor = rect;

        uint pid;
        GetWindowThreadProcessId(fg, out pid);

        StringBuilder classBuffer = new StringBuilder(256);
        GetClassName(fg, classBuffer, classBuffer.Capacity);
        // 类名理论上不会有 '|'，仍然兜一手，否则宿主按分隔符切会错位。
        string className = classBuffer.ToString().Replace('|', '_').Replace('\r', ' ').Replace('\n', ' ');

        int visible = IsWindowVisible(fg) ? 1 : 0;
        int zoomed = IsZoomed(fg) ? 1 : 0;

        StringBuilder builder = new StringBuilder(192);
        builder.Append("F|").Append(fg.ToInt64().ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(pid.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(className);
        builder.Append('|').Append(rect.Left.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(rect.Top.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(rect.Right.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(rect.Bottom.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Left.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Top.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Right.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Bottom.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(visible.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(zoomed.ToString(CultureInfo.InvariantCulture));
        return builder.ToString();
    }

    /// <summary>monitor|hwnd —— 该窗口所在显示器的完整矩形（物理像素）。</summary>
    private static string Monitor(string[] parts)
    {
        if (parts.Length < 2) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        IntPtr hWnd = new IntPtr(rawHandle);
        if (hWnd == IntPtr.Zero) return "ERR:no-hwnd";

        MONITORINFO info = ReadMonitor(hWnd);
        if (info.cbSize == 0) return "ERR:no-monitor";

        StringBuilder builder = new StringBuilder(64);
        builder.Append("M|").Append(info.rcMonitor.Left.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Top.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Right.ToString(CultureInfo.InvariantCulture));
        builder.Append('|').Append(info.rcMonitor.Bottom.ToString(CultureInfo.InvariantCulture));
        return builder.ToString();
    }

    private static MONITORINFO ReadMonitor(IntPtr hWnd)
    {
        MONITORINFO info = new MONITORINFO();
        info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        IntPtr monitor = MonitorFromWindow(hWnd, MONITOR_DEFAULTTONEAREST);
        if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info))
        {
            return new MONITORINFO();
        }
        return info;
    }

    /// <summary>
    /// material|hwnd|state|a|r|g|b —— 开 Windows 10 的亚克力 / 模糊。
    /// state 3 = ACCENT_ENABLE_BLURBEHIND（老式高斯模糊，透明度更听话），
    /// state 4 = ACCENT_ENABLE_ACRYLICBLURBEHIND（亚克力，带噪点与着色）。
    /// GradientColor 是 0xAABBGGRR（注意是 BGGR，不是 RGB）。
    /// </summary>
    private static string Material(string[] parts)
    {
        if (parts.Length < 7) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        IntPtr hWnd = new IntPtr(rawHandle);
        if (hWnd == IntPtr.Zero) return "ERR:no-hwnd";

        int state;
        if (!int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out state)) state = ACCENT_ENABLE_ACRYLICBLURBEHIND;
        if (state != ACCENT_ENABLE_BLURBEHIND && state != ACCENT_ENABLE_ACRYLICBLURBEHIND) state = ACCENT_ENABLE_ACRYLICBLURBEHIND;

        int alpha = ParseByte(parts[3]);
        int red = ParseByte(parts[4]);
        int green = ParseByte(parts[5]);
        int blue = ParseByte(parts[6]);
        // 0xAABBGGRR
        int gradient = ((alpha & 0xFF) << 24) | ((blue & 0xFF) << 16) | ((green & 0xFF) << 8) | (red & 0xFF);

        return ApplyAccent(hWnd, state, gradient);
    }

    private static string Clear(string[] parts)
    {
        if (parts.Length < 2) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        return ApplyAccent(new IntPtr(rawHandle), ACCENT_DISABLED, 0);
    }

    /// <summary>
    /// region|hwnd|w|h|radius —— 给窗口设圆角形状。
    /// 亚克力着色铺满整个矩形窗口，不设 region 的话圆角面板外面会露出
    /// 四个方角；radius<=0 表示撤销 region 恢复矩形。
    /// 区域对象交给系统管理，设置成功后不要 DeleteObject。
    /// </summary>
    private static string Region(string[] parts)
    {
        if (parts.Length < 5) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        IntPtr hWnd = new IntPtr(rawHandle);
        if (hWnd == IntPtr.Zero) return "ERR:no-hwnd";

        int width = ParseInt(parts[2], 0);
        int height = ParseInt(parts[3], 0);
        int radius = ParseInt(parts[4], 0);

        if (radius <= 0 || width <= 0 || height <= 0)
        {
            // 传 NULL 撤销窗口区域，恢复默认矩形（系统会释放原区域）。
            SetWindowRgn(hWnd, IntPtr.Zero, true);
            return "OK";
        }

        // CreateRoundRectRgn 的椭圆参数是「宽高」，圆角半径 r 对应 r*2。
        int diameter = Math.Max(1, radius * 2);
        IntPtr region = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
        if (region == IntPtr.Zero) return "ERR:region-failed";
        int ok = SetWindowRgn(hWnd, region, true);
        if (ok == 0) return "ERR:set-region-failed";
        return "OK";
    }

    /// <summary>
    /// popup|hwnd —— 给窗口补上 WS_POPUP。
    ///
    /// 桌面歌词窗是 Electron 的无边框透明窗，实测样式位只有
    /// 0x14000000（WS_VISIBLE|WS_CLIPSIBLINGS），**没有 WS_POPUP**。
    /// 缺了它，Windows 会把这个顶层窗当「overlapped」对待，在客户区
    /// 上方画一条约 25px 的非客户区标题条（浅灰、带窗口标题文字），
    /// 把歌词顶下去一截，而且怎么改 title/thickFrame 都去不掉。
    /// 补上 WS_POPUP 再 SetWindowPos(SWP_FRAMECHANGED) 让系统重算
    /// 非客户区，那条就消失了。
    ///
    /// 只加位、不清位：WS_CAPTION / WS_THICKFRAME 本来就没有，动了反而
    /// 可能影响 Electron 自己的命中测试与缩放。
    /// </summary>
    private static string Popup(string[] parts)
    {
        if (parts.Length < 2) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        IntPtr hWnd = new IntPtr(rawHandle);
        if (hWnd == IntPtr.Zero) return "ERR:no-hwnd";

        const int GWL_STYLE = -16;
        const long WS_POPUP = 0x80000000L;

        long style = GetWindowLongPtr(hWnd, GWL_STYLE).ToInt64();
        if ((style & WS_POPUP) != 0) return "OK";

        long next = style | WS_POPUP;
        SetWindowLongPtr(hWnd, GWL_STYLE, new IntPtr(next));

        // SWP_NOSIZE|SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED
        const uint flags = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;
        if (!SetWindowPos(hWnd, IntPtr.Zero, 0, 0, 0, 0, flags)) return "ERR:setpos-failed";
        return "OK";
    }

    private static string ApplyAccent(IntPtr hWnd, int state, int gradient)
    {
        AccentPolicy policy = new AccentPolicy();
        policy.AccentState = state;
        policy.AccentFlags = ACCENT_FLAG_DRAW_ALL_BORDERS;
        policy.GradientColor = gradient;
        policy.AnimationId = 0;

        int size = Marshal.SizeOf(typeof(AccentPolicy));
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(policy, buffer, false);
            WindowCompositionAttributeData data = new WindowCompositionAttributeData();
            data.Attribute = WCA_ACCENT_POLICY;
            data.SizeOfData = size;
            data.Data = buffer;
            int ok = SetWindowCompositionAttribute(hWnd, ref data);
            return ok != 0 ? "OK" : "ERR:set-failed";
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static int ParseInt(string text, int fallback)
    {
        int value;
        if (!int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value)) return fallback;
        return value;
    }

    private static int ParseByte(string text)
    {
        int value;
        if (!int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value)) return 0;
        if (value < 0) return 0;
        if (value > 255) return 255;
        return value;
    }
}
