'use strict';
// Scans a shoot folder and proposes sources: every direct subfolder is one
// device (camera or recorder), media found anywhere below it belongs to it.
// Camera card structures (PRIVATE/M4ROOT/CLIP, DCIM/100CANON, ...) are
// walked through; proxies, thumbnails and sidecars are skipped.

const fs = require('fs');
const path = require('path');

const VIDEO_EXT = new Set(['mov', 'mp4', 'mxf', 'mts', 'm2ts', 'm4v', 'avi', 'mkv', 'braw', 'r3d', 'crm', 'insv']);
const AUDIO_EXT = new Set(['wav', 'bwf', 'aif', 'aiff', 'mp3', 'm4a', 'flac']);
const SKIP_DIR = /^(\.|_)|^(proxy|proxies|thumbnail|thumbnails|thmbnl|sub|cache|cacheclip|\$recycle\.bin|system volume information|autosync|media cache files?|adobe premiere pro (auto-save|video previews|audio previews)|.*\.prv|cachefiles)$/i;

// Folders that hold edit material rather than shoot footage: music, sound
// effects, graphics, stills, exports. They are listed but set to "Abaikan",
// so the editor sees them and can switch one back on if the guess is wrong.
const ASSET_DIR = /^(assets?|aset|grab ?stills?|stills?|screenshots?|ss|foto|photos?|images?|gambar|exports?|render(s|an)?|outputs?|final|music|musik|lagu|bgm|backsound|sfx|sound ?(fx|effects?)|graphics?|grafis|gfx|motion|mogrt|templates?|fonts?|luts?|project ?files?|projects?|prproj|backups?|referen[cs]es?|referensi|ref|thumbnail ?yt|logo|overlay|b ?roll stock|stock)$/i;
const SKIP_FILE = /^\._|\.(lrf|thm|xml|bim|cpi|ppn|xmp|srt|txt|jpg|jpeg|png|lrv|sav|dat)$/i;

const AUDIO_NAME = /audio|sound|suara|recorder|rekam|zoom|tascam|sound ?devices|lav|mic|wireless|dji|rode|\bf[368]\b|\bh[456]n?\b|mixpre/i;
const MASTER_NAME = /master|main|utama|wide|center|centre|\bcam ?a\b|\ba ?cam\b|\bcam ?1\b|kamera ?1/i;

// Folder names that are part of one device's storage, not a device name.
const GENERIC_DIR = new RegExp([
  '^(private|dcim|m4root|clip|clips|avchd|bdmv|xdroot|contents|bpav|stream|media|raw|video|videos|audio)$',
  '^\\d+$',                                   // 1, 2, 001
  '^\\d{3}[a-z_]{2,}\\d*$',                   // 100CANON, 101MSDCF, 100GOPRO
  '^[a-z]\\d{3}([_-].*)?$',                   // A001, A001_C003 (reels)
  '^(card|kartu|day|hari|roll|reel|sd|cf|cfexpress|mag|take|scene|folder|fold|ssd)[\\s_-]*\\d+$',
  '^\\d{4}[-_.]?\\d{2}[-_.]?\\d{2}',          // 2026-12-01...
  '^\\d{6}([_-]\\d+)?$',                      // 251201_001 (Zoom F-series take folders)
  '^zoom\\d+$',
].join('|'), 'i');

function extOf(f) { return path.extname(f).slice(1).toLowerCase(); }

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !SKIP_DIR.test(e.name)).map((e) => e.name).sort(natural);
  } catch (e) { return []; }
}

function listMedia(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && !SKIP_FILE.test(e.name) && (VIDEO_EXT.has(extOf(e.name)) || AUDIO_EXT.has(extOf(e.name))))
      .map((e) => path.join(dir, e.name));
  } catch (e) { return []; }
}

function walk(dir, depth, out) {
  if (depth > 8) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      // Asset folders inside a device folder (CAM A/GRABSTILL) are skipped.
      if (!SKIP_DIR.test(ent.name) && !ASSET_DIR.test(ent.name) && !/grab/i.test(ent.name)) walk(full, depth + 1, out);
    } else if (ent.isFile() && !SKIP_FILE.test(ent.name)) {
      const ext = extOf(ent.name);
      if (VIDEO_EXT.has(ext)) out.video.push(full);
      else if (AUDIO_EXT.has(ext)) out.audio.push(full);
    }
  }
}

function natural(a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); }

function slug(name, used) {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sumber';
  let key = base, i = 2;
  while (used.has(key)) key = `${base}-${i++}`;
  used.add(key);
  return key;
}

/**
 * @returns {{ sources: Array<{key,label,kind,files,ignored,folder}>, master: string|null, notes: string[] }}
 *   kind: 'camera' | 'audio'
 */
