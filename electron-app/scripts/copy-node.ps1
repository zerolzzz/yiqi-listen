# ============================================================================
# copy-node.ps1 —— 把本机 Node 运行时复制进 electron-app/runtime/
#
# 目的：安装包自带完整 node.exe，用户机器不预装 Node 也能装上就用。
# 主进程 src/main.js 用 process.resourcesPath/runtime/node.exe 启动
# resources/lan/server.mjs（node:sqlite 要求 Node >= 22.5，本机 v22.23.1）。
#
# 用法（在 electron-app 目录下）：
#   pwsh -NoProfile -File .\scripts\copy-node.ps1
#   或 pwsh ./scripts/copy-node.ps1
#
# 本脚本为纯 ASCII（PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI），
# 从而 Windows PowerShell / PowerShell 7 都能直接跑，不会出现中文乱码。
# 只写 electron-app\runtime\ 内的文件，不改工程外任何东西。
# ============================================================================

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $Root 'runtime'
$Target = Join-Path $RuntimeDir 'node.exe'

New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null

# ---------------------------------------------------------------------------
# 1. 定位 node.exe：显式环境变量优先，其次 Get-Command / where.exe，
#    最后常见安装路径（本机实测为 C:\Program Files\nodejs\node.exe）。
# ---------------------------------------------------------------------------
$Source = $null
if ($env:YIQI_NODE_PATH -and (Test-Path -LiteralPath $env:YIQI_NODE_PATH -PathType Leaf)) {
  $Source = (Resolve-Path -LiteralPath $env:YIQI_NODE_PATH).Path
} else {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
    $Source = $cmd.Source
  } else {
    $where = & where.exe node 2>$null
    if ($LASTEXITCODE -eq 0 -and $where) {
      $Source = @($where)[0]
    }
  }
}
if (-not $Source) {
  foreach ($candidate in @('C:\Program Files\nodejs\node.exe', 'C:\Program Files (x86)\nodejs\node.exe')) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $Source = $candidate; break }
  }
}
if (-not $Source -or -not (Test-Path -LiteralPath $Source -PathType Leaf)) {
  throw "node.exe not found. Install Node.js >= 22.5 or set YIQI_NODE_PATH to the full path of node.exe."
}
$Source = (Resolve-Path -LiteralPath $Source).Path
$NodeDir = Split-Path -Parent $Source

# ---------------------------------------------------------------------------
# 2. 校验版本（node:sqlite 需要 >= 22.5.0）
# ---------------------------------------------------------------------------
$VersionText = (& $Source '-v').Trim()
$Version = [version]($VersionText.TrimStart('v'))
if ($Version.Major -lt 22 -or ($Version.Major -eq 22 -and $Version.Minor -lt 5)) {
  throw "Node $VersionText is too old; node:sqlite requires Node >= 22.5.0. Found: $Source"
}
Write-Host "[copy-node] source : $Source ($VersionText)"

Copy-Item -LiteralPath $Source -Destination $Target -Force
$size = (Get-Item -LiteralPath $Target).Length
Write-Host "[copy-node] copied : $Target ($size bytes)"

# ---------------------------------------------------------------------------
# 3. 顺带复制 Node 的 LICENSE（若存在）。
#    本机 C:\Program Files\nodejs 顶层没有 LICENSE/LICENSE.md；仅
#    node_modules\npm\LICENSE 等嵌套文件存在。此时如实打印提示，
#    并退而复制 npm 的 LICENSE 作为第三方许可存档（不伪造官方 LICENSE）。
# ---------------------------------------------------------------------------
$LicenseNames = @('LICENSE', 'LICENSE.md', 'LICENSE.txt')
$LicenseFound = $false
foreach ($name in $LicenseNames) {
  $candidate = Join-Path $NodeDir $name
  if (Test-Path -LiteralPath $candidate -PathType Leaf) {
    Copy-Item -LiteralPath $candidate -Destination (Join-Path $RuntimeDir $name) -Force
    Write-Host "[copy-node] license: $candidate -> runtime\$name"
    $LicenseFound = $true
    break
  }
}
if (-not $LicenseFound) {
  Write-Host "[copy-node] license: no top-level LICENSE found in $NodeDir (this official Node install has none); skipping."
  $npmLicense = Join-Path $NodeDir 'node_modules\npm\LICENSE'
  if (Test-Path -LiteralPath $npmLicense -PathType Leaf) {
    Copy-Item -LiteralPath $npmLicense -Destination (Join-Path $RuntimeDir 'LICENSE.npm') -Force
    Write-Host "[copy-node] license: bundled npm LICENSE -> runtime\LICENSE.npm"
  }
}

Write-Host '[copy-node] done.'
