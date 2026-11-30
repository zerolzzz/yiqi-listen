# 一起听 · 局域网启动器（界面 v2：工作室控制台）
# 由 launcher.legacy.ps1 重做：同样的功能，改成「状态优先」的卡片式布局，并加了访客二维码。
# 用法：powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File launcher.ps1
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

[System.Windows.Forms.Application]::EnableVisualStyles()

$projectRoot = Split-Path -Parent $PSScriptRoot
$serverPath = Join-Path $PSScriptRoot "server.mjs"
$dataPath = Join-Path $PSScriptRoot "data"
$settingsPath = Join-Path $dataPath "launcher-settings.json"
$qrModulePath = Join-Path $PSScriptRoot "qr-code.mjs"
$iconPath = Join-Path $PSScriptRoot "public\yiqi-icon.png"
$script:serverProcess = $null
$script:hostUrl = ""
$script:visitorUrl = ""
$script:hostToken = ""
$script:attachedExisting = $false
$script:uiState = "stopped"
$script:qrUrl = ""
$script:qrImage = $null
$script:nodePath = $null
$startupRunPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$startupValueName = "YiqiListenRoom"
$backgroundStartPath = Join-Path $PSScriptRoot "background-start.ps1"

# ---------------------------------------------------------------- 自绘控件
if (-not ("YiqiUi.Mat" -as [type])) {
  $uiSource = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace YiqiUi
{
    public static class Mat
    {
        public static GraphicsPath Round(RectangleF r, float radius)
        {
            GraphicsPath p = new GraphicsPath();
            float d = Math.Min(radius * 2f, Math.Min(r.Width, r.Height));
            if (d <= 1f) { p.AddRectangle(r); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        public static Color Mix(Color a, Color b, float t)
        {
            if (t < 0f) t = 0f; if (t > 1f) t = 1f;
            return Color.FromArgb(
                (int)(a.A + (b.A - a.A) * t),
                (int)(a.R + (b.R - a.R) * t),
                (int)(a.G + (b.G - a.G) * t),
                (int)(a.B + (b.B - a.B) * t));
        }

        public static void SoftShadow(Graphics g, RectangleF r, float radius, int spread, Color c)
        {
            for (int i = spread; i >= 1; i--)
            {
                RectangleF rr = RectangleF.Inflate(r, i, i);
                rr.Offset(0, i * 0.5f);
                int a = (int)(c.A * (1f - (float)i / (spread + 1f)) * 0.42f);
                if (a <= 0) continue;
                using (GraphicsPath path = Round(rr, radius + i))
                using (SolidBrush b = new SolidBrush(Color.FromArgb(a, c)))
                    g.FillPath(b, path);
            }
        }

        public static void Glow(Graphics g, RectangleF area, Color color)
        {
            using (GraphicsPath path = new GraphicsPath())
            {
                path.AddEllipse(area);
                using (PathGradientBrush b = new PathGradientBrush(path))
                {
                    b.CenterColor = color;
                    b.SurroundColors = new Color[] { Color.FromArgb(0, color.R, color.G, color.B) };
                    g.FillPath(b, path);
                }
            }
        }
    }

    // 背景：渐变 + 两团柔光
    public class UiBackdrop : Panel
    {
        public Color SkyTop = Color.FromArgb(247, 246, 253);
        public Color SkyBottom = Color.FromArgb(243, 242, 250);
        public UiBackdrop()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (LinearGradientBrush b = new LinearGradientBrush(new Rectangle(0, 0, Math.Max(1, Width), Math.Max(1, Height)), SkyTop, SkyBottom, 90f))
                g.FillRectangle(b, ClientRectangle);
            Mat.Glow(g, new RectangleF(Width - 300f, -170f, 430f, 320f), Color.FromArgb(52, 130, 112, 246));
            Mat.Glow(g, new RectangleF(-190f, Height - 250f, 380f, 300f), Color.FromArgb(34, 86, 180, 232));
        }
    }

    // 卡片
    public class UiCard : Panel
    {
        public float Radius = 16f;
        public Color Fill = Color.White;
        public Color Fill2 = Color.Empty;
        public Color BorderColor = Color.FromArgb(235, 232, 246);
        public bool Shadow = true;
        public Color Accent = Color.Empty;
        public Color Accent2 = Color.Empty;
        public UiCard()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            BackColor = Color.Transparent;
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            if (Shadow) Mat.SoftShadow(g, r, Radius, 4, Color.FromArgb(58, 66, 54, 140));
            using (GraphicsPath path = Mat.Round(r, Radius))
            {
                if (Fill2.IsEmpty)
                {
                    using (SolidBrush b = new SolidBrush(Fill)) g.FillPath(b, path);
                }
                else
                {
                    using (LinearGradientBrush b = new LinearGradientBrush(r, Fill, Fill2, 135f)) g.FillPath(b, path);
                }
                if (!Accent.IsEmpty)
                {
                    GraphicsState st = g.Save();
                    g.SetClip(path, CombineMode.Intersect);
                    Color second = Accent2.IsEmpty ? Accent : Accent2;
                    using (LinearGradientBrush b = new LinearGradientBrush(new RectangleF(0, 0, 7, Height), Accent, second, 90f))
                        g.FillRectangle(b, 0, 0, 4, Height);
                    g.Restore(st);
                }
                if (BorderColor.A > 0)
                {
                    using (Pen pen = new Pen(BorderColor, 1f)) g.DrawPath(pen, path);
                }
            }
        }
    }

    // 按钮 / 瓦片
    public class UiButton : Control
    {
        public float Radius = 12f;
        public Color C1 = Color.White;
        public Color C2 = Color.Empty;
        public Color TextColor = Color.FromArgb(75, 68, 112);
        public Color BorderColor = Color.Empty;
        public string Glyph = "";
        public float GlyphSize = 10f;
        public Font TextFont;
        public bool Glow = false;
        private bool hover;
        private bool pressed;

        public UiButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            SetStyle(ControlStyles.Selectable, false);
            BackColor = Color.Transparent;
            Cursor = Cursors.Hand;
        }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { pressed = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }
        protected override void OnTextChanged(EventArgs e) { Invalidate(); base.OnTextChanged(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            if (pressed && Enabled) r.Offset(0, 1f);
            Color c1 = C1, c2 = C2;
            if (hover && Enabled)
            {
                c1 = Mat.Mix(c1, Color.White, 0.08f);
                if (!c2.IsEmpty) c2 = Mat.Mix(c2, Color.White, 0.08f);
            }
            using (GraphicsPath path = Mat.Round(r, Radius))
            {
                if (c2.IsEmpty)
                {
                    using (SolidBrush b = new SolidBrush(c1)) g.FillPath(b, path);
                }
                else
                {
                    using (LinearGradientBrush b = new LinearGradientBrush(r, c1, c2, 135f)) g.FillPath(b, path);
                }
                if (BorderColor.A > 0)
                {
                    using (Pen pen = new Pen(BorderColor, 1f)) g.DrawPath(pen, path);
                }
            }

            Font f = TextFont == null ? Font : TextFont;
            Color tc = Enabled ? TextColor : Color.FromArgb(196, 191, 210);
            TextFormatFlags flags = TextFormatFlags.NoPadding | TextFormatFlags.SingleLine |
                                    TextFormatFlags.VerticalCenter | TextFormatFlags.HorizontalCenter;

            if (string.IsNullOrEmpty(Glyph))
            {
                TextRenderer.DrawText(g, Text, f, new Rectangle(0, 0, Width, Height), tc, flags);
                return;
            }

            Size ts = TextRenderer.MeasureText(g, Text, f, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
            int gap = Text.Length > 0 ? 7 : 0;
            using (Font gf = new Font("Segoe MDL2 Assets", GlyphSize, FontStyle.Regular, GraphicsUnit.Point))
            {
                Size gs = TextRenderer.MeasureText(g, Glyph, gf, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
                int total = gs.Width + gap + ts.Width;
                int x = (Width - total) / 2;
                int y = (Height - gs.Height) / 2;
                TextRenderer.DrawText(g, Glyph, gf, new Point(x, y), tc, TextFormatFlags.NoPadding);
                int ty = (Height - ts.Height) / 2;
                TextRenderer.DrawText(g, Text, f, new Point(x + gs.Width + gap, ty), tc, TextFormatFlags.NoPadding);
            }
        }
    }

    // 状态胶囊
    public class UiPill : Control
    {
        public Color Bg = Color.FromArgb(238, 235, 251);
        public Color Fg = Color.FromArgb(122, 107, 232);
        public bool Dot = true;
        public Font TextFont;
        public UiPill()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            SetStyle(ControlStyles.Selectable, false);
            BackColor = Color.Transparent;
        }
        public void SetVisual(Color bg, Color fg)
        {
            Bg = bg; Fg = fg; Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            using (GraphicsPath path = Mat.Round(r, Height / 2f))
            using (SolidBrush b = new SolidBrush(Bg)) g.FillPath(b, path);
            Font f = TextFont == null ? Font : TextFont;
            Size ts = TextRenderer.MeasureText(g, Text, f, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
            int dotW = Dot ? 12 : 0;
            int total = ts.Width + dotW;
            int x = (Width - total) / 2;
            if (Dot)
            {
                using (SolidBrush b = new SolidBrush(Fg)) g.FillEllipse(b, x, (Height - 6) / 2f, 6f, 6f);
            }
            int ty = (Height - ts.Height) / 2;
            TextRenderer.DrawText(g, Text, f, new Point(x + dotW, ty), Fg, TextFormatFlags.NoPadding);
        }
    }

    // 开关
    public class UiSwitch : Control
    {
        private bool isOn;
        public Color OffColor = Color.FromArgb(221, 217, 236);
        public Color On1 = Color.FromArgb(110, 92, 240);
        public Color On2 = Color.FromArgb(156, 140, 247);
        public event EventHandler Toggled;
        public UiSwitch()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            SetStyle(ControlStyles.Selectable, false);
            BackColor = Color.Transparent;
            Cursor = Cursors.Hand;
        }
        public bool On
        {
            get { return isOn; }
            set
            {
                if (isOn == value) return;
                isOn = value;
                Invalidate();
                if (Toggled != null) Toggled(this, EventArgs.Empty);
            }
        }
        protected override void OnClick(EventArgs e) { On = !On; base.OnClick(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF r = new RectangleF(0f, 0f, Width - 1f, Height - 1f);
            using (GraphicsPath path = Mat.Round(r, Height / 2f))
            {
                if (isOn)
                {
                    using (LinearGradientBrush b = new LinearGradientBrush(r, On1, On2, 0f)) g.FillPath(b, path);
                }
                else
                {
                    using (SolidBrush b = new SolidBrush(OffColor)) g.FillPath(b, path);
                }
            }
            float d = Height - 4f;
            float kx = isOn ? Width - d - 2f : 2f;
            using (SolidBrush b = new SolidBrush(Color.White))
            using (Pen pen = new Pen(Color.FromArgb(24, 0, 0, 0), 1f))
            {
                g.FillEllipse(b, kx, 2f, d, d);
                g.DrawEllipse(pen, kx, 2f, d, d);
            }
        }
    }

    // 输入框外壳
    public class UiField : Panel
    {
        public float Radius = 12f;
        public Color BorderColor = Color.FromArgb(228, 224, 241);
        public bool Chevron = false;
        public UiField()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            BackColor = Color.Transparent;
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            using (GraphicsPath path = Mat.Round(r, Radius))
            {
                using (SolidBrush b = new SolidBrush(Color.White)) g.FillPath(b, path);
                using (Pen pen = new Pen(BorderColor, 1f)) g.DrawPath(pen, path);
            }
            if (Chevron)
            {
                float cx = Width - 18f;
                float cy = Height / 2f - 1f;
                PointF[] pts = new PointF[]
                {
                    new PointF(cx - 4.5f, cy - 2f),
                    new PointF(cx + 4.5f, cy - 2f),
                    new PointF(cx, cy + 3.5f)
                };
                using (SolidBrush b = new SolidBrush(Color.FromArgb(169, 163, 190))) g.FillPolygon(b, pts);
            }
        }
    }

    // 提示条（复制成功之类）
    public class UiToast : Control
    {
        public Font TextFont;
        public UiToast()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw |
                     ControlStyles.SupportsTransparentBackColor, true);
            SetStyle(ControlStyles.Selectable, false);
            BackColor = Color.Transparent;
            Visible = false;
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF r = new RectangleF(0f, 0f, Width - 1f, Height - 1f);
            using (GraphicsPath path = Mat.Round(r, 10f))
            using (SolidBrush b = new SolidBrush(Color.FromArgb(42, 37, 71))) g.FillPath(b, path);
            Font f = TextFont == null ? Font : TextFont;
            TextRenderer.DrawText(g, Text, f, new Rectangle(0, 0, Width, Height), Color.White,
                TextFormatFlags.NoPadding | TextFormatFlags.SingleLine | TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }
    }
}
'@
  Add-Type -TypeDefinition $uiSource -Language CSharp -ErrorAction Stop `
    -ReferencedAssemblies @([System.Windows.Forms.Form].Assembly.Location, [System.Drawing.Bitmap].Assembly.Location)
}

# ---------------------------------------------------------------- 基础功能（与原版一致）
function Get-StartupCommand {
  return "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$backgroundStartPath`""
}

