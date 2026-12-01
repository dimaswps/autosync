'use strict';
// ffmpeg/ffprobe access: locating binaries, probing files, decoding audio
// into a compact loudness envelope used for matching.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';

// Sample rate the audio is decoded at, and the envelope rate derived from it.
const DECODE_RATE = 8000;
const FEATURE_RATE = 100; // envelope samples per second (10 ms hop)
const HOP = DECODE_RATE / FEATURE_RATE;

function candidateDirs(extraDirs) {
  const dirs = [];
  for (const d of extraDirs || []) if (d) dirs.push(d);
  if (IS_WIN) {
    dirs.push('C:\\ffmpeg\\bin', 'C:\\Program Files\\ffmpeg\\bin');
    const local = process.env.LOCALAPPDATA;
    if (local) dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Links'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/opt/local/bin');
  }
  for (const d of (process.env.PATH || '').split(path.delimiter)) if (d) dirs.push(d);
  return dirs;
}

// Find ffmpeg + ffprobe. Host apps (Premiere on macOS) often launch panels
// without the user's shell PATH, so common install folders are checked too.
function locateTools(extraDirs) {
  for (const dir of candidateDirs(extraDirs)) {
    const ffmpeg = path.join(dir, 'ffmpeg' + EXE);
    const ffprobe = path.join(dir, 'ffprobe' + EXE);
    if (fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) return { ffmpeg, ffprobe };
  }
  return null;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out = [], err = [];
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => err.push(c));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new Error(`${path.basename(cmd)} gagal (kode ${code}): ${Buffer.concat(err).toString('utf8').slice(-500)}`));
    });
  });
}

function parseRate(str) {
  if (!str || str === '0/0') return null;
  const [n, d] = str.split('/').map(Number);
  if (!n || !d) return null;
  return n / d;
}

// Rotation (0/90/180/270) a player should apply: from the display matrix
// (phones, most cameras) or the old "rotate" tag. Sony cameras also write
// it in the clip's XML sidecar (C0001M01.XML), which is checked as well.
function rotationOf(v, file) {
  let deg = null;
  for (const sd of (v && v.side_data_list) || []) {
    if (sd.rotation != null) deg = Number(sd.rotation);
  }
  if (deg == null && v && v.tags && v.tags.rotate != null) deg = Number(v.tags.rotate);
  if (deg == null) {
    const dir = path.dirname(file), stem = path.basename(file, path.extname(file));
    for (const side of [`${stem}M01.XML`, `${stem}M01.xml`, `${stem}.XML`, `${stem}.xml`]) {
      try {
        const xml = fs.readFileSync(path.join(dir, side), 'utf8');
        // Only an explicit angle counts. Words like "Vertical" appear in
        // ordinary resolution fields (Sony: numOfVerticalLine="2160").
        const m = xml.match(/\brotat(?:e|ion)\b\s*(?:=|:)?\s*"?\s*(-?(?:90|180|270))\b/i);
        if (m) { deg = Number(m[1]); break; }
      } catch (e) { /* no sidecar */ }
    }
  }
  if (!Number.isFinite(deg)) return 0;
  return ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
}

async function probe(tools, file) {
  const json = JSON.parse(await run(tools.ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ]));
  const streams = json.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const audio = streams.filter((s) => s.codec_type === 'audio');
  const a = audio[0];
  const tags = Object.assign({}, (json.format && json.format.tags) || {}, (v && v.tags) || {});
  const duration = Number((json.format && json.format.duration) || (v && v.duration) || (a && a.duration) || 0);
  const created = tags.creation_time || tags['com.apple.quicktime.creationdate'] || null;
  return {
    path: file,
    name: path.basename(file),
    duration,
    hasVideo: !!v,
    hasAudio: !!a,
    fps: v ? (parseRate(v.r_frame_rate) || parseRate(v.avg_frame_rate)) : null,
    width: v ? v.width : null,
    height: v ? v.height : null,
    rotation: v ? rotationOf(v, file) : 0,
    // Total channels over all audio streams. Pro cameras often record each
    // input as its own mono stream (Sony: 4 streams of 1 channel).
    channels: audio.reduce((n, s) => n + (s.channels || 0), 0),
    streamChannels: audio.map((s) => s.channels || 0),
    sampleRate: a ? Number(a.sample_rate) : 0,
    createdAt: created ? Date.parse(created) || null : null,
    fileMtime: fs.statSync(file).mtimeMs,
  };
}