function scanFolder(root) {
  const notes = [];
  const used = new Set();
  const sources = [];
  const entries = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !SKIP_DIR.test(e.name))
    .sort((a, b) => natural(a.name, b.name));

  const addSource = (label, folder, found, forceKind) => {
    if (!found.video.length && !found.audio.length) return;
    // Field recorders write WAV/BWF/AIFF/FLAC. Compressed audio (mp3, m4a)
    // next to camera clips is edit material (SFX, music), not a recording,
    // so it never outvotes the video or becomes a recorder source.
    if (found.video.length && forceKind !== 'ignore') {
      const compressed = found.audio.filter((f) => /\.(mp3|m4a|aac)$/i.test(f));
      if (compressed.length) {
        found = { video: found.video, audio: found.audio.filter((f) => !compressed.includes(f)) };
        notes.push(`${label}: ${compressed.length} file mp3/m4a (SFX/musik) diabaikan.`);
      }
    }
    if (forceKind === 'ignore') {
      const files = found.video.concat(found.audio).sort(natural);
      sources.push({ key: slug(label, used), label, kind: 'ignore', files, ignored: [], folder });
      notes.push(`${label}: terlihat seperti folder aset, jadi diabaikan. Ubah kalau ini footage.`);
      return;
    }
    // A folder with real amounts of both (a camera that also writes WAVs,
    // a recorder dropped next to the clips) becomes two sources, so nothing
    // is lost and no audio file is treated as a camera clip.
    if (found.video.length >= 2 && found.audio.length >= 2) {
      sources.push({ key: slug(label, used), label, kind: 'camera', files: found.video.sort(natural), ignored: [], folder });
      sources.push({ key: slug(label + ' audio', used), label: `${label} (audio)`, kind: 'audio', files: found.audio.sort(natural), ignored: [], folder });
      notes.push(`${label} berisi video dan audio, jadi dipisah: kamera + "${label} (audio)".`);
      return;
    }
    // Otherwise the majority decides; a stray file of the other kind is
    // listed as ignored.
    const isCamera = found.video.length >= found.audio.length && !(AUDIO_NAME.test(label) && found.audio.length);
    const files = (isCamera ? found.video : found.audio).sort(natural);
    const ignored = (isCamera ? found.audio : found.video).sort(natural);
    if (ignored.length) notes.push(`${label}: ${ignored.length} file ${isCamera ? 'audio' : 'video'} diabaikan.`);
    sources.push({ key: slug(label, used), label, kind: isCamera ? 'camera' : 'audio', files, ignored, folder });
  };

  // A folder holding several named folders ("AUDIO" with "CLIP ON" and
  // "DJI"; "DJI" with one folder per talent) holds several devices: each
  // named folder becomes its own source, at any depth. Card, day or take
  // folders ("PRIVATE", "Card 1", "FOLDER01", "251201_001") belong to one
  // device. A lone named subfolder is looked through without renaming the
  // source, so "DJI/SALMAN/DJI_Audio_001" stays "DJI" for a single talent.
  const collect = (dir, label, depth) => {
    const base = path.basename(dir);
    if (ASSET_DIR.test(base) || /grab/i.test(base)) {
      const found = { video: [], audio: [] };
      walk(dir, 0, found);
      addSource(label, dir, found, 'ignore');
      return;
    }
    const children = listDirs(dir).map((name) => {
      const found = { video: [], audio: [] };
      walk(path.join(dir, name), 1, found);
      return { name, found };
    }).filter((c) => c.found.video.length || c.found.audio.length);
    const own = listMedia(dir);
    const named = children.every((c) => !GENERIC_DIR.test(c.name));
    if (depth < 6 && named && children.length >= 2) {
      for (const c of children) collect(path.join(dir, c.name), `${label}/${c.name}`, depth + 1);
      const loose = { video: [], audio: [] };
      for (const f of own) (VIDEO_EXT.has(extOf(f)) ? loose.video : loose.audio).push(f);
      addSource(label, dir, loose);
      return;
    }
    if (depth < 6 && named && children.length === 1 && !own.length) {
      collect(path.join(dir, children[0].name), label, depth + 1);
      return;
    }
    const found = { video: [], audio: [] };
    walk(dir, 0, found);
    addSource(label, dir, found);
  };
  for (const ent of entries) collect(path.join(root, ent.name), ent.name, 0);

  // Media sitting directly in the root folder becomes its own source.
  const loose = { video: [], audio: [] };
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isFile() || SKIP_FILE.test(ent.name)) continue;
    const ext = extOf(ent.name);
    if (VIDEO_EXT.has(ext)) loose.video.push(path.join(root, ent.name));
    else if (AUDIO_EXT.has(ext)) loose.audio.push(path.join(root, ent.name));
  }
  if (loose.video.length) addSource(path.basename(root) + ' (video)', root, { video: loose.video, audio: [] });
  if (loose.audio.length) addSource(path.basename(root) + ' (audio)', root, { video: [], audio: loose.audio });

  if (!sources.length) notes.push('Tidak ada file video atau audio di folder ini.');

  const cams = sources.filter((s) => s.kind === 'camera');
  const named = cams.find((s) => MASTER_NAME.test(s.label));
  const master = named || cams[0] || null;
  if (master && !named) notes.push(`Kamera master ditebak: ${master.label}. Ganti kalau salah.`);
  // Master first, then the other cameras, then recorders, each in folder order.
  const rank = (s) => (s === master ? 0 : s.kind === 'camera' ? 1 : s.kind === 'audio' ? 2 : 3);
  sources.sort((a, b) => rank(a) - rank(b));

  return { sources, master: master ? master.key : null, notes };
}

module.exports = { scanFolder, VIDEO_EXT, AUDIO_EXT };