function Test-StartupEnabled {
  try {
    $value = (Get-ItemProperty -Path $startupRunPath -Name $startupValueName -ErrorAction Stop).$startupValueName
    return [string]$value -eq (Get-StartupCommand)
  } catch { return $false }
}

function Find-NodeRuntime {
  $candidates = @()
  $candidates += Join-Path $projectRoot "runtime\node.exe"
  $command = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($command) { $candidates += $command.Source }
  $candidates += Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $candidate)) { continue }
    try {
      $major = [int](& $candidate -p "Number(process.versions.node.split('.')[0])" 2>$null)
      if ($major -ge 22) { return $candidate }
    } catch {}
  }
  return $null
}

function Get-LanAddresses {
  try {
    return [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
      Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and -not $_.IsIPv6LinkLocal -and -not $_.ToString().StartsWith("169.254.") } |
      ForEach-Object { $_.ToString() } |
      Select-Object -Unique
  } catch { return @() }
}

function Open-AppWindow([string]$url) {
  $programFilesX86 = [System.Environment]::GetEnvironmentVariable("ProgramFiles(x86)")
  $edgePaths = @()
  if ($programFilesX86) { $edgePaths += Join-Path $programFilesX86 "Microsoft\Edge\Application\msedge.exe" }
  if ($env:ProgramFiles) { $edgePaths += Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe" }
  if ($env:LOCALAPPDATA) { $edgePaths += Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe" }
  if ($env:ProgramFiles) { $edgePaths += Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe" }
  if ($programFilesX86) { $edgePaths += Join-Path $programFilesX86 "Google\Chrome\Application\chrome.exe" }
  $browserExe = $edgePaths | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
  if ($browserExe) {
    Start-Process -FilePath $browserExe -ArgumentList "--app=$url" | Out-Null
  } else {
    Start-Process $url | Out-Null
  }
}

# ---------------------------------------------------------------- 二维码
function Get-QrMatrixText([string]$url) {
  if (-not $script:nodePath) { $script:nodePath = Find-NodeRuntime }
  if (-not $script:nodePath) { return $null }
  try {
    $moduleUri = ([System.Uri]$qrModulePath).AbsoluteUri
    $js = "const u=process.argv[1];import(u).then(m=>{const mx=m.qrMatrix(process.argv[2]);process.stdout.write(mx.length+'|'+mx.map(r=>r.map(c=>c?1:0).join('')).join(''))}).catch(()=>process.exit(1))"
    $raw = & $script:nodePath -e $js $moduleUri $url 2>$null
    if (-not $raw) { return $null }
    return ([string]::Join("", $raw)).Trim()
  } catch { return $null }
}

function New-QrBitmap([string]$packed, [int]$pixels = 132) {
  $parts = $packed.Split("|")
  if ($parts.Count -lt 2) { return $null }
  $n = [int]$parts[0]
  $rows = $parts[1]
  if ($n -le 0 -or $rows.Length -lt ($n * $n)) { return $null }
  $quiet = 2
  $scale = [int][Math]::Max(2, [Math]::Floor($pixels / ($n + $quiet * 2)))
  $side = ($n + $quiet * 2) * $scale
  $bmp = New-Object System.Drawing.Bitmap($side, $side)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(43, 37, 90))
  for ($y = 0; $y -lt $n; $y++) {
    for ($x = 0; $x -lt $n; $x++) {
      if ($rows[$y * $n + $x] -eq "1") {
        $g.FillRectangle($brush, ($x + $quiet) * $scale, ($y + $quiet) * $scale, $scale, $scale)
      }
    }
  }
  $brush.Dispose()
  $g.Dispose()
  return $bmp
}

# ---------------------------------------------------------------- 界面
$form = New-Object System.Windows.Forms.Form
$form.Text = "一起听 · 局域网启动器"
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedSingle"
$form.MaximizeBox = $false
$form.MinimizeBox = $true
$form.ShowInTaskbar = $true
$form.ClientSize = New-Object System.Drawing.Size(604, 521)
$form.BackColor = [System.Drawing.Color]::FromArgb(245, 244, 251)
$form.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None

$appImage = $null
if (Test-Path -LiteralPath $iconPath) {
  try {
    $appImage = [System.Drawing.Image]::FromFile($iconPath)
    $hicon = ([System.Drawing.Bitmap]$appImage).GetHicon()
    $form.Icon = [System.Drawing.Icon]::FromHandle($hicon)
  } catch { $appImage = $null }
}

$backdrop = New-Object YiqiUi.UiBackdrop
$backdrop.Dock = "Fill"
$form.Controls.Add($backdrop)

$W = $form.ClientSize.Width
$contentW = $W - 40

function New-Text([string]$text, [int]$x, [int]$y, $font, $color, [int]$maxWidth = 0) {
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $text
  $label.Location = New-Object System.Drawing.Point($x, $y)
  $label.ForeColor = $color
  $label.Font = $font
  $label.BackColor = [System.Drawing.Color]::Transparent
  if ($maxWidth -gt 0) {
    $label.AutoSize = $false
    $label.Size = New-Object System.Drawing.Size($maxWidth, 20)
    $label.AutoEllipsis = $false
  } else {
    $label.AutoSize = $true
  }
  return $label
}

$fontTitle = New-Object System.Drawing.Font("Microsoft YaHei UI", 13.5, [System.Drawing.FontStyle]::Bold)
$fontSub = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$fontHero = New-Object System.Drawing.Font("Microsoft YaHei UI", 11.5, [System.Drawing.FontStyle]::Bold)
$fontHeroSub = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$fontSmall = New-Object System.Drawing.Font("Microsoft YaHei UI", 8.5)
$fontTiny = New-Object System.Drawing.Font("Microsoft YaHei UI", 7.5)
$fontUrl = New-Object System.Drawing.Font("Consolas", 11, [System.Drawing.FontStyle]::Bold)
$fontMono = New-Object System.Drawing.Font("Consolas", 8)
$fontTile = New-Object System.Drawing.Font("Microsoft YaHei UI", 8.5)
$fontBtn = New-Object System.Drawing.Font("Microsoft YaHei UI", 9, [System.Drawing.FontStyle]::Bold)
$fontGlyph = New-Object System.Drawing.Font("Segoe MDL2 Assets", 10)

$ink = [System.Drawing.Color]::FromArgb(42, 37, 71)
$dim = [System.Drawing.Color]::FromArgb(139, 134, 163)
$faint = [System.Drawing.Color]::FromArgb(156, 150, 177)
$brand = [System.Drawing.Color]::FromArgb(108, 95, 224)

# 顶部：图标 + 标题 + 状态
$logoPlate = New-Object YiqiUi.UiCard
$logoPlate.Radius = 13
$logoPlate.Location = New-Object System.Drawing.Point(20, 12)
$logoPlate.Size = New-Object System.Drawing.Size(46, 46)
$backdrop.Controls.Add($logoPlate)

if ($appImage) {
  $logoPic = New-Object System.Windows.Forms.PictureBox
  $logoPic.Image = $appImage
  $logoPic.SizeMode = "Zoom"
  $logoPic.BackColor = [System.Drawing.Color]::Transparent
  $logoPic.Location = New-Object System.Drawing.Point(3, 3)
  $logoPic.Size = New-Object System.Drawing.Size(40, 40)
  $logoPlate.Controls.Add($logoPic)
}

$titleLabel = New-Text "局域网点歌房" 76 12 $fontTitle $ink
$backdrop.Controls.Add($titleLabel)
$subLabel = New-Text "同一 WiFi 下的手机、电脑、电视，扫码即点" 78 40 $fontSub $dim
$backdrop.Controls.Add($subLabel)

$pill = New-Object YiqiUi.UiPill
$pill.TextFont = New-Object System.Drawing.Font("Microsoft YaHei UI", 8, [System.Drawing.FontStyle]::Bold)
$pill.Text = "未启动"
$pill.Location = New-Object System.Drawing.Point(($W - 20 - 104), 20)
$pill.Size = New-Object System.Drawing.Size(104, 26)
$backdrop.Controls.Add($pill)

# 状态卡
$hero = New-Object YiqiUi.UiCard
$hero.Radius = 16
$hero.Location = New-Object System.Drawing.Point(20, 66)
$hero.Size = New-Object System.Drawing.Size($contentW, 104)
$backdrop.Controls.Add($hero)

$ledPlate = New-Object YiqiUi.UiCard
$ledPlate.Radius = 13
$ledPlate.Shadow = $false
$ledPlate.Location = New-Object System.Drawing.Point(16, 31)
$ledPlate.Size = New-Object System.Drawing.Size(42, 42)
$hero.Controls.Add($ledPlate)

$ledLabel = New-Object System.Windows.Forms.Label
$ledLabel.Text = "○"
$ledLabel.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 16)
$ledLabel.AutoSize = $false
$ledLabel.TextAlign = "MiddleCenter"
$ledLabel.BackColor = [System.Drawing.Color]::Transparent
$ledLabel.Location = New-Object System.Drawing.Point(0, 0)
$ledLabel.Size = New-Object System.Drawing.Size(42, 42)
$ledPlate.Controls.Add($ledLabel)

$heroTitle = New-Text "点歌房未启动" 72 26 $fontHero $ink
$hero.Controls.Add($heroTitle)
$heroSub = New-Text "本机将作为主机，其他人用「访客地址」进入" 72 52 $fontHeroSub $dim
$hero.Controls.Add($heroSub)

$mainButton = New-Object YiqiUi.UiButton
$mainButton.TextFont = New-Object System.Drawing.Font("Microsoft YaHei UI", 9.5, [System.Drawing.FontStyle]::Bold)
$mainButton.Radius = 13
$mainButton.Location = New-Object System.Drawing.Point(($contentW - 16 - 136), 30)
$mainButton.Size = New-Object System.Drawing.Size(136, 44)
$mainButton.Text = "启动服务"
$hero.Controls.Add($mainButton)

# 参数行
$ipLabel = New-Text "绑定 IP 地址" 21 182 $fontSmall $dim
$backdrop.Controls.Add($ipLabel)
$portLabel = New-Text "端口" 377 182 $fontSmall $dim
$backdrop.Controls.Add($portLabel)

$ipField = New-Object YiqiUi.UiField
$ipField.Radius = 12
$ipField.Chevron = $true
$ipField.Location = New-Object System.Drawing.Point(20, 200)
$ipField.Size = New-Object System.Drawing.Size(($contentW - 84 - 124 - 20), 40)
$ipField.Cursor = [System.Windows.Forms.Cursors]::Hand
$backdrop.Controls.Add($ipField)

$ipBox = New-Object System.Windows.Forms.TextBox
$ipBox.Text = "0.0.0.0"
$ipBox.BorderStyle = "None"
$ipBox.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$ipBox.ForeColor = [System.Drawing.Color]::FromArgb(59, 53, 96)
$ipBox.BackColor = [System.Drawing.Color]::White
$ipBox.TabStop = $false
$ipBox.Location = New-Object System.Drawing.Point(12, 11)
$ipBox.Size = New-Object System.Drawing.Size(310, 22)
$ipField.Controls.Add($ipBox)

$portField = New-Object YiqiUi.UiField
$portField.Radius = 12
$portField.Location = New-Object System.Drawing.Point(($contentW - 198), 200)
$portField.Size = New-Object System.Drawing.Size(84, 40)
$backdrop.Controls.Add($portField)

$portBox = New-Object System.Windows.Forms.NumericUpDown
$portBox.Minimum = 1024
$portBox.Maximum = 65535
$portBox.Value = 3000
$portBox.BorderStyle = "None"
$portBox.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9.5, [System.Drawing.FontStyle]::Bold)
$portBox.ForeColor = [System.Drawing.Color]::FromArgb(59, 53, 96)
$portBox.BackColor = [System.Drawing.Color]::White
$portBox.TextAlign = "Center"
$portBox.TabStop = $false
$portBox.Location = New-Object System.Drawing.Point(8, 9)
$portBox.Size = New-Object System.Drawing.Size(68, 22)
$portField.Controls.Add($portBox)

