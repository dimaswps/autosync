'use strict';
// Pairwise matching of two loudness envelopes: finds where clip B sits on
// clip A's clock, and how trustworthy that answer is.

const { crossCorrelate } = require('./fft');
const { FEATURE_RATE } = require('./media');

// Turn a dB envelope into a matching feature: floor the quiet parts (noise
// floors differ per mic), then remove the slow loudness trend so only the
// syllable-level rhythm is left. Each mic's overall gain cancels out.
function prepareFeature(envDb) {
  const n = envDb.length;
  const out = new Float64Array(n);
  if (!n) return out;
  let max = -Infinity;
  for (let i = 0; i < n; i++) if (envDb[i] > max) max = envDb[i];
  const floor = max - 45;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = envDb[i] < floor ? floor : envDb[i];

  const half = Math.round(FEATURE_RATE * 0.4);
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + x[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1);
    out[i] = x[i] - (pre[hi] - pre[lo]) / (hi - lo);
  }
  return out;
}

function prefixSquares(x) {
  const p = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) p[i + 1] = p[i] + x[i] * x[i];
  return p;
}

// Normalized cross-correlation for every lag (lag k = B starts k samples
// after A starts). Returns the best lag by a significance score that grows
// with overlap length, so a long true match beats a short lucky one.
function matchPair(a, b, opts) {
  const o = Object.assign({ minOverlapSec: 8, exclusionSec: 2 }, opts);
  const n = a.length, m = b.length;
  const minOv = Math.round(o.minOverlapSec * FEATURE_RATE);
  if (n < minOv || m < minOv) return null;

  const { values, zero } = crossCorrelate(a, b);
  const pa = prefixSquares(a), pb = prefixSquares(b);
  const scores = new Float64Array(values.length);
  const rs = new Float64Array(values.length);
  // Decorrelation length of the feature, in samples: neighbouring envelope
  // values are not independent, so the effective sample count is smaller.
  const corrLen = FEATURE_RATE * 0.1;

  let best = -1, bestScore = -Infinity;
  for (let k = -(m - 1); k <= n - 1; k++) {
    const aLo = Math.max(0, k), aHi = Math.min(n, k + m);
    const ov = aHi - aLo;
    const idx = zero + k;
    if (ov < minOv) { scores[idx] = -Infinity; continue; }
    const bLo = aLo - k, bHi = aHi - k;
    const ea = pa[aHi] - pa[aLo], eb = pb[bHi] - pb[bLo];
    if (ea <= 0 || eb <= 0) { scores[idx] = -Infinity; continue; }
    const r = values[idx] / Math.sqrt(ea * eb);
    rs[idx] = r;
    const s = r * Math.sqrt(ov / corrLen);
    scores[idx] = s;
    if (s > bestScore) { bestScore = s; best = k; }
  }
  if (best === -1 || !isFinite(bestScore)) return null;

  // Runner-up outside the neighbourhood of the winner: if it is close, the
  // match is ambiguous (repeated content, or no real overlap at all).
  const excl = Math.round(o.exclusionSec * FEATURE_RATE);
  let second = -Infinity;
  for (let k = -(m - 1); k <= n - 1; k++) {
    if (Math.abs(k - best) <= excl) continue;
    const s = scores[zero + k];
    if (s > second) second = s;
  }

  // Sub-sample peak position by parabolic interpolation on r.
  const i0 = zero + best;
  let frac = 0;
  if (i0 > 0 && i0 < rs.length - 1) {
    const y0 = rs[i0 - 1], y1 = rs[i0], y2 = rs[i0 + 1];
    const den = y0 - 2 * y1 + y2;
    if (den < 0) frac = Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den));
  }

  const aLo = Math.max(0, best), aHi = Math.min(n, best + m);
  return {
    offsetSec: (best + frac) / FEATURE_RATE,
    r: rs[i0],
    score: bestScore,
    runnerUp: isFinite(second) ? second : 0,
    overlapSec: (aHi - aLo) / FEATURE_RATE,
  };
}

// Estimate clock drift between A and B over their overlap: re-measure the
// offset in windows along the overlap and fit a line through them.
function measureDrift(a, b, offsetSec, opts) {
  const o = Object.assign({ windowSec: 60, searchSec: 0.3, maxWindows: 12, minWindowR: 0.1 }, opts);
  const k = Math.round(offsetSec * FEATURE_RATE);
  const aLo = Math.max(0, k), aHi = Math.min(a.length, k + b.length);
  const ov = aHi - aLo;
  const win = Math.round(o.windowSec * FEATURE_RATE);
  if (ov < win * 3) return null;
  const search = Math.round(o.searchSec * FEATURE_RATE);
  const count = Math.min(o.maxWindows, Math.floor(ov / win));
  const step = (ov - win) / (count - 1);
  const pts = [];
  for (let w = 0; w < count; w++) {
    const bStart = Math.round(aLo - k + w * step);
    let bestR = -Infinity, bestD = 0;
    const rAt = new Map();
    for (let d = -search; d <= search; d++) {
      const aStart = bStart + k + d;
      if (aStart < 0 || aStart + win > a.length) continue;
      let dot = 0, ea = 0, eb = 0;
      for (let i = 0; i < win; i++) {
        const av = a[aStart + i], bv = b[bStart + i];
        dot += av * bv; ea += av * av; eb += bv * bv;
      }
      const r = ea > 0 && eb > 0 ? dot / Math.sqrt(ea * eb) : 0;
      rAt.set(d, r);
      if (r > bestR) { bestR = r; bestD = d; }
    }
    if (bestR < o.minWindowR) continue;
    let frac = 0;
    if (rAt.has(bestD - 1) && rAt.has(bestD + 1)) {
      const y0 = rAt.get(bestD - 1), y1 = bestR, y2 = rAt.get(bestD + 1);
      const den = y0 - 2 * y1 + y2;
      if (den < 0) frac = Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den));
    }
    pts.push({ t: (bStart + win / 2) / FEATURE_RATE, d: (bestD + frac) / FEATURE_RATE });
  }
  if (pts.length < 3) return null;
  const mt = pts.reduce((s, p) => s + p.t, 0) / pts.length;
  const md = pts.reduce((s, p) => s + p.d, 0) / pts.length;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.t - mt) * (p.d - md); den += (p.t - mt) * (p.t - mt); }
  const slope = den > 0 ? num / den : 0;
  const span = pts[pts.length - 1].t - pts[0].t;
  // Local offset of B at its own time t is: kSec + md + slope * (t - mt).
  return {
    ppm: slope * 1e6,
    slope,
    kSec: k / FEATURE_RATE,
    md,
    mt,
    driftSecOverOverlap: slope * (ov / FEATURE_RATE),
    windows: pts.length,
    spanSec: span,
  };
}

module.exports = { prepareFeature, matchPair, measureDrift };
