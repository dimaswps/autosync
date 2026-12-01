'use strict';
// AutoSync engine entry point. Host-agnostic: the Premiere panel, the CLI
// and (later) the Resolve integration all call runSync() and then hand the
// resulting plan to their own timeline writer.

const media = require('./media');
const { prepareFeature, matchPair } = require('./match');
const { solve } = require('./solve');
const { groupMultitrack } = require('./groups');
const { scanFolder } = require('./scan');
const { buildFcp7Xml } = require('./xml-fcp7');
const { fitTiming } = require('./timing');
const update = require('./update');

const DEFAULTS = {
  // A match is accepted on significance and uniqueness. Wrong pairs score
  // low and have a runner-up nearly as good; noisy-but-right pairs can have
  // a modest r yet still a single, clear peak.
  minR: 0.1,
  minScore: 8,           // significance (grows with overlap length)
  maxRunnerUpRatio: 0.6, // best other position must be clearly weaker
  strongR: 0.4,          // below these a placed clip is flagged for review
  strongRunnerUpRatio: 0.5,
  minOverlapSec: 8,
  gapSec: 3,             // empty space between segments on the timeline
  correctDrift: true,    // fit clock drift and split long drifting clips so sync holds to the end
  fineTiming: true,      // re-measure every match in windows for sub-frame positions
};