$firewallButton = New-Object YiqiUi.UiButton
$firewallButton.TextFont = $fontSmall
$firewallButton.Radius = 12
$firewallButton.Location = New-Object System.Drawing.Point(($contentW - 104), 200)
$firewallButton.Size = New-Object System.Drawing.Size(124, 40)
$firewallButton.Text = "允许局域网访问"
$firewallButton.Glyph = [char]0xE72E
$firewallButton.GlyphSize = 8.5
$firewallButton.C1 = [System.Drawing.Color]::FromArgb(239, 236, 252)
$firewallButton.TextColor = $brand
$firewallButton.BorderColor = [System.Drawing.Color]::FromArgb(227, 221, 249)
$backdrop.Controls.Add($firewallButton)

# 地址卡
$addrCard = New-Object YiqiUi.UiCard
$addrCard.Radius = 16
$addrCard.Location = New-Object System.Drawing.Point(20, 250)
$addrCard.Size = New-Object System.Drawing.Size($contentW, 124)
$backdrop.Controls.Add($addrCard)

$addrLabel = New-Text "访客地址 · 其他人用这个" 17 17 $fontTiny $faint
$addrCard.Controls.Add($addrLabel)
$visitorLabel = New-Text "服务尚未启动" 16 35 $fontUrl $ink
$addrCard.Controls.Add($visitorLabel)
$hostLabel = New-Text "主机地址 —" 17 72 $fontMono $dim
$addrCard.Controls.Add($hostLabel)

