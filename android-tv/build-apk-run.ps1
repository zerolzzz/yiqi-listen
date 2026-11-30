param(
    [string[]]$AbiFilter = @(),
    [string]$OutputApk = ""
)

$project = $PSScriptRoot
$workspace = Split-Path -Parent $project
$buildRoot = Join-Path $workspace ".android-build"
$jdk = Join-Path $buildRoot "jdk21\jdk-21.0.2"
$sdk = Join-Path $buildRoot "sdk"
$androidJar = Join-Path $sdk "platforms\android-34\android.jar"
$buildTools = Join-Path $sdk "build-tools\34.0.0"
$finalName = if ([string]::IsNullOrWhiteSpace($OutputApk)) {
    [string][char]0x4E00 + [string][char]0x8D77 + [string][char]0x542C + "TV.apk"
} else {
    $OutputApk
}
$finalApk = Join-Path $workspace $finalName
$ErrorActionPreference = "Stop"

# ---------------------------------------------------------------------------
# ASCII build root
# aapt2 / d8 / jar cannot handle paths containing non-ASCII characters, and
# this project lives under D:\<chinese>\GPT. Map the workspace to an ASCII
# drive with subst so all intermediates use pure-ASCII paths, then clean up.
# ---------------------------------------------------------------------------
$drive = "X:"
$cleanupDrive = $false
$existing = & subst 2>$null
if ($existing -match "(?m)^$([regex]::Escape($drive))\s+=>\s+(.+)$") {
    $mappedPath = $Matches[1].Trim()
    if ($mappedPath -ne $workspace) {
        throw "$drive is already mapped to $mappedPath. Run 'subst $drive /d' and retry."
    }
} else {
    & subst $drive $workspace 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to map $drive to $workspace via subst."
    }
    $cleanupDrive = $true
}

$asciiRoot = "$drive\_yiqi-abuild"
$outDir = "$asciiRoot\build"
$outApk = "$asciiRoot\yiqi-tv.apk"
$asciiAndroidJar = "$asciiRoot\android.jar"
$nodeNativeRoot = "$drive\.tmp-nodejs-mobile\package\android\libnode"
$nodeInclude = "$nodeNativeRoot\include\node"
$assetsRoot = "$asciiRoot\assets"
$libRoot = "$asciiRoot\lib"
$asciiProject = "$drive\android-tv"

$ndk = Join-Path $sdk "ndk\25.2.9519653"
$llvmBin = Join-Path $ndk "toolchains\llvm\prebuilt\windows-x86_64\bin"
$ndkSysroot = Join-Path (Split-Path -Parent $llvmBin) "sysroot"

$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = $sdk
$env:ANDROID_USER_HOME = Join-Path $buildRoot "home"
$env:PATH = "$jdk\bin;" + $env:PATH

# clang / java write temp files: point TMP at the ASCII build root so child
# processes are not blocked from the user temp folder.
New-Item -ItemType Directory -Force -Path "$asciiRoot\tmp" | Out-Null
$env:TMP = "$asciiRoot\tmp"
$env:TEMP = "$asciiRoot\tmp"

$aapt2 = Join-Path $buildTools "aapt2.exe"
$d8 = Join-Path $buildTools "d8.bat"
$zipalign = Join-Path $buildTools "zipalign.exe"
$apksigner = Join-Path $buildTools "apksigner.bat"
$javac = Join-Path $jdk "bin\javac.exe"
$java = Join-Path $jdk "bin\java.exe"
$jar = Join-Path $jdk "bin\jar.exe"
$keytool = Join-Path $jdk "bin\keytool.exe"

# aapt2 / d8 / jar cannot handle non-ASCII paths,
# so all sources and intermediates go through the ASCII drive.
if (Test-Path $asciiRoot) {
    [System.IO.Directory]::Delete($asciiRoot, $true)
}
New-Item -ItemType Directory -Force -Path $asciiRoot | Out-Null
Copy-Item -LiteralPath (Join-Path $project "AndroidManifest.xml") -Destination $asciiRoot
Copy-Item -LiteralPath (Join-Path $project "res") -Destination $asciiRoot -Recurse
Copy-Item -LiteralPath (Join-Path $project "java") -Destination $asciiRoot -Recurse
Copy-Item -LiteralPath $androidJar -Destination $asciiAndroidJar
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# Child processes inherit an ASCII CWD so tools can write output.
Push-Location $drive

