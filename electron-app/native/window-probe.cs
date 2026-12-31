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
//     popup|<hwnd>                            -> OK | FIXED|<oldstyle>|<newstyle> | ERR:<reason>
//     noactivate|<hwnd>|<0|1>                 -> OK | FIXED|<oldex>|<newex> | ERR:<reason>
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
        if (command == "noactivate") return NoActivate(parts);
        if (command == "heal") return Heal(parts);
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
    /// popup|hwnd —— 把歌词窗钉成「纯弹出窗」：WS_POPUP 置位、所有非客户区
    /// 标题条相关的位清掉（r76）。
    ///
    /// 背景：桌面歌词窗是 Electron 的无边框透明窗，实测样式位只有
    /// 0x04000000（WS_CLIPSIBLINGS，连 WS_POPUP 都没有）。r70~r74 只「加」
    /// WS_POPUP、不清别的位；r73 起看门狗每 800ms 幂等调一次，防止 Electron
    /// 的 setResizable / setFocusable 把缓存样式写回时把位刷掉（r77 起宿主不再调
    /// setFocusable，见 NoActivate）。
    /// r75 曾额外设置「DWM 非客户区渲染策略 = 禁用」（DWM 的 NCRENDERING_POLICY
    /// 属性）想压住用户机上的 520×23 浅色横条，结果把逐像素透明弄坏了（整个窗口
    /// 变成不透明深灰 #2B2B2B 或纯黑），r76 撤掉，回到只清样式位的做法。
    ///   1) 清掉 WS_CAPTION（含 WS_BORDER|WS_DLGFRAME）、WS_THICKFRAME、
    ///      WS_SYSMENU、WS_MINIMIZEBOX、WS_MAXIMIZEBOX（0x00CF0000）；
    ///   2) 置 WS_POPUP；
    ///   3) 样式有变化才 SetWindowPos(SWP_FRAMECHANGED) 让系统重算非客户区。
    /// 返回：已经是干净状态 → "OK"；这次做了修复 → "FIXED|<旧style>|<新style>"
    /// （宿主据此写启动日志，方便下次从 startup.log 看出是谁把样式刷脏的）。
    /// 样式位本来就是干净的窗口（Electron 无边框窗）不受影响，命中测试不依赖这些位。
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
        // WS_CAPTION(0x00C00000 = WS_BORDER|WS_DLGFRAME) | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
        const long FRAME_BITS = 0x00CF0000L;

        long style = GetWindowLongPtr(hWnd, GWL_STYLE).ToInt64();
        long next = (style & ~FRAME_BITS) | WS_POPUP;
        if (next == style) return "OK";

        SetWindowLongPtr(hWnd, GWL_STYLE, new IntPtr(next));
        // SWP_NOSIZE|SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED
        const uint flags = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;
        if (!SetWindowPos(hWnd, IntPtr.Zero, 0, 0, 0, 0, flags)) return "ERR:setpos-failed";
        return "FIXED|" + style.ToString("X8", CultureInfo.InvariantCulture) + "|" +
               next.ToString("X8", CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// noactivate|hwnd|1|0 —— r77。给歌词窗加 / 去 WS_EX_NOACTIVATE（0x08000000），
    /// 也就是「锁定后不抢焦点」那一位。
    ///
    /// 为什么不让 Electron 自己 setFocusable(false)：那样调过之后 0.1~0.5 秒，
    /// 用户机上歌词窗顶部会多出一条 520×23 的浅色系统标题横条并锁存（解锁也抹不掉）；
    /// 而外部进程用 SetWindowLongPtr 加同一个位（ex 变成一模一样的 08080028）等 8 秒
    /// 都不出横条，再调一次 Electron setFocusable(false) 又立刻出。触发源是 Electron
    /// 那条调用路径，所以改由探针在自己的消息循环里加 / 去这一位。
    /// 返回：已是目标状态 → "OK"；改了 → "FIXED|<旧ex>|<新ex>"；失败 → "ERR:..."。
    /// 不加 SetWindowPos：只改扩展样式，不触发 WM_NCCALCSIZE / 重画非客户区。
    /// </summary>
    private static string NoActivate(string[] parts)
    {
        if (parts.Length < 3) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        IntPtr hWnd = new IntPtr(rawHandle);
        if (hWnd == IntPtr.Zero) return "ERR:no-hwnd";
        int on = ParseInt(parts[2], 1) != 0 ? 1 : 0;

        const int GWL_EXSTYLE = -20;
        const long WS_EX_NOACTIVATE = 0x08000000L;

        long ex = GetWindowLongPtr(hWnd, GWL_EXSTYLE).ToInt64();
        long next = on == 1 ? (ex | WS_EX_NOACTIVATE) : (ex & ~WS_EX_NOACTIVATE);
        if (next == ex) return "OK";
        SetWindowLongPtr(hWnd, GWL_EXSTYLE, new IntPtr(next));
        return "FIXED|" + ex.ToString("X8", CultureInfo.InvariantCulture) + "|" +
               next.ToString("X8", CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// heal|hwnd —— r79。让窗口重算一次非客户区，抹掉系统画回来的 520×23 标题横条。
    ///
    /// 背景：歌词窗可见时点一下桌面 / 别的窗口（前台窗口一变），0.4 秒内窗口顶部
    /// 就会被系统画上一条经典「非活动标题栏」渐变条（InactiveTitle → GradientInactiveTitle，
    /// 高 22 + 边框 1 = 23px，与窗口同宽）并锁存 —— 样式位、扩展样式、DWM 属性全程不变，
    /// 所以 popup / noactivate 都看不见它。r79 沙盒实测：只调一次
    /// SetWindowPos(SWP_FRAMECHANGED) 横条立刻消失，卡片内容与布局不受影响。
    /// 只动非客户区重算：不移动、不改尺寸、不改 z 序、不激活窗口。
    /// 返回：OK / ERR:setpos-failed。
    /// </summary>
    private static string Heal(string[] parts)
    {
        if (parts.Length < 2) return "ERR:bad-args";
        long rawHandle;
        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawHandle))
        {
            return "ERR:bad-hwnd";
        }
        IntPtr hWnd = new IntPtr(rawHandle);
        if (hWnd == IntPtr.Zero) return "ERR:no-hwnd";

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
