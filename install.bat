@echo off
rem ==========================================================================
rem  AutoSync - installer Premiere Pro (Windows)
rem  Klik dua kali file ini. Tidak perlu hak Administrator.
rem ==========================================================================
setlocal EnableExtensions
chcp 65001 >nul
title AutoSync - Install
cd /d "%~dp0"

set "SRC=%~dp0"
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.autosync.panel"
set "KEEP=%TEMP%\autosync-bin-keep"
set "FFZIP_URL=https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"

echo.
echo  ==============================================
echo     AutoSync untuk Premiere Pro  -  Install
echo  ==============================================
echo.

if not exist "%SRC%premiere\CSXS\manifest.xml" goto :missing
if not exist "%SRC%core\index.js" goto :missing

rem --- Premiere harus ditutup supaya panel lama tidak terkunci ------------
:checkpremiere
tasklist /FI "IMAGENAME eq Adobe Premiere Pro.exe" 2>nul | find /I "Adobe Premiere Pro.exe" >nul
if not errorlevel 1 (
  echo  [!] Premiere Pro sedang terbuka.
  echo      Tutup Premiere dulu, lalu tekan tombol apa saja untuk lanjut.
  pause >nul
  goto :checkpremiere
)

rem --- 1. Salin panel -----------------------------------------------------
echo  [1/3] Memasang panel AutoSync...
if exist "%KEEP%" rmdir /s /q "%KEEP%"
rem ffmpeg yang pernah diunduh installer disimpan, supaya update tidak mengunduh ulang.
if exist "%DEST%\bin\ffmpeg.exe" (
  mkdir "%KEEP%" >nul 2>&1
  copy /y "%DEST%\bin\ff*.exe" "%KEEP%\" >nul
)
if exist "%DEST%" rmdir /s /q "%DEST%"
mkdir "%DEST%" >nul 2>&1
xcopy "%SRC%premiere" "%DEST%\" /e /i /q /y >nul
if errorlevel 1 goto :copyfail
xcopy "%SRC%core" "%DEST%\core\" /e /i /q /y >nul
if errorlevel 1 goto :copyfail
if exist "%KEEP%\ffmpeg.exe" (
  mkdir "%DEST%\bin" >nul 2>&1
  copy /y "%KEEP%\ff*.exe" "%DEST%\bin\" >nul
  rmdir /s /q "%KEEP%"
)
echo        OK  -^> %DEST%

rem --- 2. Izinkan panel (extension belum ditandatangani) ---------------------
echo  [2/3] Mengizinkan panel di Premiere...
for %%v in (9 10 11 12 13) do (
  reg add "HKCU\Software\Adobe\CSXS.%%v" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
)
echo        OK

rem --- 3. ffmpeg -------------------------------------------------------------
echo  [3/3] Memeriksa ffmpeg...
set "FFOK="
if exist "%DEST%\bin\ffmpeg.exe" if exist "%DEST%\bin\ffprobe.exe" set "FFOK=1"
if not defined FFOK (
  where ffmpeg >nul 2>&1 && where ffprobe >nul 2>&1 && set "FFOK=1"
)
if not defined FFOK (
  if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links\ffmpeg.exe" set "FFOK=1"
)
if defined FFOK (
  echo        ffmpeg sudah ada.
  goto :done
)

echo        ffmpeg belum ada. Mengunduh ffmpeg (sekitar 120 MB^)...
echo        Sumber: %FFZIP_URL%
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';" ^
  "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;" ^
  "$zip=Join-Path $env:TEMP 'autosync-ffmpeg.zip'; $dir=Join-Path $env:TEMP 'autosync-ffmpeg';" ^
  "Invoke-WebRequest -UseBasicParsing -Uri '%FFZIP_URL%' -OutFile $zip;" ^
  "if (Test-Path $dir) { Remove-Item $dir -Recurse -Force };" ^
  "Expand-Archive -Path $zip -DestinationPath $dir -Force;" ^
  "$exe=Get-ChildItem $dir -Recurse -Filter ffmpeg.exe | Select-Object -First 1;" ^
  "$bin=Join-Path '%DEST%' 'bin'; New-Item -ItemType Directory -Force -Path $bin | Out-Null;" ^
  "Copy-Item $exe.FullName $bin; Copy-Item (Join-Path $exe.DirectoryName 'ffprobe.exe') $bin;" ^
  "Remove-Item $zip -Force; Remove-Item $dir -Recurse -Force"
if errorlevel 1 (
  echo.
  echo  [!] ffmpeg gagal diunduh. Cek koneksi internet lalu jalankan install.bat lagi,
  echo      atau pasang manual lewat CMD:  winget install ffmpeg
  echo      Panel tetap terpasang, tapi sync butuh ffmpeg.
  goto :end
)
echo        OK  -^> %DEST%\bin

:done
echo.
echo  ----------------------------------------------
echo   Selesai! Buka Premiere Pro, lalu pilih
echo   Window ^> Extensions ^> AutoSync
echo  ----------------------------------------------
goto :end

:missing
echo  [X] File installer tidak lengkap.
echo      Pastikan folder "premiere" dan "core" ada di sebelah install.bat
echo      (ekstrak dulu seluruh isi ZIP, jangan dijalankan dari dalam ZIP).
goto :end

:copyfail
echo  [X] Gagal menyalin file ke %DEST%
echo      Pastikan Premiere sudah ditutup, lalu coba lagi.
goto :end

:end
echo.
echo  Tekan tombol apa saja untuk menutup jendela ini.
pause >nul
endlocal
