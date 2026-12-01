# AutoSync

Sync otomatis multicam untuk Premiere Pro (DaVinci Resolve menyusul). Cukup pilih satu folder footage. AutoSync mengenali setiap kamera dan recorder di dalamnya, mencocokkan audionya, mengelompokkan klip per segmen, lalu membuat sequence yang sudah tersusun dan tersinkron.

## Cara pakai

1. Buka **Window → Extensions → AutoSync** di Premiere.
2. Klik **Pilih folder footage**, lalu pilih folder yang berisi folder tiap alat, misalnya:
   ```
   Footage/
     CAM A MASTER/PRIVATE/M4ROOT/CLIP/...   kamera (struktur kartu asli tidak apa-apa)
     Side A/  Side B/  Side C/ ...          kamera lain, jumlahnya bebas
     Audio/
       Zoom F6/251201_001/..._Tr1.WAV       recorder multitrack, satu folder per take
       DJI P7/DJI_0001.WAV                  lav yang terus merekam
       DJI P8/...
   ```
3. Cek hasil deteksinya:
   - jenis tiap sumber (Kamera, Recorder audio, atau Abaikan);
   - kamera mana yang **Master** (master jadi V1 dan menentukan urutan segmen);
   - **Audio kamera** per kamera. Defaultnya *aktif*, dan pilihanmu diingat per nama folder. Untuk kamera yang merekam beberapa stream (misalnya Sony 4 channel), hanya channel yang berisi suara yang dimasukkan.
4. Klik **Sync & buat timeline**. Sequence baru langsung terbuka, dan tab **Hasil** menampilkan ringkasannya.

Aturan deteksi:

- Setiap subfolder langsung dari folder yang dipilih dianggap satu alat.
- Folder yang berisi beberapa subfolder bernama dipecah jadi beberapa alat, di kedalaman berapa pun. Contohnya `AUDIO/` berisi `CLIP ON` dan `DJI`, atau `DJI/` berisi satu folder per talent (`SALMAN`, `BUDI`, dan seterusnya).
- Folder kartu, hari, atau take (`PRIVATE`, `DCIM`, `Card 1`, `Day 2`, `251201_001`, `ZOOM0001`) tetap dihitung satu alat.
- Proxy, thumbnail, dan file sidecar (`.XML`, `.THM`, `.LRF`) dilewati.

## Hasil di timeline

| Track | Isi |
|---|---|
| V1 | Kamera master |
| V2 dst. | Kamera lain |
| A1 dst. | Setiap recorder. Track Zoom/Tascam (`_LR`, `_Tr1`…`_Tr4`, `S12`) masing-masing dapat track sendiri. |
| Track audio terakhir | Audio tiap kamera (aktif, mati, atau tidak dimasukkan, sesuai pilihan) |

- **Segmen = rentang waktu saat kamera merekam.** Recorder yang terus jalan di antara take dipotong mengikuti setiap segmen. Setiap segmen diberi marker "Segmen 01", "Segmen 02", dan seterusnya.
- Klip **berlabel oranye** sync-nya kurang yakin, jadi cek sebentar.
- Klip **berlabel merah** tidak menemukan pasangan. Klip ini ditaruh di bagian "Tidak tersinkron" di akhir timeline.
- **Drift jam** (kamera/recorder sedikit lebih cepat atau lambat) diukur dan dikoreksi otomatis. Klip panjang dipotong jadi beberapa bagian supaya tetap sync sampai akhir.
- Skor kecocokan (persentase) disembunyikan. Nyalakan di **Pengaturan → Tampilkan skor kecocokan** kalau ingin melihatnya.

## Keamanan footage

AutoSync **hanya membaca** footage. Footage tidak pernah diubah, dipindah, diganti nama, atau dihapus.

- **ffmpeg/ffprobe** hanya membaca audio dari file asli. Hasilnya dialirkan langsung ke memori, tidak ditulis ke disk.
- **Di Premiere**, panel hanya mengimpor file XML timeline (sama seperti File → Import), lalu membuka sequence-nya. Tidak ada relink, hapus, atau pindah file. Seperti impor biasa, Premiere bisa membuat file cache audio (`.cfa`/`.pek`) di folder Media Cache-nya.
- **File yang ditulis AutoSync** hanya dua: XML timeline dan laporan JSON. Keduanya ditaruh di folder `AutoSync/` di sebelah project Premiere, atau di `Documents/AutoSync` kalau project belum disimpan atau berada di dalam folder footage. Folder footage tidak pernah ditulisi.
- **Installer, uninstaller, dan updater** hanya menyentuh folder panel AutoSync di folder extension Adobe. Updater juga menolak berjalan kalau folder itu bukan panel AutoSync.

## Pasang

Tutup Premiere dulu, lalu:

| | Install | Uninstall |
|---|---|---|
| **Windows** | klik dua kali `install.bat` | klik dua kali `uninstall.bat` |
| **Mac** | klik dua kali `install.command` (pertama kali: klik kanan → Open → Open) | klik dua kali `uninstall.command` |

Setelah itu buka Premiere → **Window → Extensions → AutoSync**.

Yang dikerjakan installer:

1. Menyalin panel ke folder extension Adobe milik user. Tidak perlu hak Administrator atau password.
2. Mengizinkan Premiere memuat panel yang belum ditandatangani (`PlayerDebugMode`).
3. Memastikan **ffmpeg** ada. Kalau belum ada:
   - Windows mengunduh build resmi dari gyan.dev (sekitar 120 MB).
   - Mac memakai Homebrew kalau ada. Kalau tidak, Mac mengunduh build dari ffmpeg.martin-riedl.de (Apple Silicon atau Intel) dan mencocokkannya dengan checksum SHA-256 resminya.

   ffmpeg hasil unduhan disimpan di folder panel, jadi ikut terhapus saat uninstall dan tidak diunduh ulang saat update.