$qrPlate = New-Object YiqiUi.UiCard
$qrPlate.Radius = 12
$qrPlate.Shadow = $false
$qrPlate.BorderColor = [System.Drawing.Color]::FromArgb(233, 230, 244)
$qrPlate.Location = New-Object System.Drawing.Point(($contentW - 14 - 92), 16)
$qrPlate.Size = New-Object System.Drawing.Size(92, 92)
$addrCard.Controls.Add($qrPlate)

$qrPicture = New-Object System.Windows.Forms.PictureBox
$qrPicture.SizeMode = "Zoom"
$qrPicture.BackColor = [System.Drawing.Color]::Transparent
$qrPicture.Location = New-Object System.Drawing.Point(6, 6)
$qrPicture.Size = New-Object System.Drawing.Size(80, 80)
$qrPlate.Controls.Add($qrPicture)

$qrPlaceholder = New-Object System.Windows.Forms.Label
$qrPlaceholder.Text = "二维码"
$qrPlaceholder.ForeColor = [System.Drawing.Color]::FromArgb(200, 195, 220)
$qrPlaceholder.Font = $fontTiny
$qrPlaceholder.AutoSize = $false
$qrPlaceholder.TextAlign = "MiddleCenter"
$qrPlaceholder.BackColor = [System.Drawing.Color]::Transparent
$qrPlaceholder.Location = New-Object System.Drawing.Point(6, 6)
$qrPlaceholder.Size = New-Object System.Drawing.Size(80, 80)
$qrPlate.Controls.Add($qrPlaceholder)

