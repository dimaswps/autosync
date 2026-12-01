#!/usr/bin/env node
'use strict';
// Command-line runner for the AutoSync engine.
//
//   node cli/autosync.js --folder "/Volumes/SSD/Shoot/Footage" --out timeline.xml
//   node cli/autosync.js --master a.mp4 b.mp4 --sideA c.mp4 --audio t1.wav --out timeline.xml
//
// Extra flags: --plan plan.json  --name "Nama sequence"  --cam-audio-on "Side A,CAM A"

const fs = require('fs');
const path = require('path');
const { runSync, buildFcp7Xml, scanFolder } = require('../core');

function parseArgs(argv) {
  const out = {};
  let key = null;
  for (const a of argv) {
    if (a.startsWith('--')) { key = a.slice(2); if (!(key in out)) out[key] = []; continue; }
    if (key) out[key].push(a);
  }
  return out;
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out || !args.out.length) {
    console.error('Pakai: node cli/autosync.js --folder <folder footage> --out timeline.xml [--plan plan.json] [--name "Nama"] [--cam-audio-on "Side A,CAM A"]');
    console.error('   atau: node cli/autosync.js --master ... --sideA ... --sideB ... --audio ... --out timeline.xml');
    process.exit(2);
  }
  let input;
  if (args.folder && args.folder.length) {
    const scanned = scanFolder(args.folder.join(' '));
    const on = new Set(((args['cam-audio-on'] || []).join(' ')).split(',').map((s) => s.trim()).filter(Boolean));
    console.log('Sumber terdeteksi:');
    for (const s of scanned.sources) {
      console.log(`  ${s.key === scanned.master ? '★' : ' '} ${s.kind === 'camera' ? 'kamera  ' : 'recorder'} ${s.label} (${s.files.length} file)`);
    }
    for (const n of scanned.notes) console.log('  · ' + n);
    input = {
      sources: scanned.sources.map((s) => Object.assign({}, s, { cameraAudio: on.has(s.label) ? 'on' : 'muted' })),
      master: scanned.master,
    };
  } else {
    const cams = ['master', 'sideA', 'sideB', 'sideC', 'sideD'].filter((k) => args[k] && args[k].length);
    input = {
      sources: [
        ...cams.map((k) => ({ key: k, label: k, kind: 'camera', files: args[k] })),
        ...(args.audio && args.audio.length ? [{ key: 'audio', label: 'Audio', kind: 'audio', files: args.audio }] : []),
      ],
      master: cams[0],
    };
  }
  if (args.name && args.name.length) input.sequence = { name: args.name.join(' ') };

  const t0 = Date.now();
  let last = '';
  const plan = await runSync(input, (ev) => {
    const line = `[${ev.stage}] ${ev.message}`;
    if (line !== last && process.stderr.isTTY) { process.stderr.write('\r\x1b[K' + line.slice(0, 100)); last = line; }
  });
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');

  fs.writeFileSync(args.out[0], buildFcp7Xml(plan));
  if (args.plan && args.plan.length) fs.writeFileSync(args.plan[0], JSON.stringify(plan, null, 2));

  const labelOf = (k) => (plan.sources.find((s) => s.key === k) || {}).label || k;
  console.log(`\nSelesai dalam ${((Date.now() - t0) / 1000).toFixed(1)} dtk · ${plan.stats.files} file · ${plan.stats.matches} kecocokan`);
  for (const s of plan.segments) {
    console.log(`\n${s.name}  (mulai ${s.start.toFixed(2)} dtk, durasi ${s.duration.toFixed(1)} dtk)`);
    for (const it of s.items) {
      const f = plan.files[it.file];
      if (f.sibling != null) continue;
      const r = it.r == null ? '  - ' : it.r.toFixed(2);
      console.log(`  ${labelOf(f.device).padEnd(16).slice(0, 16)} ${f.name.padEnd(26)} r ${r}  ${it.status}`);
    }
  }
  if (plan.warnings.length) {
    console.log('\nPeringatan:');
    for (const w of plan.warnings) console.log('  - ' + w);
  }
  console.log(`\nXML: ${path.resolve(args.out[0])}`);
})().catch((e) => { console.error('Gagal:', e.message); process.exit(1); });
