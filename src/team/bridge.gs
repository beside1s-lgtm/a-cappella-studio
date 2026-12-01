// School Score Studio - team connection (version 2)
// The team leader pastes this into script.google.com once and deploys it:
//   Deploy > New deployment > type: Web app
//   Execute as: Me    Who has access: Anyone
// One deployment serves every team of this leader. Nothing here needs editing.
//
// Files in each team folder (the folder the leader links in the app):
//   sss-team.json       team name, leader, members, songs, assignments
//   sss-practice.json   practice seconds and runs per member, song and day,
//                       and test scores per member, song and part
//   <song title>/       one folder per song: project.acs.json, submissions.json,
//                       submissions/<member id>.<ext>

var TEAM_FILE = 'sss-team.json';
var PRACTICE_FILE = 'sss-practice.json';
var PROJECT_FILE = 'project.acs.json';
var SUBMISSIONS_FILE = 'submissions.json';
var SUBMISSIONS_DIR = 'submissions';
var ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
var PIN_RE = /^[0-9]{4}$/;
var MAX_FAILS = 5;
var LOCK_MINUTES = 15;
var TOKEN_DAYS = 30;
var KEEP_DAYS = 120;
var MAX_MEMBERS = 300;

function doGet(e) {
  return reply_(handle_(e && e.parameter ? e.parameter : {}));
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return reply_({ ok: false, code: 'format', message: 'Bad request body' });
  }
  return reply_(handle_(body));
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) {
  var e = new Error(message || code);
  e.code = code;
  return e;
}

var READS = { ping: 1, teamInfo: 1, me: 1, song: 1, roster: 1, songs: 1, openSong: 1, submission: 1 };

function handle_(p) {
  try {
    if (p.a === 'ping') return { ok: true, app: 'sss-bridge', version: 2 };
    var action = ACTIONS[p.a];
    if (!action) throw fail_('format', 'Unknown action');
    var folder = teamFolder_(p.team);
    if (READS[p.a]) return action(folder, p);
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) throw fail_('busy', 'Another change is running');
    try {
      return action(folder, p);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    var msg = String((err && err.message) || err);
    var code = err && err.code;
    if (!code) {
      // Google's messages follow the deploying account's language (English or Korean).
      if (/no item with the given id|not found|invalid argument: id|\uc798\ubabb\ub41c .*ID|\ucc3e\uc744 \uc218 \uc5c6/i.test(msg)) code = 'not_found';
      else if (/access denied|permission|\uc561\uc138\uc2a4\uac00 \uac70\ubd80|\uad8c\ud55c/i.test(msg)) code = 'no_access';
      else if (/too large|exceeds|\ub108\ubb34 \ud07d|\ucd08\uacfc/i.test(msg)) code = 'too_large';
      else code = 'bridge';
    }
    return { ok: false, code: code, message: msg };
  }
}

/* ------------------------------------------------------------------ */
/* Storage helpers                                                     */
/* ------------------------------------------------------------------ */

function teamFolder_(id) {
  if (!id || !ID_RE.test(String(id))) throw fail_('not_found', 'Folder not found');
  var folder;
  try {
    folder = DriveApp.getFolderById(String(id));
    folder.getName();
  } catch (err) {
    throw fail_('not_found', 'Folder not found');
  }
  return folder;
}

function find_(folder, name) {
  // Files in the trash still show up here; a deleted team must stay deleted.
  var it = folder.getFilesByName(name);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) return f;
  }
  return null;
}

function readJson_(folder, name) {
  var f = find_(folder, name);
  if (!f) return null;
  return JSON.parse(f.getBlob().getDataAsString('UTF-8'));
}

function writeJson_(folder, name, obj) {
  var text = JSON.stringify(obj);
  var f = find_(folder, name);
  if (f) f.setContent(text);
  else f = folder.createFile(name, text, 'application/json');
  return f;
}

function loadTeam_(folder) {
  var t = readJson_(folder, TEAM_FILE);
  if (!t) throw fail_('no_team', 'This folder has no team yet');
  return t;
}