Untuk update, cukup jalankan installer versi baru. Uninstall tidak menyentuh proyek, XML, footage, atau ffmpeg dari Homebrew/winget.

Syarat lain: **Premiere Pro 2022 atau lebih baru**, dan setiap kamera merekam audio (mic kamera sudah cukup).

### Update

Cukup install sekali. Untuk update, klik **tombol Update** (ikon putar) di pojok kanan atas panel:

- **Sudah versi terbaru:** muncul notifikasi singkat "Sudah versi terbaru", lalu panel tetap jalan seperti biasa.
- **Ada versi baru:** muncul kartu berisi catatan perubahan dan tombol **Update sekarang**. Saat diklik, panel:
  1. mengunduh ZIP rilis dari GitHub (`dimaswps/autosync`);
  2. mencocokkan checksum SHA-256-nya;
  3. mengganti file-nya sendiri, lalu memuat ulang diri.

  Kalau ada yang gagal, versi lama dipulihkan. ffmpeg di folder `bin` tidak disentuh.

Saat panel dibuka, AutoSync juga mengecek diam-diam. Kalau ada versi baru, hanya muncul **titik kecil** di tombol Update, tanpa pop-up. Premiere hanya perlu di-restart kalau manifest panel berubah, dan panel akan memberi tahu kalau itu terjadi.

### Merilis versi baru (untuk pengembang)

```bash
git add -A && git commit -m "…"          # commit perubahanmu dulu
./scripts/release.sh 0.3.1 "Catatan perubahan 1" "Catatan perubahan 2"
```

Script itu menaikkan versi, membuat ZIP, lalu menulis `release/latest.json` (versi, catatan, dan checksum). Setelah itu ia membuat commit, memberi tag `v0.3.1`, dan push ke GitHub. Catatan perubahannya tampil di banner update pengguna. Push memakai SSH, jadi tidak butuh token atau GitHub CLI.

### Membagikan ke editor lain

```bash
./scripts/build-release.sh
```

Perintah ini membuat `dist/AutoSync-<versi>.zip`. Isinya panel, engine, keempat file install/uninstall, dan petunjuk singkat `BACA DULU.txt`. Untuk distribusi yang lebih luas, panel sebaiknya ditandatangani jadi `.zxp` (pakai ZXPSignCmd), supaya langkah `PlayerDebugMode` tidak diperlukan lagi.

## Tanpa Premiere (CLI)

```bash
node cli/autosync.js --folder "/Volumes/SSD/Shoot/Footage" --cam-audio-on "CAM A MASTER,Side A" --out timeline.xml
```

File XML-nya (FCP7 XML) bisa diimpor ke Premiere (File → Import) atau DaVinci Resolve (File → Import → Timeline).

## Cara kerjanya

1. **Scan:** folder dipetakan jadi sumber, dan track recorder multitrack dikelompokkan per take.
2. **Sidik jari audio:** setiap file diringkas jadi pola kenyaringan per 10 ms (rentang suara bicara).
3. **Pencocokan kasar:** setiap klip kamera dicocokkan dengan setiap take recorder (cross-correlation FFT). Pencocokan hanya diterima kalau puncaknya kuat **dan** jauh di atas posisi lain mana pun, supaya klip tidak tertukar antar take. Klip yang tidak menemukan recorder dicocokkan dengan alat lain.
4. **Penyusunan:** klip yang saling cocok dikelompokkan. Satu alat tidak boleh punya dua klip yang tumpang tindih, dan urutan klip harus sesuai urutan rekam.
5. **Timing halus dan drift:** setiap pasangan diukur ulang per jendela 60 detik. Semua pengukuran diselesaikan sekaligus (least squares yang tahan outlier), sehingga setiap file mendapat posisi dan kecepatan jamnya sendiri. Satu recorder dipakai sebagai patokan jam.
6. **Segmen:** rentang kamera merekam jadi segmen, dan recorder dipotong mengikuti segmen.
7. **Output:** FCP7 XML yang diimpor ke Premiere.

## Struktur

```
core/           engine (Node.js murni, tanpa dependency), dipakai bersama Premiere & Resolve
  scan.js         deteksi sumber dari folder
  groups.js       kelompokkan file recorder multitrack per take
  media.js        ffmpeg/ffprobe: cari binary, info file, sidik jari audio
  match.js        pencocokan kasar antar pasangan
  solve.js        susun posisi, pengaman tumpang tindih/urutan, segmen
  timing.js       fit gabungan posisi + drift
  xml-fcp7.js     tulis timeline sebagai FCP7 XML
  index.js        runSync(): alur lengkapnya
premiere/       panel CEP (UI + ExtendScript untuk impor)
cli/            runner command line
test/           generator footage sintetis + pengecek akurasi
scripts/        installer panel
```

## Test

```bash
python3 test/gen_synthetic.py /tmp/as-basic && node test/check.js /tmp/as-basic   # 3 take, retake, kamera berhenti, B-roll
python3 test/gen_multi.py /tmp/as-multi && node test/check.js /tmp/as-multi       # 8 orang, 4 kamera, 3 recorder, folder asli
bash test/gen_long.sh /tmp/as-long && node test/check.js /tmp/as-long             # 40 menit, drift 42 ppm
```

Generator Python butuh macOS (`say`) dan numpy. Pengecek memastikan setiap klip berada dalam setengah frame dari posisi aslinya, termasuk di ujung klip yang drift.