// Timeline pieces for the part [it.in, it.out] of one placed file. With
// measured drift (it.timing: file time t sits at offset + t + a + b*t) the
// part is cut into pieces short enough that each stays within half a frame,
// and each piece is positioned by the drift line at its middle.
function piecesFor(item, fps) {
  const span = item.out - item.in;
  const tm = item.timing;
  const dev = (t) => (tm ? tm.a + tm.b * t : 0);
  // Cut only when drift is big enough to see: each piece may be off by up to
  // one frame at its ends (aligned at its middle). Under two frames of total
  // drift the clip stays whole.
  const n = tm ? Math.min(400, Math.max(1, Math.ceil(Math.abs(tm.b) * span / (2 / fps)))) : 1;
  const len = span / n;
  const pieces = [];
  for (let j = 0; j < n; j++) {
    const t0 = item.in + j * len;
    pieces.push({ in: t0, duration: len, start: item.start + t0 + dev(t0 + len / 2) });
  }
  return pieces;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function accept(m, o) {
  return m && m.r >= o.minR && m.score >= o.minScore && m.runnerUp <= o.maxRunnerUpRatio * m.score;
}

// Older callers pass { cameras, audio }; convert to the general source list.
function normalizeSources(input) {
  if (input.sources) return { sources: input.sources, master: input.master || null };
  const sources = (input.cameras || []).map((c) => ({ key: c.key, label: c.label || c.key, kind: 'camera', files: c.files || [] }));
  if (input.audio && input.audio.files && input.audio.files.length) {
    sources.push({ key: 'audio', label: 'Audio', kind: 'audio', files: input.audio.files });
  }
  return { sources, master: sources[0] ? sources[0].key : null };
}

/**
 * @param {object} input
 *   sources: [{ key, label, kind: 'camera'|'audio', files: [path] }]
 *   master:  key of the main camera (gets V1 and decides segment order)
 *   toolDirs: extra folders to look for ffmpeg/ffprobe
 *   options: overrides for DEFAULTS
 *   sequence: { name, fps, width, height }
 * @param {(ev: {stage: string, message: string, progress?: number}) => void} onProgress
 */
async function runSync(input, onProgress) {
  const o = Object.assign({}, DEFAULTS, input.options || {});
  const log = (stage, message, progress) => onProgress && onProgress({ stage, message, progress });

  const tools = media.locateTools(input.toolDirs);
  if (!tools) throw new Error('ffmpeg/ffprobe tidak ditemukan. Pasang ffmpeg atau isi folder ffmpeg di pengaturan.');

  let { sources, master } = normalizeSources(input);
  sources = sources.filter((s) => s.files && s.files.length && s.kind !== 'ignore');
  const cams = sources.filter((s) => s.kind === 'camera');
  if (!cams.length) throw new Error('Butuh minimal satu sumber kamera.');
  if (!cams.some((s) => s.key === master)) master = cams[0].key;
  // Master camera first, then the other cameras, then recorders.
  sources = [cams.find((s) => s.key === master), ...cams.filter((s) => s.key !== master), ...sources.filter((s) => s.kind === 'audio')];
  const labelOf = (key) => (sources.find((s) => s.key === key) || {}).label || key;

  const files = [];
  for (const s of sources) for (const p of s.files) files.push({ device: s.key, kind: s.kind, path: p });

  // 1. Probe
  for (let i = 0; i < files.length; i++) {
    log('probe', `Membaca info ${i + 1}/${files.length}`, i / files.length);
    files[i].info = await media.probe(tools, files[i].path);
  }
  const silent = files.filter((f) => !f.info.hasAudio);
  if (silent.length) {
    throw new Error(`${silent.map((f) => f.info.name).slice(0, 5).join(', ')} tidak punya audio. Semua file butuh audio untuk sync.`);
  }
  const groups = groupMultitrack(files);

  // Cameras that record each input as its own stream (Sony: 4 mono
  // streams) usually have some inputs unused. Listen to the first clips of
  // each such camera and keep only channels with sound, so the timeline gets
  // the talent mics and no silent tracks.
  for (const src of sources) {
    const own = files.filter((f) => f.device === src.key && f.info.streamChannels.length > 1);
    if (!own.length) continue;
    log('probe', `Memeriksa channel audio ${src.label}`, 1);
    const live = new Set();
    for (const f of own.slice(0, 2)) {
      const peaks = await media.channelPeaks(tools, f.path, f.info.streamChannels, 300);
      peaks.forEach((db, i) => { if (db != null && db > -60) live.add(i + 1); });
    }
    for (const f of own) {
      const all = Array.from({ length: f.info.channels }, (_, i) => i + 1);
      const keep = all.filter((c) => live.has(c));
      f.info.activeChannels = keep.length ? keep : all;
    }
  }
  const reps = files.map((f, i) => i).filter((i) => files[i].sibling == null);

  // 2. Decode envelopes of the files that get matched. Lanes of a
  // multitrack take ride along with their representative.
  const totalDur = reps.reduce((s, i) => s + files[i].info.duration, 0) || 1;
  let doneDur = 0;
  for (const i of reps) {
    const f = files[i];
    log('decode', `Menganalisis audio ${f.info.name}`, doneDur / totalDur);
    // Match on the first channel that has sound (its stream, for multi-stream files).
    let stream = 0;
    if (f.info.activeChannels && f.info.streamChannels.length > 1) {
      let seen = 0;
      const first = f.info.activeChannels[0];
      stream = f.info.streamChannels.findIndex((n) => (seen += n) >= first);
    }
    const env = await media.decodeEnvelope(tools, f.path, (p) => {
      log('decode', `Menganalisis audio ${f.info.name}`, (doneDur + p * f.info.duration) / totalDur);
    }, f.info.duration, Math.max(0, stream));
    f.feature = prepareFeature(env);
    doneDur += f.info.duration;
    await tick();
  }

  // 3. Pairwise matching. Cameras hear everyone in the room, so every
  // recorder take is matched against every camera clip. Clips left without a
  // partner then get a second chance against other devices of any kind.
  const edges = [];
  const camIdx = reps.filter((i) => files[i].kind === 'camera');
  const audioIdx = reps.filter((i) => files[i].kind === 'audio');
  const tried = new Set();
  const matchOne = (a, b) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (tried.has(key)) return;
    tried.add(key);
    const m = matchPair(files[a].feature, files[b].feature, o);
    if (!accept(m, o)) return;
    // The correlation peak is an average over the overlap, so it describes
    // the alignment at the overlap's middle. Remember where that is (in each
    // file's own time) so drift found later can restate the offset exactly.
    const durA = files[a].info.duration, durB = files[b].info.duration;
    const lo = Math.max(0, -m.offsetSec), hi = Math.min(durB, durA - m.offsetSec);
    const midB = (lo + hi) / 2;
    edges.push({
      a, b, offsetSec: m.offsetSec, rawOffset: m.offsetSec, midB, midA: midB + m.offsetSec,
      r: m.r, score: m.score, runnerUp: m.runnerUp, overlapSec: m.overlapSec,
    });
  };
  const runPairs = async (pairs, label) => {
    for (let k = 0; k < pairs.length; k++) {
      const [a, b] = pairs[k];
      log('match', `${label}: ${files[b].info.name} ↔ ${files[a].info.name}`, k / pairs.length);
      matchOne(a, b);
      if (k % 4 === 3) await tick();
    }
  };

  const first = [];
  for (const a of audioIdx) for (const c of camIdx) first.push([a, c]);
  await runPairs(first, 'Mencocokkan');

  const linked = () => new Set(edges.flatMap((e) => [e.a, e.b]));
  const l1 = linked();
  const orphans = reps.filter((i) => !l1.has(i));
  if (orphans.length) {
    const extra = [];
    for (const x of orphans) for (const y of reps) {
      if (y !== x && files[y].device !== files[x].device) extra.push([y, x]);
    }
    await runPairs(extra, 'Mencari pasangan lain');
  }

  // Lanes of a multitrack take are fixed to their representative.
  files.forEach((f, i) => {
    if (f.sibling != null) edges.push({ a: f.sibling, b: i, offsetSec: 0, r: 1, score: 1e9, runnerUp: 0, sibling: true });
  });

  const masterFile = files.find((f) => f.device === master && f.info.hasVideo) || files.find((f) => f.info.hasVideo);
  const seqFps = (input.sequence && input.sequence.fps) || (masterFile && masterFile.info.fps) || 25;

  // 4. Solve positions and segments; positions and clock drift are fitted
  // jointly from windowed re-measurements of every match (timing.js).
  log('solve', 'Menyusun segmen dan mengukur drift', 1);
  const { segments, warnings, drift } = solve(files, edges, {
    gapSec: o.gapSec,
    isStrong: (e) => e.r >= o.strongR && e.runnerUp <= o.strongRunnerUpRatio * e.score,
    devicePriority: sources.map((s) => s.key),
    labelOf,
    refine: o.correctDrift || o.fineTiming
      ? (placement, active) => fitTiming(files, placement.comps, active, placement.pos, seqFps)
      : null,
  });
  for (const d of drift) {
    const f = files[d.file];
    const ms = Math.abs(d.ppm * 1e-6 * f.info.duration) * 1000;
    warnings.push(`${f.info.name} drift ${Math.round(ms)} ms sepanjang klip (${Math.abs(d.ppm).toFixed(0)} ppm, jam ${d.ppm > 0 ? 'lebih lambat' : 'lebih cepat'}); dikoreksi dengan memotong klip jadi beberapa bagian.`);
  }
  for (const s of segments) for (const it of s.items) it.pieces = piecesFor(it, seqFps);

  // Frame size follows the master camera as it is meant to be seen: a clip
  // shot vertically is stored landscape with a 90/270 rotation flag, and
  // Premiere shows it upright, so the sequence must be portrait too.
  // sequence.orientation 'portrait' / 'landscape' overrides the detection.
  let width = masterFile ? masterFile.info.width : 1920;
  let height = masterFile ? masterFile.info.height : 1080;
  if (masterFile && (masterFile.info.rotation === 90 || masterFile.info.rotation === 270)) [width, height] = [height, width];
  const orient = (input.sequence && input.sequence.orientation) || 'auto';
  if ((orient === 'portrait' && width > height) || (orient === 'landscape' && height > width)) [width, height] = [height, width];
  const seq = Object.assign({ name: 'SYNC', fps: seqFps, sampleRate: 48000 }, input.sequence || {}, { width, height });
  delete seq.orientation;

  return {
    sequence: seq,
    master,
    sources: sources.map((s) => ({ key: s.key, label: s.label, kind: s.kind, cameraAudio: s.cameraAudio || null })),
    files: files.map((f) => ({ device: f.device, kind: f.kind, lane: f.lane, sibling: f.sibling, ...f.info })),
    segments,
    warnings: [...new Set(warnings)],
    stats: { files: files.length, matched: reps.length, multitrackTakes: groups, matches: edges.filter((e) => !e.sibling).length },
  };
}

module.exports = {
  runSync, buildFcp7Xml, scanFolder, DEFAULTS, locateTools: media.locateTools,
  checkForUpdate: update.checkForUpdate, applyUpdate: update.applyUpdate, readInstalledVersion: update.readInstalledVersion,
};