function saveTeam_(folder, t) {
  t.updatedAt = now_();
  writeJson_(folder, TEAM_FILE, t);
}

function now_() {
  return new Date().toISOString();
}

function hash_(salt, value) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + value, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes);
}

function randomId_(prefix) {
  return prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 20);
}

function cleanName_(s, max) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, max || 30);
}

function sameName_(a, b) {
  return cleanName_(a).toLowerCase() === cleanName_(b).toLowerCase();
}

/* ------------------------------------------------------------------ */
/* Who is asking                                                       */
/* ------------------------------------------------------------------ */

function leader_(t, p) {
  var token = String(p.lt || '');
  var h = token ? hash_(t.pin.salt, 'lt:' + token) : '';
  var nowMs = Date.now();
  for (var i = 0; i < (t.leaderTokens || []).length; i++) {
    var x = t.leaderTokens[i];
    if (x.h === h && Date.parse(x.exp) > nowMs) return true;
  }
  throw fail_('auth', 'Please sign in as the team leader again');
}

function member_(t, p) {
  var id = String(p.mid || '');
  var m = null;
  for (var i = 0; i < t.members.length; i++) if (t.members[i].id === id) m = t.members[i];
  if (!m || !m.th || m.th !== hash_(t.pin.salt, 'mt:' + String(p.mt || ''))) throw fail_('auth', 'Not a member of this team');
  return m;
}

function newLeaderToken_(t) {
  var token = Utilities.getUuid() + Utilities.getUuid();
  var exp = new Date(Date.now() + TOKEN_DAYS * 86400000).toISOString();
  var nowMs = Date.now();
  t.leaderTokens = (t.leaderTokens || []).filter(function (x) { return Date.parse(x.exp) > nowMs; }).slice(-9);
  t.leaderTokens.push({ h: hash_(t.pin.salt, 'lt:' + token), exp: exp });
  return token;
}

/* ------------------------------------------------------------------ */
/* Views                                                               */
/* ------------------------------------------------------------------ */

function summary_(t) {
  return { teamName: t.teamName, leaderName: t.leaderName, joinKey: t.joinKey, created: t.created };
}

function songById_(t, id) {
  for (var i = 0; i < t.songs.length; i++) if (t.songs[i].id === id) return t.songs[i];
  return null;
}

function publicSong_(s) {
  return { id: s.id, title: s.title, mode: s.mode, updatedAt: s.updatedAt, parts: s.parts || [] };
}

