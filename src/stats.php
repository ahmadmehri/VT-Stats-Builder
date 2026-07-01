<?php
/* =====================================================================
 * stats.php — VT Stats backend for your OWN web hosting.
 *
 * Upload this ONE file into the same folder as your published 3DVista tour
 * (next to index.htm). The injected statrec.js talks to it at "stats.php".
 * No database, no external service, no setup — it stores data in a folder
 * it creates next to itself.
 *
 * Set your owner password below. That's the only thing you must change.
 * ===================================================================== */

/* ▼▼▼ EDIT THIS ▼▼▼ */
$OWNER_PASSWORD    = 'change-me-please';     // unlocks the full owner stats
/* ▲▲▲ EDIT THIS ▲▲▲ */

$ONLINE_WINDOW_SEC = 90;                      // "online now" = seen within this many seconds
$PUBLIC_FIELDS     = array('online', 'totalVisits', 'likes', 'dislikes');  // what anonymous visitors may read
$DATA_DIR          = __DIR__ . '/vt-stats-data';      // created automatically

header('Content-Type: application/json; charset=utf-8');

/* ---- ensure a protected data folder exists ---- */
if (!is_dir($DATA_DIR)) {
  @mkdir($DATA_DIR, 0775, true);
  // block direct web access to the raw data (Apache / .htaccess).
  // Nginx users: add `location /vt-stats-data { deny all; }` to your server block instead.
  @file_put_contents($DATA_DIR . '/.htaccess',
    "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");
  @file_put_contents($DATA_DIR . '/index.html', ''); // no directory listing
}
$EVENTS = $DATA_DIR . '/events.ndjson';
$SESS   = $DATA_DIR . '/sessions.json';

$method = $_SERVER['REQUEST_METHOD'];
$action_param = isset($_GET['action']) ? $_GET['action'] : '';
if ($method === 'POST' && $action_param === 'restore') { handle_restore(); }
else if ($method === 'POST') { handle_post(); }
else { handle_get(); }

/* =====================================================================
 * ingest one event (POST, body = JSON, sent by statrec.js)
 * ===================================================================*/
function handle_post() {
  global $EVENTS, $SESS;
  $raw = file_get_contents('php://input');
  $ev  = json_decode($raw, true);
  if (!is_array($ev) || empty($ev['type'])) { echo json_encode(array('ok' => false)); return; }

  // append the event as one JSON line (atomic, locked)
  $line = json_encode($ev) . "\n";
  $fp = @fopen($EVENTS, 'ab');
  if ($fp) { flock($fp, LOCK_EX); fwrite($fp, $line); flock($fp, LOCK_UN); fclose($fp); }

  // keep a live presence record for "online now"
  if (in_array($ev['type'], array('visit', 'ping', 'scene'))) {
    $fp2 = @fopen($SESS, 'c+b');
    if ($fp2) {
      flock($fp2, LOCK_EX);
      $txt = stream_get_contents($fp2);
      $s = $txt ? json_decode($txt, true) : array();
      if (!is_array($s)) $s = array();
      $sid = isset($ev['sessionId']) ? $ev['sessionId'] : 'anon';
      $s[$sid] = array(
        't'  => isset($ev['ts']) ? $ev['ts'] : round(microtime(true) * 1000),
        'tour' => isset($ev['tourId']) ? $ev['tourId'] : '',
        'scene' => isset($ev['scene']) ? $ev['scene'] : (isset($ev['sceneId']) ? $ev['sceneId'] : '')
      );
      ftruncate($fp2, 0); rewind($fp2); fwrite($fp2, json_encode($s));
      flock($fp2, LOCK_UN); fclose($fp2);
    }
  }
  echo json_encode(array('ok' => true));
}

/* =====================================================================
 * serve a summary (GET ?action=summary&scope=public|owner&tourId=…&token=…)
 * ===================================================================*/
