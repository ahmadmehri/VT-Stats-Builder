/* =====================================================================
 * statrec.js — VT Stats Recorder for 3DVista virtual tours
 * Injected into a published tour by VT-Stats-Builder.html.
 *
 * - Tracks visits, sessions, scene views, dwell time, navigation paths,
 *   hotspot clicks, device/referrer info.
 * - Two transports: 'local' (this device only) and 'cloud' (Google Apps
 *   Script + Sheet owned by the tour owner; enables totals + "online now").
 * - Renders a small collapsible corner widget: public stats for everyone,
 *   full pro stats behind an owner password, plus Excel/CSV export.
 *
 * Configuration is provided by the builder as window.STATREC_CONFIG before
 * this file loads. All fields have safe defaults so the script also runs
 * standalone (local mode) for testing.
 * ===================================================================== */
(function () {
  'use strict';
  if (window.__STATREC_LOADED__) return;          // guard against double-inject
  window.__STATREC_LOADED__ = true;

  /* ---------- config + defaults ------------------------------------- */
  var DEFAULTS = {
    mode: 'local',                 // 'local' | 'cloud'
    endpoint: '',                  // Apps Script web-app URL (cloud mode)
    tourId: 'tour',
    ownerHash: '',                 // sha256 hex of owner password (local gate)
    sceneLabels: {},               // { mediaId: 'Human label' } baked by builder
    heartbeatSec: 15,
    onlineWindowSec: 60,
    pollMs: 1000,
    collectReferrer: true,
    collectDevice: true,
    publicStats: { online: true, totalVisits: true, sceneViews: false },
    ownerStats: {                  // what the owner panel shows
      online: true, totalVisits: true, uniqueVisitors: true, sceneViews: true,
      dwell: true, paths: true, clicks: true, devices: true, referrers: true, daily: true
    },
    widget: {
      enabled: true, position: 'bottom-right', theme: 'dark',
      accent: '#38bdf8', title: 'Tour stats', startCollapsed: true,
      showBranding: true, brandingText: 'stats by @rockbench', rtl: false,
      labels: {
        feedback: 'Feedback',
        commentPlaceholder: 'Leave a short comment…',
        sendComment: 'Send comment',
        updateComment: 'Update comment',
        msgSent: '✓ Thank you!',
        msgUpdated: '✓ Updated!',
        ownerLogin: 'Owner login',
        ownerAccess: 'Owner access',
        password: 'Password',
        unlock: 'Unlock',
        back: 'Back',
        lock: 'Lock',
        wrongPassword: 'Wrong password.'
      }
    }
  };
  var CFG = deepMerge(DEFAULTS, window.STATREC_CONFIG || {});

  /* ---------- small utils ------------------------------------------- */
  function deepMerge(a, b) {
    var o = {}, k;
    for (k in a) o[k] = a[k];
    for (k in b) {
      if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]))
        o[k] = deepMerge(a[k] || {}, b[k]);
      else o[k] = b[k];
    }
    return o;
  }
  function uid() {
    return 'xxxxxxxxxxxx'.replace(/x/g, function () {
      return ((Math.random() * 16) | 0).toString(16);
    }) + '-' + (Date.now().toString(36));
  }
  function now() { return Date.now(); }
  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function ssGet(k, d) { try { var v = sessionStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  async function sha256hex(str) {
    try {
      var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      return Array.prototype.map.call(new Uint8Array(buf),
        function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    } catch (e) { return ''; }
  }

  /* ---------- identity ---------------------------------------------- */
  var VKEY = 'statrec.vid.' + CFG.tourId;
  var SKEY = 'statrec.sid.' + CFG.tourId;
  var visitorId = lsGet(VKEY); if (!visitorId) { visitorId = uid(); lsSet(VKEY, visitorId); }
  var sessionId = ssGet(SKEY); var isNewSession = !sessionId;
  if (!sessionId) { sessionId = uid(); ssSet(SKEY, sessionId); }

  function deviceInfo() {
    if (!CFG.collectDevice) return {};
    var ua = navigator.userAgent || '';
    var os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' :
      /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' :
      /Linux/.test(ua) ? 'Linux' : 'Other';
    var br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' :
      /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' :
      /Safari\//.test(ua) ? 'Safari' : 'Other';
    var dev = /Mobi|Android|iPhone|iPod/.test(ua) ? 'mobile' :
      /iPad|Tablet/.test(ua) ? 'tablet' : 'desktop';
    return { os: os, browser: br, device: dev,
      lang: (navigator.language || ''), screen: (screen.width + 'x' + screen.height) };
  }

  /* =====================================================================
   * Transport layer
   * ===================================================================*/
  var LOCAL_KEY = 'statrec.events.' + CFG.tourId;

  function localLoad() { try { return JSON.parse(lsGet(LOCAL_KEY, '[]')); } catch (e) { return []; } }
  function localSave(arr) {
    // keep the local log from growing unbounded on a kiosk
    if (arr.length > 5000) arr = arr.slice(arr.length - 5000);
    lsSet(LOCAL_KEY, JSON.stringify(arr));
  }

  function send(type, payload) {
    var ev = deepMerge({
      type: type, tourId: CFG.tourId, visitorId: visitorId,
      sessionId: sessionId, ts: now()
    }, payload || {});
    // always mirror events locally so the fallback summary has data when the server is unreachable
    var arr = localLoad(); arr.push(ev); localSave(arr);
    if (CFG.endpoint) {            // also forward to the server (e.g. stats.php) for multi-user totals
      var body = JSON.stringify(ev);
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon(CFG.endpoint, new Blob([body], { type: 'text/plain' }));
        } else {
          fetch(CFG.endpoint, { method: 'POST', mode: 'no-cors',
            headers: { 'Content-Type': 'text/plain' }, body: body, keepalive: true });
        }
      } catch (e) {}
    }
  }

  // Fetch aggregated summary for the widget. scope = 'public' | 'owner'.
  async function fetchSummary(scope, password) {
    if (CFG.endpoint) {
      var u = CFG.endpoint + (CFG.endpoint.indexOf('?') < 0 ? '?' : '&') +
        'action=summary&scope=' + scope + '&tourId=' + encodeURIComponent(CFG.tourId);
      if (password != null) u += '&token=' + encodeURIComponent(await sha256hex(password));
      try {
        var r = await fetch(u, { method: 'GET' });
        return await r.json();
      } catch (e) { return localSummary(scope); }
    }
    return localSummary(scope);
  }

  function localSummary(scope) {
    var ev = localLoad();
    var visits = {}, scenes = {}, dwell = {}, devices = {}, refs = {}, daily = {}, clicks = {};
    var path = [], votes = {}, commentMap = {}, sessionDwell = {};
    ev.forEach(function (e) {
      if (e.type === 'visit') {
        visits[e.sessionId] = 1;
        if (e.device) devices[(e.device.os || '?') + ' / ' + (e.device.browser || '?')] =
          (devices[(e.device.os || '?') + ' / ' + (e.device.browser || '?')] || 0) + 1;
        if (e.referrer) refs[e.referrer] = (refs[e.referrer] || 0) + 1;
        var day = new Date(e.ts).toISOString().slice(0, 10);
        daily[day] = (daily[day] || 0) + 1;
      } else if (e.type === 'scene') {
        var lbl = e.label || e.sceneId;
        scenes[lbl] = (scenes[lbl] || 0) + 1;
        path.push(lbl);
      } else if (e.type === 'dwell') {
        var l2 = e.label || e.sceneId; var sec = e.seconds || 0;
        dwell[l2] = (dwell[l2] || 0) + sec;
        if (e.sessionId) sessionDwell[e.sessionId] = (sessionDwell[e.sessionId] || 0) + sec;
      } else if (e.type === 'click') {
        clicks[e.target || '?'] = (clicks[e.target || '?'] || 0) + 1;
      } else if (e.type === 'like') {
        votes[e.visitorId || 'anon'] = e.value; // latest vote per visitor wins
      } else if (e.type === 'comment') {
        if (e.text) commentMap[e.visitorId || 'anon'] = { text: e.text, ts: e.ts, scene: e.scene || '' };
      }
    });
    var likes = 0, dislikes = 0;
    Object.keys(votes).forEach(function (v) { if (votes[v] == 1) likes++; else if (votes[v] == -1) dislikes++; });
    var comments = Object.keys(commentMap).map(function (k) { return commentMap[k]; });
    var totalVisits = Object.keys(visits).length;
    var sdKeys = Object.keys(sessionDwell);
    var avgSessionSec = sdKeys.length ? Math.round(sdKeys.reduce(function (a, k) { return a + sessionDwell[k]; }, 0) / sdKeys.length) : 0;
    var summary = {
      scope: scope, mode: 'local',
      online: 1, totalVisits: totalVisits, uniqueVisitors: 1,
      likes: likes, dislikes: dislikes,
      sceneViews: scenes, avgSessionSec: avgSessionSec
    };
    if (scope === 'owner') {
      summary.dwell = dwell; summary.devices = devices; summary.referrers = refs;
      summary.daily = daily; summary.clicks = clicks; summary.path = path;
      summary.comments = comments; summary.events = ev;
    }
    return summary;
  }

  /* =====================================================================
   * Tracking
   * ===================================================================*/
  function getCurrentScene() {
    try {
      var t = window.tour;
      if (!t || !t.player) return null;
      var pano = t.player.getById && t.player.getById('MainViewerPanoramaPlayer');
      // primary: the panorama player's current 'panorama' (gives id + label directly)
      var media = pano && pano.get && (pano.get('panorama') || pano.get('media') ||
        (pano.get('player') && pano.get('player').get && pano.get('player').get('media')));
      // fallback: the main PlayList's selected item (the list holding the most panoramas)
      if (!media) {
        try {
          var lists = t.player.getByClassName('PlayList'), best = null, bestN = -1;
          lists.forEach(function (l) {
            var items = (l.get && l.get('items')) || [];
            var n = items.filter(function (it) {
              var m = it.get && it.get('media');
              return m && m.get && /^panorama_/.test(m.get('id'));
            }).length;
            if (n > bestN) { bestN = n; best = l; }
          });
          if (best) {
            var items = best.get('items'), idx = best.get('selectedIndex') || 0;
            media = items[idx] && items[idx].get && items[idx].get('media');
          }
        } catch (e) {}
      }
      if (!media) return null;
      var id = media.get ? media.get('id') : (media.id || null);
      var label = CFG.sceneLabels[id] ||
        (media.get && (media.get('label') || (media.data && media.data.label))) || id;
      return id ? { id: id, label: label } : null;
    } catch (e) { return null; }
  }

  var curScene = null, sceneEnteredAt = now();
  function pollScene() {
    var s = getCurrentScene();
    if (!s) return;
    if (!curScene || s.id !== curScene.id) {
      if (curScene) {
        var secs = Math.round((now() - sceneEnteredAt) / 1000);
        if (secs > 0) send('dwell', { sceneId: curScene.id, label: curScene.label, seconds: secs });
      }
      curScene = s; sceneEnteredAt = now();
      send('scene', { sceneId: s.id, label: s.label });
    }
  }

  function bindClicks() {
    document.addEventListener('click', function (e) {
      var n = e.target, hops = 0, id = null;
      while (n && hops < 6) {
        if (n.id && /^(Hotspot|overlay_|FlatHotspot|HotspotPanorama)/.test(n.id)) { id = n.id; break; }
        n = n.parentNode; hops++;
      }
      if (id) send('click', { target: id, scene: curScene ? curScene.id : null });
    }, true);
  }

  function startTracking() {
    send('visit', {
      newSession: isNewSession,
      referrer: CFG.collectReferrer ? (document.referrer || '') : '',
      device: deviceInfo(),
      url: location.href
    });
    pollScene();
    setInterval(pollScene, CFG.pollMs);
    bindClicks();
    // heartbeat keeps "online now" alive
    setInterval(function () {
      send('ping', { scene: curScene ? curScene.id : null });
    }, CFG.heartbeatSec * 1000);
    // flush a final dwell on unload
    window.addEventListener('pagehide', function () {
      if (curScene) {
        var secs = Math.round((now() - sceneEnteredAt) / 1000);
        if (secs > 0) send('dwell', { sceneId: curScene.id, label: curScene.label, seconds: secs });
      }
    });
  }

  // wait for the TDV player to exist before we start scene tracking
  function whenTourReady(cb, tries) {
    tries = tries || 0;
    if ((window.tour && window.tour.player) || window.TDV || tries > 60) return cb();
    setTimeout(function () { whenTourReady(cb, tries + 1); }, 500);
  }

  /* =====================================================================
   * Widget UI
   * ===================================================================*/
  var W = CFG.widget, ownerUnlocked = false, ownerPassword = '';
  var optimisticLikes = 0, optimisticDislikes = 0;

  function injectStyles() {
    var pos = {
      'bottom-right':  'bottom:14px;right:14px;',
      'bottom-center': 'bottom:14px;left:50%;transform:translateX(-50%);',
      'bottom-left':   'bottom:14px;left:14px;',
      'center-right':  'top:50%;right:14px;transform:translateY(-50%);',
      'center':        'top:50%;left:50%;transform:translate(-50%,-50%);',
      'center-left':   'top:50%;left:14px;transform:translateY(-50%);',
      'top-right':     'top:14px;right:14px;',
      'top-center':    'top:14px;left:50%;transform:translateX(-50%);',
      'top-left':      'top:14px;left:14px;'
    }[W.position] || 'bottom:14px;right:14px;';
    var dark = W.theme !== 'light';
    var bg = dark ? '#0f172a' : '#ffffff', fg = dark ? '#e2e8f0' : '#0f172a',
        mut = dark ? '#94a3b8' : '#64748b', bd = dark ? '#1e293b' : '#e2e8f0';
    var css =
      '#statrec{position:fixed;' + pos + 'z-index:2147483000;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:13px;color:' + fg + '}' +
      '#statrec *{box-sizing:border-box}' +
      '#sr-pill{display:inline-flex;align-items:center;gap:8px;background:' + bg + ';border:1px solid ' + bd + ';border-radius:999px;padding:7px 13px;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.25);user-select:none}' +
      '#sr-pill .dot{width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.2)}' +
      '#sr-panel{display:none;width:300px;max-width:80vw;background:' + bg + ';border:1px solid ' + bd + ';border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.35);overflow:hidden;margin-top:8px}' +
      '#statrec.open #sr-panel{display:block}#statrec.open #sr-pill{display:none}' +
      '.sr-hd{display:flex;align-items:center;justify-content:space-between;padding:11px 13px;border-bottom:1px solid ' + bd + '}' +
      '.sr-hd b{font-size:13px}.sr-x{cursor:pointer;color:' + mut + ';font-size:16px;line-height:1;border:0;background:none}' +
      '.sr-body{padding:12px 13px;max-height:60vh;overflow:auto}' +
      '.sr-row{display:flex;justify-content:space-between;align-items:baseline;padding:5px 0}' +
      '.sr-row .k{color:' + mut + '}.sr-row .v{font-weight:700;font-variant-numeric:tabular-nums}' +
      '.sr-big{font-size:26px;font-weight:800;color:' + W.accent + '}' +
      '.sr-sec{margin:10px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:' + mut + '}' +
      '.sr-tbl{width:100%;border-collapse:collapse}.sr-tbl td{padding:3px 0;border-top:1px solid ' + bd + '}.sr-tbl td:last-child{text-align:right;font-weight:600;font-variant-numeric:tabular-nums}' +
      '.sr-btn{display:block;width:100%;text-align:center;padding:8px;border-radius:9px;border:1px solid ' + bd + ';background:' + (dark ? '#1e293b' : '#f1f5f9') + ';color:' + fg + ';cursor:pointer;margin-top:8px;font-size:13px}' +
      '.sr-btn.acc{background:' + W.accent + ';color:#04121f;border-color:' + W.accent + ';font-weight:700}' +
      '.sr-inp{width:100%;padding:8px;border-radius:9px;border:1px solid ' + bd + ';background:' + (dark ? '#0b1220' : '#fff') + ';color:' + fg + ';margin-top:6px}' +
      '.sr-mut{color:' + mut + ';font-size:11px;margin-top:8px}.sr-err{color:#ef4444;font-size:12px;margin-top:6px}' +
      '.sr-brand{font-size:10px;color:' + mut + ';text-align:center;padding:6px;border-top:1px solid ' + bd + '}.sr-brand a{color:' + mut + '}' +
      '.sr-vote{display:flex;gap:8px;margin:10px 0}' +
      '.sr-vbtn{flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:9px;border-radius:9px;border:1px solid ' + bd + ';background:' + (dark?'#1e293b':'#f1f5f9') + ';color:' + fg + ';cursor:pointer;font-size:14px;font-weight:600;transition:.15s}' +
      '.sr-vbtn.liked{border-color:#22c55e;background:rgba(34,197,94,.15);color:#22c55e}' +
      '.sr-vbtn.disliked{border-color:#ef4444;background:rgba(239,68,68,.15);color:#ef4444}' +
      '.sr-vbtn:disabled{opacity:.6;cursor:default}' +
      (W.rtl ? '#statrec,#statrec input,#statrec textarea,#statrec button,#statrec select{direction:rtl;text-align:right}#statrec .sr-row{flex-direction:row-reverse}#statrec .sr-hd{flex-direction:row-reverse}' : '') +
      '.sr-ta{width:100%;padding:8px;border-radius:9px;border:1px solid ' + bd + ';background:' + (dark?'#0b1220':'#fff') + ';color:' + fg + ';font-size:12px;resize:none;font-family:inherit;margin-top:6px}' +
      '.sr-cmt{padding:6px 0;border-top:1px solid ' + bd + '}' +
      '.sr-cmt-txt{font-size:12px;color:' + fg + ';margin-bottom:2px}' +
      '.sr-cmt-meta{font-size:10px;color:' + mut + '}';
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  }

  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  var root, panelBody, pillText;

  function buildWidget() {
    injectStyles();
    root = el('<div id="statrec"' + (W.rtl ? ' dir="rtl"' : '') + '>' +
      '<div id="sr-pill"><span class="dot"></span><span id="sr-pilltext">…</span></div>' +
      '<div id="sr-panel"><div class="sr-hd"><b>' + esc(W.title) + '</b>' +
      '<button class="sr-x" title="close">✕</button></div>' +
      '<div class="sr-body" id="sr-body"></div>' +
      (W.showBranding ? '<div class="sr-brand">' + esc(W.brandingText) + '</div>' : '') +
      '</div></div>');
    document.body.appendChild(root);
    pillText = root.querySelector('#sr-pilltext');
    panelBody = root.querySelector('#sr-body');
    root.querySelector('#sr-pill').addEventListener('click', openPanel);
    root.querySelector('.sr-x').addEventListener('click', function () { root.classList.remove('open'); });
    document.addEventListener('click', function (e) {
      if (root.classList.contains('open') && !root.contains(e.target)) {
        root.classList.remove('open');
      }
    }, true);
    refreshPill();
    setInterval(refreshPill, Math.max(10, CFG.heartbeatSec) * 1000);
    if (!W.startCollapsed) openPanel();
  }

  async function refreshPill() {
    var s = await fetchSummary('public');
    var bits = [];
    if (s && s.online != null) bits.push(s.online + ' online');
    if (s && s.totalVisits != null) bits.push(fmt(s.totalVisits) + ' visits');
    pillText.textContent = bits.length ? bits.join(' · ') : (W.title);
  }

  function fmt(n) { return (n == null ? '0' : Number(n).toLocaleString()); }
  function fmtDuration(sec) {
    sec = Math.round(sec || 0);
    if (sec < 60) return sec + 's';
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return m + 'm ' + (s ? s + 's' : '');
    return Math.floor(m / 60) + 'h ' + (m % 60 ? (m % 60) + 'm' : '');
  }

  async function openPanel() {
    root.classList.add('open');
    await renderPublic();
  }

  async function renderPublic() {
    optimisticLikes = 0; optimisticDislikes = 0;
    panelBody.innerHTML = '<div class="sr-mut">Loading…</div>';
    var s = await fetchSummary('public');
    var h = '';
    if (CFG.publicStats.online) h += statBig('Online now', (s && s.online) || 0);
    if (CFG.publicStats.totalVisits) h += row('Total visits', fmt(s && s.totalVisits));
    if (CFG.publicStats.sceneViews && s && s.sceneViews) h += sceneTable(s.sceneViews, 5);
    if (!h) h = '<div class="sr-mut">No public stats enabled.</div>';
    var voted = lsGet('statrec.vote.' + CFG.tourId, '');
    var baseLikes = (s&&s.likes)||0, baseDislikes = (s&&s.dislikes)||0;
    // if server has 0 likes/dislikes, any stored local vote is stale — clear it
    if (voted === '1'  && baseLikes    === 0) { lsSet('statrec.vote.' + CFG.tourId, ''); voted = ''; }
    if (voted === '-1' && baseDislikes === 0) { lsSet('statrec.vote.' + CFG.tourId, ''); voted = ''; }
    var L = W.labels;
    h += '<div class="sr-sec">' + esc(L.feedback) + '</div>';
    h += '<div class="sr-vote">';
    h += '<button class="sr-vbtn' + (voted==='1'?' liked':'') + '" id="sr-like" data-count="' + baseLikes + '">👍 <span id="sr-lcount">' + fmt(baseLikes + optimisticLikes) + '</span></button>';
    h += '<button class="sr-vbtn' + (voted==='-1'?' disliked':'') + '" id="sr-dislike" data-count="' + baseDislikes + '">👎 <span id="sr-dcount">' + fmt(baseDislikes + optimisticDislikes) + '</span></button>';
    h += '</div>';
    var storedCmt = lsGet('statrec.cmttxt.' + CFG.tourId, '');
    h += '<textarea class="sr-ta" id="sr-cmtbox" maxlength="200" rows="2" placeholder="' + esc(L.commentPlaceholder) + '">' + esc(storedCmt) + '</textarea>';
    h += '<button class="sr-btn acc" id="sr-cmtsend" style="margin-top:6px">' + esc(storedCmt ? L.updateComment : L.sendComment) + '</button>';
    h += '<div id="sr-cmtmsg" style="display:none;font-size:12px;margin-top:4px"></div>';
    h += ownerUnlocked ? '' : '<button class="sr-btn" id="sr-ownerbtn" style="margin-top:10px">' + esc(L.ownerLogin) + '</button>';
    panelBody.innerHTML = h;
    var likeBtn = panelBody.querySelector('#sr-like');
    var dislikeBtn = panelBody.querySelector('#sr-dislike');
    if (likeBtn) likeBtn.addEventListener('click', function () { castVote(1); });
    if (dislikeBtn) dislikeBtn.addEventListener('click', function () { castVote(-1); });
    var cmtSend = panelBody.querySelector('#sr-cmtsend');
    if (cmtSend) cmtSend.addEventListener('click', submitComment);
    var ob = panelBody.querySelector('#sr-ownerbtn');
    if (ob) ob.addEventListener('click', renderOwnerLogin);
    if (ownerUnlocked) await renderOwner();
  }

  function castVote(val) {
    var prev = lsGet('statrec.vote.' + CFG.tourId, '');
    var newVal = (prev === String(val)) ? 0 : val; // clicking active button removes the vote
    optimisticLikes    += (newVal === 1  ? 1 : 0) - (prev === '1'  ? 1 : 0);
    optimisticDislikes += (newVal === -1 ? 1 : 0) - (prev === '-1' ? 1 : 0);
    lsSet('statrec.vote.' + CFG.tourId, String(newVal));
    send('like', { value: newVal });
    var likeBtn    = panelBody.querySelector('#sr-like');
    var dislikeBtn = panelBody.querySelector('#sr-dislike');
    var lc = panelBody.querySelector('#sr-lcount');
    var dc = panelBody.querySelector('#sr-dcount');
    if (lc && likeBtn)    lc.textContent = fmt(Math.max(0, parseInt(likeBtn.dataset.count    || 0) + optimisticLikes));
    if (dc && dislikeBtn) dc.textContent = fmt(Math.max(0, parseInt(dislikeBtn.dataset.count || 0) + optimisticDislikes));
    if (likeBtn)    likeBtn.classList.toggle('liked',     newVal === 1);
    if (dislikeBtn) dislikeBtn.classList.toggle('disliked', newVal === -1);
  }

  function submitComment() {
    var box = panelBody.querySelector('#sr-cmtbox');
    var msg = panelBody.querySelector('#sr-cmtmsg');
    if (!box) return;
    var text = box.value.trim();
    if (!text) {
      msg.style.display = 'block'; msg.style.color = '#ef4444';
      msg.textContent = 'Please write something first.'; return;
    }
    var isUpdate = !!lsGet('statrec.cmttxt.' + CFG.tourId, '');
    send('comment', { text: text, scene: curScene ? curScene.label : null });
    lsSet('statrec.cmttxt.' + CFG.tourId, text);
    var btn = panelBody.querySelector('#sr-cmtsend');
    if (btn) btn.textContent = W.labels.updateComment;
    msg.style.display = 'block'; msg.style.color = '#22c55e';
    msg.textContent = isUpdate ? W.labels.msgUpdated : W.labels.msgSent;
  }

  function renderOwnerLogin() {
    var L = W.labels;
    panelBody.innerHTML =
      '<div class="sr-sec">' + esc(L.ownerAccess) + '</div>' +
      '<input class="sr-inp" id="sr-pw" type="password" placeholder="' + esc(L.password) + '" autocomplete="off">' +
      '<button class="sr-btn acc" id="sr-go">' + esc(L.unlock) + '</button>' +
      '<div class="sr-err" id="sr-pwerr" style="display:none"></div>' +
      '<button class="sr-btn" id="sr-back">' + esc(L.back) + '</button>';
    panelBody.querySelector('#sr-back').addEventListener('click', renderPublic);
    var pw = panelBody.querySelector('#sr-pw');
    pw.addEventListener('keydown', function (e) { if (e.key === 'Enter') tryUnlock(); });
    panelBody.querySelector('#sr-go').addEventListener('click', tryUnlock);
    pw.focus();
  }

  async function tryUnlock() {
    var pw = panelBody.querySelector('#sr-pw').value || '';
    var err = panelBody.querySelector('#sr-pwerr');
    var ok = false;
    if (CFG.endpoint) {                       // server verifies the password
      var s = await fetchSummary('owner', pw);
      ok = s && !s.error && s.scope === 'owner';
    } else {                                  // local mode: best-effort client-side gate
      ok = CFG.ownerHash ? ((await sha256hex(pw)) === CFG.ownerHash) : true;
    }
    if (ok) { ownerUnlocked = true; ownerPassword = pw; await renderPublic(); }
    else { err.style.display = 'block'; err.textContent = W.labels.wrongPassword; }
  }

  async function renderOwner() {
    var s = await fetchSummary('owner', ownerPassword);
    if (!s || s.error) { panelBody.insertAdjacentHTML('beforeend',
      '<div class="sr-err">Could not load owner stats (' + esc(s && s.error) + ').</div>'); return; }
    var o = CFG.ownerStats, h = '<div class="sr-sec">Owner stats</div>';
    if (o.uniqueVisitors) h += row('Unique visitors', fmt(s.uniqueVisitors));
    if (s.avgSessionSec) h += row('Avg session time', fmtDuration(s.avgSessionSec));
    var totalVotes = (s.likes || 0) + (s.dislikes || 0);
    h += row('👍 Likes', fmt(s.likes || 0));
    h += row('👎 Dislikes', fmt(s.dislikes || 0));
    if (totalVotes) h += row('Like ratio', Math.round((s.likes || 0) / totalVotes * 100) + '%');
    h += row('💬 Comments', fmt((s.comments || []).length));
    if (o.sceneViews && s.sceneViews) h += '<div class="sr-sec">Most viewed scenes</div>' + sceneTable(s.sceneViews, 8);
    if (o.dwell && s.dwell) h += '<div class="sr-sec">Avg dwell (sec)</div>' + kvTable(s.dwell, 8);
    if (o.clicks && s.clicks) h += '<div class="sr-sec">Hotspot clicks</div>' + kvTable(s.clicks, 6);
    if (o.devices && s.devices) h += '<div class="sr-sec">Devices</div>' + kvTable(s.devices, 6);
    if (o.referrers && s.referrers) h += '<div class="sr-sec">Referrers</div>' + kvTable(s.referrers, 6);
    if (s.comments && s.comments.length) {
      h += '<div class="sr-sec">Comments (' + s.comments.length + ')</div>';
      h += '<div style="max-height:160px;overflow-y:auto">';
      s.comments.slice().reverse().slice(0, 50).forEach(function (c) {
        h += '<div class="sr-cmt"><div class="sr-cmt-txt">' + esc(c.text) + '</div>';
        h += '<div class="sr-cmt-meta">' + new Date(c.ts).toLocaleString() + (c.scene ? ' · ' + esc(c.scene) : '') + '</div></div>';
      });
      h += '</div>';
    }
    h += '<button class="sr-btn acc" id="sr-xls">⤓ Export to Excel</button>';
    h += '<div class="sr-sec">Data management</div>';
    h += '<button class="sr-btn" id="sr-backup">⤓ Backup raw data</button>';
    h += '<button class="sr-btn" id="sr-restore">⤑ Restore from backup</button>';
    h += '<input type="file" id="sr-restore-file" accept=".ndjson" style="display:none">';
    h += '<div id="sr-restore-msg" style="display:none;font-size:12px;margin-top:6px"></div>';
    h += '<button class="sr-btn" id="sr-lock">' + esc(W.labels.lock) + '</button>';
    panelBody.insertAdjacentHTML('beforeend', h);
    panelBody.querySelector('#sr-xls').addEventListener('click', function () { exportExcel(s); });

    panelBody.querySelector('#sr-backup').addEventListener('click', async function () {
      var token = await sha256hex(ownerPassword);
      var a = document.createElement('a');
      a.href = CFG.endpoint + '?action=backup&token=' + encodeURIComponent(token);
      a.download = 'vt-stats-backup.ndjson';
      a.click();
    });

    var restoreFile = panelBody.querySelector('#sr-restore-file');
    var restoreMsg  = panelBody.querySelector('#sr-restore-msg');
    panelBody.querySelector('#sr-restore').addEventListener('click', function () { restoreFile.click(); });
    restoreFile.addEventListener('change', async function () {
      if (!restoreFile.files[0]) return;
      if (!confirm('This will replace all current stats with the backup.\nContinue?')) { restoreFile.value = ''; return; }
      var content = await restoreFile.files[0].text();
      var token = await sha256hex(ownerPassword);
      restoreMsg.style.display = 'block';
      restoreMsg.style.color = '#94a3b8';
      restoreMsg.textContent = 'Restoring…';
      try {
        var r = await fetch(CFG.endpoint + '?action=restore&token=' + encodeURIComponent(token), {
          method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: content
        });
        var text = await r.text();
        var result;
        try { result = JSON.parse(text); }
        catch (e) {
          restoreMsg.style.color = '#ef4444';
          restoreMsg.textContent = 'Restore failed: HTTP ' + r.status + ' from ' + r.url
            + ' — verify that stats.php exists at that path on your server.';
          restoreFile.value = '';
          return;
        }
        if (result.ok) {
          restoreMsg.style.color = '#22c55e';
          restoreMsg.textContent = '✓ Restored ' + result.events + ' events. Reloading…';
          setTimeout(function () { ownerUnlocked = true; renderPublic(); }, 1500);
        } else {
          restoreMsg.style.color = '#ef4444';
          restoreMsg.textContent = 'Restore failed: ' + (result.error || 'unknown error');
        }
      } catch (e) {
        restoreMsg.style.color = '#ef4444';
        restoreMsg.textContent = 'Restore failed: could not reach stats.php — ' + e.message;
      }
      restoreFile.value = '';
    });

    panelBody.querySelector('#sr-lock').addEventListener('click', function () {
      ownerUnlocked = false; ownerPassword = ''; renderPublic(); });
  }

  /* ---- render helpers ---- */
  function statBig(k, v) { return '<div class="sr-row"><span class="k">' + esc(k) +
    '</span><span class="sr-big">' + fmt(v) + '</span></div>'; }
  function row(k, v) { return '<div class="sr-row"><span class="k">' + esc(k) +
    '</span><span class="v">' + esc(v) + '</span></div>'; }
  function sceneTable(obj, n) { return kvTable(obj, n); }
  function kvTable(obj, n) {
    var rows = Object.keys(obj).map(function (k) { return [k, obj[k]]; })
      .sort(function (a, b) { return b[1] - a[1]; }).slice(0, n || 8);
    if (!rows.length) return '<div class="sr-mut">No data yet.</div>';
    return '<table class="sr-tbl">' + rows.map(function (r) {
      return '<tr><td>' + esc(r[0]) + '</td><td>' + fmt(r[1]) + '</td></tr>'; }).join('') + '</table>';
  }

  /* =====================================================================
   * Excel export (SheetJS via CDN, CSV fallback)
   * ===================================================================*/
  function loadXLSX() {
    return new Promise(function (resolve, reject) {
      if (window.XLSX) return resolve(window.XLSX);
      var s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      s.onload = function () { resolve(window.XLSX); };
      s.onerror = function () { reject(new Error('cdn')); };
      document.head.appendChild(s);
    });
  }
  function sumObj(obj) {
    return Object.keys(obj || {}).reduce(function (a, k) { return a + (obj[k] || 0); }, 0);
  }
  function pct(v, total) { return total ? (v / total * 100).toFixed(1) + '%' : '0%'; }
  function csvCell(v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }

  async function exportExcel(s) {
    var fname = 'tour-stats-' + CFG.tourId + '-' + new Date().toISOString().slice(0, 10);
    var exportDate = new Date().toLocaleString();
    var totalVotes = (s.likes || 0) + (s.dislikes || 0);
    var likeRatio = totalVotes ? Math.round((s.likes || 0) / totalVotes * 100) + '%' : 'n/a';
    var totalClicks = sumObj(s.clicks);
    var totalDeviceSessions = sumObj(s.devices);
    var totalReferrerVisits = sumObj(s.referrers);
    var totalDailyVisits = sumObj(s.daily);
    var totalSceneViews = sumObj(s.sceneViews);

    // merge sceneViews + dwell into one table, sorted by views desc
    var allScenes = {};
    Object.keys(s.sceneViews || {}).forEach(function (k) {
      allScenes[k] = { views: s.sceneViews[k] || 0, dwell: 0 };
    });
    Object.keys(s.dwell || {}).forEach(function (k) {
      if (!allScenes[k]) allScenes[k] = { views: 0, dwell: 0 };
      allScenes[k].dwell = s.dwell[k] || 0;
    });
    var sceneKeys = Object.keys(allScenes).sort(function (a, b) {
      return allScenes[b].views - allScenes[a].views;
    });

    try {
      var XLSX = await loadXLSX();
      var wb = XLSX.utils.book_new();

      /* ---- 1. Summary ---- */
      var ws1 = XLSX.utils.aoa_to_sheet([
        ['VT Stats — ' + CFG.tourId], [],
        ['Tour ID', CFG.tourId],
        ['Export date', exportDate],
        ['Data source', CFG.endpoint ? 'Server (stats.php)' : 'Local (this device only)'],
        [],
        ['VISITS'],
        ['Total sessions', s.totalVisits || 0],
        ['Unique visitors', s.uniqueVisitors || 0],
        ['Currently online', s.online || 0],
        ['Avg session duration', fmtDuration(s.avgSessionSec || 0)],
        [],
        ['CONTENT ENGAGEMENT'],
        ['Scenes in tour', sceneKeys.length],
        ['Total scene views', totalSceneViews],
        ['Total hotspot clicks', totalClicks],
        ['Total visitor comments', (s.comments || []).length],
        [],
        ['FEEDBACK'],
        ['Likes', s.likes || 0],
        ['Dislikes', s.dislikes || 0],
        ['Total votes', totalVotes],
        ['Like ratio', likeRatio],
      ]);
      ws1['!cols'] = [{ wch: 26 }, { wch: 32 }];
      XLSX.utils.book_append_sheet(wb, ws1, 'Summary');

      /* ---- 2. Scene Analysis (views + dwell combined) ---- */
      if (sceneKeys.length) {
        var sceneAOA = [['Scene', 'Views', 'Views %', 'Avg Dwell (sec)', 'Avg Dwell']];
        sceneKeys.forEach(function (k) {
          var d = allScenes[k];
          sceneAOA.push([k, d.views, pct(d.views, totalSceneViews),
            d.dwell || '', d.dwell ? fmtDuration(d.dwell) : '']);
        });
        sceneAOA.push([], ['TOTAL', totalSceneViews, '100%', '', '']);
        var ws2 = XLSX.utils.aoa_to_sheet(sceneAOA);
        ws2['!cols'] = [{ wch: 32 }, { wch: 7 }, { wch: 9 }, { wch: 16 }, { wch: 14 }];
        XLSX.utils.book_append_sheet(wb, ws2, 'Scenes');
      }

      /* ---- 3. Daily Visits (chronological) ---- */
      if (s.daily && Object.keys(s.daily).length) {
        var dailyAOA = [['Date', 'Sessions', 'Sessions %']];
        Object.keys(s.daily).sort().forEach(function (day) {
          var v = s.daily[day];
          dailyAOA.push([day, v, pct(v, totalDailyVisits)]);
        });
        dailyAOA.push([], ['TOTAL', totalDailyVisits, '100%']);
        var ws3 = XLSX.utils.aoa_to_sheet(dailyAOA);
        ws3['!cols'] = [{ wch: 13 }, { wch: 10 }, { wch: 12 }];
        XLSX.utils.book_append_sheet(wb, ws3, 'Daily Visits');
      }

      /* ---- 4. Hotspot Clicks ---- */
      if (s.clicks && Object.keys(s.clicks).length) {
        var clickAOA = [['Hotspot / Element', 'Clicks', 'Clicks %']];
        Object.keys(s.clicks).sort(function (a, b) { return s.clicks[b] - s.clicks[a]; })
          .forEach(function (k) { clickAOA.push([k, s.clicks[k], pct(s.clicks[k], totalClicks)]); });
        clickAOA.push([], ['TOTAL', totalClicks, '100%']);
        var ws4 = XLSX.utils.aoa_to_sheet(clickAOA);
        ws4['!cols'] = [{ wch: 38 }, { wch: 8 }, { wch: 9 }];
        XLSX.utils.book_append_sheet(wb, ws4, 'Hotspot Clicks');
      }

      /* ---- 5. Devices ---- */
      if (s.devices && Object.keys(s.devices).length) {
        var devAOA = [['OS / Browser', 'Sessions', 'Sessions %']];
        Object.keys(s.devices).sort(function (a, b) { return s.devices[b] - s.devices[a]; })
          .forEach(function (k) { devAOA.push([k, s.devices[k], pct(s.devices[k], totalDeviceSessions)]); });
        devAOA.push([], ['TOTAL', totalDeviceSessions, '100%']);
        var ws5 = XLSX.utils.aoa_to_sheet(devAOA);
        ws5['!cols'] = [{ wch: 32 }, { wch: 10 }, { wch: 12 }];
        XLSX.utils.book_append_sheet(wb, ws5, 'Devices');
      }

      /* ---- 6. Referrers ---- */
      if (s.referrers && Object.keys(s.referrers).length) {
        var refAOA = [['Referrer', 'Visits', 'Visits %']];
        Object.keys(s.referrers).sort(function (a, b) { return s.referrers[b] - s.referrers[a]; })
          .forEach(function (k) { refAOA.push([k, s.referrers[k], pct(s.referrers[k], totalReferrerVisits)]); });
        refAOA.push([], ['TOTAL', totalReferrerVisits, '100%']);
        var ws6 = XLSX.utils.aoa_to_sheet(refAOA);
        ws6['!cols'] = [{ wch: 46 }, { wch: 7 }, { wch: 9 }];
        XLSX.utils.book_append_sheet(wb, ws6, 'Referrers');
      }

      /* ---- 7. Comments ---- */
      if (s.comments && s.comments.length) {
        var cmtAOA = [['#', 'Date & Time', 'Scene', 'Comment']];
        s.comments.slice().reverse().forEach(function (c, i) {
          cmtAOA.push([i + 1, new Date(c.ts).toLocaleString(), c.scene || '', c.text]);
        });
        var ws7 = XLSX.utils.aoa_to_sheet(cmtAOA);
        ws7['!cols'] = [{ wch: 4 }, { wch: 20 }, { wch: 22 }, { wch: 60 }];
        XLSX.utils.book_append_sheet(wb, ws7, 'Comments');
      }

      // write via ArrayBuffer → Blob to guarantee UTF-8 encoding regardless of browser/OS locale
      var xlsxData = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      var xlsxBlob = new Blob([xlsxData], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      var xlsxA = document.createElement('a'); xlsxA.href = URL.createObjectURL(xlsxBlob);
      xlsxA.download = fname + '.xlsx'; xlsxA.click();
      setTimeout(function () { URL.revokeObjectURL(xlsxA.href); }, 4000);

    } catch (e) {
      // ---- Comprehensive CSV fallback if CDN unreachable ----
      var lines = [];
      var sep = function (title) { lines.push('', '=== ' + title + ' ==='); };

      sep('SUMMARY');
      lines.push('Tour ID,' + csvCell(CFG.tourId));
      lines.push('Export date,' + csvCell(exportDate));
      lines.push('Data source,' + csvCell(CFG.endpoint ? 'Server' : 'Local'));
      lines.push('Total sessions,' + (s.totalVisits || 0));
      lines.push('Unique visitors,' + (s.uniqueVisitors || 0));
      lines.push('Online now,' + (s.online || 0));
      lines.push('Avg session,' + csvCell(fmtDuration(s.avgSessionSec || 0)));
      lines.push('Likes,' + (s.likes || 0));
      lines.push('Dislikes,' + (s.dislikes || 0));
      lines.push('Total votes,' + totalVotes);
      lines.push('Like ratio,' + csvCell(likeRatio));
      lines.push('Total comments,' + (s.comments || []).length);

      sep('SCENES (views + avg dwell)');
      lines.push('Scene,Views,Views %,Avg Dwell (sec),Avg Dwell');
      sceneKeys.forEach(function (k) {
        var d = allScenes[k];
        lines.push([csvCell(k), d.views, csvCell(pct(d.views, totalSceneViews)),
          d.dwell || 0, csvCell(d.dwell ? fmtDuration(d.dwell) : '')].join(','));
      });

      sep('DAILY VISITS');
      lines.push('Date,Sessions,Sessions %');
      Object.keys(s.daily || {}).sort().forEach(function (day) {
        lines.push(day + ',' + s.daily[day] + ',' + csvCell(pct(s.daily[day], totalDailyVisits)));
      });

      sep('HOTSPOT CLICKS');
      lines.push('Hotspot,Clicks,Clicks %');
      Object.keys(s.clicks || {}).sort(function (a, b) { return (s.clicks[b] || 0) - (s.clicks[a] || 0); })
        .forEach(function (k) {
          lines.push(csvCell(k) + ',' + s.clicks[k] + ',' + csvCell(pct(s.clicks[k], totalClicks)));
        });

      sep('DEVICES');
      lines.push('OS / Browser,Sessions,Sessions %');
      Object.keys(s.devices || {}).sort(function (a, b) { return (s.devices[b] || 0) - (s.devices[a] || 0); })
        .forEach(function (k) {
          lines.push(csvCell(k) + ',' + s.devices[k] + ',' + csvCell(pct(s.devices[k], totalDeviceSessions)));
        });

      sep('REFERRERS');
      lines.push('Referrer,Visits,Visits %');
      Object.keys(s.referrers || {}).sort(function (a, b) { return (s.referrers[b] || 0) - (s.referrers[a] || 0); })
        .forEach(function (k) {
          lines.push(csvCell(k) + ',' + s.referrers[k] + ',' + csvCell(pct(s.referrers[k], totalReferrerVisits)));
        });

      if (s.comments && s.comments.length) {
        sep('COMMENTS');
        lines.push('#,Date & Time,Scene,Comment');
        s.comments.slice().reverse().forEach(function (c, i) {
          lines.push([i + 1, csvCell(new Date(c.ts).toLocaleString()),
            csvCell(c.scene || ''), csvCell(c.text)].join(','));
        });
      }

      var blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = fname + '.csv'; a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    }
  }

  /* =====================================================================
   * boot
   * ===================================================================*/
  function boot() {
    whenTourReady(startTracking);
    if (W.enabled) {
      if (document.body) buildWidget();
      else window.addEventListener('DOMContentLoaded', buildWidget);
    }
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', boot);
  else boot();

  // expose a tiny API for debugging / custom buttons
  window.STATREC = { send: send, summary: fetchSummary, config: CFG };
})();
