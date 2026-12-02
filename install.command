#!/bin/bash
# ==========================================================================
#  AutoSync - installer Premiere Pro (macOS)
#  Klik dua kali file ini. Terminal akan terbuka dan memasang semuanya.
#  (Pertama kali: klik kanan > Open, kalau macOS bilang "unidentified developer".)
# ==========================================================================

cd "$(dirname "$0")" || exit 1
SRC="$(pwd)"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.autosync.panel"
# For testing the installer without touching the real install.
[ -n "$AUTOSYNC_TEST_DEST" ] && DEST="$AUTOSYNC_TEST_DEST"
FF_PAGE="https://ffmpeg.martin-riedl.de"

finish() {
  echo
  read -r -n 1 -s -p "  Tekan tombol apa saja untuk menutup jendela ini."
  echo
  exit "${1:-0}"
}

clear
echo
echo "  =============================================="
echo "     AutoSync untuk Premiere Pro  -  Install"
echo "  =============================================="
echo

if [ ! -f "$SRC/premiere/CSXS/manifest.xml" ] || [ ! -f "$SRC/core/index.js" ]; then
  echo "  [X] File installer tidak lengkap."
  echo "      Pastikan folder \"premiere\" dan \"core\" ada di sebelah install.command."
  finish 1
fi

# --- Premiere harus ditutup ---------------------------------------------------
while [ -z "$AUTOSYNC_TEST_DEST" ] && pgrep -f "Adobe Premiere Pro" >/dev/null 2>&1; do
  echo "  [!] Premiere Pro sedang terbuka."
  read -r -n 1 -s -p "      Tutup Premiere dulu, lalu tekan tombol apa saja untuk lanjut."
  echo
done

# --- 1. Salin panel -------------------------------------------------------------
echo "  [1/3] Memasang panel AutoSync..."
KEEP=""
# ffmpeg yang pernah diunduh installer disimpan, supaya update tidak mengunduh ulang.
if [ -x "$DEST/bin/ffmpeg" ] && [ -x "$DEST/bin/ffprobe" ]; then
  KEEP="$(mktemp -d)"
  cp "$DEST/bin/ffmpeg" "$DEST/bin/ffprobe" "$KEEP/"
fi
rm -rf "$DEST"
mkdir -p "$DEST" || { echo "  [X] Tidak bisa membuat $DEST"; finish 1; }
cp -R "$SRC/premiere/." "$DEST/" && cp -R "$SRC/core" "$DEST/core" || { echo "  [X] Gagal menyalin file."; finish 1; }
if [ -n "$KEEP" ]; then
  mkdir -p "$DEST/bin" && cp "$KEEP/ffmpeg" "$KEEP/ffprobe" "$DEST/bin/" && rm -rf "$KEEP"
fi
echo "        OK  ->  $DEST"

# --- 2. Izinkan panel (extension belum ditandatangani) ----------------------------
echo "  [2/3] Mengizinkan panel di Premiere..."
if [ -z "$AUTOSYNC_TEST_DEST" ]; then
  for v in 9 10 11 12 13; do defaults write "com.adobe.CSXS.$v" PlayerDebugMode 1; done
fi
echo "        OK"

# --- 3. ffmpeg ------------------------------------------------------------------
echo "  [3/3] Memeriksa ffmpeg..."
have_ffmpeg() {
  [ -x "$DEST/bin/ffmpeg" ] && [ -x "$DEST/bin/ffprobe" ] && return 0
  for d in /opt/homebrew/bin /usr/local/bin /opt/local/bin; do
    [ -x "$d/ffmpeg" ] && [ -x "$d/ffprobe" ] && return 0
  done
  command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1
}

# Latest build for this Mac (Apple Silicon or Intel) from the build page
# linked on ffmpeg.org, checked against its published SHA-256.
download_ffmpeg() {
  local arch tmp page tool url sum
  case "$(uname -m)" in arm64) arch=arm64 ;; *) arch=amd64 ;; esac
  tmp="$(mktemp -d)"
  page="$(curl -fsSL --max-time 30 "$FF_PAGE/")" || return 1
  mkdir -p "$DEST/bin"
  for tool in ffmpeg ffprobe; do
    url="$(printf '%s' "$page" | grep -o "/download/macos/$arch/[^\"]*/$tool.zip\"" | head -1 | tr -d '"')"
    [ -n "$url" ] || return 1
    echo "        mengunduh $tool ($arch):"
    curl -fL --retry 3 --max-time 900 --progress-bar -o "$tmp/$tool.zip" "$FF_PAGE$url" || return 1
    sum="$(curl -fsSL --max-time 30 "$FF_PAGE$url.sha256" | grep -o -E '[0-9a-f]{64}' | head -1)"
    if [ -n "$sum" ] && [ "$(shasum -a 256 "$tmp/$tool.zip" | cut -d' ' -f1)" != "$sum" ]; then
      echo "        [X] Checksum $tool tidak cocok, file dibuang."
      return 1
    fi
    echo "        mengekstrak $tool..."
    unzip -o -q "$tmp/$tool.zip" -d "$tmp/$tool" || return 1
    find "$tmp/$tool" -type f -name "$tool" -exec cp {} "$DEST/bin/$tool" \;
    chmod +x "$DEST/bin/$tool"
    xattr -d com.apple.quarantine "$DEST/bin/$tool" >/dev/null 2>&1
  done
  rm -rf "$tmp"
  "$DEST/bin/ffmpeg" -version >/dev/null 2>&1 && "$DEST/bin/ffprobe" -version >/dev/null 2>&1
}

if have_ffmpeg && [ -z "$AUTOSYNC_FORCE_FFMPEG" ]; then
  echo "        ffmpeg sudah ada."
elif command -v brew >/dev/null 2>&1 && [ -z "$AUTOSYNC_FORCE_FFMPEG" ]; then
  echo "        ffmpeg belum ada. Memasang lewat Homebrew (bisa beberapa menit, progres terlihat di bawah)..."
  if brew install ffmpeg; then echo "        OK"; else echo "  [!] Homebrew gagal memasang ffmpeg."; FFFAIL=1; fi
else
  echo "        ffmpeg belum ada, jadi diunduh sekarang (biasanya 1-5 menit)."
  echo "        Sumber: $FF_PAGE"
  if download_ffmpeg; then echo "        OK  ->  $DEST/bin"; else rm -rf "$DEST/bin"; FFFAIL=1; fi
fi

echo
if [ -n "$FFFAIL" ]; then
  echo "  [!] Panel sudah terpasang, tapi ffmpeg belum. Cek koneksi internet lalu"
  echo "      jalankan install.command lagi, atau pasang manual: brew install ffmpeg"
  finish 1
fi
echo "  ----------------------------------------------"
echo "   Selesai! Buka Premiere Pro, lalu pilih"
echo "   Window > Extensions > AutoSync"
echo "  ----------------------------------------------"
finish 0
