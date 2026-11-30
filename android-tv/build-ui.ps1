param()
$ErrorActionPreference = "Stop"

$project = $PSScriptRoot
$workspace = Split-Path -Parent $project
$public = Join-Path $project "node-project\public"

# esbuild 的 CLI shim（node_modules\.bin\esbuild.cmd）在本机会报
# "You installed esbuild for another platform than the one you're currently using"，
# 那是它内部 generateBinPath 的平台自检误判。这里优先直接找 pnpm store 里的原生 exe，
# 找不到再退回 shim。
$esbuild = $null
$storeRoot = Join-Path $workspace "node_modules\.pnpm"
if (Test-Path -LiteralPath $storeRoot) {
    $candidates = @(Get-ChildItem -Path $storeRoot -Filter "@esbuild+win32-x64*" -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName "node_modules\@esbuild\win32-x64\esbuild.exe" } |
        Where-Object { Test-Path -LiteralPath $_ })
    if ($candidates.Count -gt 0) { $esbuild = $candidates[-1].Replace("\", "\") }
}
if (-not $esbuild) {
    $shim = Join-Path $workspace "node_modules\.bin\esbuild.cmd"
    if (Test-Path -LiteralPath $shim) { $esbuild = $shim }
}
if (-not $esbuild) {
    throw "esbuild not found (run npm install in workspace root first)"
}
Write-Host "esbuild: $esbuild"

Write-Host "==> build tv-host.js"
$outHost = "--outfile=" + (Join-Path $public "tv-host.js")
& $esbuild (Join-Path $public "tv-host.src.js") --target=es2015 --format=iife --minify=false $outHost
if ($LASTEXITCODE -ne 0) { throw "tv-host.js build failed" }

Write-Host "==> build lx-worker.js"
$outWorker = "--outfile=" + (Join-Path $public "lx-worker.js")
& $esbuild (Join-Path $public "lx-worker.src.js") --target=es2015 --format=iife --minify=false $outWorker
if ($LASTEXITCODE -ne 0) { throw "lx-worker.js build failed" }

Write-Host "UI build done: tv-host.js / lx-worker.js"
