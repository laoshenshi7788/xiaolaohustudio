@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 小老虎studio 诊断

echo ============================================
echo   小老虎studio 状态诊断
echo ============================================
echo.

echo [1] 检查服务端口 7788：
netstat -ano | findstr ":7788" | findstr "LISTENING"
if errorlevel 1 (
  echo     端口没有监听 —— 服务没在跑，请双击 小老虎studio.exe 启动。
) else (
  echo     服务正在运行。
)

echo.
echo [2] 用浏览器打开界面（带地址栏，能看到错误信息）：
start "" http://127.0.0.1:7788

echo.
echo [3] 最近的运行日志（data\nai-studio.log）：
echo --------------------------------------------
if exist "data\nai-studio.log" (
  powershell -NoProfile -Command "Get-Content 'data\nai-studio.log' -Tail 25"
) else (
  echo     还没有日志文件。
)
echo --------------------------------------------

echo.
echo 如果浏览器里不是本工具页面，而是"无法访问"或空白：
echo   - 确认上面端口在监听；没监听就先双击 小老虎studio.exe
echo   - 端口在监听却打不开，先把代理软件关掉再试
echo.
pause
