// ExtendScript side of the AutoSync panel (runs inside Premiere Pro).
// Results go back to the panel as plain strings: "OK:..." or "ERR:...".

function autosync_projectFolder() {
  if (!app.project || !app.project.path) return '';
  var f = new File(app.project.path);
  return f.parent ? f.parent.fsName : '';
}

// Media paths of the clips selected in the Project panel, one per line.
function autosync_selectedPaths() {
  var sel = app.getCurrentProjectViewSelection ? app.getCurrentProjectViewSelection() : null;
  if (!sel || !sel.length) return 'ERR:Pilih klip dulu di panel Project.';
  var out = [];
  for (var i = 0; i < sel.length; i++) {
    var item = sel[i];
    if (!item || item.type === ProjectItemType.BIN) continue;
    var p = item.getMediaPath ? item.getMediaPath() : '';
    if (p) out.push(p);
  }
  if (!out.length) return 'ERR:Item yang dipilih bukan file media.';
  return 'OK:' + out.join('\n');
}

// Import the generated FCP7 XML and open the sequence it creates.
function autosync_importXml(xmlPath) {
  if (!app.project) return 'ERR:Buka atau buat project Premiere dulu.';
  var seqs = app.project.sequences;
  var before = {};
  for (var i = 0; i < seqs.numSequences; i++) before[seqs[i].sequenceID] = true;

  var ok = app.project.importFiles([xmlPath], true, app.project.rootItem, false);
  if (ok === false) return 'ERR:Premiere menolak file XML.';

  seqs = app.project.sequences;
  var created = null;
  for (var j = 0; j < seqs.numSequences; j++) {
    if (!before[seqs[j].sequenceID]) created = seqs[j];
  }
  if (!created) return 'ERR:XML terimpor, tapi sequence baru tidak ditemukan. Cek bin hasil import.';
  app.project.openSequence(created.sequenceID);
  return 'OK:' + created.name;
}
