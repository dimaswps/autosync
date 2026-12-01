'use strict';
// Joint timing fit. Every matched pair of files is re-measured in windows
// along its overlap; each window says "file A at time tA heard the same
// sound as file B at time tB". With an unknown start p and clock rate error
// rho per file, each window gives one linear equation:
//
//     p_A + (1 + rho_A) * tA  =  p_B + (1 + rho_B) * tB
//
// Solving all of them together (robust least squares, one recorder fixed as
// the reference clock) gives every file its position and its drift at once,
// so a drifting clip that links two groups can no longer shift either group.

const { FEATURE_RATE } = require('./media');

function ncc(a, aStart, b, bStart, len) {
  let dot = 0, ea = 0, eb = 0;
  for (let i = 0; i < len; i++) {
    const x = a[aStart + i], y = b[bStart + i];
    dot += x * y; ea += x * x; eb += y * y;
  }
  return ea > 0 && eb > 0 ? dot / Math.sqrt(ea * eb) : 0;
}

// Window measurements for one pair. `off` = where B's time 0 sits in A's
// time, from the coarse match. Returns [{ tA, tB, w }].
function measurePair(fa, fb, off, o) {
  const a = fa.feature, b = fb.feature;
  const durA = a.length / FEATURE_RATE, durB = b.length / FEATURE_RATE;
  const lo = Math.max(0, -off), hi = Math.min(durB, durA - off);
  const span = hi - lo;
  if (span < o.minWindowSec) return [];
  const winSec = Math.min(o.windowSec, span);
  const W = Math.round(winSec * FEATURE_RATE);
  const search = Math.round(o.searchSec * FEATURE_RATE);
  const step = Math.max(o.stepSec, (span - winSec) / o.maxWindows);
  const out = [];
  for (let tb = lo; tb + winSec <= hi + 1e-9; tb += step) {
    const bStart = Math.round(tb * FEATURE_RATE);
    const guess = Math.round((tb + off) * FEATURE_RATE);
    let best = -Infinity, bestD = 0;
    const rs = new Map();
    for (let d = -search; d <= search; d++) {
      const s = guess + d;
      if (s < 0 || s + W > a.length || bStart + W > b.length) continue;
      const r = ncc(a, s, b, bStart, W);
      rs.set(d, r);
      if (r > best) { best = r; bestD = d; }
    }
    if (!(best >= o.minR)) continue;
    let frac = 0;
    if (rs.has(bestD - 1) && rs.has(bestD + 1)) {
      const y0 = rs.get(bestD - 1), y2 = rs.get(bestD + 1);
      const den = y0 - 2 * best + y2;
      if (den < 0) frac = Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den));
    }
    const mid = winSec / 2;
    out.push({ tB: tb + mid, tA: (guess + bestD + frac) / FEATURE_RATE + mid, w: best * best });
  }
  return out;
}

// Solve the normal equations M x = v (small dense system) by Gaussian
// elimination with partial pivoting.
function solveLinear(M, v) {
  const n = v.length;
  const A = M.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (!f) continue;
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[n] / row[i]);
}

/**
 * @param files   engine file records (.feature, .info, .kind)
 * @param comps   arrays of file indices (connected groups)
 * @param edges   accepted, non-sibling edges { a, b, offsetSec } (b starts at a-time offsetSec)
 * @param pos     initial positions from the spanning tree (seconds)
 * @param fps     sequence frame rate
 * @returns { pos: number[], rate: number[] } refined in place of the input
 */
