'use strict';
// Writes a sync plan as Final Cut Pro 7 XML (xmeml v4). Premiere Pro imports
// it as a ready sequence, and DaVinci Resolve can import it as a timeline too.


function rateOf(fps) {
  const table = [
    [23.976, 24, true], [24, 24, false], [25, 25, false], [29.97, 30, true],
    [30, 30, false], [47.952, 48, true], [48, 48, false], [50, 50, false],
    [59.94, 60, true], [60, 60, false], [119.88, 120, true], [120, 120, false],
  ];
  let best = table[2], bestErr = Infinity;
  for (const row of table) {
    const err = Math.abs(row[0] - fps);
    if (err < bestErr) { bestErr = err; best = row; }
  }
  const [, timebase, ntsc] = best;
  return { timebase, ntsc, exact: ntsc ? timebase * 1000 / 1001 : timebase };
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function pathUrl(p) {
  let norm = p.replace(/\\/g, '/');
  if (!norm.startsWith('/')) norm = '/' + norm; // Windows drive paths: /C:/...
  return 'file://localhost' + norm.split('/').map((seg) => encodeURIComponent(seg).replace(/%3A/gi, '%3a')).join('/');
}

const rateXml = (r) => `<rate><timebase>${r.timebase}</timebase><ntsc>${r.ntsc ? 'TRUE' : 'FALSE'}</ntsc></rate>`;

/**
 * options.cameraAudio: default for cameras: 'muted' (kept but disabled) |
 *   'on' | 'off'. A source's own `cameraAudio` wins, so a camera fed by a
 *   wireless lav can stay on while the others are muted.
 * options.stereoTracks: true (default) puts 2-channel sources on one stereo
 *   track; false splits every channel onto its own mono track.
 */
function buildFcp7Xml(plan, options) {
  const o = Object.assign({ cameraAudio: 'muted', stereoTracks: true }, options);
  const seqRate = rateOf(plan.sequence.fps || 25);
  const fr = (sec) => Math.round(sec * seqRate.exact);
  const files = plan.files;

  // Flatten placed items with frame-accurate positions; trim heads where two
  // clips of one device would collide after rounding.
  const placed = [];
  for (const seg of plan.segments) {
    for (const it of seg.items) {
      const f = files[it.file];
      const mediaLen = Math.floor(f.duration * seqRate.exact);
      const inSec = it.in || 0, outSec = it.out == null ? f.duration : it.out;
      const pieces = it.pieces || [{ in: inSec, duration: outSec - inSec, start: it.start + inSec }];
      const rows = pieces.map((pc) => ({
        it, f, seg, start: fr(pc.start), in: fr(pc.in), end: Math.min(mediaLen, fr(pc.in + pc.duration)),
      }));
      // Pieces of one clip continue the source without gaps; a piece is
      // stretched by a frame if rounding would leave a hole before the next.
      rows.forEach((row, j) => {
        const next = rows[j + 1];
        row.len = next ? Math.max(next.in - row.in, next.start - row.start) : row.end - row.in;
        placed.push(row);
      });
    }
  }
  const byDevice = new Map();
  for (const p of placed) {
    const k = `${p.f.device}|${p.f.lane || ''}`;
    if (!byDevice.has(k)) byDevice.set(k, []);
    byDevice.get(k).push(p);
  }
  for (const list of byDevice.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let k = 1; k < list.length; k++) {
      const prevEnd = list[k - 1].start + list[k - 1].len;
      const cut = prevEnd - list[k].start;
      if (cut > 0) { list[k].start += cut; list[k].in += cut; list[k].len -= cut; }
    }
  }
  const usable = placed.filter((p) => p.len > 0);

  // Track plan: one video track per camera (master first); audio tracks for
  // every recorder lane first, then each camera's own audio.
  const sources = plan.sources || [
    ...plan.cameras.map((c) => ({ key: c.key, label: c.label, kind: 'camera' })),
    { key: 'audio', label: 'Audio', kind: 'audio' },
  ];
  const usedFiles = new Set(usable.map((p) => p.f));
  const videoTracks = sources.filter((s) => s.kind === 'camera').map((s) => ({ key: s.key, clips: [] }));
  const audioGroups = [];
  const groupFor = (device, lane) => {
    const members = files.filter((f) => f.device === device && (f.lane || '') === lane && usedFiles.has(f));
    const ch = Math.max(0, ...members.map((f) => f.channels || 0));
    if (!ch) return;
    // Premiere (like FCP7) keeps a stereo clip as a pair of tracks, one per
    // channel, marked as the two "exploded" halves of one stereo track.
    // Writing stereo any other way makes Premiere drop the audio on import.
    const tracks = [];
    if (o.stereoTracks && ch === 2) {
      tracks.push({ type: 'Stereo', channels: [1], exploded: 0, total: 2, out: 1, clips: [] });
      tracks.push({ type: 'Stereo', channels: [2], exploded: 1, total: 2, out: 2, clips: [] });
    } else {
      for (let c = 1; c <= ch; c++) tracks.push({ type: 'Mono', channels: [c], exploded: 0, total: 1, out: 1, clips: [] });
    }
    audioGroups.push({ device, lane, tracks });
  };
  const lanesOf = (device) => {
    const lanes = [...new Set(files.filter((f) => f.device === device).map((f) => f.lane || ''))];
    const rank = (l) => (l === '' || /^(LR|MIX|ML|MR|MS)$/.test(l) ? 0 : 1);
    return lanes.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }));
  };
  for (const s of sources) if (s.kind === 'audio') for (const lane of lanesOf(s.key)) groupFor(s.key, lane);
  const camAudioMode = (key) => {
    const src = sources.find((s) => s.key === key);
    return (src && src.cameraAudio) || o.cameraAudio;
  };
  for (const s of sources) if (s.kind === 'camera' && camAudioMode(s.key) !== 'off') groupFor(s.key, '');
  const audioTracks = audioGroups.flatMap((g) => g.tracks);

  let clipSeq = 0;
  const fileIds = new Map();
  // The first clip that uses a file carries its full definition; later ones
  // refer to it by id.
  const fileDefined = new Set();
  const fileTag = (f) => {
    if (fileDefined.has(f.path)) return `<file id="${fileIds.get(f.path)}"/>`;
    fileDefined.add(f.path);
    return fileXml(f);
  };
  const fileXml = (f) => {
    if (!fileIds.has(f.path)) fileIds.set(f.path, `file-${fileIds.size + 1}`);
    const id = fileIds.get(f.path);
    const fRate = f.hasVideo && f.fps ? rateOf(f.fps) : seqRate;
    const dur = Math.round(f.duration * fRate.exact);
    let mediaXml = '';
    if (f.hasVideo) {
      mediaXml += `<video><samplecharacteristics>${rateXml(fRate)}<width>${f.width}</width><height>${f.height}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></video>`;
    }
    if (f.channels) {
      mediaXml += `<audio><samplecharacteristics><depth>16</depth><samplerate>${f.sampleRate || 48000}</samplerate></samplecharacteristics><channelcount>${f.channels}</channelcount></audio>`;
    }
    return `<file id="${id}"><name>${esc(f.name)}</name><pathurl>${esc(pathUrl(f.path))}</pathurl>${rateXml(fRate)}<duration>${dur}</duration><media>${mediaXml}</media></file>`;
  };

  // Build clip records first (so links can reference track/clip indices).
  for (const p of usable) {
    const label = p.it.status === 'unsynced' ? 'Rose' : p.it.status === 'review' ? 'Mango' : null;
    const parts = [];
    const vt = videoTracks.find((t) => t.key === p.f.device);
    if (vt && p.f.hasVideo) {
      const c = { id: `clipitem-${++clipSeq}`, p, kind: 'video', label, track: vt };
      vt.clips.push(c);
      parts.push(c);
    }
    const g = audioGroups.find((x) => x.device === p.f.device && x.lane === (p.f.lane || ''));
    if (g) {
      for (const t of g.tracks) {
        if (t.channels[0] > (p.f.channels || 0)) continue;
        const enabled = p.f.kind === 'audio' || camAudioMode(p.f.device) === 'on';
        const c = { id: `clipitem-${++clipSeq}`, p, kind: 'audio', label, track: t, channel: t.channels[0], enabled };
        t.clips.push(c);
        parts.push(c);
      }
    }
    for (const c of parts) c.group = parts;
  }
  for (const t of [...videoTracks, ...audioTracks]) {
    t.clips.sort((a, b) => a.p.start - b.p.start);
    t.clips.forEach((c, i) => { c.clipIndex = i + 1; });
  }
  videoTracks.forEach((t, i) => { t.index = i + 1; });
  audioTracks.forEach((t, i) => { t.index = i + 1; });

  const clipXml = (c) => {
    const { p } = c;
    const f = p.f;
    const links = c.group.length > 1
      ? c.group.map((g) => `<link><linkclipref>${g.id}</linkclipref><mediatype>${g.kind}</mediatype><trackindex>${g.track.index}</trackindex><clipindex>${g.clipIndex}</clipindex>${g.kind === 'audio' ? `<groupindex>1</groupindex>` : ''}</link>`).join('')
      : '';
    const enabled = c.kind === 'video' ? true : c.enabled;
    const durFrames = Math.floor(f.duration * seqRate.exact);
    const chanType = c.kind === 'audio' ? ` premiereChannelType="${c.track.type === 'Stereo' ? 'stereo' : 'mono'}"` : '';
    if (!fileIds.has(f.path)) fileIds.set(f.path, `file-${fileIds.size + 1}`);
    return `<clipitem id="${c.id}"${chanType}><masterclipid>master${fileIds.get(f.path)}</masterclipid><name>${esc(f.name)}</name><enabled>${enabled ? 'TRUE' : 'FALSE'}</enabled>` +
      `<duration>${durFrames}</duration>${rateXml(seqRate)}` +
      `<start>${p.start}</start><end>${p.start + p.len}</end><in>${p.in}</in><out>${p.in + p.len}</out>` +
      (c.kind === 'video' ? '<alphatype>none</alphatype><pixelaspectratio>square</pixelaspectratio><anamorphic>FALSE</anamorphic>' : '') +
      fileTag(f) +
      (c.kind === 'audio' ? `<sourcetrack><mediatype>audio</mediatype><trackindex>${c.channel}</trackindex></sourcetrack>` : '') +
      links +
      (c.label ? `<labels><label2>${c.label}</label2></labels>` : '') +
      `</clipitem>`;
  };

  const total = Math.max(1, ...usable.map((p) => p.start + p.len));
  const fmt = `<samplecharacteristics>${rateXml(seqRate)}<width>${plan.sequence.width}</width><height>${plan.sequence.height}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>`;

  const vXml = videoTracks.map((t) => `<track>${t.clips.map(clipXml).join('')}<enabled>TRUE</enabled><locked>FALSE</locked></track>`).join('');
  const aXml = audioTracks.map((t) => {
    const attr = ` currentExplodedTrackIndex="${t.exploded}" totalExplodedTrackCount="${t.total}" premiereTrackType="${t.type}"`;
    return `<track${attr}>${t.clips.map(clipXml).join('')}<enabled>TRUE</enabled><locked>FALSE</locked><outputchannelindex>${t.out}</outputchannelindex></track>`;
  }).join('');
  const outputs = '<outputs>' + [1, 2].map((i) => `<group><index>${i}</index><numchannels>1</numchannels><downmix>0</downmix><channel><index>${i}</index></channel></group>`).join('') + '</outputs>';

  const markers = plan.segments.map((s) => {
    const names = s.items.map((it) => files[it.file].name);
    const flagged = s.items.filter((it) => it.status !== 'ok').map((it) => files[it.file].name);
    const comment = names.join(', ') + (flagged.length ? ` | CEK: ${flagged.join(', ')}` : '');
    return `<marker><name>${esc(s.name)}</name><comment>${esc(comment)}</comment><in>${fr(s.start)}</in><out>-1</out></marker>`;
  }).join('');

  const tcFormat = seqRate.ntsc ? 'DF' : 'NDF';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4"><sequence id="sequence-1">` +
    `<name>${esc(plan.sequence.name)}</name><duration>${total}</duration>${rateXml(seqRate)}` +
    `<timecode>${rateXml(seqRate)}<string>00:00:00${seqRate.ntsc ? ';' : ':'}00</string><frame>0</frame><displayformat>${tcFormat}</displayformat></timecode>` +
    `<media><video><format>${fmt}</format>${vXml}</video>` +
    `<audio><numOutputChannels>2</numOutputChannels><format><samplecharacteristics><depth>16</depth><samplerate>${plan.sequence.sampleRate || 48000}</samplerate></samplecharacteristics></format>${outputs}${aXml}</audio></media>` +
    `${markers}</sequence></xmeml>\n`;
}

module.exports = { buildFcp7Xml, rateOf, pathUrl };
