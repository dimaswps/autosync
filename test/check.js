#!/usr/bin/env node
'use strict';
// Runs the engine on a synthetic shoot and checks the result against
// truth.json. Two layouts are supported:
//   gen_synthetic.py  flat folder, truth = { file: {device, take, world_start} }
//   gen_multi.py      folder tree, truth = { scan: true, sources, files }; the
//                     sources are found with the folder scanner, as in the panel.
// Checks: every segment holds one take, every clip sits within half a frame
// of its true position, segments are in shooting order, only unrelated clips
// end up unsynced, and drift-corrected clips are still in sync at their end.
const fs = require('fs');
const path = require('path');
const { runSync, buildFcp7Xml, scanFolder } = require('../core');

const dir = process.argv[2];
const raw = JSON.parse(fs.readFileSync(path.join(dir, 'truth.json'), 'utf8'));
const truth = raw.scan ? raw.files : raw;
let fails = 0;
const fail = (m) => { fails++; console.log('FAIL ' + m); };

function inputFromScan() {
  const scanned = scanFolder(path.join(dir, raw.root));
  const found = Object.fromEntries(scanned.sources.map((s) => [s.label, s.kind]));
  for (const [label, kind] of Object.entries(raw.sources)) {
    if (found[label] !== kind) fail(`scan: sumber "${label}" seharusnya ${kind}, terdeteksi ${found[label] || 'tidak ada'}`);
  }
  if (Object.keys(found).length !== Object.keys(raw.sources).length) fail(`scan: ${Object.keys(found).length} sumber, seharusnya ${Object.keys(raw.sources).length}`);
  const master = scanned.sources.find((s) => s.key === scanned.master);
  if (!master || master.label !== raw.master) fail(`scan: master terdeteksi ${master && master.label}`);
  console.log(`Scan: ${scanned.sources.map((s) => `${s.label} (${s.kind}, ${s.files.length})`).join(' · ')}`);
  // Shuffle files inside each source: the engine must not rely on order.
  for (const s of scanned.sources) s.files.sort(() => Math.random() - 0.5);
  return { sources: scanned.sources, master: scanned.master };
}

function inputFlat() {
  const byDevice = { master: [], sideA: [], sideB: [], audio: [] };
  for (const n of Object.keys(truth).sort(() => Math.random() - 0.5)) byDevice[truth[n].device].push(path.join(dir, n));
  return {
    cameras: [
      { key: 'master', label: 'Master', files: byDevice.master },
      { key: 'sideA', label: 'Side A', files: byDevice.sideA },
      { key: 'sideB', label: 'Side B', files: byDevice.sideB },
    ],
    audio: { files: byDevice.audio },
  };
}

(async () => {
  const t0 = Date.now();
  const plan = await runSync(raw.scan ? inputFromScan() : inputFlat());
  const fps = plan.sequence.fps || 29.97;
  const halfFrame = 0.5 / fps;
  const segTakes = [];
  for (const s of plan.segments) {
    const items = s.items.map((it) => ({ it, f: plan.files[it.file], t: truth[plan.files[it.file].name] }));
    if (s.unsynced) {
      for (const x of items) if (x.t.take !== 9) fail(`${x.f.name} tidak tersinkron padahal seharusnya bisa`);
      continue;
    }
    // take 0 = a recorder that kept rolling across takes; it may appear anywhere.
    const takes = new Set(items.map((x) => x.t.take).filter((t) => t !== 0));
    if (takes.size !== 1) fail(`${s.name} mencampur take ${[...takes]}`);
    segTakes.push([...takes][0]);
    const ref = items.find((x) => x.t.drift_ppm === 0 || x.t.drift_ppm == null) || items[0];
    let worst = 0;
    for (const x of items) {
      const ppm = x.t.drift_ppm || 0;
      // Compare the middle of the part used in this segment, where drift matters least.
      const pcs = x.it.pieces;
      const mid = pcs[Math.floor(pcs.length / 2)];
      const tm = mid.in + mid.duration / 2;
      const got = (mid.start - s.start) + (tm - mid.in);
      const want = (x.t.world_start - ref.t.world_start) + tm * (1 + ppm * 1e-6) + ref.it.offset;
      const err = got - want;
      worst = Math.max(worst, Math.abs(err));
      if (Math.abs(err) > halfFrame) fail(`${s.name} ${x.f.name} meleset ${(err * 1000).toFixed(1)} ms`);
      // And the end of the last piece, which drift affects most.
      const last = pcs[pcs.length - 1];
      const te = last.in + last.duration;
      const gotEnd = (last.start - s.start) + last.duration;
      const wantEnd = (x.t.world_start - ref.t.world_start) + te * (1 + ppm * 1e-6) + ref.it.offset;
      // Drift pieces are aligned at their middle, so an end may be off by up to
      // one frame (clips are only cut when total drift exceeds two frames).
      if (Math.abs(gotEnd - wantEnd) > 2 * halfFrame) fail(`${s.name} ${x.f.name} ujungnya meleset ${((gotEnd - wantEnd) * 1000).toFixed(1)} ms`);
    }
    const review = items.filter((x) => x.it.status !== 'ok').map((x) => x.f.name);
    console.log(`${s.name}: take ${[...takes]} · ${items.length} klip · error maks ${(worst * 1000).toFixed(1)} ms` + (review.length ? ` · perlu dicek: ${review.join(', ')}` : ''));
  }
  if (segTakes.join() !== segTakes.slice().sort((a, b) => a - b).join()) fail(`urutan segmen ${segTakes} bukan urutan syuting`);
  const placed = new Set(plan.segments.flatMap((s) => s.items.map((it) => plan.files[it.file].name)));
  for (const n of Object.keys(truth)) if (!placed.has(n)) fail(`${n} hilang dari timeline`);
  const xml = buildFcp7Xml(plan);
  if (!xml.includes('<xmeml version="4">')) fail('XML tidak valid');
  fs.writeFileSync(path.join(dir, 'check.xml'), xml);
  for (const w of plan.warnings) console.log('  peringatan: ' + w);
  console.log(`\n${((Date.now() - t0) / 1000).toFixed(1)} dtk · ${plan.stats.files} file · ${plan.stats.matched} dicocokkan · ${plan.stats.multitrackTakes} take multitrack`);
  console.log(fails ? `${fails} GAGAL` : 'SEMUA LULUS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
