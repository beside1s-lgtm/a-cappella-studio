/**
 * Apps Script source for the team connection (see bridgeAdapter.ts).
 * Shown in the team folder dialog with a copy button. One member pastes it
 * into script.google.com, deploys it as a web app (execute as: me, access:
 * anyone) and shares the /exec address. The script only touches the folder
 * named in each request, only reads files inside that folder, and replaces a
 * voice's old files by moving them to the owner's trash (recoverable).
 */
export const BRIDGE_SCRIPT = `// School Score Studio - team folder connection (version 1)
// Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
// Optional: put a word in TEAM_KEY and give it to the team with the invite.
var TEAM_KEY = '';
var MANIFEST = 'acappella-folder.json';
var PROJECT = 'project.acs.json';
var ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function doGet(e) {
  return run_(e && e.parameter ? e.parameter : {});
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, code: 'format', message: 'Bad request body' });
  }
  return run_(body);
}

function run_(p) {
  try {
    if (p.a === 'ping') return out_({ ok: true, app: 'acappella-studio-bridge', version: 1 });
    if (TEAM_KEY && p.key !== TEAM_KEY) return out_({ ok: false, code: 'key', message: 'Team key does not match' });
    var folder = folder_(p.folder);
    if (p.a === 'manifest') {
      return out_({ ok: true, folderName: folder.getName(), manifest: manifest_(folder) });
    }
    if (p.a === 'file') return out_(file_(folder, p.id));
    if (p.a !== 'project' && p.a !== 'part') return out_({ ok: false, code: 'format', message: 'Unknown action' });
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) return out_({ ok: false, code: 'busy', message: 'Another upload is running' });
    try {
      var m = p.a === 'project' ? putProject_(folder, p) : putPart_(folder, p);
      return out_({ ok: true, manifest: m });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    var msg = String((err && err.message) || err);
    var code = 'bridge';
    if (/no item with the given id|not found|invalid argument: id/i.test(msg)) code = 'not_found';
    else if (/access denied|permission|not have permission/i.test(msg)) code = 'no_access';
    else if (/too large|exceeds/i.test(msg)) code = 'too_large';
    return out_({ ok: false, code: code, message: msg });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function folder_(id) {
  if (!id || !ID_RE.test(String(id))) throw new Error('Folder not found');
  return DriveApp.getFolderById(String(id));
}

function find_(folder, name) {
  var it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function manifest_(folder) {
  var f = find_(folder, MANIFEST);
  if (!f) return null;
  return JSON.parse(f.getBlob().getDataAsString('UTF-8'));
}

function saveManifest_(folder, m) {
  m.format = 'acappella-studio-folder';
  m.version = 1;
  m.updatedAt = new Date().toISOString();
  var text = JSON.stringify(m, null, 2);
  var f = find_(folder, MANIFEST);
  if (f) f.setContent(text);
  else folder.createFile(MANIFEST, text, 'application/json');
  return m;
}

function inFolder_(file, folder) {
  var parents = file.getParents();
  var id = folder.getId();
  while (parents.hasNext()) if (parents.next().getId() === id) return true;
  return false;
}

function file_(folder, id) {
  if (!id || !ID_RE.test(String(id))) throw new Error('File not found');
  var f = DriveApp.getFileById(String(id));
  if (!inFolder_(f, folder)) throw new Error('File not found in this folder');
  var b = f.getBlob();
  return { ok: true, name: f.getName(), mimeType: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) };
}

function ref_(f) {
  return { fileId: f.getId(), name: f.getName(), mimeType: f.getMimeType(), size: f.getSize() };
}

function trash_(ref) {
  if (!ref || !ref.fileId) return;
  try {
    DriveApp.getFileById(ref.fileId).setTrashed(true);
  } catch (err) {}
}

function safe_(name, fallback) {
  var s = String(name || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return s || fallback;
}

function putProject_(folder, p) {
  var m = manifest_(folder) || { slots: {} };
  var text = String(p.text || '');
  if (!text) throw new Error('Empty project');
  var f = find_(folder, PROJECT);
  if (f) f.setContent(text);
  else f = folder.createFile(PROJECT, text, 'application/json');
  var r = ref_(f);
  r.title = String(p.title || '').slice(0, 200);
  r.projectId = String(p.projectId || '').slice(0, 80);
  r.updatedAt = new Date().toISOString();
  m.project = r;
  return saveManifest_(folder, m);
}

function putPart_(folder, p) {
  var s = p.slot || {};
  if (!ID_RE.test(String(s.trackId || ''))) throw new Error('Bad voice id');
  if (!p.audio || !p.audio.data) throw new Error('Recording missing');
  var m = manifest_(folder) || { slots: {} };
  if (!m.slots) m.slots = {};
  var old = m.slots[s.trackId];
  var make = function (part, kind) {
    var blob = Utilities.newBlob(Utilities.base64Decode(part.data), String(part.mimeType || 'application/octet-stream'));
    blob.setName(safe_(part.name, 'part_' + s.trackId + '_' + kind));
    return ref_(folder.createFile(blob));
  };
  var audio = make(p.audio, 'audio');
  var video = p.video && p.video.data ? make(p.video, 'video') : null;
  if (old) {
    trash_(old.audio);
    trash_(old.video);
  }
  m.slots[s.trackId] = {
    trackId: s.trackId,
    voiceName: String(s.voiceName || '').slice(0, 80),
    nickname: String(s.nickname || '').slice(0, 40),
    kind: video ? 'video' : 'audio',
    audio: audio,
    video: video || undefined,
    durationSec: Number(s.durationSec) || 0,
    startSongSec: Number(s.startSongSec) || 0,
    latencyMs: Number(s.latencyMs) || 0,
    offsetMs: Number(s.offsetMs) || 0,
    revision: (old && old.revision ? old.revision : 0) + 1,
    updatedAt: new Date().toISOString()
  };
  return saveManifest_(folder, m);
}
`;