function submissions_(songFolder) {
  return readJson_(songFolder, SUBMISSIONS_FILE) || {};
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

var ACTIONS = {};

/** Team name for the join screen (only with the invite's join key). */
ACTIONS.teamInfo = function (folder, p) {
  var t = loadTeam_(folder);
  if (String(p.jk || '') !== t.joinKey) throw fail_('key', 'This invite is no longer valid');
  return { ok: true, teamName: t.teamName };
};

ACTIONS.create = function (folder, p) {
  if (find_(folder, TEAM_FILE)) throw fail_('exists', 'This folder already holds a team');
  var teamName = cleanName_(p.teamName, 40);
  var leaderName = cleanName_(p.leaderName, 30);
  if (!teamName || !leaderName) throw fail_('format', 'Team name and leader name are needed');
  if (!PIN_RE.test(String(p.pin || ''))) throw fail_('format', 'The key must be 4 digits');
  var salt = Utilities.getUuid();
  var t = {
    format: 'sss-team',
    version: 1,
    teamName: teamName,
    leaderName: leaderName,
    pin: { salt: salt, hash: hash_(salt, 'pin:' + p.pin) },
    joinKey: randomId_('j'),
    leaderTokens: [],
    fail: { n: 0, until: '' },
    members: [],
    songs: [],
    assign: {},
    created: now_(),
  };
  var token = newLeaderToken_(t);
  saveTeam_(folder, t);
  return { ok: true, leaderToken: token, team: summary_(t), folderName: folder.getName() };
};

ACTIONS.login = function (folder, p) {
  var t = loadTeam_(folder);
  var nowMs = Date.now();
  if (t.fail && t.fail.until && Date.parse(t.fail.until) > nowMs) throw fail_('locked', t.fail.until);
  var ok = sameName_(p.leaderName, t.leaderName) && hash_(t.pin.salt, 'pin:' + String(p.pin || '')) === t.pin.hash;
  if (!ok) {
    var n = (t.fail && t.fail.n) || 0;
    n++;
    t.fail = n >= MAX_FAILS ? { n: 0, until: new Date(nowMs + LOCK_MINUTES * 60000).toISOString() } : { n: n, until: '' };
    saveTeam_(folder, t);
    throw fail_(t.fail.until ? 'locked' : 'pin', t.fail.until || String(MAX_FAILS - n));
  }
  t.fail = { n: 0, until: '' };
  var token = newLeaderToken_(t);
  saveTeam_(folder, t);
  return { ok: true, leaderToken: token, team: summary_(t), folderName: folder.getName() };
};

ACTIONS.join = function (folder, p) {
  var t = loadTeam_(folder);
  if (String(p.jk || '') !== t.joinKey) throw fail_('key', 'This invite is no longer valid');
  var name = cleanName_(p.name, 20);
  if (!name) throw fail_('format', 'A name is needed');
  var token = Utilities.getUuid() + Utilities.getUuid();
  var m = null;
  for (var i = 0; i < t.members.length; i++) if (sameName_(t.members[i].name, name)) m = t.members[i];
  if (m) {
    if (!m.relink) throw fail_('name_taken', name);
    m.relink = false;
  } else {
    if (t.members.length >= MAX_MEMBERS) throw fail_('format', 'The team is full');
    m = { id: randomId_('m'), name: name, joinedAt: now_() };
    t.members.push(m);
  }
  m.th = hash_(t.pin.salt, 'mt:' + token);
  saveTeam_(folder, t);
  return { ok: true, memberId: m.id, memberToken: token, name: m.name, teamName: t.teamName };
};

/** A member's songs, parts and submission state. */
ACTIONS.me = function (folder, p) {
  var t = loadTeam_(folder);
  var m = member_(t, p);
  var mine = t.assign[m.id] || {};
  var songs = [];
  for (var id in mine) {
    var s = songById_(t, id);
    if (!s) continue;
    var sub = null;
    try {
      sub = s.folderId ? submissions_(DriveApp.getFolderById(s.folderId))[m.id] : null;
    } catch (err) {}
    var out = publicSong_(s);
    out.trackId = mine[id];
    out.submittedAt = sub && sub.trackId === mine[id] ? sub.at : null;
    songs.push(out);
  }
  var pdata = readJson_(folder, PRACTICE_FILE) || { m: {} };
  var practice = pdata.m[m.id] || {};
  var tests = (pdata.t || {})[m.id] || {};
  return { ok: true, teamName: t.teamName, name: m.name, songs: songs, practice: practice, tests: tests };
};

ACTIONS.song = function (folder, p) {
  var t = loadTeam_(folder);
  var m = member_(t, p);
  var mine = t.assign[m.id] || {};
  if (!mine[p.song]) throw fail_('not_assigned', 'This song is not handed out to you');
  return songText_(t, p.song);
};

function songText_(t, id) {
  var s = songById_(t, id);
  if (!s || !s.folderId) throw fail_('not_found', 'Song not found');
  var f = find_(DriveApp.getFolderById(s.folderId), PROJECT_FILE);
  if (!f) throw fail_('not_found', 'Song file not found');
  return { ok: true, text: f.getBlob().getDataAsString('UTF-8'), song: publicSong_(s) };
}

ACTIONS.submit = function (folder, p) {
  var t = loadTeam_(folder);
  var m = member_(t, p);
  var mine = t.assign[m.id] || {};
  var trackId = mine[p.song];
  if (!trackId) throw fail_('not_assigned', 'This song is not handed out to you');
  var s = songById_(t, p.song);
  if (!s || !s.folderId) throw fail_('not_found', 'Song not found');
  if (!p.audio || !p.audio.data) throw fail_('format', 'Recording missing');
  var songFolder = DriveApp.getFolderById(s.folderId);
  var dirs = songFolder.getFoldersByName(SUBMISSIONS_DIR);
  var dir = dirs.hasNext() ? dirs.next() : songFolder.createFolder(SUBMISSIONS_DIR);
  var mime = String(p.audio.mimeType || 'audio/webm');
  var ext = /ogg/.test(mime) ? 'ogg' : /mp4|aac|m4a/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'webm';
  var blob = Utilities.newBlob(Utilities.base64Decode(p.audio.data), mime, m.id + '.' + ext);
  var file = dir.createFile(blob);
  var subs = submissions_(songFolder);
  var old = subs[m.id];
  if (old && old.fileId) {
    try {
      DriveApp.getFileById(old.fileId).setTrashed(true);
    } catch (err) {}
  }
  subs[m.id] = {
    fileId: file.getId(),
    trackId: trackId,
    mimeType: mime,
    size: file.getSize(),
    durationSec: Number(p.durationSec) || 0,
    startSongSec: Number(p.startSongSec) || 0,
    latencyMs: Number(p.latencyMs) || 0,
    offsetMs: Number(p.offsetMs) || 0,
    at: now_(),
  };
  writeJson_(songFolder, SUBMISSIONS_FILE, subs);
  return { ok: true, at: subs[m.id].at };
};

/**
 * Adds practice: entries [{ song, day: 'YYYY-MM-DD', sec, last, runs }] and
 * test scores: tests [{ song, track, score 0..100, pitch, timing, at }].
 */
ACTIONS.practice = function (folder, p) {
  var t = loadTeam_(folder);
  var m = member_(t, p);
  var data = readJson_(folder, PRACTICE_FILE) || { m: {} };
  // A batch the device sends again (no reply seen the first time) is counted once.
  var batch = String(p.batch || '');
  data.seen = data.seen || {};
  var seen = data.seen[m.id] || [];
  if (batch && seen.indexOf(batch) >= 0) return { ok: true, duplicate: true };
  if (batch) data.seen[m.id] = seen.concat([batch]).slice(-30);
  var mine = data.m[m.id] || {};
  var entries = p.entries || [];
  var cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  for (var i = 0; i < entries.length && i < 200; i++) {
    var e = entries[i];
    if (!e || !ID_RE.test(String(e.song || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.day || ''))) continue;
    var sec = Math.max(0, Math.min(6 * 3600, Math.round(Number(e.sec) || 0)));
    var runs = Math.max(0, Math.min(500, Math.round(Number(e.runs) || 0)));
    if (!sec && !runs) continue;
    var song = mine[e.song] || { d: {}, last: '' };
    if (sec) song.d[e.day] = Math.min(86400, (song.d[e.day] || 0) + sec);
    if (runs) {
      song.n = song.n || {};
      song.n[e.day] = (song.n[e.day] || 0) + runs;
    }
    var last = String(e.last || '');
    if (last > song.last) song.last = last;
    for (var day in song.d) if (day < cutoff) delete song.d[day];
    if (song.n) for (var nd in song.n) if (nd < cutoff) delete song.n[nd];
    mine[e.song] = song;
  }
  data.m[m.id] = mine;
  data.t = data.t || {};
  var myTests = data.t[m.id] || {};
  var tests = p.tests || [];
  for (var j = 0; j < tests.length && j < 100; j++) {
    var x = tests[j];
    if (!x || !ID_RE.test(String(x.song || '')) || !ID_RE.test(String(x.track || ''))) continue;
    var score = Math.round(Number(x.score));
    if (!(score >= 0 && score <= 100)) continue;
    var at = String(x.at || now_()).slice(0, 40);
    var bySong = myTests[x.song] || {};
    var rec = bySong[x.track] || { n: 0, best: 0, bestAt: '', last: 0, at: '' };
    rec.n += 1;
    if (score >= rec.best) {
      rec.best = score;
      rec.bestAt = at;
    }
    if (at >= rec.at) {
      rec.last = score;
      rec.at = at;
      var pitch = Math.round(Number(x.pitch));
      rec.pitch = x.pitch !== null && pitch >= 0 && pitch <= 100 ? pitch : null;
      rec.timing = Math.max(0, Math.min(100, Math.round(Number(x.timing) || 0)));
    }
    bySong[x.track] = rec;
    myTests[x.song] = bySong;
  }
  data.t[m.id] = myTests;
  writeJson_(folder, PRACTICE_FILE, data);
  return { ok: true };
};

/** Everything the leader's team screen shows, in one call. */
ACTIONS.roster = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  var subs = {};
  for (var i = 0; i < t.songs.length; i++) {
    var s = t.songs[i];
    if (!s.folderId) continue;
    try {
      var all = submissions_(DriveApp.getFolderById(s.folderId));
      var lite = {};
      for (var mid in all) lite[mid] = { trackId: all[mid].trackId, at: all[mid].at, durationSec: all[mid].durationSec, size: all[mid].size };
      subs[s.id] = lite;
    } catch (err) {
      subs[s.id] = {};
    }
  }
  var members = t.members.map(function (m) {
    return { id: m.id, name: m.name, joinedAt: m.joinedAt, relink: !!m.relink, active: !!m.th };
  });
  var pdata = readJson_(folder, PRACTICE_FILE) || { m: {} };
  return {
    ok: true,
    team: summary_(t),
    folderName: folder.getName(),
    members: members,
    songs: t.songs.map(publicSong_),
    assign: t.assign,
    practice: pdata.m,
    tests: pdata.t || {},
    submissions: subs,
  };
};

