/* AutoSync panel for Premiere Pro (CEP). Runs the shared engine in the
   panel's Node.js context, writes an FCP7 XML, then asks Premiere to import it. */
(function () {
  'use strict';

  var hasCep = typeof window.__adobe_cep__ !== 'undefined';
  var nodeRequire = typeof window.require === 'function' ? window.require
    : (window.cep_node && window.cep_node.require) || null;

  var VIDEO_EXT = ['mov', 'mp4', 'mxf', 'mts', 'm2ts', 'm4v', 'avi', 'mkv', 'braw', 'r3d', 'crm'];
  var AUDIO_EXT = ['wav', 'bwf', 'aif', 'aiff', 'mp3', 'm4a', 'flac'];
  var ICON = {
    camera: '<svg viewBox="0 0 24 24"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h9A1.5 1.5 0 0 1 15 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 16.5Zm12 3 6-3.5v10L15 13.5Z" fill="currentColor"/></svg>',
    audio: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    ignore: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="m6.5 6.5 11 11" stroke="currentColor" stroke-width="2"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    bin: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    project: '<svg viewBox="0 0 24 24"><path d="M4 5h16v14H4zM4 9h16M9 9v10" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
  };
  var CAM_AUDIO = [
    ['muted', 'Audio: mati'],
    ['on', 'Audio: aktif'],
    ['off', 'Audio: tidak dipakai'],
  ];

  // sources: [{ key, label, kind: 'camera'|'audio'|'ignore', files: [], cameraAudio }]
  var state = { sources: [], master: null, folder: '' };
  var running = false;
  var lastXmlPath = null;
  var keySeq = 0;

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function baseName(p) { return p.split(/[\\/]/).pop(); }
  function findSource(key) { return state.sources.filter(function (s) { return s.key === key; })[0]; }

  // --- Host bridges -------------------------------------------------------

  function extensionRoot() {
    if (!hasCep) return '';
    var p = decodeURI(window.__adobe_cep__.getSystemPath('extension'));
    return p.replace(/^file:\/\/\/(?=[A-Za-z]:)/, '').replace(/^file:\/\//, '');
  }

  function evalHost(script) {
    return new Promise(function (resolve) {
      if (!hasCep) { resolve('ERR:Panel tidak berjalan di Premiere.'); return; }
      window.__adobe_cep__.evalScript(script, function (res) { resolve(String(res)); });
    });
  }

  var engineCache = null;
  function loadEngine() {
    if (engineCache || !nodeRequire) return engineCache;
    var path = nodeRequire('path');
    var fs = nodeRequire('fs');
    var root = extensionRoot();
    var candidates = [path.join(root, 'core'), path.join(root, '..', 'core')];
    for (var i = 0; i < candidates.length; i++) {
      if (fs.existsSync(path.join(candidates[i], 'index.js'))) { engineCache = nodeRequire(candidates[i]); break; }
    }
    return engineCache;
  }

  // --- Settings -----------------------------------------------------------

  var SETTINGS = ['seqName', 'orientation', 'gapSec', 'stereoTracks', 'showScores', 'ffmpegDir'];
  var lastPlan = null, lastImport = '';
  function loadSettings() {
    try {
      var saved = JSON.parse(localStorage.getItem('autosync.settings') || '{}');
      // The old default sequence name is replaced by the new one.
      if (saved.seqName === 'AutoSync') delete saved.seqName;
      SETTINGS.forEach(function (id) {
        if (!(id in saved)) return;
        var el = $(id);
        if (el.type === 'checkbox') el.checked = !!saved[id]; else el.value = saved[id];
      });
      if (saved.lastFolder) state.lastFolder = saved.lastFolder;
      if (saved.theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
    } catch (e) { /* storage unavailable: defaults stay */ }
  }
  function saveSettings() {
    var out = {};
    SETTINGS.forEach(function (id) {
      var el = $(id);
      out[id] = el.type === 'checkbox' ? el.checked : el.value;
    });
    out.lastFolder = state.folder || state.lastFolder || '';
    out.theme = document.documentElement.getAttribute('data-theme') || 'dark';
    try { localStorage.setItem('autosync.settings', JSON.stringify(out)); } catch (e) { /* ignore */ }
  }

  // Camera audio choice per camera folder name, remembered between scans.
  // Default on: camera audio is often a talent mic.
  function camAudioMap() {
    try { return JSON.parse(localStorage.getItem('autosync.camAudio') || '{}'); } catch (e) { return {}; }
  }
  function camAudioFor(label) { return camAudioMap()[label] || 'on'; }
  function rememberCamAudio(label, mode) {
    var m = camAudioMap();
    m[label] = mode;
    try { localStorage.setItem('autosync.camAudio', JSON.stringify(m)); } catch (e) { /* ignore */ }
  }

  // --- Folder scan --------------------------------------------------------

  function pickFolder() {
    if (!window.cep || !window.cep.fs) { showError('Dialog folder hanya tersedia di dalam Premiere.'); return; }
    var res = window.cep.fs.showOpenDialogEx(false, true, 'Pilih folder footage', state.lastFolder || '');
    if (!res || !res.data || !res.data.length) return;
    applyScan(res.data[0]);
  }

  function applyScan(folder) {
    var engine = loadEngine();
    if (!engine) { showError('Engine AutoSync tidak ditemukan. Pastikan folder "core" ikut terpasang.'); return; }
    var scanned;
    try { scanned = engine.scanFolder(folder); } catch (e) { showError('Gagal membaca folder: ' + e.message); return; }
    state.folder = folder;
    state.sources = scanned.sources.map(function (s) {
      return { key: s.key, label: s.label, kind: s.kind, files: s.files, ignored: s.ignored.length, cameraAudio: camAudioFor(s.label) };
    });
    state.master = scanned.master;
    $('folderPath').textContent = folder;
    $('pickFolder').title = folder;
    $('pickFolder').classList.add('filled');
    showNotes(scanned.notes);
    saveSettings();
    renderSources();
  }

  function showNotes(notes) {
    var el = $('notes');
    el.innerHTML = notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    el.hidden = !notes.length;
  }

  // --- Source cards -------------------------------------------------------

  function opt(value, label, current) {
    return '<option value="' + value + '"' + (value === current ? ' selected' : '') + '>' + esc(label) + '</option>';
  }

  function renderSources() {
    var cams = state.sources.filter(function (s) { return s.kind === 'camera'; });
    var m = findSource(state.master);
    if (!m || m.kind !== 'camera') state.master = cams.length ? cams[0].key : null;

    $('sources').innerHTML = state.sources.map(function (s) {
      var isCam = s.kind === 'camera';
      var files = s.files.length
        ? '<details><summary>' + s.files.length + ' file' + (s.ignored ? ' · ' + s.ignored + ' diabaikan' : '') + '</summary><ul>' +
          s.files.map(function (p, i) {
            return '<li title="' + esc(p) + '"><span>' + esc(baseName(p)) + '</span>' +
              '<button type="button" data-remove="' + i + '" aria-label="Hapus ' + esc(baseName(p)) + '">×</button></li>';
          }).join('') + '</ul></details>'
        : '<p class="empty">Belum ada file.</p>';
      return '<div class="card source' + (s.kind === 'ignore' ? ' ignored' : '') + (state.master === s.key ? ' is-master' : '') + '" data-key="' + esc(s.key) + '">' +
        '<div class="row">' +
          '<span class="kind-badge" aria-hidden="true">' + (ICON[s.kind] || ICON.camera) + '</span>' +
          '<input class="label" type="text" value="' + esc(s.label) + '" aria-label="Nama sumber" data-field="label">' +
          (isCam
            ? '<label class="master-pill"><input type="radio" name="master" data-field="master"' + (state.master === s.key ? ' checked' : '') + '>' +
              (state.master === s.key ? 'Master' : 'Jadikan master') + '</label>'
            : '') +
        '</div>' +
        '<div class="row">' +
          '<select data-field="kind" aria-label="Jenis sumber">' +
            opt('camera', 'Kamera', s.kind) + opt('audio', 'Recorder audio', s.kind) + opt('ignore', 'Abaikan', s.kind) +
          '</select>' +
          (isCam
            ? '<select data-field="cameraAudio" aria-label="Audio kamera ' + esc(s.label) + '" title="Aktif: kalau kamera ini menerima lav/mic dari orang. Mati: tetap ikut di timeline sebagai cadangan.">' +
                CAM_AUDIO.map(function (o) { return opt(o[0], o[1], s.cameraAudio); }).join('') +
              '</select>'
            : '') +
        '</div>' +
        files +
        '<div class="row">' +
          '<button type="button" class="chip" data-act="add">' + ICON.plus + 'File</button>' +
          '<button type="button" class="chip" data-act="project" title="Ambil klip yang dipilih di panel Project">' + ICON.project + 'Dari Project</button>' +
          '<button type="button" class="chip danger" data-act="delete" aria-label="Hapus sumber ' + esc(s.label) + '">' + ICON.bin + '</button>' +
        '</div>' +
      '</div>';
    }).join('');
    $('emptyHint').hidden = state.sources.length > 0;
    $('run').disabled = running || !cams.length;
  }

  function addFiles(src, paths) {
    var seen = {};
    src.files.forEach(function (p) { seen[p] = true; });
    paths.forEach(function (p) { if (p && !seen[p]) { src.files.push(p); seen[p] = true; } });
    renderSources();
  }

  function pickFiles(src) {
    if (!window.cep || !window.cep.fs) { showError('Dialog file hanya tersedia di dalam Premiere.'); return; }
    var types = src.kind === 'audio' ? AUDIO_EXT.concat(VIDEO_EXT) : VIDEO_EXT;
    var res = window.cep.fs.showOpenDialogEx(true, false, 'Pilih file ' + src.label, state.folder || '', types);
    if (res && res.data && res.data.length) addFiles(src, res.data);
  }

  function fromProject(src) {
    evalHost('autosync_selectedPaths()').then(function (res) {
      if (res.indexOf('OK:') !== 0) { showError(res.replace(/^ERR:/, '')); return; }
      addFiles(src, res.slice(3).split('\n'));
    });
  }

  $('sources').addEventListener('click', function (e) {
    var card = e.target.closest('.source');
    var t = e.target.closest('button');
    if (!card || !t || running) return;
    var src = findSource(card.dataset.key);
    hideError();
    if (t.dataset.remove != null) { src.files.splice(Number(t.dataset.remove), 1); renderSources(); return; }
    if (t.dataset.act === 'add') pickFiles(src);
    else if (t.dataset.act === 'project') fromProject(src);
    else if (t.dataset.act === 'delete') {
      state.sources = state.sources.filter(function (s) { return s !== src; });
      renderSources();
    }
  });

  $('sources').addEventListener('change', function (e) {
    var card = e.target.closest('.source');
    if (!card) return;
    var src = findSource(card.dataset.key);
    var field = e.target.dataset.field;
    if (field === 'label') src.label = e.target.value.trim() || src.label;
    else if (field === 'kind') { src.kind = e.target.value; renderSources(); }
    else if (field === 'master') { state.master = src.key; renderSources(); }
    else if (field === 'cameraAudio') { src.cameraAudio = e.target.value; rememberCamAudio(src.label, src.cameraAudio); }
  });

  $('addSource').addEventListener('click', function () {
    var n = state.sources.filter(function (s) { return s.kind === 'camera'; }).length;
    state.sources.push({ key: 'manual-' + (++keySeq), label: 'Kamera ' + (n + 1), kind: 'camera', files: [], cameraAudio: 'on' });
    renderSources();
  });

  // --- Run ----------------------------------------------------------------

  function showError(msg) { $('error').textContent = msg; $('error').hidden = false; }
  function hideError() { $('error').hidden = true; }
  function setProgress(stage, message, p) {
    var weights = { probe: [0, 0.05], decode: [0.05, 0.6], match: [0.6, 0.95], solve: [0.95, 1] };
    var w = weights[stage] || [0, 1];
    var v = w[0] + (w[1] - w[0]) * (p == null ? 0 : p);
    $('barFill').style.width = Math.round(v * 100) + '%';
    $('status').textContent = message;
  }

  // Where the XML and report go: next to the Premiere project, or else
  // Documents/AutoSync. Never inside the footage folder: AutoSync only ever
  // reads footage, and keeps its own files out of that tree entirely.
  function outputFolder(fs, path, os) {
    return evalHost('autosync_projectFolder()').then(function (dir) {
      var project = dir && dir.indexOf('ERR') !== 0 && dir !== 'undefined' ? dir : '';
      var inside = function (child, parent) {
        if (!child || !parent) return false;
        var rel = path.relative(path.resolve(parent), path.resolve(child));
        return rel === '' || (rel.indexOf('..') !== 0 && !path.isAbsolute(rel));
      };
      var out = project && !inside(project, state.folder)
        ? path.join(project, 'AutoSync')
        : path.join(os.homedir(), 'Documents', 'AutoSync');
      if (!fs.existsSync(out)) fs.mkdirSync(out, { recursive: true });
      return out;
    });
  }

  function run() {
    if (running || updating) return;
    hideError();
    var engine = loadEngine();
    if (!engine) { showError('Engine AutoSync tidak ditemukan. Pastikan folder "core" ikut terpasang di folder extension.'); return; }
    var active = state.sources.filter(function (s) { return s.kind !== 'ignore' && s.files.length; });
    var cams = active.filter(function (s) { return s.kind === 'camera'; });
    var recs = active.filter(function (s) { return s.kind === 'audio'; });
    if (!cams.length) { showError('Butuh minimal satu kamera berisi file.'); return; }
    if (!recs.length && cams.length < 2) { showError('Butuh recorder audio, atau minimal dua kamera.'); return; }

    saveSettings();
    var fs = nodeRequire('fs'), path = nodeRequire('path'), os = nodeRequire('os');
    var seqName = $('seqName').value.trim() || 'SYNC';
    var ffDir = $('ffmpegDir').value.trim();

    running = true;
    $('run').disabled = true;
    $('progress').hidden = false;
    setProgress('probe', 'Menyiapkan…', 0);

    engine.runSync({
      sources: active.map(function (s) {
        return { key: s.key, label: s.label, kind: s.kind, files: s.files.slice(), cameraAudio: s.kind === 'camera' ? s.cameraAudio : null };
      }),
      master: state.master,
      // The installer puts ffmpeg in the extension's bin folder when it is
      // not installed system-wide.
      toolDirs: (ffDir ? [ffDir] : []).concat(hasCep ? [nodeRequire('path').join(extensionRoot(), 'bin')] : []),
      options: { gapSec: Number($('gapSec').value) || 0 },
      sequence: { name: seqName, orientation: $('orientation').value },
    }, function (ev) { setProgress(ev.stage, ev.message, ev.progress); })
      .then(function (plan) {
        var xml = engine.buildFcp7Xml(plan, { stereoTracks: $('stereoTracks').checked });
        return outputFolder(fs, path, os).then(function (dir) {
          // Local time, so the name matches the clock on the editor's computer.
          var d = new Date(), z = function (n) { return (n < 10 ? '0' : '') + n; };
          var stamp = d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + '.' + z(d.getMinutes()) + '.' + z(d.getSeconds());
          var file = path.join(dir, seqName.replace(/[\\/:*?"<>|]/g, '_') + ' ' + stamp + '.xml');
          fs.writeFileSync(file, xml);
          fs.writeFileSync(file.replace(/\.xml$/, '.json'), JSON.stringify(plan, null, 2));
          lastXmlPath = file;
          setProgress('solve', 'Mengimpor ke Premiere…', 1);
          return evalHost('autosync_importXml(' + JSON.stringify(file) + ')').then(function (res) {
            renderResult(plan, res);
          });
        });
      })
      .catch(function (err) { showError(err && err.message ? err.message : String(err)); })
      .then(function () {
        running = false;
        $('progress').hidden = true;
        renderSources();
      });
  }

  function fmtTime(sec) {
    var m = Math.floor(sec / 60), s = sec - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  function renderResult(plan, importRes) {
    lastPlan = plan;
    lastImport = importRes;
    var showScores = $('showScores').checked;
    var review = 0, unsynced = 0;
    var sources = plan.sources || [];
    var labelOf = function (key) {
      var s = sources.filter(function (x) { return x.key === key; })[0];
      return s ? s.label : key;
    };
    // "Audio/DJI P7" reads as "DJI P7" in the narrow result table.
    var shortLabel = function (key) { return labelOf(key).split('/').pop(); };
    var order = {};
    sources.forEach(function (s, i) { order[s.key] = i; });
    plan.segments.forEach(function (s) {
      s.items.forEach(function (it) {
        if (plan.files[it.file].sibling != null) return;
        if (it.status === 'review') review++;
        if (it.status === 'unsynced') unsynced++;
      });
    });
    var segCount = plan.segments.filter(function (s) { return !s.unsynced; }).length;
    var imported = importRes.indexOf('OK:') === 0;
    var html = '<div class="card summary">' +
      (imported ? 'Sequence <strong>' + esc(importRes.slice(3)) + '</strong> sudah dibuat dan dibuka.' : 'Sync selesai, tapi impor ke Premiere gagal.') +
      '<div class="counts">' +
        '<span class="count">' + segCount + ' segmen</span>' +
        '<span class="count">' + plan.files.length + ' file</span>' +
        (review ? '<span class="count warn">' + review + ' perlu dicek</span>' : '') +
        (unsynced ? '<span class="count bad">' + unsynced + ' tidak tersinkron</span>' : '') +
      '</div></div>';
    if (!imported) html += '<div class="error">' + esc(importRes.replace(/^ERR:/, '')) + '</div>';

    html += plan.segments.map(function (s) {
      // One row per take; the extra lanes of a multitrack recorder are folded in.
      var rows = s.items.filter(function (it) { return plan.files[it.file].sibling == null; })
        .sort(function (a, b) {
          return (order[plan.files[a.file].device] - order[plan.files[b.file].device]) || (a.start - b.start);
        });
      return '<div class="card seg"><h3>' + esc(s.name) + '<span>' + fmtTime(s.start) + ' · ' + fmtTime(s.duration) + '</span></h3>' +
        '<table><colgroup><col class="cam"><col>' + (showScores ? '<col class="pct">' : '') + '</colgroup>' +
        rows.map(function (it) {
          var f = plan.files[it.file];
          var lanes = s.items.filter(function (x) { return plan.files[x.file].sibling === it.file; }).length;
          var tip = it.status === 'review' ? 'Perlu dicek' : it.status === 'unsynced' ? 'Tidak tersinkron' : 'Tersinkron';
          return '<tr><td title="' + esc(labelOf(f.device)) + '"><span class="dot ' + it.status + '" title="' + tip + '"></span>' + esc(shortLabel(f.device)) + '</td>' +
            '<td title="' + esc(f.path) + '">' + esc(f.name) + (lanes ? ' <span class="lanes">+' + lanes + ' track</span>' : '') + '</td>' +
            (showScores
              ? '<td class="num" title="Seberapa mirip audio klip ini dengan pasangannya">' +
                (it.r != null ? Math.round(it.r * 100) + '%' : it.status === 'unsynced' ? '' : 'acuan') + '</td>'
              : '') + '</tr>';
        }).join('') + '</table></div>';
    }).join('');

    if (plan.warnings.length) {
      html += '<ul class="card warnings">' + plan.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul>';
    }
    html += '<div class="actions">' +
      (imported ? '' : '<button type="button" class="chip" id="retryImport">Coba impor lagi</button>') +
      '<button type="button" class="chip" id="revealXml">Buka folder XML</button></div>';
    $('result').innerHTML = html;
    $('tabResult').disabled = false;
    setTab('result');
  }

  function setTab(name) {
    var isResult = name === 'result';
    $('tabSources').setAttribute('aria-selected', String(!isResult));
    $('tabResult').setAttribute('aria-selected', String(isResult));
    $('panelSources').hidden = isResult;
    $('panelResult').hidden = !isResult;
  }

  $('result').addEventListener('click', function (e) {
    var t = e.target.closest('button');
    if (!t || !lastXmlPath) return;
    if (t.id === 'revealXml') {
      var cp = nodeRequire('child_process');
      if (process.platform === 'win32') cp.spawn('explorer', ['/select,', lastXmlPath]);
      else cp.spawn('open', ['-R', lastXmlPath]);
    } else if (t.id === 'retryImport') {
      evalHost('autosync_importXml(' + JSON.stringify(lastXmlPath) + ')').then(function (res) {
        if (res.indexOf('OK:') === 0) { t.remove(); hideError(); } else showError(res.replace(/^ERR:/, ''));
      });
    }
  });

  // --- Updates ------------------------------------------------------------
  // Checked every time the panel opens (a small file on GitHub); installing
  // replaces the panel's own files and reloads it, no installer needed.

  var pendingUpdate = null;
  var updating = false;

  function showVersion() {
    var engine = loadEngine();
    var v = engine && hasCep ? engine.readInstalledVersion(extensionRoot()) : null;
    if (v) { $('appVersion').textContent = v; $('settingsVersion').textContent = v; }
  }

  var toastTimer = null;
  function toast(msg, kind) {
    var el = $('toast');
    el.textContent = msg;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3500);
  }

  function updateStatus(msg, bad) {
    var el = $('updateStatus');
    el.textContent = msg;
    el.className = 'update-status' + (bad ? ' bad' : '');
    el.hidden = false;
  }

  function showUpdate(latest) {
    pendingUpdate = latest;
    $('updateTitle').textContent = 'Versi ' + latest.version + ' tersedia';
    $('updateNotes').innerHTML = (latest.notes || []).slice(0, 5).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    $('updateStatus').hidden = true;
    $('updateActions').hidden = false;
    $('updateNow').disabled = false;
    $('updateLater').disabled = false;
    $('updateBanner').hidden = false;
  }

  // silent: the check when the panel opens. It never interrupts; a newer
  // version only lights a dot on the Update button.
  function checkUpdates(silent) {
    var engine = loadEngine();
    if (!engine || !hasCep) { if (!silent) toast('Cek update hanya bisa dari dalam Premiere.', 'bad'); return; }
    var btn = $('updateBtn');
    if (!silent) btn.classList.add('checking');
    engine.checkForUpdate(extensionRoot()).then(function (res) {
      btn.classList.remove('checking');
      if (res.available) {
        pendingUpdate = res.latest;
        $('updateDot').hidden = false;
        btn.title = 'Versi ' + res.latest.version + ' tersedia';
        if (!silent) showUpdate(res.latest);
      } else if (!silent) {
        toast('Sudah versi terbaru (v' + res.current + ')', 'ok');
      }
    }).catch(function (e) {
      btn.classList.remove('checking');
      if (!silent) toast('Gagal cek update. Cek koneksi internet.', 'bad');
    });
  }

  function installUpdate() {
    if (!pendingUpdate || updating) return;
    if (running) { updateStatus('Tunggu sync selesai dulu, lalu klik Update lagi.', true); return; }
    var engine = loadEngine();
    updating = true;
    $('updateNow').disabled = true;
    $('updateLater').disabled = true;
    engine.applyUpdate(extensionRoot(), pendingUpdate, function (msg) { updateStatus(msg); })
      .then(function (res) {
        $('updateActions').hidden = true;
        if (res.restartNeeded) {
          updateStatus('Versi ' + res.version + ' terpasang. Tutup lalu buka lagi Premiere untuk menyelesaikan update.');
          return;
        }
        updateStatus('Versi ' + res.version + ' terpasang. Memuat ulang panel…');
        // Drop the old engine from Node's module cache so the reload uses the new one.
        var root = extensionRoot();
        Object.keys(nodeRequire.cache || {}).forEach(function (k) { if (k.indexOf(root) === 0) delete nodeRequire.cache[k]; });
        setTimeout(function () { window.location.reload(); }, 900);
      })
      .catch(function (e) {
        updateStatus(e.message, true);
        updating = false;
        $('updateNow').disabled = false;
        $('updateLater').disabled = false;
      });
  }

  $('updateNow').addEventListener('click', installUpdate);
  $('updateLater').addEventListener('click', function () { $('updateBanner').hidden = true; });
  $('updateBtn').addEventListener('click', function () {
    if (updating || this.classList.contains('checking')) return;
    // A version found by the silent check opens straight away; otherwise ask GitHub now.
    if (pendingUpdate && $('updateBanner').hidden) showUpdate(pendingUpdate);
    else checkUpdates(false);
  });

  $('run').addEventListener('click', run);
  $('tabSources').addEventListener('click', function () { setTab('sources'); });
  $('tabResult').addEventListener('click', function () { if (!this.disabled) setTab('result'); });
  $('toggleTheme').addEventListener('click', function () {
    var root = document.documentElement;
    if (root.getAttribute('data-theme') === 'light') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', 'light');
    saveSettings();
  });
  $('showScores').addEventListener('change', function () { if (lastPlan) renderResult(lastPlan, lastImport); });
  $('pickFolder').addEventListener('click', function () { if (!running) { hideError(); pickFolder(); } });
  $('toggleSettings').addEventListener('click', function () {
    var s = $('settings');
    s.hidden = !s.hidden;
    this.setAttribute('aria-expanded', String(!s.hidden));
    if (s.hidden) saveSettings();
  });
  SETTINGS.forEach(function (id) { $(id).addEventListener('change', saveSettings); });

  loadSettings();
  renderSources();
  showVersion();
  if (hasCep) setTimeout(function () { checkUpdates(true); }, 1500);
  if (!hasCep) {
    showError('Mode pratinjau: buka panel ini dari Premiere (Window → Extensions → AutoSync).');
    // Lets the browser preview show sample data.
    window.__autosyncPreview = {
      sources: function (list, master, notes, folder) {
        state.sources = list; state.master = master; showNotes(notes || []);
        if (folder) { $('folderPath').textContent = folder; $('pickFolder').classList.add('filled'); }
        renderSources();
      },
      result: renderResult,
      update: showUpdate,
      dot: function () { $('updateDot').hidden = false; },
      toast: toast,
    };
  }
})();
