@echo off
chcp 65001 >nul
title TGÜ Niksar MYO - Optik Sınav Okuma Sistemi v2.0 (%100)
echo ====================================================================
echo   TGU NIKSAR MYO - OPTIK SINAV OKUMA VE DEGERLENDIRME SISTEMI v2.0
echo ====================================================================
echo.
curl.exe -s -m 3 -o nul http://127.0.0.1:8080/api/v1/health
if not errorlevel 1 goto ac
echo Sunucu baslatiliyor, 1-2 dakika surebilir, lutfen bekleyin...
rem Sunucu penceresiz calisir; bu pencerenin kapanmasi onu durdurmaz
pushd "%~dp0backend-python"
start "" pythonw server.py
popd
for /l %%i in (1,1,60) do (
  curl.exe -s -m 1 -o nul http://127.0.0.1:8080/api/v1/health && goto ac
  ping -n 2 127.0.0.1 >nul
)
echo Sunucu acilamadi. Hata asagida gorunur:
python "%~dp0backend-python\server.py"
pause
exit /b 1
:ac
echo Site aciliyor: http://localhost:8080
start "" http://localhost:8080
exit /b 0