ACTIONS.songs = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  return { ok: true, songs: t.songs.map(publicSong_) };
};

ACTIONS.openSong = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  return songText_(t, p.song);
};

/** Saves the leader's song; the first save makes a new song folder named after the title. */
ACTIONS.saveSong = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  var id = String(p.song || '');
  if (!ID_RE.test(id)) throw fail_('format', 'Bad song id');
  var text = String(p.text || '');
  if (!text) throw fail_('format', 'Empty song');
  var title = cleanName_(p.title, 80) || 'Untitled';
  var s = songById_(t, id);
  var songFolder = null;
  if (s && s.folderId) {
    try {
      songFolder = DriveApp.getFolderById(s.folderId);
      if (songFolder.isTrashed()) songFolder = null;
    } catch (err) {
      songFolder = null;
    }
  }
  if (!songFolder) {
    var base = title.replace(/[\\/:*?"<>|]/g, '_');
    var name = base;
    for (var n = 2; folder.getFoldersByName(name).hasNext(); n++) name = base + ' (' + n + ')';
    songFolder = folder.createFolder(name);
  }
  var f = writeJson_(songFolder, PROJECT_FILE, JSON.parse(text));
  var parts = (p.parts || []).slice(0, 200).map(function (x) {
    return { trackId: String(x.trackId || ''), name: cleanName_(x.name, 40) };
  });
  if (!s) {
    s = { id: id };
    t.songs.push(s);
  }
  s.title = title;
  s.mode = String(p.mode || 'acappella');
  s.folderId = songFolder.getId();
  s.fileId = f.getId();
  s.parts = parts;
  s.updatedAt = now_();
  // Assignments to parts the song no longer has are dropped.
  for (var mid in t.assign) {
    var tid = t.assign[mid][id];
    if (tid && !parts.some(function (x) { return x.trackId === tid; })) delete t.assign[mid][id];
  }
  saveTeam_(folder, t);
  return { ok: true, song: publicSong_(s), folderName: songFolder.getName() };
};

/** Hands a song and part to members (trackId empty = take the song back). */
ACTIONS.assign = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  var s = songById_(t, String(p.song || ''));
  if (!s) throw fail_('not_found', 'Song not found');
  var trackId = String(p.trackId || '');
  if (trackId && !(s.parts || []).some(function (x) { return x.trackId === trackId; })) throw fail_('format', 'Unknown part');
  var ids = p.members || [];
  for (var i = 0; i < ids.length; i++) {
    var mid = String(ids[i]);
    if (!t.members.some(function (m) { return m.id === mid; })) continue;
    var mine = t.assign[mid] || {};
    if (trackId) mine[s.id] = trackId;
    else delete mine[s.id];
    t.assign[mid] = mine;
  }
  saveTeam_(folder, t);
  return { ok: true, assign: t.assign };
};