$copyButton = New-Object YiqiUi.UiButton
$copyButton.Radius = 11
$copyButton.Location = New-Object System.Drawing.Point(($contentW - 14 - 92 - 10 - 34), 45)
$copyButton.Size = New-Object System.Drawing.Size(34, 34)
$copyButton.Text = ""
$copyButton.Glyph = [char]0xE8C8
$copyButton.GlyphSize = 10
$copyButton.C1 = [System.Drawing.Color]::FromArgb(243, 241, 252)
$copyButton.TextColor = $brand
$copyButton.BorderColor = [System.Drawing.Color]::FromArgb(233, 228, 249)
$addrCard.Controls.Add($copyButton)

# 打开方式
$tileBrowser = New-Object YiqiUi.UiButton
$tileApp = New-Object YiqiUi.UiButton
$tileTv = New-Object YiqiUi.UiButton
$tileFolder = New-Object YiqiUi.UiButton
$tiles = @(
  @{ c = $tileBrowser; text = "浏览器打开"; glyph = 0xE774 },
  @{ c = $tileApp; text = "应用窗口"; glyph = 0xE737 },
  @{ c = $tileTv; text = "TV 大屏"; glyph = 0xE7F4 },
  @{ c = $tileFolder; text = "程序目录"; glyph = 0xE838 }
)
$tileX = 20
$tileW = [int](($contentW - 30) / 4)
for ($i = 0; $i -lt $tiles.Count; $i++) {
  $tile = $tiles[$i].c
  $tile.TextFont = $fontTile
  $tile.Radius = 13
  $tile.Glyph = [char]$tiles[$i].glyph
  $tile.GlyphSize = 9
  $tile.Text = $tiles[$i].text
  $tile.Location = New-Object System.Drawing.Point($tileX, 384)
  $tile.Size = New-Object System.Drawing.Size($tileW, 58)
  $backdrop.Controls.Add($tile)
  $tileX += $tileW + 10
}

# 页脚
$startupSwitch = New-Object YiqiUi.UiSwitch
$startupSwitch.Location = New-Object System.Drawing.Point(20, 487)
$startupSwitch.Size = New-Object System.Drawing.Size(34, 19)
$backdrop.Controls.Add($startupSwitch)

$startupLabel = New-Text "开机自动启动 · 后台静默" 64 483 $fontSmall ([System.Drawing.Color]::FromArgb(91, 85, 120))
$backdrop.Controls.Add($startupLabel)

$hintLabel = New-Text "改完开关自动保存" 0 483 $fontTiny ([System.Drawing.Color]::FromArgb(168, 163, 185))
$hintLabel.AutoSize = $false
$hintLabel.TextAlign = "MiddleRight"
$hintLabel.Size = New-Object System.Drawing.Size(244, 24)
$hintLabel.Location = New-Object System.Drawing.Point(($W - 20 - 244), 481)
$backdrop.Controls.Add($hintLabel)

# 提示条
$toast = New-Object YiqiUi.UiToast
$toast.TextFont = $fontSmall
$toast.Size = New-Object System.Drawing.Size(200, 32)
$toast.Location = New-Object System.Drawing.Point(207, 448)
$backdrop.Controls.Add($toast)
$backdrop.Controls.SetChildIndex($toast, 0)

