/* =====================================================================
 * Code.gs — VT Stats backend (Google Apps Script + Google Sheet)
 *
 * The tour owner pastes this into a Google Apps Script project bound to a
 * Google Sheet, sets one password, and deploys it as a Web App. The injected
 * statrec.js then POSTs events here and GETs summaries.
 *
 * SETUP (the builder shows these steps too):
 *   1. Create a new Google Sheet (this is where stats are stored & exported).
 *   2. Extensions ▸ Apps Script. Delete the sample, paste this whole file.
 *   3. Run `setup` once (Run ▸ setup) and authorise. It creates the tabs and
 *      stores your owner password.  >>> EDIT OWNER_PASSWORD BELOW FIRST <<<
 *   4. Deploy ▸ New deployment ▸ type "Web app":
 *        Execute as: Me     Who has access: Anyone
 *      Copy the Web app URL — paste it into VT-Stats-Builder.
 *
 * Security: public GETs return only the counts you allow (PUBLIC_FIELDS).
 * Full stats require the owner password, verified here server-side.
 * ===================================================================== */

/* ▼▼▼ EDIT THESE ▼▼▼ */
var OWNER_PASSWORD   = 'change-me-please';   // owner unlocks pro stats with this
var ONLINE_WINDOW_SEC = 90;                  // a session is "online" if seen within this
var PUBLIC_FIELDS    = ['online', 'totalVisits'];  // what anonymous visitors may see
/* ▲▲▲ EDIT THESE ▲▲▲ */

var EVENTS_SHEET   = 'events';
var SESSIONS_SHEET = 'sessions';
var EVENT_COLS = ['ts', 'type', 'tourId', 'visitorId', 'sessionId', 'sceneId',
  'label', 'seconds', 'target', 'referrer', 'os', 'browser', 'device', 'lang',
  'screen', 'url'];

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, EVENTS_SHEET, EVENT_COLS);
  ensureSheet_(ss, SESSIONS_SHEET, ['sessionId', 'tourId', 'lastSeen', 'visitorId', 'scene']);
  PropertiesService.getScriptProperties().setProperty('OWNER_PASSWORD', OWNER_PASSWORD);
  return 'Setup complete. Now Deploy ▸ New deployment ▸ Web app.';
}

function ensureSheet_(ss, name, header) {
  var sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); }
  if (sh.getLastRow() === 0) { sh.appendRow(header); sh.setFrozenRows(1); }
  return sh;
}

/* ---------- ingest -------------------------------------------------- */
function doPost(e) {
  try {
    var ev = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ensureSheet_(ss, EVENTS_SHEET, EVENT_COLS);
    var d = ev.device || {};
    sh.appendRow([ev.ts || Date.now(), ev.type, ev.tourId, ev.visitorId,
      ev.sessionId, ev.sceneId || '', ev.label || '', ev.seconds || '',
      ev.target || '', ev.referrer || '', d.os || '', d.browser || '',
      d.device || '', d.lang || '', d.screen || '', ev.url || '']);
    // keep a live presence row for "online now"
    if (ev.type === 'visit' || ev.type === 'ping' || ev.type === 'scene') {
      upsertSession_(ss, ev);
    }
    return json_({ ok: true });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function upsertSession_(ss, ev) {
  var sh = ensureSheet_(ss, SESSIONS_SHEET, ['sessionId', 'tourId', 'lastSeen', 'visitorId', 'scene']);
  var data = sh.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (data[i][0] === ev.sessionId) {
      sh.getRange(i + 1, 3).setValue(ev.ts || Date.now());
      if (ev.scene || ev.sceneId) sh.getRange(i + 1, 5).setValue(ev.scene || ev.sceneId);
      return;
    }
  }
  sh.appendRow([ev.sessionId, ev.tourId, ev.ts || Date.now(), ev.visitorId, ev.scene || ev.sceneId || '']);
}

/* ---------- summaries ----------------------------------------------- */
function doGet(e) {
  var p = e.parameter || {};
  if (p.action !== 'summary') return json_({ ok: true, hint: 'statrec backend' });
  var tourId = p.tourId || '';
  var owner = false;
  if (p.scope === 'owner') {
    var pw = PropertiesService.getScriptProperties().getProperty('OWNER_PASSWORD') || OWNER_PASSWORD;
    owner = (p.token && p.token === hexDigest_(pw));
    if (!owner) return json_({ error: 'auth' });
  }
  var full = computeSummary_(tourId);
  if (owner) { full.scope = 'owner'; return json_(full); }
  // public: expose only whitelisted fields
  var pub = { scope: 'public', mode: 'cloud' };
  PUBLIC_FIELDS.forEach(function (f) { if (full[f] !== undefined) pub[f] = full[f]; });
  return json_(pub);
}

function computeSummary_(tourId) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ensureSheet_(ss, EVENTS_SHEET, EVENT_COLS);
  var rows = sh.getDataRange().getValues();
  var col = {}; EVENT_COLS.forEach(function (c, i) { col[c] = i; });
  var sessions = {}, visitors = {}, scenes = {}, dwell = {}, dwellN = {},
      clicks = {}, devices = {}, refs = {}, daily = {};
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    if (tourId && r[col.tourId] !== tourId) continue;
    var type = r[col.type];
    if (type === 'visit') {
      sessions[r[col.sessionId]] = 1;
      visitors[r[col.visitorId]] = 1;
      var dev = (r[col.os] || '?') + ' / ' + (r[col.browser] || '?');
      devices[dev] = (devices[dev] || 0) + 1;
      if (r[col.referrer]) refs[r[col.referrer]] = (refs[r[col.referrer]] || 0) + 1;
      var day = new Date(Number(r[col.ts])).toISOString().slice(0, 10);
      daily[day] = (daily[day] || 0) + 1;
    } else if (type === 'scene') {
      var lbl = r[col.label] || r[col.sceneId];
      scenes[lbl] = (scenes[lbl] || 0) + 1;
    } else if (type === 'dwell') {
      var l2 = r[col.label] || r[col.sceneId];
      dwell[l2] = (dwell[l2] || 0) + Number(r[col.seconds] || 0);
      dwellN[l2] = (dwellN[l2] || 0) + 1;
    } else if (type === 'click') {
      clicks[r[col.target]] = (clicks[r[col.target]] || 0) + 1;
    }
  }
  // average the dwell
  var avgDwell = {};
  Object.keys(dwell).forEach(function (k) { avgDwell[k] = Math.round(dwell[k] / (dwellN[k] || 1)); });
  return {
    mode: 'cloud',
    online: countOnline_(ss, tourId),
    totalVisits: Object.keys(sessions).length,
    uniqueVisitors: Object.keys(visitors).length,
    sceneViews: scenes, dwell: avgDwell, clicks: clicks,
    devices: devices, referrers: refs, daily: daily
  };
}

function countOnline_(ss, tourId) {
  var sh = ensureSheet_(ss, SESSIONS_SHEET, ['sessionId', 'tourId', 'lastSeen', 'visitorId', 'scene']);
  var rows = sh.getDataRange().getValues(), n = 0, cutoff = Date.now() - ONLINE_WINDOW_SEC * 1000;
  for (var i = 1; i < rows.length; i++) {
    if (tourId && rows[i][1] !== tourId) continue;
    if (Number(rows[i][2]) >= cutoff) n++;
  }
  return n;
}

function hexDigest_(str) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  return bytes.map(function(b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
