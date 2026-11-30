@echo off
rem ============================================================
rem  Yiqi Listen - Electron desktop launcher (deploy + run)
rem  Do NOT double-click dist\win-unpacked\yiqi.exe from the source
rem  tree on this machine: it dies in ~200ms with 0x80000003
rem  (EXCEPTION_BREAKPOINT), no window, no log. The same 117 files
rem  copied anywhere else (C:\yiqi-test, D:\yiqi-test ...) run fine,
rem  so it is this working-directory tree being blocked at startup,
rem  not the code or the build output. Deploy first, then run.
rem  This file is GBK-encoded on purpose (cmd.exe default codepage).
rem ============================================================
setlocal
set "SRC=%~dp0dist\win-unpacked"
set "DST=%LOCALAPPDATA%\Programs\一起听"

if not exist "%SRC%\一起听.exe" (
  echo [X] missing: "%SRC%\一起听.exe"
  echo     build first:  npm run dist
  pause
  exit /b 1
)

if exist "%DST%\一起听.exe" (
  taskkill /IM "一起听.exe" /F >nul 2>&1
  timeout /t 1 /nobreak >nul
)

echo [1/2] deploy to "%DST%" ...
robocopy "%SRC%" "%DST%" /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 >nul
if errorlevel 8 (
  echo [X] copy failed, robocopy=%errorlevel%
  pause
  exit /b 1
)

echo [2/2] start ...
start "" "%DST%\一起听.exe"
exit /b 0
