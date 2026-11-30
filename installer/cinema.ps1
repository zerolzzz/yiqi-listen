# Yiqi Listen - Cinema (W2) app-mode launcher.
# Starts the LAN host with the system Node (or bundled runtime/node.exe),
# then opens /cinema.html in a real Edge app window (no browser chrome).
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI.

$ErrorActionPreference = "Stop"

function Get-ContentRoot {
  if ($env:YIQI_CONTENT_ROOT) { return [IO.Path]::GetFullPath($env:YIQI_CONTENT_ROOT) }
  return [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
}

function Resolve-Node([string]$root) {
  $bundled = Join-Path $root "runtime\node.exe"
  if (Test-Path -LiteralPath $bundled) { return $bundled }
  if ($env:YIQI_NODE_PATH -and (Test-Path -LiteralPath $env:YIQI_NODE_PATH)) { return $env:YIQI_NODE_PATH }
  $candidates = @(
    "C:\Program Files\nodejs\node.exe",
    "C:\Program Files (x86)\nodejs\node.exe"
  )
  foreach ($path in $candidates) { if (Test-Path -LiteralPath $path) { return $path } }
  $fromPath = Get-Command node -ErrorAction SilentlyContinue
  if ($fromPath) { return $fromPath.Source }
  return $null
}

function Resolve-Edge {
  $candidates = @(
    "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe")
  )
  foreach ($path in $candidates) { if ($path -and (Test-Path -LiteralPath $path)) { return $path } }
  $fromPath = Get-Command msedge -ErrorAction SilentlyContinue
  if ($fromPath) { return $fromPath.Source }
  return $null
}

function Get-RoomSettings([string]$dataDir) {
  $ip = "0.0.0.0"
  $port = 3000
  $settingsPath = Join-Path $dataDir "launcher-settings.json"
  if (Test-Path -LiteralPath $settingsPath) {
    try {
      $settings = Get-Content -Raw -LiteralPath $settingsPath | ConvertFrom-Json
      if ($settings.port -ge 1024 -and $settings.port -le 65535) { $port = [int]$settings.port }
      if ($settings.ip) { $ip = [string]$settings.ip }
    } catch {}
  }
  return @{ Ip = $ip; Port = $port }
}

function Wait-ForState([string]$base, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-RestMethod -Uri ($base + "api/state") -TimeoutSec 1
      if ($response) { return $true }
    } catch {}
    Start-Sleep -Milliseconds 300
  }
  return $false
}

try {
  $root = Get-ContentRoot
  $serverPath = Join-Path $root "lan\server.mjs"
  if (-not (Test-Path -LiteralPath $serverPath)) { throw "Cannot find lan/server.mjs under $root" }
  $nodePath = Resolve-Node $root
  if (-not $nodePath) { throw "Node.js 22+ not found. Install Node.js or set YIQI_NODE_PATH." }
  $edgePath = Resolve-Edge
  if (-not $edgePath) { throw "Microsoft Edge not found. Edge is required for app mode." }

  $dataDir = Join-Path $root "lan\data"
  New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
  $settings = Get-RoomSettings $dataDir
  $bind = if ($settings.Ip -eq "0.0.0.0") { "0.0.0.0" } else { $settings.Ip }
  $localHost = if ($bind -eq "0.0.0.0") { "127.0.0.1" } else { $bind }

  $serverProcess = $null
  $base = ""
  for ($offset = 0; $offset -lt 10; $offset++) {
    $port = $settings.Port + $offset
    $base = "http://${localHost}:${port}/"
    if (Wait-ForState $base 1) { break }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodePath
    $psi.WorkingDirectory = $root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.Arguments = '"' + $serverPath + '" --no-open'
    $psi.EnvironmentVariables["YIQI_LAN_BIND"] = $bind
    $psi.EnvironmentVariables["YIQI_LAN_PORT"] = [string]$port
    $psi.EnvironmentVariables["YIQI_LAN_DATA_DIR"] = $dataDir
    try { $serverProcess = [System.Diagnostics.Process]::Start($psi) } catch { continue }
    if (Wait-ForState $base 12) { break }
    try { if (-not $serverProcess.HasExited) { $serverProcess.Kill() } } catch {}
    $serverProcess = $null
    $base = ""
  }
  if (-not $base) { throw "Could not start the LAN host on ports $($settings.Port)..$($settings.Port + 9)" }

  $tokenPath = Join-Path $dataDir "host-token.txt"
  $token = ""
  for ($i = 0; $i -lt 20 -and -not $token; $i++) {
    if (Test-Path -LiteralPath $tokenPath) { $token = (Get-Content -Raw -LiteralPath $tokenPath).Trim() }
    if (-not $token) { Start-Sleep -Milliseconds 250 }
  }
  if (-not $token) { throw "Host token was not generated. Check lan/data/host-token.txt" }

  $appUrl = $base + "cinema.html?host=" + [uri]::EscapeDataString($token) + "&desktop=1"
  # NOTE: never name this `$profile` - PowerShell has a read-only automatic $PROFILE variable.
  $profileDir = Join-Path $dataDir "edge-cinema"
  New-Item -ItemType Directory -Path $profileDir -Force | Out-Null

  $edgeArgs = @(
    "--app=" + $appUrl,
    "--user-data-dir=" + $profileDir,
    "--window-size=1440,900",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-session-crashed-bubble",
    "--no-first-run",
    "--no-default-browser-check"
  )
  $edgeProcess = Start-Process -FilePath $edgePath -ArgumentList $edgeArgs -PassThru
  Write-Host "Yiqi Cinema is running: $appUrl"
  Write-Host "Close the app window to stop the room service. Guests can use $($settings.Ip):$($base.Split(':')[2].Trim('/')) while it is open."

  # Wait until every Edge process using our dedicated profile is gone.
  # Chromium forks children, so watching only the launcher PID is unreliable.
  $profileFlag = $profileDir.ToLowerInvariant()
  while ($true) {
    Start-Sleep -Seconds 2
    $alive = Get-CimInstance Win32_Process -Filter "name = 'msedge.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($profileFlag) }
    if (-not $alive) { break }
  }

  try {
    Invoke-RestMethod -Method Post -Uri ($base + "api/host/shutdown") `
      -Headers @{ "x-host-token" = $token } -TimeoutSec 2 | Out-Null
  } catch {}
  Start-Sleep -Milliseconds 400
  if ($serverProcess -and -not $serverProcess.HasExited) {
    try { $serverProcess.Kill() } catch {}
  }
  exit 0
} catch {
  Write-Host ("Cinema launcher failed: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Press any key to close..."
  try { $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown") } catch {}
  exit 1
}