function fitTiming(files, comps, edges, pos, fps, opts) {
  const o = Object.assign({
    windowSec: 60, stepSec: 30, maxWindows: 60, minWindowSec: 10, searchSec: 0.15, minR: 0.12,
    minRateSec: 180, huberSec: 0.005,
  }, opts);
  const newPos = pos.slice();
  const rate = new Array(files.length).fill(0);
  const report = [];

  for (const members of comps) {
    const nodes = members.filter((i) => files[i].feature);
    if (nodes.length < 2) continue;
    const idx = new Map(nodes.map((i, k) => [i, k]));
    const rows = [];
    for (const e of edges) {
      if (!idx.has(e.a) || !idx.has(e.b)) continue;
      // Re-measure around the current placement, not the raw match: after
      // conflict resolution the tree positions are the best starting point.
      const off = pos[e.b] - pos[e.a];
      const ms = measurePair(files[e.a], files[e.b], off, o);
      for (const m of ms) rows.push({ a: e.a, b: e.b, tA: m.tA, tB: m.tB, w: m.w });
      if (!ms.length) {
        // Too short or too noisy for windows: keep the coarse match, weakly.
        const midB = Math.max(0, -e.offsetSec) / 2 + Math.min(files[e.b].info.duration, files[e.a].info.duration - e.offsetSec) / 2;
        rows.push({ a: e.a, b: e.b, tA: midB + e.offsetSec, tB: midB, w: 0.01 });
      }
    }
    if (!rows.length) continue;

    // Reference: the recorder with the most measurements (else any file).
    const count = new Map();
    for (const r of rows) { count.set(r.a, (count.get(r.a) || 0) + 1); count.set(r.b, (count.get(r.b) || 0) + 1); }
    const ref = nodes.slice().sort((x, y) =>
      ((files[y].kind === 'audio') - (files[x].kind === 'audio')) || ((count.get(y) || 0) - (count.get(x) || 0)))[0];

    let rateFree = new Set(nodes.filter((i) => i !== ref && files[i].info.duration >= o.minRateSec));
    let x = null;
    for (let pass = 0; pass < 2; pass++) {
      // Unknown layout: positions of all nodes but ref, then rates (x1000
      // for conditioning) of the rate-free nodes.
      const pIdx = new Map(), rIdx = new Map();
      for (const i of nodes) if (i !== ref) pIdx.set(i, pIdx.size);
      for (const i of rateFree) rIdx.set(i, pIdx.size + rIdx.size);
      const n = pIdx.size + rIdx.size;
      let weights = rows.map((r) => r.w);
      for (let iter = 0; iter < 6; iter++) {
        const M = Array.from({ length: n }, () => new Array(n).fill(0));
        const v = new Array(n).fill(0);
        rows.forEach((r, k) => {
          // p_a - p_b + rho_a*tA - rho_b*tB = tB - tA
          const coef = new Map();
          const add = (j, c) => { if (j != null) coef.set(j, (coef.get(j) || 0) + c); };
          add(pIdx.get(r.a), 1);
          add(pIdx.get(r.b), -1);
          add(rIdx.get(r.a), r.tA / 1000);
          add(rIdx.get(r.b), -r.tB / 1000);
          const rhs = r.tB - r.tA;
          const w = weights[k];
          for (const [j1, c1] of coef) {
            v[j1] += w * c1 * rhs;
            for (const [j2, c2] of coef) M[j1][j2] += w * c1 * c2;
          }
        });
        x = solveLinear(M, v);
        if (!x) break;
        // Huber re-weighting: windows far off the solution count less.
        const val = (i, map, scale) => (map.has(i) ? x[map.get(i)] * scale : 0);
        weights = rows.map((r) => {
          const res = (val(r.a, pIdx, 1) - val(r.b, pIdx, 1) + val(r.a, rIdx, 1e-3) * r.tA - val(r.b, rIdx, 1e-3) * r.tB) - (r.tB - r.tA);
          const a = Math.abs(res);
          return r.w * (a <= o.huberSec ? 1 : o.huberSec / a);
        });
      }
      if (!x) break;
      const pOf = (i) => (i === ref ? 0 : x[pIdx.get(i)]);
      const rOf = (i) => (rIdx.has(i) ? x[rIdx.get(i)] / 1000 : 0);
      // Second pass: drop rates too small to matter (under one frame over
      // the whole clip) or implausible for a real clock (over 200 ppm), so
      // measurement noise never cuts a clip into pieces.
      const keep = new Set([...rateFree].filter((i) => {
        const r = Math.abs(rOf(i));
        return r * files[i].info.duration >= 1 / fps && r <= 200e-6;
      }));
      if (pass === 0 && keep.size !== rateFree.size) { rateFree = keep; continue; }
      // Keep the group where the tree put it; only relative timing changes.
      const shift = pos[ref];
      for (const i of nodes) { newPos[i] = pOf(i) + shift; rate[i] = rOf(i); }
      for (const i of rateFree) report.push({ file: i, ppm: rOf(i) * 1e6 });
      break;
    }
  }
  return { pos: newPos, rate, drift: report };
}

module.exports = { fitTiming, measurePair };
