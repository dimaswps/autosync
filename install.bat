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

set "FFZIP=%TEMP%\autosync-ffmpeg.zip"
set "FFDIR=%TEMP%\autosync-ffmpeg"
echo        ffmpeg belum ada, jadi diunduh sekarang (sekitar 120 MB).
echo        Lamanya tergantung internet, biasanya 1-5 menit. Progresnya terlihat di bawah.
echo        Sumber: %FFZIP_URL%
echo.
if exist "%FFZIP%" del /f /q "%FFZIP%"

rem curl ships with Windows 10/11 and shows a progress bar; PowerShell is the fallback.
where curl >nul 2>&1
if errorlevel 1 goto :dl_powershell
curl.exe -L --fail --retry 3 --progress-bar -o "%FFZIP%" "%FFZIP_URL%"
if errorlevel 1 goto :ffmpegfail
goto :dl_done

:dl_powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri '%FFZIP_URL%' -OutFile '%FFZIP%'"
if errorlevel 1 goto :ffmpegfail

:dl_done
echo.
echo        Mengekstrak ffmpeg...
if exist "%FFDIR%" rmdir /s /q "%FFDIR%"
mkdir "%FFDIR%"
rem tar (built into Windows 10/11) is much faster than Expand-Archive.
tar -xf "%FFZIP%" -C "%FFDIR%" >nul 2>&1
if errorlevel 1 powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%FFZIP%' -DestinationPath '%FFDIR%' -Force"

set "FFBIN="
for /r "%FFDIR%" %%F in (ffmpeg.exe) do if exist "%%F" set "FFBIN=%%~dpF"
if not defined FFBIN goto :ffmpegfail
if not exist "%FFBIN%ffprobe.exe" goto :ffmpegfail

echo        Menyalin ffmpeg ke folder panel...
mkdir "%DEST%\bin" >nul 2>&1
copy /y "%FFBIN%ffmpeg.exe" "%DEST%\bin\" >nul
copy /y "%FFBIN%ffprobe.exe" "%DEST%\bin\" >nul
if not exist "%DEST%\bin\ffprobe.exe" goto :ffmpegfail
del /f /q "%FFZIP%" >nul 2>&1
rmdir /s /q "%FFDIR%" >nul 2>&1
echo        OK  -^> %DEST%\bin
goto :done

:ffmpegfail
echo.
echo  [!] ffmpeg gagal diunduh atau diekstrak. Cek koneksi internet lalu jalankan
echo      install.bat lagi, atau pasang manual lewat CMD:  winget install ffmpeg
echo      Panel tetap terpasang, tapi sync butuh ffmpeg.
del /f /q "%FFZIP%" >nul 2>&1
goto :end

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
