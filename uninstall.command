#!/bin/bash
# ==========================================================================
#  AutoSync - uninstaller Premiere Pro (macOS). Klik dua kali file ini.
# ==========================================================================

DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.autosync.panel"
[ -n "$AUTOSYNC_TEST_DEST" ] && DEST="$AUTOSYNC_TEST_DEST"

finish() {
  echo
  read -r -n 1 -s -p "  Tekan tombol apa saja untuk menutup jendela ini."
  echo
  exit "${1:-0}"
}

clear
echo
echo "  =============================================="
echo "     AutoSync untuk Premiere Pro  -  Uninstall"
echo "  =============================================="
echo

if [ ! -d "$DEST" ]; then
  echo "  AutoSync tidak terpasang. Tidak ada yang perlu dihapus."
  finish 0
fi

while [ -z "$AUTOSYNC_TEST_DEST" ] && pgrep -f "Adobe Premiere Pro" >/dev/null 2>&1; do
  echo "  [!] Premiere Pro sedang terbuka."
  read -r -n 1 -s -p "      Tutup Premiere dulu, lalu tekan tombol apa saja untuk lanjut."
  echo
done

echo "  Menghapus panel AutoSync (termasuk ffmpeg yang diunduh installer)..."
rm -rf "$DEST"
if [ -d "$DEST" ]; then
  echo "  [X] Gagal menghapus $DEST"
  finish 1
fi
echo "  OK, AutoSync sudah dihapus."
echo
echo "  Catatan: izin panel tanpa tanda tangan (PlayerDebugMode) dibiarkan menyala,"
echo "  karena mungkin dipakai panel lain. ffmpeg dari Homebrew juga tidak dihapus."
echo "  Proyek, XML, dan footage-mu tidak disentuh."
finish 0
