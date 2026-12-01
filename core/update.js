'use strict';
// Self-update from the public GitHub repo. A release is two files committed
// under release/: latest.json (version, notes, file name, sha256) and the
// release ZIP. The panel reads them from raw.githubusercontent.com, so a
// release is an ordinary git push: no tokens, no GitHub Releases API.
//
// Applying an update replaces the extension's own files in place (they live
// in the user's Adobe folder, writable without admin rights). The old files
// are copied aside first and put back if anything fails, and the bin/ folder
// (ffmpeg downloaded by the installer) is left alone.

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http'); // only for testing against a local server
const crypto = require('crypto');
const { spawn } = require('child_process');

const UPDATE_BASE = 'https://raw.githubusercontent.com/dimaswps/autosync/main/release';
const KEEP = new Set(['bin']); // never touched by an update

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function readInstalledVersion(extRoot) {
  try {
    const xml = fs.readFileSync(path.join(extRoot, 'CSXS', 'manifest.xml'), 'utf8');
    const m = xml.match(/ExtensionBundleVersion="([^"]+)"/);
    return m ? m[1] : null;
  } catch (e) { return null; }
}

function get(url, onData, redirects) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(url, { headers: { 'User-Agent': 'AutoSync-updater' }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if ((redirects || 0) > 5) { reject(new Error('Terlalu banyak redirect.')); return; }
        resolve(get(new URL(res.headers.location, url).toString(), onData, (redirects || 0) + 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`Server membalas ${res.statusCode}.`)); return; }
      const total = Number(res.headers['content-length']) || 0;
      const chunks = [];
      let got = 0;
      res.on('data', (c) => { chunks.push(c); got += c.length; if (onData) onData(got, total); });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Koneksi timeout.')));
    req.on('error', reject);
  });
}

/** @returns {Promise<{ available: boolean, current: string, latest: object }>} */
async function checkForUpdate(extRoot, opts) {
  const base = (opts && opts.base) || UPDATE_BASE;
  const current = (opts && opts.current) || readInstalledVersion(extRoot) || '0.0.0';
  // raw.githubusercontent.com caches files for up to 5 minutes (the query
  // string does not bypass it), so a new release can take that long to show.
  const latest = JSON.parse((await get(`${base}/latest.json?t=${Date.now()}`)).toString('utf8'));
  if (!latest.version || !latest.file || !latest.sha256) throw new Error('Info update tidak lengkap.');
  return { available: compareVersions(latest.version, current) > 0, current, latest };
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} gagal (${code})`))));
  });
}

function extract(zip, dir) {
  if (process.platform === 'win32') {
    return run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`]);
  }
  return run('/usr/bin/ditto', ['-x', '-k', zip, dir]);
}

// Recursive copy without fs.cpSync, which older CEP Node versions lack.
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name), d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function findReleaseRoot(dir) {
  const ok = (d) => fs.existsSync(path.join(d, 'premiere', 'CSXS', 'manifest.xml')) && fs.existsSync(path.join(d, 'core', 'index.js'));
  if (ok(dir)) return dir;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory() && ok(path.join(dir, ent.name))) return path.join(dir, ent.name);
  }
  return null;
}

// Manifest changes (other than the version number) only load after a
// Premiere restart; everything else loads by reloading the panel.
function manifestBody(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/(Extension(?:Bundle)?Version|Version)="[^"]*"/g, '');
  } catch (e) { return ''; }
}

/**
 * Downloads, verifies and installs `latest` into extRoot.
 * @returns {Promise<{ version: string, restartNeeded: boolean }>}
 */
// Only ever replace files in a folder that is an installed AutoSync panel.
// A wrong path (a bug, an odd host setup) then fails safely instead of
// deleting someone's files.
function assertPanelFolder(extRoot) {
  let xml = '';
  try { xml = fs.readFileSync(path.join(extRoot, 'CSXS', 'manifest.xml'), 'utf8'); } catch (e) { /* missing */ }
  if (!/ExtensionBundleId="com\.autosync\.panel"/.test(xml) || !fs.existsSync(path.join(extRoot, 'core', 'update.js'))) {
    throw new Error('Folder panel AutoSync tidak dikenali, update dibatalkan tanpa mengubah apa pun.');
  }
}

async function applyUpdate(extRoot, latest, onProgress, opts) {
  assertPanelFolder(extRoot);
  const base = (opts && opts.base) || UPDATE_BASE;
  const say = (msg, p) => onProgress && onProgress(msg, p);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'autosync-update-'));
  const backup = path.join(work, 'backup');
  try {
    say('Mengunduh update…', 0);
    const zipBuf = await get(`${base}/${encodeURIComponent(latest.file)}?v=${latest.version}`, (got, total) => {
      if (total) say(`Mengunduh update… ${Math.round((got / total) * 100)}%`, got / total);
    });
    const hash = crypto.createHash('sha256').update(zipBuf).digest('hex');
    if (hash !== String(latest.sha256).toLowerCase()) throw new Error('File update rusak (checksum tidak cocok). Coba lagi nanti.');

    say('Memasang update…', 1);
    const zip = path.join(work, 'update.zip');
    fs.writeFileSync(zip, zipBuf);
    const unpacked = path.join(work, 'unpacked');
    fs.mkdirSync(unpacked);
    await extract(zip, unpacked);
    const root = findReleaseRoot(unpacked);
    if (!root) throw new Error('Isi file update tidak dikenali.');
    const newVersion = readInstalledVersion(path.join(root, 'premiere'));
    if (newVersion !== latest.version) throw new Error(`Versi di dalam file update (${newVersion}) tidak sesuai.`);

    const restartNeeded = manifestBody(path.join(extRoot, 'CSXS', 'manifest.xml')) !==
      manifestBody(path.join(root, 'premiere', 'CSXS', 'manifest.xml'));

    // Copy the current install aside, then swap in the new files.
    const current = fs.readdirSync(extRoot).filter((n) => !KEEP.has(n));
    fs.mkdirSync(backup);
    for (const n of current) {
      const s = path.join(extRoot, n);
      if (fs.statSync(s).isDirectory()) copyDir(s, path.join(backup, n));
      else fs.copyFileSync(s, path.join(backup, n));
    }
    try {
      for (const n of current) fs.rmSync(path.join(extRoot, n), { recursive: true, force: true });
      copyDir(path.join(root, 'premiere'), extRoot);
      copyDir(path.join(root, 'core'), path.join(extRoot, 'core'));
    } catch (e) {
      // Put the previous version back exactly as it was.
      for (const n of fs.readdirSync(extRoot)) {
        if (!KEEP.has(n)) fs.rmSync(path.join(extRoot, n), { recursive: true, force: true });
      }
      copyDir(backup, extRoot);
      throw new Error(`Update gagal dipasang, versi lama dipulihkan (${e.message}).`);
    }
    return { version: latest.version, restartNeeded };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { checkForUpdate, applyUpdate, compareVersions, readInstalledVersion, UPDATE_BASE };
