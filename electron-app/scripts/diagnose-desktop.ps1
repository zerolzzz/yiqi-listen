# ============================================================
# 一起听 · 桌面版「打不开」自查脚本（UTF-8 无 BOM）
#
# 用途：双击「排障-一起听打不开.cmd」时执行，或者手动：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\electron-app\scripts\diagnose-desktop.ps1
#
# 它会做四件事：
#   1. 列出残留的 一起听.exe / electron.exe 进程（双开会被单实例锁挡住，表现就是「双击没反应」）
#   2. 打印上一次启动日志 %APPDATA%\一起听\startup.log
#   3. 问你要不要结束残留进程
#   4. 清理后重新拉起桌面版，并盯 10 秒看它是否真的活着
# ============================================================

$ErrorActionPreference = 'SilentlyContinue'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)   # D:\一起听-源码20261028
$exe = Join-Path $root 'electron-app\dist\win-unpacked\一起听.exe'
$userData = Join-Path $env:APPDATA '一起听'
$startupLog = Join-Path $userData 'startup.log'

function Say($text, $color = 'Gray') { Write-Host $text -ForegroundColor $color }
function Rule($text) { Say ''; Say ("=== " + $text + " " + ('=' * [Math]::Max(0, 58 - $text.Length))) 'DarkCyan' }

Rule '1. 可执行文件'
if (Test-Path $exe) {
    $f = Get-Item $exe
    Say ("  存在  {0}" -f $exe) 'Green'
    Say ("  {0:N1} MB   修改时间 {1}" -f ($f.Length / 1MB), $f.LastWriteTime)
} else {
    Say ("  找不到 {0}" -f $exe) 'Red'
    Say '  说明安装包还没构建：cd electron-app && npx electron-builder --win --x64 --dir' 'Yellow'
}

Rule '2. 残留进程'
$stale = @(Get-Process -Name '一起听', 'electron' -ErrorAction SilentlyContinue)
if ($stale.Count -eq 0) {
    Say '  没有残留进程' 'Green'
} else {
    $stale | Select-Object Id, ProcessName, StartTime, MainWindowTitle | Format-Table -AutoSize | Out-String | Write-Host
    Say '  这些进程会占住单实例锁：新双击的图标会立刻退出，看起来就是「打不开」。' 'Yellow'
}

Rule '3. 上次启动日志'
if (Test-Path $startupLog) {
    Say ("  {0}" -f $startupLog) 'DarkGray'
    Get-Content $startupLog -Encoding UTF8 | ForEach-Object { Say ("  " + $_) }
} else {
    Say '  没有 startup.log —— 说明进程连 Electron 初始化都没走到，或者这是第一次运行。' 'Yellow'
}

Rule '4. 清理并重启'
if ($stale.Count -gt 0) {
    $answer = Read-Host '  结束上面这些进程再重开吗？(y/N)'
    if ($answer -match '^(y|Y)') {
        $stale | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 800
        Say '  已结束' 'Green'
    }
}

if (-not (Test-Path $exe)) { Say ''; Say '没有可执行文件，先构建再运行本脚本。' 'Red'; exit 1 }

Say ''
Say '  正在启动…' 'Cyan'
$proc = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 10
$proc.Refresh()
if ($proc.HasExited) {
    Say ("  启动后 10 秒内退出了，退出码 {0}" -f $proc.ExitCode) 'Red'
    if (Test-Path $startupLog) { Say '  startup.log 最新内容：' 'Yellow'; Get-Content $startupLog -Encoding UTF8 | ForEach-Object { Say ("  " + $_) } }
    Say ''
    Say '  把上面的输出截图发给开发者即可定位。' 'Yellow'
} else {
    Say ("  进程还活着（PID {0}），窗口标题：{1}" -f $proc.Id, $proc.MainWindowTitle) 'Green'
    Say '  如果屏幕上仍然看不到窗口，检查任务栏和托盘区。' 'Gray'
}
