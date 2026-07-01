<div align="center">

<img src="Banner.jpg" alt="VT Stats Builder — builder UI screenshot" width="100%">

<br>

# 📊 VT Stats Builder

**Add a live-statistics widget to any published 3DVista virtual tour — no code, no account, no external service.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](#license)
&nbsp;
![Runs in browser](https://img.shields.io/badge/runs%20in-your%20browser-4285F4)
&nbsp;
![No account needed](https://img.shields.io/badge/no%20account-required-brightgreen)
&nbsp;
![Backend](https://img.shields.io/badge/backend-PHP%20%7C%20Google%20Apps%20Script-8892BF)
&nbsp;
![RTL support](https://img.shields.io/badge/RTL-supported-orange)

A companion to [VT Search Builder](https://github.com/ahmadmehri/VT-Search-Builder).

</div>

---

## What is it?

**VT Stats Builder** is a single HTML file you open locally in your browser. Drag your exported 3DVista tour folder onto it, set an owner password, choose what visitors can see, and click **Generate**. You get three files to upload alongside your tour — and from that moment on, every visit, scene change, like, and comment is tracked and stored on **your own server**.

Visitors see a compact, collapsible badge floating inside the tour. You unlock the full analytics with your password and can export everything to an **Excel (.xlsx)** spreadsheet.

No database. No SaaS. No monthly fee. Your data, your server.

---

## Widget previews

<div align="center">

<table>
<tr>
  <td align="center" width="50%">
    <b>English &nbsp;(LTR)</b><br><br>
    <img src="English_Preview.jpg" alt="Widget in English — light theme, bottom-right corner" width="100%">
  </td>
  <td align="center" width="50%">
    <b>Persian &nbsp;/&nbsp; RTL &nbsp;(فارسی)</b><br><br>
    <img src="Persian_Preview.jpg" alt="Widget in Persian, right-to-left layout" width="100%">
  </td>
</tr>
</table>

</div>

The widget is fully **multilingual** — every label is editable in the builder. It automatically mirrors to **right-to-left** layout when RTL mode is enabled, so Persian, Arabic, Hebrew, and similar languages feel native.

---

## Quick start (5 minutes)

| Step | What to do |
|:---:|---|
| **1** | **Open `VT-Stats-Builder.html`** — double-click it. Runs entirely in your browser; nothing is uploaded. |
| **2** | **Drag your published 3DVista folder** onto the drop zone (the folder that contains `index.htm`). |
| **3** | **Set an owner password**, choose which stats are public, pick corner, theme, and accent colour. |
| **4** | Click **Generate** and download the three output files: `statrec.js`, the patched `index.htm`, and `stats.php`. |
| **5** | **Upload all three** into your tour folder on the web server (replacing the old `index.htm`). Done. 🎉 |

> **Requirement:** your web hosting must run **PHP** (almost every cPanel / DirectAdmin host does).  
> No PHP? See [Other backends](#other-backends-no-php) below.

---

## What it records

| Metric | Public visitors | Owner (password) |
|---|:---:|:---:|
| Online now | ◻ optional | ✓ |
| Total visits | ◻ optional | ✓ |
| Per-scene views | ◻ optional | ✓ |
| 👍 Likes & 👎 Dislikes | ◻ optional | ✓ |
| 💬 Comments (with text) | | ✓ |
| Unique visitors | | ✓ |
| Avg session duration | | ✓ |
| Dwell time per scene | | ✓ |
| Navigation path / scene flow | | ✓ |
| Hotspot & overlay clicks | | ✓ |
| Device / browser / OS | | ✓ |
| Referrer URL | | ✓ |
| Daily visit chart | | ✓ |
| **Export to Excel (.xlsx)** — 7 sheets | | ✓ |
| **Backup & restore** raw data (`.ndjson`) | | ✓ |

The public/owner split is **enforced by `stats.php` on the server** — visitors can only read the counts you allow; the full dataset requires your password.

---

## Modes at a glance

### 🖥️ Server mode — PHP (recommended)
Upload `stats.php` next to your tour. It creates a `vt-stats-data/` folder for raw events (NDJSON, append-only). The `.htaccess` it drops in protects that folder from direct web access. Supports multiple visitors simultaneously with accurate totals.

### 📊 Server mode — Google Apps Script
If your tour lives on a static host (GitHub Pages, Netlify, S3, 3DVista Cloud…) that cannot run PHP, use the included `src/Code.gs` backend instead. Paste it into a Google Apps Script project bound to a Google Sheet, run the `setup` function once, deploy as a Web App, and paste the URL into the builder's *Advanced* section. Same widget, same stats — data lives in a Google Sheet you own.

### 📱 Local / kiosk mode — this device only
Need no upload at all? Switch the builder to **This device only**. Stats are kept in `localStorage` — perfect for kiosks or quick demos. (Only that one browser is counted.)

---

## Privacy

- All statistics stay on **your** server (`vt-stats-data/` next to `stats.php`) or in **your** Google Sheet.  
- No third-party analytics service is involved.  
- The builder itself runs entirely in your browser — your tour files are **never uploaded anywhere** during the build step.  
- Visitor IDs are random UUIDs generated locally; no PII is collected unless a visitor chooses to leave a comment.

---

## Repository layout

```
VT-Stats-Builder.html      ← the self-contained tool  (open / distribute this)
build.js                   ← inlines src/* into the HTML:  node build.js
src/
  builder-shell.html       ← builder UI + logic  (edit here)
  statrec.js               ← injected widget & tracker engine  (edit here)
  stats.php                ← same-site PHP backend  (edit here)
  Code.gs                  ← optional Google Apps Script backend
```

To modify and rebuild:

```bash
# 1. Edit files inside src/
# 2. Rebuild the distributable:
node build.js
# → writes VT-Stats-Builder.html (single self-contained file)
```

### How tracking hooks into the 3DVista tour

`statrec.js` waits for the 3DVista player (`window.tour.player`), then reads the current scene from `MainViewerPanoramaPlayer.get('panorama')` — capturing both the scene ID and its human-readable label. It polls ~1×/sec to record scene changes, dwell time, and navigation order. A heartbeat ping keeps "online now" current. Events are POSTed to `stats.php` via `sendBeacon` (with a `fetch` fallback) and are also mirrored to `localStorage` so the widget stays functional even if the server is temporarily unreachable.

---

## Excel export — 7 sheets

When you click **Export to Excel** in the owner panel, the widget generates a `.xlsx` file with one sheet per topic:

| Sheet | Contents |
|---|---|
| **Summary** | Total visits, unique visitors, avg session time, likes, dislikes, comment count |
| **Scenes** | Views + avg dwell time per scene |
| **Daily Visits** | Visit count per calendar day |
| **Hotspot Clicks** | Click count per hotspot / overlay |
| **Devices** | OS + browser breakdown |
| **Referrers** | Source URL breakdown |
| **Comments** | #, date & time, scene, full comment text |

Non-Latin text (Persian, Arabic, Chinese, etc.) is fully preserved — the file is written as proper UTF-8.

---

## Roadmap

- WebGL in-panorama hotspot click tracking via the player's overlay events.
- Optional coarse country/region tag (owner-toggle, GDPR-aware).
- Standalone dashboard page with richer charts, reading the same NDJSON data.
- Bundle SheetJS locally for fully offline Excel export.

---

## License

MIT — do whatever you like, just keep the credit line.

---

<div align="center">

Made by **[RockBench](https://www.youtube.com/@rockbench)** · VT/VR, AI & 3D Geo-engineering tutorials on YouTube

</div>