$toastTimer = New-Object System.Windows.Forms.Timer
$toastTimer.Interval = 1600
$toastTimer.Add_Tick({ $toast.Visible = $false; $toastTimer.Stop() })

function Show-Toast([string]$text) {
  $toast.Text = $text
  $width = [Math]::Max(120, ($text.Length * 13 + 34))
  $toast.Size = New-Object System.Drawing.Size($width, 32)
  $toast.Location = New-Object System.Drawing.Point([int](($backdrop.Width - $width) / 2), 452)
  $toast.Visible = $true
  $toast.BringToFront()
  $toastTimer.Stop()
  $toastTimer.Start()
}

$ipMenu = New-Object System.Windows.Forms.ContextMenuStrip
$ipMenu.Font = $fontSmall

function Show-IpMenu {
  if ($script:uiState -ne "stopped") { return }
  $ipMenu.Items.Clear()
  $addresses = @("0.0.0.0") + @(Get-LanAddresses)
  foreach ($address in $addresses) {
    $item = New-Object System.Windows.Forms.ToolStripMenuItem
    $item.Text = if ($address -eq "0.0.0.0") { "0.0.0.0  （全部网卡）" } else { $address }
    if ($ipBox.Text.Trim() -eq $address) { $item.Checked = $true }
    $target = $address
    $item.Add_Click({ $ipBox.Text = $target }.GetNewClosure())
    [void]$ipMenu.Items.Add($item)
  }
  [void]$ipMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $manual = New-Object System.Windows.Forms.ToolStripMenuItem
  $manual.Text = "手动输入…"
  $manual.Add_Click({ $ipBox.Focus(); $ipBox.SelectAll() })
  [void]$ipMenu.Items.Add($manual)
  $ipMenu.Show($ipField, (New-Object System.Drawing.Point(0, ($ipField.Height + 2))))
}

$ipField.Add_MouseDown({ Show-IpMenu })
$ipBox.Add_MouseDown({ if ($script:uiState -eq "stopped") { Show-IpMenu } })

function Format-Addresses([string]$hostUrl, [string]$visitorUrl) {
  $visitorLabel.Text = $visitorUrl
  $hostLabel.Text = "主机地址 " + $hostUrl.Split("?")[0]
}

function Set-Qr([string]$url) {
  if (-not $url) {
    $qrPicture.Image = $null
    $qrPicture.Visible = $false
    $qrPlaceholder.Visible = $true
    return
  }
  if ($script:qrUrl -ne $url -or -not $script:qrImage) {
    $matrix = Get-QrMatrixText $url
    if ($matrix) {
      $bmp = New-QrBitmap $matrix 200
      if ($bmp) {
        if ($script:qrImage) { $script:qrImage.Dispose() }
        $script:qrImage = $bmp
        $script:qrUrl = $url
      }
    }
  }
  if ($script:qrImage) {
    $qrPicture.Image = $script:qrImage
    $qrPicture.Visible = $true
    $qrPlaceholder.Visible = $false
  } else {
    $qrPicture.Visible = $false
    $qrPlaceholder.Visible = $true
    $qrPlaceholder.Text = "二维码生成失败"
  }
}

# ---------------------------------------------------------------- 状态切换
function Set-UiState([string]$state) {
  $script:uiState = $state
  $running = ($state -eq "running" -or $state -eq "attached")
  $starting = ($state -eq "starting")
  $busy = ($running -or $starting)

  if ($state -eq "stopped") {
    $pill.Text = "未启动"
    $pill.SetVisual([System.Drawing.Color]::FromArgb(238, 235, 251), [System.Drawing.Color]::FromArgb(122, 107, 232))
    $heroTitle.Text = "点歌房未启动"
    $heroSub.Text = "本机将作为主机，其他人用「访客地址」进入"
    $ledPlate.Fill = [System.Drawing.Color]::FromArgb(239, 237, 251)
    $ledPlate.BorderColor = [System.Drawing.Color]::Empty
    $ledLabel.Text = "○"
    $ledLabel.ForeColor = [System.Drawing.Color]::FromArgb(154, 144, 232)
    $mainButton.Text = "启动服务"
    $mainButton.C1 = [System.Drawing.Color]::FromArgb(110, 92, 240)
    $mainButton.C2 = [System.Drawing.Color]::FromArgb(156, 123, 242)
    $mainButton.TextColor = [System.Drawing.Color]::White
    $mainButton.BorderColor = [System.Drawing.Color]::Empty
    $mainButton.Enabled = $true
    $hero.Accent = [System.Drawing.Color]::FromArgb(167, 154, 248)
    $hero.Accent2 = [System.Drawing.Color]::FromArgb(217, 211, 251)
    $addrLabel.Text = "访客地址 · 其他人用这个"
    $visitorLabel.Text = "服务尚未启动"
    $visitorLabel.ForeColor = $ink
    $hostLabel.Text = "主机地址 —"
    Set-Qr ""
  }
  elseif ($starting) {
    $pill.Text = "正在启动"
    $pill.SetVisual([System.Drawing.Color]::FromArgb(252, 242, 226), [System.Drawing.Color]::FromArgb(180, 118, 42))
    $heroTitle.Text = "正在启动点歌服务…"
    $heroSub.Text = ("正在等待端口 " + $portBox.Value + " 就绪")
    $ledPlate.Fill = [System.Drawing.Color]::FromArgb(252, 242, 226)
    $ledLabel.Text = "◔"
    $ledLabel.ForeColor = [System.Drawing.Color]::FromArgb(180, 118, 42)
    $mainButton.Text = "停止服务"
    $mainButton.C1 = [System.Drawing.Color]::FromArgb(243, 241, 252)
    $mainButton.C2 = [System.Drawing.Color]::White
    $mainButton.TextColor = $brand
    $mainButton.BorderColor = [System.Drawing.Color]::FromArgb(221, 215, 245)
    $hero.Accent = [System.Drawing.Color]::FromArgb(240, 192, 121)
    $hero.Accent2 = [System.Drawing.Color]::FromArgb(246, 223, 192)
  }
  else {
    if ($state -eq "attached") {
      $pill.Text = "已连接现有服务"
      $pill.SetVisual([System.Drawing.Color]::FromArgb(227, 246, 238), [System.Drawing.Color]::FromArgb(30, 156, 120))
    } else {
      $pill.Text = "运行中"
      $pill.SetVisual([System.Drawing.Color]::FromArgb(227, 246, 238), [System.Drawing.Color]::FromArgb(30, 156, 120))
    }
    $heroTitle.Text = "点歌房已开启"
    $heroSub.Text = "局域网内的设备现在可以进来点歌了"
    $ledPlate.Fill = [System.Drawing.Color]::FromArgb(228, 247, 239)
    $ledLabel.Text = "♪"
    $ledLabel.ForeColor = [System.Drawing.Color]::FromArgb(30, 156, 120)
    $mainButton.Text = "停止服务"
    $mainButton.C1 = [System.Drawing.Color]::FromArgb(243, 241, 252)
    $mainButton.C2 = [System.Drawing.Color]::White
    $mainButton.TextColor = $brand
    $mainButton.BorderColor = [System.Drawing.Color]::FromArgb(221, 215, 245)
    $mainButton.Enabled = ($state -eq "running" -or [bool]$script:hostToken)
    $hero.Accent = [System.Drawing.Color]::FromArgb(73, 213, 168)
    $hero.Accent2 = [System.Drawing.Color]::FromArgb(180, 238, 216)
    if ($script:visitorUrl) { $visitorLabel.Text = $script:visitorUrl }
    if ($script:hostUrl) { $hostLabel.Text = "主机地址 " + $script:hostUrl.Split("?")[0] }
    Set-Qr $script:visitorUrl
  }

  $pill.Invalidate()
  $ledPlate.Invalidate()
  $hero.Invalidate()
  $mainButton.Invalidate()

  foreach ($tile in @($tileBrowser, $tileApp, $tileTv, $tileFolder)) {
    $tile.Enabled = $running
    if ($running) {
      $tile.C1 = [System.Drawing.Color]::White
      $tile.C2 = [System.Drawing.Color]::Empty
      $tile.TextColor = [System.Drawing.Color]::FromArgb(75, 68, 112)
      $tile.BorderColor = [System.Drawing.Color]::FromArgb(235, 232, 246)
    } else {
      $tile.C1 = [System.Drawing.Color]::FromArgb(251, 251, 254)
      $tile.C2 = [System.Drawing.Color]::Empty
      $tile.TextColor = [System.Drawing.Color]::FromArgb(190, 185, 206)
      $tile.BorderColor = [System.Drawing.Color]::FromArgb(239, 237, 246)
    }
    $tile.Invalidate()
  }

  $copyButton.Enabled = $running
  $tileFolder.Enabled = $running -or ($state -eq "stopped")
  if ($state -eq "stopped") {
    $tileFolder.C1 = [System.Drawing.Color]::White
    $tileFolder.TextColor = [System.Drawing.Color]::FromArgb(75, 68, 112)
    $tileFolder.BorderColor = [System.Drawing.Color]::FromArgb(235, 232, 246)
  }
  $copyButton.C1 = if ($running) { [System.Drawing.Color]::FromArgb(243, 241, 252) } else { [System.Drawing.Color]::FromArgb(250, 250, 253) }
  $copyButton.Invalidate()

  $ipBox.ReadOnly = $busy
  $ipBox.Enabled = $true
  $ipField.Chevron = -not $busy
  $portBox.Enabled = -not $busy
  $ipField.Invalidate()
}

