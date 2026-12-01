'use strict';
// Multitrack recorders write one file per input for each take, e.g.
//   Zoom F6/H6:  ZOOM0001_LR.WAV, ZOOM0001_Tr1.WAV, ZOOM0001_Tr2.WAV
//   Tascam:      TASCAM_0001S12.wav, TASCAM_0001S34.wav
//   generic:     Take01_Ch1.wav, Take01-2.wav
// Those files start together, so only one of them (the "representative")
// needs to be matched; the rest are placed at the same position on their
// own lanes (tracks).

const path = require('path');

// A separator is required before the lane, except for Tascam's "S12" form,
// so consecutive takes like ZOOM0001 / ZOOM0002 are never mistaken for lanes.
const SUFFIX = /^(.+?)(?:[_\- ]((?:tr|trk|track|ch)\d{1,3}|lr|ml|mr|mix|ms|l|r|\d{1,2})|(s\d{2}))$/i;

function splitName(file) {
  const stem = path.basename(file, path.extname(file));
  const m = stem.match(SUFFIX);
  if (!m) return { take: stem, lane: '' };
  return { take: m[1], lane: (m[2] || m[3]).toUpperCase() };
}

function laneRank(lane) {
  if (/^(LR|MIX|ML|MR|MS)$/.test(lane)) return 0; // stereo mix first
  return 1;
}

/**
 * Mutates audio file records: sets `lane` and, for every non-representative
 * member of a multitrack take, `sibling` = index of its representative.
 * @param files array of { kind, path, info: { duration, channels } }
 */
function groupMultitrack(files) {
  const buckets = new Map();
  files.forEach((f, i) => {
    f.lane = '';
    f.sibling = null;
    if (f.kind !== 'audio') return;
    const { take, lane } = splitName(f.path);
    if (!lane) return;
    const key = `${f.device}|${path.dirname(f.path)}|${take.toLowerCase()}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ i, lane });
  });
  let groups = 0;
  for (const members of buckets.values()) {
    if (members.length < 2) continue;
    // Same take means same length; a coincidental name match does not.
    const d0 = files[members[0].i].info.duration;
    if (!members.every((m) => Math.abs(files[m.i].info.duration - d0) < 0.2)) continue;
    members.sort((a, b) => laneRank(a.lane) - laneRank(b.lane) ||
      a.lane.localeCompare(b.lane, undefined, { numeric: true }));
    const rep = members[0].i;
    for (const m of members) {
      files[m.i].lane = m.lane;
      if (m.i !== rep) files[m.i].sibling = rep;
    }
    groups++;
  }
  return groups;
}

module.exports = { groupMultitrack, splitName, laneRank };