ACTIONS.submission = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  var s = songById_(t, String(p.song || ''));
  if (!s || !s.folderId) throw fail_('not_found', 'Song not found');
  var sub = submissions_(DriveApp.getFolderById(s.folderId))[String(p.member || '')];
  if (!sub) throw fail_('not_found', 'No submission');
  var b = DriveApp.getFileById(sub.fileId).getBlob();
  return { ok: true, meta: sub, mimeType: sub.mimeType, data: Utilities.base64Encode(b.getBytes()) };
};

/** remove: take a member out. relink: let the same name join again from a new device. rename. */
ACTIONS.member = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  var id = String(p.id || '');
  var m = null;
  for (var i = 0; i < t.members.length; i++) if (t.members[i].id === id) m = t.members[i];
  if (!m) throw fail_('not_found', 'Member not found');
  if (p.op === 'remove') {
    t.members = t.members.filter(function (x) { return x.id !== id; });
    delete t.assign[id];
  } else if (p.op === 'relink') {
    m.relink = true;
    m.th = '';
  } else if (p.op === 'rename') {
    var name = cleanName_(p.name, 20);
    if (!name) throw fail_('format', 'A name is needed');
    if (t.members.some(function (x) { return x.id !== id && sameName_(x.name, name); })) throw fail_('name_taken', name);
    m.name = name;
  } else throw fail_('format', 'Unknown member change');
  saveTeam_(folder, t);
  return { ok: true };
};

