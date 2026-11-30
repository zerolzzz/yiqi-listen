# 一起听 · 原生探针编译脚本
# ------------------------------------------------------------
# 把 native/window-probe.cs 编成 build/yiqi-window-probe.exe。
# 用系统自带的 .NET Framework 4.x csc.exe（Windows 10/11 一定有），
# 不引入 dotnet SDK、不产 NuGet 依赖，用户机不需要装任何运行时。
#
# 用法：pwsh ./scripts/make-probe.ps1

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$source = Join-Path $root "native\window-probe.cs"
$output = Join-Path $root "build\yiqi-window-probe.exe"

if (-not (Test-Path -LiteralPath $source)) {
  throw "找不到源文件：$source"
}

$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) {
  $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if (-not (Test-Path -LiteralPath $csc)) {
  throw "找不到 csc.exe（需要 .NET Framework 4.x）"
}

$buildDir = Split-Path -Parent $output
if (-not (Test-Path -LiteralPath $buildDir)) {
  New-Item -ItemType Directory -Path $buildDir -Force | Out-Null
}

& $csc /nologo /target:exe /platform:anycpu /optimize+ "/out:$output" $source
if ($LASTEXITCODE -ne 0) {
  throw "csc 编译失败，退出码 $LASTEXITCODE"
}

$info = Get-Item -LiteralPath $output
Write-Host ("built {0} ({1} bytes)" -f $info.FullName, $info.Length)

# 冒烟：跑一条 ping + 一条 probe，确认 exe 能起来、协议能通。
$probe = "ping`nprobe`nquit`n" | & $output
Write-Host "smoke:"
$probe | ForEach-Object { Write-Host "  $_" }