# ---------------------------------------------------------------- 服务控制（沿用原逻辑）
function Stop-RoomServer {
  if ($script:hostUrl -and $script:hostToken) {
    try {
      $shutdownUrl = $script:hostUrl.Split("?")[0] + "api/host/shutdown"
      Invoke-RestMethod -Uri $shutdownUrl -Method Post -Headers @{ "x-host-token" = $script:hostToken } -TimeoutSec 2 | Out-Null
    } catch {}
  }
  if ($script:serverProcess -and -not $script:serverProcess.HasExited) {
    try { $script:serverProcess.WaitForExit(2500) | Out-Null } catch {}
    if (-not $script:serverProcess.HasExited) {
      try { $script:serverProcess.Kill($true) } catch { try { $script:serverProcess.Kill() } catch {} }
      try { $script:serverProcess.WaitForExit(1500) | Out-Null } catch {}
    }
  }
  $script:serverProcess = $null
  $script:hostUrl = ""
  $script:visitorUrl = ""
  $script:hostToken = ""
  $script:attachedExisting = $false
  Set-UiState "stopped"
}

function Use-RunningRoom([string]$bindIp, [int]$port) {
  $hostAddress = if ($bindIp -eq "0.0.0.0") { "127.0.0.1" } else { $bindIp }
  try {
    $state = Invoke-RestMethod -Uri ("http://{0}:{1}/api/state" -f $hostAddress, $port) -TimeoutSec 1
    if (-not $state.roomName -or $null -eq $state.lanUrls) { return $false }
  } catch { return $false }

  $tokenFile = Join-Path $dataPath "host-token.txt"
  $token = if (Test-Path -LiteralPath $tokenFile) { (Get-Content -Raw -LiteralPath $tokenFile).Trim() } else { "" }
  $visitorAddress = if ($bindIp -eq "0.0.0.0") {
    $existingUrl = $state.lanUrls | Select-Object -First 1
    if ($existingUrl) { ([uri]$existingUrl).Host } else { Get-LanAddresses | Select-Object -First 1 }
  } else { $bindIp }
  if (-not $visitorAddress) { $visitorAddress = $hostAddress }
  $script:hostToken = $token
  $script:hostUrl = "http://{0}:{1}/" -f $hostAddress, $port
  if ($token) { $script:hostUrl += "?host=$([uri]::EscapeDataString($token))" }
  $script:visitorUrl = "http://{0}:{1}/" -f $visitorAddress, $port
  $script:attachedExisting = $true
  $ipBox.Text = $bindIp
  Set-UiState "attached"
  return $true
}

