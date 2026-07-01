/* build.js — inline src/statrec.js and src/Code.gs into a single self-contained
 * VT-Stats-Builder.html (mirrors the VT-Search-Builder build step).
 * Usage:  node build.js
 */
const fs = require('fs');
const path = require('path');

const root = __dirname;
const shell = fs.readFileSync(path.join(root, 'src', 'builder-shell.html'), 'utf8');
const statrec = fs.readFileSync(path.join(root, 'src', 'statrec.js'), 'utf8');
const php = fs.readFileSync(path.join(root, 'src', 'stats.php'), 'utf8');

// JSON.stringify gives us a safe, fully-escaped JS string literal.
function lit(s) { return JSON.stringify(s); }

let out = shell
  .replace('"/*__STATREC_SOURCE__*/"', lit(statrec))
  .replace('"/*__PHP_SOURCE__*/"', lit(php));

// Check the exact placeholder literals (the marker NAME still appears inside the
// dev-fallback indexOf() guards — that's expected, so match the full literal).
if (out.indexOf('"/*__STATREC_SOURCE__*/"') >= 0 || out.indexOf('"/*__PHP_SOURCE__*/"') >= 0) {
  console.error('WARNING: a placeholder was not replaced — check builder-shell.html markers.');
}

const dest = path.join(root, 'VT-Stats-Builder.html');
fs.writeFileSync(dest, out);
console.log('Built ' + dest + ' (' + (out.length / 1024).toFixed(1) + ' KB)');

// Keep root statrec.js in sync with src/ so the dev fallback in builder-shell.html
// always loads the current source (not a stale baked artifact).
const devFallback = path.join(root, 'statrec.js');
fs.writeFileSync(devFallback, statrec);
console.log('Synced ' + devFallback + ' (dev fallback)');
