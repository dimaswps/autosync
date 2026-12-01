'use strict';
// Turns pairwise matches into absolute positions, then cuts the result into
// segments. A segment is a stretch of time in which cameras were rolling;
// recorders that kept running between takes are trimmed to each segment.

class UnionFind {
  constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(i) { while (this.p[i] !== i) { this.p[i] = this.p[this.p[i]]; i = this.p[i]; } return i; }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra === rb) return false; this.p[ra] = rb; return true; }
}

function naturalCompare(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

// Recording order of clips inside one device (and lane). Camera clocks may
// be wrong in absolute terms, but one device's clips stay in order relative
// to each other, so creation time is used when every clip has one.
function rankWithinDevices(files) {
  const byDevice = new Map();
  for (const f of files) {
    const k = `${f.device}|${f.lane || ''}`;
    if (!byDevice.has(k)) byDevice.set(k, []);
    byDevice.get(k).push(f);
  }
  for (const list of byDevice.values()) {
    const allDated = list.every((f) => f.info.createdAt);
    list.sort((x, y) => {
      if (allDated && x.info.createdAt !== y.info.createdAt) return x.info.createdAt - y.info.createdAt;
      return naturalCompare(x.info.name, y.info.name);
    });
    list.forEach((f, i) => { f.rank = i; f.rankFrac = list.length > 1 ? i / (list.length - 1) : 0; });
  }
}

// Place every file of one connected group using a maximum spanning tree of
// the match graph (strongest matches decide positions).
function placeComponents(files, edges) {
  const uf = new UnionFind(files.length);
  const sorted = edges.slice().sort((x, y) => y.score - x.score);
  const tree = [];
  for (const e of sorted) if (uf.union(e.a, e.b)) tree.push(e);

  const adj = files.map(() => []);
  for (const e of tree) {
    adj[e.a].push({ to: e.b, off: e.offsetSec, edge: e });
    adj[e.b].push({ to: e.a, off: -e.offsetSec, edge: e });
  }
  const pos = new Array(files.length).fill(null);
  const parentEdge = new Array(files.length).fill(null);
  const comps = [];
  const order = files.map((_, i) => i).sort((i, j) => {
    const ai = files[i].kind === 'audio' ? 1 : 0, aj = files[j].kind === 'audio' ? 1 : 0;
    if (ai !== aj) return aj - ai;
    return files[j].info.duration - files[i].info.duration;
  });
  for (const root of order) {
    if (pos[root] !== null) continue;
    const members = [root];
    pos[root] = 0;
    const queue = [root];
    while (queue.length) {
      const u = queue.shift();
      for (const { to, off, edge } of adj[u]) {
        if (pos[to] !== null) continue;
        pos[to] = pos[u] + off;
        parentEdge[to] = edge;
        members.push(to);
        queue.push(to);
      }
    }
    comps.push(members);
  }
  return { pos, parentEdge, comps, tree };
}

// A device (lane) records one clip at a time, so two of its clips
// overlapping means one of them was matched to the wrong place.
function findDeviceOverlap(files, placement, toleranceSec) {
  for (const members of placement.comps) {
    const byDevice = new Map();
    for (const i of members) {
      const k = `${files[i].device}|${files[i].lane || ''}`;
      if (!byDevice.has(k)) byDevice.set(k, []);
      byDevice.get(k).push(i);
    }
    for (const list of byDevice.values()) {
      list.sort((x, y) => placement.pos[x] - placement.pos[y]);
      for (let k = 1; k < list.length; k++) {
        const prev = list[k - 1], cur = list[k];
        const overlap = placement.pos[prev] + files[prev].info.duration - placement.pos[cur];
        if (overlap > toleranceSec) return [prev, cur, overlap];
      }
    }
  }
  return null;
}

// Merge [start, end] intervals that touch or are closer than `gap`.
function clusterIntervals(intervals, gap) {
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + gap) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

function solve(files, edges, opts) {
  const o = Object.assign({
    gapSec: 3,
    mergeGapSec: 2,          // camera pauses shorter than this stay one segment
    minItemSec: 1,           // ignore slivers of a clip inside a segment
    overlapToleranceSec: 1,
    consistencyToleranceSec: 0.1,
    isStrong: () => true,
    labelOf: (d) => d,
  }, opts);
  // Which device decides segment order: the main camera first.
  const priority = o.devicePriority || [...new Set(files.map((f) => f.device))];
  const warnings = [];
  rankWithinDevices(files);

  let active = edges.slice();
  let placement = placeComponents(files, active);
  const suspects = new Set();
  for (let iter = 0; iter < 50; iter++) {
    const clash = findDeviceOverlap(files, placement, o.overlapToleranceSec);
    if (!clash) break;
    const [x, y, ov] = clash;
    // Drop the weaker of the two placements and re-solve; the clip may still
    // land correctly through its other matches.
    const ex = placement.parentEdge[x], ey = placement.parentEdge[y];
    const candidates = [ex, ey].filter((e) => e && !e.sibling);
    if (!candidates.length) break;
    const weakest = candidates.reduce((m, e) => (e.score < m.score ? e : m));
    const loser = weakest === ex ? x : y;
    suspects.add(loser);
    warnings.push(`${files[x].info.name} dan ${files[y].info.name} (${o.labelOf(files[x].device)}) tumpang tindih ${ov.toFixed(1)} dtk; pencocokan ${files[loser].info.name} yang lebih lemah dibuang.`);
    active = active.filter((e) => e !== weakest);
    placement = placeComponents(files, active);
  }

  // Matches that were not used for placement must agree with the result.
  const inTree = new Set(placement.tree);
  for (const e of active) {
    if (inTree.has(e) || e.sibling) continue;
    const { pos } = placement;
    if (pos[e.a] === null || pos[e.b] === null) continue;
    const err = pos[e.b] - pos[e.a] - e.offsetSec;
    if (Math.abs(err) > o.consistencyToleranceSec) {
      suspects.add(e.a); suspects.add(e.b);
      warnings.push(`Selisih ${Math.round(err * 1000)} ms antara ${files[e.a].info.name} dan ${files[e.b].info.name}; cek sync kedua klip ini.`);
    }
  }

  // Fine timing: positions and clock drift fitted jointly over all matches
  // (see timing.js). Lanes of a multitrack take follow their representative.
  let rate = new Array(files.length).fill(0);
  let drift = [];
  if (o.refine) {
    const fit = o.refine(placement, active.filter((e) => !e.sibling));
    if (fit) {
      placement.pos = fit.pos;
      rate = fit.rate;
      drift = fit.drift || [];
      files.forEach((f, i) => {
        if (f.sibling != null && placement.pos[f.sibling] != null) {
          placement.pos[i] = placement.pos[f.sibling];
          rate[i] = rate[f.sibling];
        }
      });
    }
  }

  const statusOf = (i) => {
    const pe = placement.parentEdge[i];
    if (suspects.has(i)) return 'review';
    if (pe && pe.sibling) return statusOf(pe.a);
    return pe && !o.isStrong(pe) ? 'review' : 'ok';
  };
  const itemFor = (i, windowStart) => {
    const pe = placement.parentEdge[i];
    const q = pe && pe.sibling ? placement.parentEdge[pe.a] : pe; // a lane inherits its take's match
    return {
      file: i,
      offset: placement.pos[i] - windowStart, // where the file's first sample sits in the segment
      score: q ? q.score : null,
      r: q ? q.r : null,
      uniqueness: q ? 1 - q.runnerUp / q.score : null,
      // File time t sits at segment start + offset + t + b*t (clock drift).
      timing: rate[i] ? { a: 0, b: rate[i] } : null,
      status: statusOf(i),
    };
  };

  const segments = [];
  const unsynced = [];
  const used = new Set();
  for (const members of placement.comps) {
    const devices = new Set(members.map((i) => files[i].device));
    if (devices.size === 1) { unsynced.push(...members); continue; }
    const iv = (i) => [placement.pos[i], placement.pos[i] + files[i].info.duration];
    const camMembers = members.filter((i) => files[i].kind === 'camera');
    const windows = clusterIntervals((camMembers.length ? camMembers : members).map(iv), o.mergeGapSec);

    let compKey = 1;
    for (const d of priority) {
      const ranks = members.filter((i) => files[i].device === d).map((i) => files[i].rankFrac);
      if (ranks.length) { compKey = Math.min(...ranks); break; }
    }

    for (const [ws, we] of windows) {
      const items = [];
      for (const i of members) {
        const [s, e] = iv(i);
        const inSec = Math.max(0, ws - s);
        const outSec = Math.min(files[i].info.duration, we - s);
        if (outSec - inSec < o.minItemSec) continue;
        const it = itemFor(i, ws);
        it.in = inSec;
        it.out = outSec;
        items.push(it);
        used.add(i);
      }
      if (!items.some((it) => files[it.file].kind === 'audio')) {
        warnings.push(`Satu segmen tidak punya audio recorder (${items.map((it) => files[it.file].info.name).join(', ')}).`);
      }
      segments.push({ items, duration: we - ws, key: compKey, origin: ws });
    }
  }
  for (const members of placement.comps) {
    for (const i of members) {
      if (!used.has(i) && !unsynced.includes(i)) {
        warnings.push(`${files[i].info.name} tersinkron, tapi direkam saat tidak ada kamera yang merekam; tidak dimasukkan ke timeline.`);
      }
    }
  }
  segments.sort((x, y) => x.key - y.key || x.origin - y.origin);

  // Inside a device, clip order on the timeline should follow recording order.
  const lanesSeen = new Set(files.map((f) => `${f.device}|${f.lane || ''}`));
  for (const k of lanesSeen) {
    const placed = [];
    segments.forEach((s, si) => s.items.forEach((it) => {
      const f = files[it.file];
      if (`${f.device}|${f.lane || ''}` === k) placed.push({ si, off: it.offset, f, it });
    }));
    placed.sort((x, y) => x.si - y.si || x.off - y.off);
    for (let j = 1; j < placed.length; j++) {
      if (placed[j].f.rank < placed[j - 1].f.rank) {
        placed[j].it.status = 'review';
        warnings.push(`Urutan ${placed[j].f.info.name} tidak sesuai urutan rekam ${o.labelOf(placed[j].f.device)}; cek apakah segmennya benar.`);
      }
    }
  }

  let cursor = 0;
  segments.forEach((s, i) => {
    s.index = i + 1;
    s.name = `Segmen ${String(i + 1).padStart(2, '0')}`;
    s.start = cursor;
    for (const it of s.items) it.start = s.start + it.offset;
    cursor = s.start + s.duration + o.gapSec;
  });

  // Clips that matched nothing go after the last segment, one after another
  // on their own track, so nothing provided is silently dropped. Lanes of one
  // multitrack take stay together.
  if (unsynced.length) {
    const start = cursor;
    const cursors = new Map();
    const items = [];
    // Representatives first, so their lanes can follow them.
    unsynced.sort((x, y) => (files[x].sibling != null) - (files[y].sibling != null) || files[x].rank - files[y].rank);
    const placedAt = new Map();
    for (const i of unsynced) {
      const f = files[i];
      const d = f.device;
      let t;
      if (f.sibling != null && placedAt.has(f.sibling)) t = placedAt.get(f.sibling);
      else {
        t = cursors.has(d) ? cursors.get(d) : start;
        cursors.set(d, t + f.info.duration + o.gapSec);
        warnings.push(`${f.info.name} tidak cocok dengan file lain; ditaruh di bagian "Tidak tersinkron".`);
      }
      placedAt.set(i, t);
      items.push({ file: i, start: t, offset: t - start, in: 0, out: f.info.duration, status: 'unsynced', score: null, r: null });
    }
    const end = Math.max(...[...cursors.values()]);
    segments.push({ index: segments.length + 1, name: 'Tidak tersinkron', start, duration: end - start, items, unsynced: true });
  }

  return { segments, warnings, drift };
}

module.exports = { solve, naturalCompare, clusterIntervals };
