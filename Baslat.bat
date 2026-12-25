@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules\electron\dist\electron.exe (
  echo Paketler kuruluyor...
  call npm install || goto hata
  node node_modules\electron\install.js || goto hata
)
if not exist out\main\index.js (
  echo Uygulama hazirlaniyor...
  call npm run build || goto hata
)
start "" node_modules\electron\dist\electron.exe .
exit /b 0
:hata
echo.
echo Baslatilamadi. Yukaridaki hataya bak.
pause
exit /b 1