function handle_get() {
  global $OWNER_PASSWORD, $PUBLIC_FIELDS, $EVENTS;
  $action = isset($_GET['action']) ? $_GET['action'] : '';

  if ($action === 'backup') {
    $owner = (isset($_GET['token']) && hash_equals(hash('sha256', $OWNER_PASSWORD), $_GET['token']));
    if (!$owner) { echo json_encode(array('error' => 'auth')); return; }
    if (!is_file($EVENTS)) { echo json_encode(array('error' => 'no data yet')); return; }
    header('Content-Type: application/x-ndjson');
    header('Content-Disposition: attachment; filename="vt-stats-backup.ndjson"');
    header('Content-Length: ' . filesize($EVENTS));
    readfile($EVENTS);
    return;
  }

  if ($action !== 'summary') { echo json_encode(array('ok' => true, 'hint' => 'statrec php backend')); return; }

  $tourId = isset($_GET['tourId']) ? $_GET['tourId'] : '';
  $scope  = isset($_GET['scope'])  ? $_GET['scope']  : 'public';

  $owner = false;
  if ($scope === 'owner') {
    $owner = (isset($_GET['token']) && hash_equals(hash('sha256', $OWNER_PASSWORD), $_GET['token']));
    if (!$owner) { echo json_encode(array('error' => 'auth')); return; }
  }

  $full = compute_summary($tourId);
  if ($owner) { $full['scope'] = 'owner'; echo json_encode($full); return; }

  $pub = array('scope' => 'public', 'mode' => 'server');
  foreach ($PUBLIC_FIELDS as $f) { if (isset($full[$f])) $pub[$f] = $full[$f]; }
  echo json_encode($pub);
}

function compute_summary($tourId) {
  global $EVENTS, $SESS, $ONLINE_WINDOW_SEC;
  $sessions = array(); $visitors = array(); $scenes = array();
  $dwell = array(); $dwellN = array(); $clicks = array();
  $devices = array(); $refs = array(); $daily = array();
  $votes = array(); $commentMap = array(); // keyed by visitorId — latest wins
  $sessionDwell = array(); // sessionId => total seconds on tour

  if (is_file($EVENTS) && ($fp = @fopen($EVENTS, 'rb'))) {
    while (($l = fgets($fp)) !== false) {
      $e = json_decode($l, true);
      if (!is_array($e) || !isset($e['type'])) continue;
      if ($tourId !== '' && (!isset($e['tourId']) || $e['tourId'] !== $tourId)) continue;
      $t = $e['type'];
      if ($t === 'visit') {
        if (isset($e['sessionId'])) $sessions[$e['sessionId']] = 1;
        if (isset($e['visitorId'])) $visitors[$e['visitorId']] = 1;
        $d = isset($e['device']) ? $e['device'] : array();
        $dev = (isset($d['os']) ? $d['os'] : '?') . ' / ' . (isset($d['browser']) ? $d['browser'] : '?');
        $devices[$dev] = (isset($devices[$dev]) ? $devices[$dev] : 0) + 1;
        if (!empty($e['referrer'])) $refs[$e['referrer']] = (isset($refs[$e['referrer']]) ? $refs[$e['referrer']] : 0) + 1;
        $day = gmdate('Y-m-d', (int)(($e['ts'] ?? 0) / 1000));
        $daily[$day] = (isset($daily[$day]) ? $daily[$day] : 0) + 1;
      } else if ($t === 'scene') {
        $lbl = !empty($e['label']) ? $e['label'] : (isset($e['sceneId']) ? $e['sceneId'] : '?');
        $scenes[$lbl] = (isset($scenes[$lbl]) ? $scenes[$lbl] : 0) + 1;
      } else if ($t === 'dwell') {
        $lbl = !empty($e['label']) ? $e['label'] : (isset($e['sceneId']) ? $e['sceneId'] : '?');
        $sec = isset($e['seconds']) ? (int)$e['seconds'] : 0;
        $dwell[$lbl]  = (isset($dwell[$lbl]) ? $dwell[$lbl] : 0) + $sec;
        $dwellN[$lbl] = (isset($dwellN[$lbl]) ? $dwellN[$lbl] : 0) + 1;
        if (isset($e['sessionId'])) {
          $sid = $e['sessionId'];
          $sessionDwell[$sid] = (isset($sessionDwell[$sid]) ? $sessionDwell[$sid] : 0) + $sec;
        }
      } else if ($t === 'click') {
        $tg = isset($e['target']) ? $e['target'] : '?';
        $clicks[$tg] = (isset($clicks[$tg]) ? $clicks[$tg] : 0) + 1;
      } else if ($t === 'like') {
        $val = isset($e['value']) ? (int)$e['value'] : 0;
        $vid = isset($e['visitorId']) ? $e['visitorId'] : 'anon';
        $votes[$vid] = $val; // overwrite: latest vote per visitor wins
      } else if ($t === 'comment') {
        if (!empty($e['text'])) {
          $vid = isset($e['visitorId']) ? $e['visitorId'] : 'anon';
          $commentMap[$vid] = array( // overwrite: latest comment per visitor wins
            'text'  => substr((string)$e['text'], 0, 200),
            'ts'    => isset($e['ts']) ? $e['ts'] : 0,
            'scene' => isset($e['scene']) ? $e['scene'] : ''
          );
        }
      }
    }
    fclose($fp);
  }

  $likes = 0; $dislikes = 0;
  foreach ($votes as $val) {
    if ($val === 1) $likes++;
    else if ($val === -1) $dislikes++;
  }
  $comments = array_values($commentMap);

  $avgDwell = array();
  foreach ($dwell as $k => $v) { $avgDwell[$k] = (int)round($v / max(1, $dwellN[$k])); }

  $avgSessionSec = 0;
  if (count($sessionDwell) > 0) {
    $avgSessionSec = (int)round(array_sum($sessionDwell) / count($sessionDwell));
  }

  return array(
    'mode' => 'server',
    'online' => count_online($tourId),
    'totalVisits' => count($sessions),
    'uniqueVisitors' => count($visitors),
    'likes' => $likes,
    'dislikes' => $dislikes,
    'comments' => $comments,
    'sceneViews' => (object)$scenes,
    'dwell' => (object)$avgDwell,
    'clicks' => (object)$clicks,
    'devices' => (object)$devices,
    'referrers' => (object)$refs,
    'daily' => (object)$daily,
    'avgSessionSec' => $avgSessionSec
  );
}

