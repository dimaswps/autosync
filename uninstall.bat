@echo off
rem ==========================================================================
rem  AutoSync - uninstaller Premiere Pro (Windows)
rem ==========================================================================
setlocal EnableExtensions
chcp 65001 >nul
title AutoSync - Uninstall

set "DEST=%APPDATA%\Adobe\CEP\extensions\com.autosync.panel"

echo.
echo  ==============================================
echo     AutoSync untuk Premiere Pro  -  Uninstall
echo  ==============================================
echo.

if not exist "%DEST%" (
  echo  AutoSync tidak terpasang. Tidak ada yang perlu dihapus.
  goto :end
)

:checkpremiere
tasklist /FI "IMAGENAME eq Adobe Premiere Pro.exe" 2>nul | find /I "Adobe Premiere Pro.exe" >nul
if not errorlevel 1 (
  echo  [!] Premiere Pro sedang terbuka.
  echo      Tutup Premiere dulu, lalu tekan tombol apa saja untuk lanjut.
  pause >nul
  goto :checkpremiere
)

echo  Menghapus panel AutoSync (termasuk ffmpeg yang diunduh installer)...
rmdir /s /q "%DEST%"
if exist "%DEST%" (
  echo  [X] Gagal menghapus %DEST%
  echo      Pastikan Premiere sudah ditutup, lalu coba lagi.
  goto :end
)
echo  OK, AutoSync sudah dihapus.
echo.
echo  Catatan: izin panel tanpa tanda tangan (PlayerDebugMode) dibiarkan menyala,
echo  karena mungkin dipakai panel lain. Proyek, XML, dan footage-mu tidak disentuh.

:end
echo.
echo  Tekan tombol apa saja untuk menutup jendela ini.
pause >nul
endlocal
