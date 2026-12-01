#!/bin/bash
# Builds dist/AutoSync-<version>.zip: the one file to hand to other editors.
# It holds only what installing needs, and keeps the .command files executable.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
NAME="AutoSync-$VERSION"
STAGE="$ROOT/dist/$NAME"

rm -rf "$ROOT/dist/$NAME" "$ROOT/dist/$NAME.zip"
mkdir -p "$STAGE"
cp -R "$ROOT/core" "$ROOT/premiere" "$STAGE/"
cp "$ROOT/install.bat" "$ROOT/uninstall.bat" "$ROOT/install.command" "$ROOT/uninstall.command" "$STAGE/"
chmod +x "$STAGE/install.command" "$STAGE/uninstall.command"
rm -f "$STAGE/premiere/.debug" "$STAGE/premiere/_preview.json"

cat > "$STAGE/BACA DULU.txt" <<EOF
AutoSync $VERSION untuk Premiere Pro
====================================

WINDOWS
  1. Ekstrak ZIP ini (klik kanan > Extract All).
  2. Tutup Premiere Pro.
  3. Klik dua kali install.bat
  4. Buka Premiere > Window > Extensions > AutoSync

MAC
  1. Ekstrak ZIP ini (klik dua kali).
  2. Tutup Premiere Pro.
  3. Klik kanan install.command > Open > Open
     (cukup sekali; berikutnya bisa klik dua kali biasa)
  4. Buka Premiere > Window > Extensions > AutoSync

Installer otomatis memasang ffmpeg kalau belum ada (butuh internet).
Untuk menghapus: jalankan uninstall.bat / uninstall.command.
EOF
# Windows wants CRLF in the text file it opens with Notepad.
perl -pi -e 's/\n/\r\n/' "$STAGE/BACA DULU.txt"

(cd "$ROOT/dist" && zip -qry "$NAME.zip" "$NAME")
rm -rf "$STAGE"
echo "$ROOT/dist/$NAME.zip"