// Peak level (dB) of every channel, numbered across streams in order, over
// the first `seconds` of the file. Used to leave silent camera inputs out.
async function channelPeaks(tools, file, streamChannels, seconds) {
  const peaks = [];
  for (let i = 0; i < streamChannels.length; i++) {
    let out = '';
    try {
      out = await new Promise((resolve, reject) => {
        const p = spawn(tools.ffmpeg, ['-v', 'info', '-nostdin', '-t', String(seconds || 300), '-i', file,
          '-map', `0:a:${i}`, '-af', 'astats=metadata=0', '-f', 'null', '-'], { windowsHide: true });
        let err = '';
        p.stderr.on('data', (c) => { err += c; });
        p.on('error', reject);
        p.on('close', () => resolve(err));
      });
    } catch (e) { /* treat as unknown */ }
    const perChannel = [];
    const re = /Channel: (\d+)[\s\S]*?Peak level dB: (-?inf|-?[\d.]+)/g;
    let m;
    while ((m = re.exec(out))) perChannel[Number(m[1]) - 1] = /inf/.test(m[2]) ? -Infinity : Number(m[2]);
    for (let c = 0; c < streamChannels[i]; c++) peaks.push(perChannel[c] == null ? null : perChannel[c]);
  }
  return peaks;
}

// Decode audio to mono 8 kHz and reduce to a log-energy envelope (dB) at
// FEATURE_RATE. The band-pass keeps the speech range so that camera mics and
// the recorder, which differ mostly at the extremes, look alike.
function decodeEnvelope(tools, file, onProgress, durationHint, stream) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error', '-nostdin', '-i', file, '-map', `0:a:${stream || 0}`,
      '-af', 'highpass=f=150,lowpass=f=3800',
      '-ac', '1', '-ar', String(DECODE_RATE), '-f', 'f32le', 'pipe:1',
    ];
    const p = spawn(tools.ffmpeg, args, { windowsHide: true });
    let cap = Math.max(1024, Math.ceil((durationHint || 60) * FEATURE_RATE) + 16);
    let env = new Float32Array(cap);
    let count = 0;
    let acc = 0, accN = 0;
    let leftover = Buffer.alloc(0);
    const errChunks = [];
    let lastReport = 0;

    p.stdout.on('data', (chunk) => {
      let buf = leftover.length ? Buffer.concat([leftover, chunk]) : chunk;
      const usable = buf.length - (buf.length % 4);
      for (let o = 0; o < usable; o += 4) {
        const s = buf.readFloatLE(o);
        acc += s * s;
        if (++accN === HOP) {
          if (count === cap) {
            cap *= 2;
            const grown = new Float32Array(cap);
            grown.set(env);
            env = grown;
          }
          env[count++] = 10 * Math.log10(acc / HOP + 1e-12);
          acc = 0; accN = 0;
        }
      }
      leftover = buf.subarray(usable);
      if (onProgress && durationHint && count - lastReport > FEATURE_RATE * 30) {
        lastReport = count;
        onProgress(Math.min(1, count / FEATURE_RATE / durationHint));
      }
    });
    p.stderr.on('data', (c) => errChunks.push(c));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg gagal membaca audio ${path.basename(file)}: ${Buffer.concat(errChunks).toString('utf8').slice(-400)}`));
        return;
      }
      resolve(env.slice(0, count));
    });
  });
}

module.exports = { locateTools, probe, decodeEnvelope, channelPeaks, FEATURE_RATE, DECODE_RATE };