/**
 * Deletes the team (leader, with name and key again). The team file, the
 * practice file and every song folder (scores and members' recordings) go to
 * the Drive trash, where the leader can restore them for 30 days. The team
 * folder itself and anything else in it stay. Every member is disconnected.
 */
ACTIONS.deleteTeam = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  if (!sameName_(p.leaderName, t.leaderName) || hash_(t.pin.salt, 'pin:' + String(p.pin || '')) !== t.pin.hash) {
    throw fail_('pin', 'Name or key is not right');
  }
  var songs = 0;
  for (var i = 0; i < t.songs.length; i++) {
    var s = t.songs[i];
    if (!s.folderId) continue;
    try {
      DriveApp.getFolderById(s.folderId).setTrashed(true);
      songs++;
    } catch (err) {}
  }
  var pf = find_(folder, PRACTICE_FILE);
  if (pf) pf.setTrashed(true);
  var tf = find_(folder, TEAM_FILE);
  if (tf) tf.setTrashed(true);
  return { ok: true, songs: songs, members: t.members.length };
};

ACTIONS.settings = function (folder, p) {
  var t = loadTeam_(folder);
  leader_(t, p);
  if (p.teamName !== undefined) t.teamName = cleanName_(p.teamName, 40) || t.teamName;
  if (p.leaderName !== undefined) t.leaderName = cleanName_(p.leaderName, 30) || t.leaderName;
  if (p.pin !== undefined) {
    if (!PIN_RE.test(String(p.pin))) throw fail_('format', 'The key must be 4 digits');
    t.pin.hash = hash_(t.pin.salt, 'pin:' + p.pin);
  }
  if (p.newJoinKey) t.joinKey = randomId_('j');
  saveTeam_(folder, t);
  return { ok: true, team: summary_(t) };
};
