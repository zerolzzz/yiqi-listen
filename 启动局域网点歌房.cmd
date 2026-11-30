@echo off
chcp 65001 >nul
title 一起听 - 局域网点歌房
cd /d "%~dp0"

set "YIQI_NODE=%~dp0runtime\node.exe"
if not exist "%YIQI_NODE%" (
  set "YIQI_NODE=node"
  where node >nul 2>nul
  if errorlevel 1 (
    set "YIQI_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
  )
)

if not exist "%YIQI_NODE%" (
  where "%YIQI_NODE%" >nul 2>nul
  if errorlevel 1 (
    echo.
    echo 没有找到 Node.js，暂时无法启动。
    echo 请安装 Node.js 22 或更高版本后重新双击本文件。
    echo https://nodejs.org/
    echo.
    pause
    exit /b 1
  )
)

echo.
echo 正在启动“一起听”局域网点歌房……
echo 如果 Windows 弹出网络访问提示，请选择“允许访问”。
echo.
"%YIQI_NODE%" "%~dp0lan\server.mjs"

echo.
echo 点歌房已停止。
pause