function Start-Server {
  $nodeRuntime = Find-NodeRuntime
  if (-not $nodeRuntime) {
    [System.Windows.Forms.MessageBox]::Show("没有找到 Node.js 运行环境。请先安装 Node.js 22 或更高版本。", "无法启动", "OK", "Error") | Out-Null
    return
  }
  $script:nodePath = $nodeRuntime
  $bindIp = $ipBox.Text.Trim()
  $parsedIp = $null
  if (-not [System.Net.IPAddress]::TryParse($bindIp, [ref]$parsedIp) -or $parsedIp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    [System.Windows.Forms.MessageBox]::Show("请输入本机有效的 IPv4 地址，例如 192.168.1.20；自动模式请输入 0.0.0.0。", "IP 地址无效", "OK", "Warning") | Out-Null
    return
  }
  $port = [int]$portBox.Value
  if (Use-RunningRoom $bindIp $port) { return }
  New-Item -ItemType Directory -Path $dataPath -Force | Out-Null
  @{ ip = $bindIp; port = $port } | ConvertTo-Json | Set-Content -LiteralPath $settingsPath -Encoding UTF8
  Set-UiState "starting"
  [System.Windows.Forms.Application]::DoEvents()
  try {
    $processInfo = New-Object System.Diagnostics.ProcessStartInfo
    $processInfo.FileName = $nodeRuntime
    $processInfo.Arguments = "`"$serverPath`" --no-open"
    $processInfo.WorkingDirectory = $projectRoot
    $processInfo.UseShellExecute = $false
    $processInfo.CreateNoWindow = $true
    $processInfo.EnvironmentVariables["YIQI_LAN_PORT"] = [string]$port
    $processInfo.EnvironmentVariables["YIQI_LAN_BIND"] = $bindIp
    $script:serverProcess = New-Object System.Diagnostics.Process
    $script:serverProcess.StartInfo = $processInfo
    if (-not $script:serverProcess.Start()) { throw "启动进程失败" }
    $hostAddress = if ($bindIp -eq "0.0.0.0") { "127.0.0.1" } else { $bindIp }
    $visitorAddress = if ($bindIp -eq "0.0.0.0") { (Get-LanAddresses | Select-Object -First 1) } else { $bindIp }
    if (-not $visitorAddress) { $visitorAddress = $hostAddress }
    $healthUrl = "http://${hostAddress}:${port}/api/state"
    $ready = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
      Start-Sleep -Milliseconds 250
      [System.Windows.Forms.Application]::DoEvents()
      if ($script:serverProcess.HasExited) { break }
      try { Invoke-RestMethod -Uri $healthUrl -TimeoutSec 1 | Out-Null; $ready = $true; break } catch {}
    }
    if (-not $ready) { throw "服务没有成功监听该 IP 和端口，请检查地址是否属于本机、端口是否被占用。" }
    $tokenFile = Join-Path $dataPath "host-token.txt"
    $token = if (Test-Path -LiteralPath $tokenFile) { (Get-Content -Raw -LiteralPath $tokenFile).Trim() } else { "" }
    $script:hostToken = $token
    $script:attachedExisting = $false
    $script:hostUrl = "http://${hostAddress}:${port}/"
    if ($token) { $script:hostUrl += "?host=$([uri]::EscapeDataString($token))" }
    $script:visitorUrl = "http://${visitorAddress}:${port}/"
    Set-UiState "running"
  } catch {
    Stop-RoomServer
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "启动失败", "OK", "Error") | Out-Null
  }
}

# ---------------------------------------------------------------- 事件
$mainButton.Add_Click({
  if ($script:uiState -eq "stopped") { Start-Server }
  else { Stop-RoomServer }
})

$tileBrowser.Add_Click({ if ($script:hostUrl) { Start-Process $script:hostUrl | Out-Null } })
$tileApp.Add_Click({ if ($script:hostUrl) { Open-AppWindow $script:hostUrl } })
$tileTv.Add_Click({ if ($script:visitorUrl) { Open-AppWindow ($script:visitorUrl.TrimEnd('/') + '/tv') } })
$tileFolder.Add_Click({ Start-Process explorer.exe $projectRoot | Out-Null })

$copyButton.Add_Click({
  if (-not $script:visitorUrl) { return }
  try {
    [System.Windows.Forms.Clipboard]::SetText($script:visitorUrl)
    Show-Toast "已复制访客地址"
  } catch { Show-Toast "复制失败" }
})

$firewallButton.Add_Click({
  $port = [int]$portBox.Value
  $ruleName = "一起听局域网点歌-$port"
  $command = "netsh advfirewall firewall delete rule name=`"$ruleName`" >nul 2>nul & netsh advfirewall firewall add rule name=`"$ruleName`" dir=in action=allow protocol=TCP localport=$port remoteip=localsubnet profile=private,domain"
  try {
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c $command" -Verb RunAs -Wait | Out-Null
    Show-Toast ("已放行 TCP " + $port)
  } catch { Show-Toast "已取消防火墙设置" }
})

$startupSwitch.Add_Toggled({
  $enabled = $startupSwitch.On
  try {
    if ($enabled) {
      if (-not (Test-Path -LiteralPath $backgroundStartPath)) { throw "后台启动组件缺失，请重新安装最新版。" }
      New-Item -Path $startupRunPath -Force | Out-Null
      New-ItemProperty -Path $startupRunPath -Name $startupValueName -Value (Get-StartupCommand) -PropertyType String -Force | Out-Null
      Show-Toast "已开启开机自动启动"
    } else {
      Remove-ItemProperty -Path $startupRunPath -Name $startupValueName -ErrorAction SilentlyContinue
      Show-Toast "已关闭开机自动启动"
    }
  } catch {
    $startupSwitch.On = -not $enabled
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "开机启动设置失败", "OK", "Error") | Out-Null
  }
})

$form.Add_FormClosing({
  if (($script:serverProcess -and -not $script:serverProcess.HasExited) -or $script:attachedExisting) {
    $choice = [System.Windows.Forms.MessageBox]::Show("关闭启动器时是否同时停止点歌服务？`r`n选择[否]可让服务继续在后台运行。", "关闭启动器", "YesNoCancel", "Question")
    if ($choice -eq "Cancel") { $_.Cancel = $true; return }
    if ($choice -eq "Yes") { Stop-RoomServer }
  }
})

$form.Add_Shown({
  if (Test-Path -LiteralPath $settingsPath) {
    try {
      $saved = Get-Content -Raw -LiteralPath $settingsPath | ConvertFrom-Json
      if ($saved.ip) { $ipBox.Text = [string]$saved.ip }
      if ($saved.port -ge 1024 -and $saved.port -le 65535) { $portBox.Value = [decimal]$saved.port }
    } catch {}
  }
  $startupSwitch.On = Test-StartupEnabled
  Set-UiState "stopped"
  $form.ActiveControl = $null
  [void](Use-RunningRoom $ipBox.Text.Trim() ([int]$portBox.Value))
})

[void]$form.ShowDialog()