function handle_restore() {
  global $OWNER_PASSWORD, $EVENTS, $SESS, $DATA_DIR;
  $owner = (isset($_GET['token']) && hash_equals(hash('sha256', $OWNER_PASSWORD), $_GET['token']));
  if (!$owner) { echo json_encode(array('error' => 'auth')); return; }

  $raw = file_get_contents('php://input');
  if (!$raw || !trim($raw)) { echo json_encode(array('error' => 'empty')); return; }

  // validate every non-empty line is a JSON object
  $lines = preg_split('/\r?\n/', trim($raw));
  $count = 0;
  foreach ($lines as $line) {
    if (trim($line) === '') continue;
    $obj = json_decode($line, true);
    if (!is_array($obj)) { echo json_encode(array('error' => 'invalid format')); return; }
    $count++;
  }

  if (!is_dir($DATA_DIR)) {
    @mkdir($DATA_DIR, 0775, true);
    @file_put_contents($DATA_DIR . '/.htaccess',
      "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");
    @file_put_contents($DATA_DIR . '/index.html', '');
  }

  $fp = @fopen($EVENTS, 'wb');
  if (!$fp) { echo json_encode(array('error' => 'write failed')); return; }
  flock($fp, LOCK_EX);
  fwrite($fp, rtrim($raw) . "\n");
  flock($fp, LOCK_UN);
  fclose($fp);

  @unlink($SESS); // reset live presence; repopulates on next visit

  echo json_encode(array('ok' => true, 'events' => $count));
}

function count_online($tourId) {
  global $SESS, $ONLINE_WINDOW_SEC;
  if (!is_file($SESS)) return 0;
  $s = json_decode(@file_get_contents($SESS), true);
  if (!is_array($s)) return 0;
  $cutoff = round(microtime(true) * 1000) - $ONLINE_WINDOW_SEC * 1000;
  $n = 0;
  foreach ($s as $sid => $rec) {
    if ($tourId !== '' && (!isset($rec['tour']) || $rec['tour'] !== $tourId)) continue;
    if (isset($rec['t']) && $rec['t'] >= $cutoff) $n++;
  }
  return $n;
}