Write-Host "==> aapt2 compile"
& $aapt2 compile --dir (Join-Path $asciiRoot "res") -o (Join-Path $outDir "res.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

# 版本号必须从 AndroidManifest.xml 读，不能在下面写死：
# 以前这里硬编码 --version-code 109，会覆盖 manifest，打出来的包永远是 109/2.8，
# 装机后既升级不了也分不清跑的是哪一版。
$manifestXml = [xml](Get-Content -LiteralPath (Join-Path $project "AndroidManifest.xml") -Encoding UTF8)
$verCode = [string]$manifestXml.manifest.versionCode
$verName = [string]$manifestXml.manifest.versionName
if ([string]::IsNullOrWhiteSpace($verCode)) { throw "AndroidManifest.xml 缺少 versionCode" }
if ([string]::IsNullOrWhiteSpace($verName)) { throw "AndroidManifest.xml 缺少 versionName" }
Write-Host "    versionCode=$verCode versionName=$verName"

Write-Host "==> aapt2 link"
& $aapt2 link `
    -o (Join-Path $outDir "base.apk") `
    -I $asciiAndroidJar `
    --manifest (Join-Path $asciiRoot "AndroidManifest.xml") `
    --min-sdk-version 24 `
    --target-sdk-version 34 `
    --version-code $verCode `
    --version-name $verName `
    --auto-add-overlay `
    -R (Join-Path $outDir "res.zip") `
    --java (Join-Path $outDir "gen")
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "==> javac"
$javaSources = @(Get-ChildItem -Path (Join-Path $asciiRoot "java") -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$javaSources += @(Get-ChildItem -Path (Join-Path $outDir "gen") -Recurse -Filter *.java | ForEach-Object { $_.FullName })
New-Item -ItemType Directory -Force -Path (Join-Path $outDir "classes") | Out-Null
$EAP = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& $javac -encoding UTF-8 --release 8 -nowarn -classpath $androidJar -d (Join-Path $outDir "classes") $javaSources 2>&1 | ForEach-Object { Write-Host $_ }
$ErrorActionPreference = $EAP
if ($LASTEXITCODE -ne 0) { throw "javac failed" }
Write-Host "==> d8"
$classFiles = @(Get-ChildItem -Path (Join-Path $outDir "classes") -Recurse -Filter *.class | ForEach-Object { $_.FullName })
New-Item -ItemType Directory -Force -Path (Join-Path $outDir "dex") | Out-Null
& $java -cp (Join-Path $buildTools "lib\d8.jar") com.android.tools.r8.D8 --release --lib $asciiAndroidJar --min-api 24 --output (Join-Path $outDir "dex") $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "==> add classes.dex"
& $jar uf (Join-Path $outDir "base.apk") -C (Join-Path $outDir "dex") classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar update failed" }

Write-Host "==> build tv UI (esbuild)"
$EAP = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $project "build-ui.ps1") 2>&1 | ForEach-Object { Write-Host $_ }
$ErrorActionPreference = $EAP
if ($LASTEXITCODE -ne 0) { throw "UI build failed" }

Write-Host "==> stage node assets"
New-Item -ItemType Directory -Force -Path $assetsRoot | Out-Null
Copy-Item -LiteralPath (Join-Path $project "node-project") -Destination $assetsRoot -Recurse -Force
Get-ChildItem -Path $assetsRoot -Recurse -Filter *.src.js | ForEach-Object { [System.IO.File]::Delete($_.FullName) }
# Exclude local dev data (db/uploads) from the APK.
$stagedNodeProject = Join-Path $assetsRoot "node-project"
$stagedDataDir = Join-Path $stagedNodeProject "data"
if (Test-Path -LiteralPath $stagedDataDir) { [System.IO.Directory]::Delete($stagedDataDir, $true) }

Write-Host "==> build native bridge"
$bridgeSource = Join-Path $project "native\node_bridge.cpp"
$abis = @(
    @{ Abi = "arm64-v8a"; Clang = "aarch64-linux-android24-clang++.cmd"; SysrootAbi = "aarch64-linux-android" },
    @{ Abi = "armeabi-v7a"; Clang = "armv7a-linux-androideabi24-clang++.cmd"; SysrootAbi = "arm-linux-androideabi" },
    @{ Abi = "x86_64"; Clang = "x86_64-linux-android24-clang++.cmd"; SysrootAbi = "x86_64-linux-android" }
)
# Optional ABI subset: -AbiFilter arm64-v8a shrinks the APK and speeds up builds.
if ($AbiFilter -and $AbiFilter.Count -gt 0) {
    $known = $abis | ForEach-Object { $_.Abi }
    foreach ($want in $AbiFilter) {
        if ($known -notcontains $want) {
            throw "Unknown ABI: $want (available: $($known -join ', '))"
        }
    }
    $abis = @($abis | Where-Object { $AbiFilter -contains $_.Abi })
    Write-Host "ABI filter active: $($abis.Abi -join ', ')"
}
foreach ($abi in $abis) {
    $abiLibDir = Join-Path $libRoot $abi.Abi
    New-Item -ItemType Directory -Force -Path $abiLibDir | Out-Null
    $clang = Join-Path $llvmBin $abi.Clang
    $libnodeDir = Join-Path $nodeNativeRoot "bin\$($abi.Abi)"
    $sysrootLib = Join-Path $ndkSysroot "usr\lib\$($abi.SysrootAbi)"
    $sysrootInclude = Join-Path $ndkSysroot "usr\include"
    $bridgeOut = Join-Path $abiLibDir "libyiqi_node_bridge.so"
    Write-Host "  - $($abi.Abi)"
    $EAP = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & $clang -std=c++17 -DANDROID -D__ANDROID_API__=24 -fPIC -shared `
        -I "$nodeInclude" -I "$sysrootInclude" `
        $bridgeSource `
        -L "$libnodeDir" -lnode `
        -L "$sysrootLib\24" -L "$sysrootLib" -lc++_shared -llog `
        -o "$bridgeOut" 2>&1 | ForEach-Object { Write-Host $_ }
    $ErrorActionPreference = $EAP
    if ($LASTEXITCODE -ne 0) { throw "native bridge failed: $($abi.Abi)" }
    Copy-Item -LiteralPath (Join-Path $libnodeDir "libnode.so") -Destination $abiLibDir -Force
    Copy-Item -LiteralPath (Join-Path $sysrootLib "libc++_shared.so") -Destination $abiLibDir -Force
}

Write-Host "==> patch native libs for 16 KB pages"
function Patch-ElfFor16Kb {
    param([string]$Path)
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -lt 64 -or $bytes[0] -ne 0x7F -or $bytes[1] -ne 0x45 -or $bytes[2] -ne 0x4C -or $bytes[3] -ne 0x46) {
        throw "Not an ELF file: $Path"
    }
    $is64 = $bytes[4] -eq 2
    if ($is64) {
        $phoff = [BitConverter]::ToUInt64($bytes, 32)
        $phentsize = [int][BitConverter]::ToUInt16($bytes, 54)
        $phnum = [int][BitConverter]::ToUInt16($bytes, 56)
        $alignOffset = 48
        $alignSize = 8
    } else {
        $phoff = [BitConverter]::ToUInt32($bytes, 28)
        $phentsize = [int][BitConverter]::ToUInt16($bytes, 42)
        $phnum = [int][BitConverter]::ToUInt16($bytes, 44)
        $alignOffset = 28
        $alignSize = 4
    }
    if ($phoff -gt $bytes.Length -or ($phnum * $phentsize + $phoff) -gt $bytes.Length) {
        throw "Invalid ELF program headers: $Path"
    }
    $changed = 0
    for ($i = 0; $i -lt $phnum; $i++) {
        $base = [int]$phoff + $i * $phentsize
        $pType = [BitConverter]::ToUInt32($bytes, $base)
        if ($pType -ne 1) { continue }
        if ($is64) {
            $align = [BitConverter]::ToUInt64($bytes, $base + $alignOffset)
        } else {
            $align = [BitConverter]::ToUInt32($bytes, $base + $alignOffset)
        }
        if ($align -eq 16384) { continue }
        if ($is64) {
            $newAlign = [BitConverter]::GetBytes([uint64]16384)
        } else {
            $newAlign = [BitConverter]::GetBytes([uint32]16384)
        }
        [Array]::Copy($newAlign, 0, $bytes, $base + $alignOffset, $alignSize)
        $changed++
    }
    if ($changed -eq 0) {
        throw "No PT_LOAD p_align found: $Path"
    }
    [System.IO.File]::WriteAllBytes($Path, $bytes)
    Write-Host "  patched $changed LOAD segments: $(Split-Path -Leaf $Path)"
}
if ($AbiFilter -and $AbiFilter.Count -gt 0) {
    Write-Host "==> 16KB page patch (filtered ABI set)"
    foreach ($a in $abis) {
        if ($a.Abi -eq "arm64-v8a" -and (Test-Path (Join-Path $libRoot "arm64-v8a"))) {
            Get-ChildItem -Path (Join-Path $libRoot "arm64-v8a") -Filter *.so | ForEach-Object {
                Patch-ElfFor16Kb $_.FullName
            }
        }
    }
} elseif (Test-Path (Join-Path $libRoot "arm64-v8a")) {
    Get-ChildItem -Path (Join-Path $libRoot "arm64-v8a") -Filter *.so | ForEach-Object {
        Patch-ElfFor16Kb $_.FullName
    }
}
Write-Host "16 KB patch applied to arm64-v8a only"

Write-Host "==> add assets and native libs"
Push-Location $asciiRoot
try {
    & $jar uf (Join-Path $outDir "base.apk") -C $asciiRoot assets
    if ($LASTEXITCODE -ne 0) { throw "jar assets failed" }
    & $jar uf (Join-Path $outDir "base.apk") -C $asciiRoot lib
    if ($LASTEXITCODE -ne 0) { throw "jar lib failed" }
} finally {
    Pop-Location
}

Write-Host "==> zipalign"
& $zipalign -f 4 (Join-Path $outDir "base.apk") (Join-Path $outDir "aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

$keystoreDir = Join-Path $buildRoot "keystore"
New-Item -ItemType Directory -Force -Path $keystoreDir | Out-Null
$keystore = Join-Path $keystoreDir "yiqi-tv-release.jks"
$storePass = "yiqi2026"
if (-not (Test-Path $keystore)) {
    Write-Host "==> keytool"
    & $keytool -genkeypair -v `
        -keystore $keystore `
        -storepass $storePass `
        -keypass $storePass `
        -alias yiqi-tv `
        -keyalg RSA `
        -keysize 2048 `
        -validity 10000 `
        -dname "CN=Yiqi TV, OU=Yiqi, O=Yiqi, L=Local, S=Local, C=CN"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

# Copy the keystore to an ASCII path; reuse the same key so upgrades work.
$asciiKeystore = "$asciiRoot\release.jks"
Copy-Item -LiteralPath $keystore -Destination $asciiKeystore -Force

Write-Host "==> apksigner"
& $java -jar (Join-Path $buildTools "lib\apksigner.jar") sign `
    --ks $asciiKeystore `
    --ks-pass "pass:$storePass" `
    --key-pass "pass:$storePass" `
    --out $outApk `
    (Join-Path $outDir "aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

Write-Host "==> verify"
& $java -jar (Join-Path $buildTools "lib\apksigner.jar") verify --verbose --print-certs $outApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

Pop-Location

Copy-Item -LiteralPath $outApk -Destination $finalApk -Force
Write-Host ""
Write-Host "APK ready: $finalApk"

# Clean up this build's ASCII intermediates and drive mapping.
if (Test-Path $asciiRoot) { if (Test-Path $asciiRoot) { [System.IO.Directory]::Delete($asciiRoot, $true) } }
if ($cleanupDrive) { & subst $drive /d 2>$null | Out-Null }
