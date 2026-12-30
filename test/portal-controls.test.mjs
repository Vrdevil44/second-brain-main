// S3 controls acceptance guards — PRE-WRITTEN by Max (non-builder, QA separation).
// The builder RUNS this file (`node --test test/portal-controls.test.mjs`), never edits it.
// Packet: goals/dream-virtual-brain-build/hidden_files/s3-controls-build-packet.md (FINAL, review deltas D1-D9, B1-B6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const UNIVERSE = path.join(ROOT, 'portal', 'universe.js');
const INDEX = path.join(ROOT, 'portal', 'index.html');
const CSS = path.join(ROOT, 'portal', 'styles.css');
const AUDIT = path.join(ROOT, 'portal', 'control-parity-s3.md');
const PATCH = path.join(ROOT, 'portal', 'backend-s3.patch');
const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'server.mjs');

const srcOf = (p) => readFileSync(p, 'utf8');
const need = (p, why) => assert.ok(existsSync(p), 'builder must produce ' + p + ' — ' + why);

// ---------- (j) key coverage + ONE key-map const (D3) ----------
// Key identity per D2: e.code for WASD/Q/E, e.key for ?/+/-.
test('(j): space-explorer set bound (or vendor-owned in audit) + ONE key-map const (D3)', () => {
  need(APP, '2D handler lives in app.js'); need(UNIVERSE, '3D handler lives in universe.js');
  const app = srcOf(APP), uni = srcOf(UNIVERSE);
  const combined = app + '\n' + uni;
  assert.ok(/keydown/.test(combined), 'keyboard handlers must exist');

  // D3: exactly one key-map const across both files.
  const decls = [];
  for (const [name, src] of [['app.js', app], ['universe.js', uni]]) {
    const re = /const\s+([A-Za-z_$][\w$]*(?:KEY_?MAP|KEYMAP|BINDINGS)[A-Za-z_$0-9]*)\s*=/g;
    let m; while ((m = re.exec(src))) decls.push(name + ':' + m[1]);
  }
  assert.equal(decls.length, 1, 'exactly ONE key-map const allowed across app.js+universe.js, found: ' + decls.join(', '));
  const constName = decls[0].split(':')[1];

  // Every key of the set: bound via the const, bound inline, or vendor-owned in the audit.
  const audit = existsSync(AUDIT) ? srcOf(AUDIT) : '';
  const keyChecks = [
    ['ArrowUp', [/ArrowUp/]], ['ArrowDown', [/ArrowDown/]], ['ArrowLeft', [/ArrowLeft/]], ['ArrowRight', [/ArrowRight/]],
    ['W', [/\bKeyW\b/]], ['A', [/\bKeyA\b/]], ['S', [/\bKeyS\b/]], ['D', [/\bKeyD\b/]],
    ['Q', [/\bKeyQ\b/]], ['E', [/\bKeyE\b/]],
    ['+', [/['"]\+['"]/, /['"]=['"]/]], ['-', [/['"]-['"]/]],
    ['F', [/\bKeyF\b/]], ['Enter', [/['"]Enter['"]/]], ['Escape', [/Escape/]],
    ['Tab', [/['"]Tab['"]/]], ['?', [/['"]\?['"]/]],
  ];
  const unbound = [];
  for (const [key, res] of keyChecks) {
    const inConst = new RegExp(key.replace(/[?+]/g, (c) => '\\' + c)).test(constName && combined) && res.some((re) => re.test(combined));
    const vendorOwned = audit && new RegExp('vendor-owned[\\s\\S]{0,200}' + key.replace(/[?+]/g, (c) => '\\' + c), 'i').test(audit);
    if (!inConst && !vendorOwned) unbound.push(key);
  }
  assert.equal(unbound.length, 0, 'every key must be bound in the const, bound inline, or vendor-owned in the audit — unbound: ' + unbound.join(', '));

  // The ? overlay renders from the const (no second hand-written list).
  need(INDEX, '? overlay markup');
  const idx = srcOf(INDEX);
  const usesConstInApp = app.includes(constName);
  assert.ok(usesConstInApp || idx.includes(constName), '? overlay builder must reference the ONE const (' + constName + '), no parallel list');
});

// ---------- (k) not a game (Addendum 3 line) ----------
test('(k): no game mechanics — reviewer regex zero matches in added lines', () => {
  const banned = /\b(score|reward|streak|achievement|\bxp\b|points|combo|high ?score|game ?over|leaderboard)\b/i;
  const files = [APP, UNIVERSE, INDEX, CSS].filter((f) => existsSync(f));
  assert.ok(files.length >= 2, 'portal sources must exist');
  const diff = execFileSync('git', ['diff', 'origin/master', '--'].concat(files), { cwd: ROOT, encoding: 'utf8' });
  const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  assert.ok(!banned.test(added.replace(/\.score\b/g, '')), 'added lines must contain no game tokens (Addendum 3: not a game)');
});

// ---------- (l) D resolution: U opens dump, D does not (D1) ----------
test('(l): U opens the dump panel AND D does not (D1)', () => {
  const app = srcOf(APP), uni = srcOf(UNIVERSE);
  const combined = app + '\n' + uni;
  assert.ok(/['"]U['"]/.test(combined) && /dump/i.test(combined), 'U must be wired to the dump panel (visible in ? overlay per D1b)');
  // D must NOT open the dump: within ~200 chars after any KeyD/d comparison, "dump" must not appear.
  let bad = false;
  const re = /\bKeyD\b|['"]d['"]/g; let m;
  while ((m = re.exec(combined))) {
    const win = combined.slice(m.index, m.index + 200);
    if (/dump/i.test(win)) { bad = true; break; }
  }
  assert.ok(!bad, 'D must never open the dump (D1: D = strafe/pan only)');
  const audit = existsSync(AUDIT) ? srcOf(AUDIT) : '';
  assert.ok(/dump/i.test(audit), 'audit must record the D->U remap (D1d)');
});

// ---------- (m) ? overlay: opens clean, renders from const, Esc closes; B5 ----------
test('(m): ? overlay — opens with no input focused, renders from const, Esc closes (B5)', () => {
  const app = srcOf(APP), uni = srcOf(UNIVERSE);
  const combined = app + '\n' + uni;
  assert.ok(/['"]\?['"]/.test(combined), '? key must be handled');
  assert.ok(/tagName|target\.closest|input|textarea/i.test(combined), '? handler must check focus (no overlay while typing)');
  assert.ok(/Escape/.test(combined), 'Esc must be handled');
  // B5 precedence: Esc order ?-overlay -> settings/dump -> deselect must be visible in one handler chain.
  const escWin = [];
  const re = /Escape/g; let m;
  while ((m = re.exec(combined))) escWin.push(combined.slice(Math.max(0, m.index - 400), m.index + 400));
  assert.ok(escWin.length > 0, 'Esc handler must exist');
  need(INDEX, '? overlay markup in index.html');
});

// ---------- (n) Law-0 round trip: switch reads POST truth; in-flight "checking..." ----------
test('(n): window switch — POST truth drives UI, in-flight disabled "checking…", timeout logic', () => {
  const app = srcOf(APP);
  assert.ok(/\/api\/window/.test(app), 'switch must POST/GET /api/window');
  assert.ok(/checking/i.test(app), 'in-flight switch must show disabled "checking…" (D5)');
  assert.ok(/json\s*\(\)/i.test(app) && /enabled/.test(app), 'UI state must render from the POST response body (D5: response is the truth)');
  assert.ok(/setTimeout|AbortController|timeout/i.test(app), 'a timeout path must exist for the POST (D5: 3 s)');
  assert.ok(/needs live connection/i.test(app), 'unreachable endpoint must show "needs live connection" (D5 honesty)');
});

// ---------- (o) backend diff fence (D6/D7/D9) ----------
test('(o): backend diff adds ONLY the three routes + flag storage + logging; no wildcard CORS', () => {
  let diffSrc;
  if (existsSync(PATCH)) diffSrc = srcOf(PATCH);
  else if (existsSync(FIXTURE)) diffSrc = srcOf(FIXTURE);
  else assert.fail('builder must commit portal/backend-s3.patch or test/fixtures/server.mjs (D9)');
  assert.ok(/\/api\/window/.test(diffSrc), 'diff must add GET+POST /api/window');
  assert.ok(/\/api\/gate-queue/.test(diffSrc), 'diff must add GET /api/gate-queue');
  assert.ok(/enabled/.test(diffSrc), 'diff must carry the {enabled} boolean');
  assert.ok(/['"]content-type['"]|Content-Type/i.test(diffSrc), 'POST must require Content-Type: application/json (D7)');
  assert.ok(!/Access-Control-Allow-Origin['"]?\s*[:=]\s*['"]\*/.test(diffSrc), 'new routes must NOT add wildcard CORS (D7)');
  assert.ok(/rename|tmp|temp/i.test(diffSrc), 'flag write must be atomic (temp + rename, D6)');
  assert.ok(/\.enabled|enabled\s*:/.test(diffSrc) && /400/.test(diffSrc), 'non-boolean POST body must 400 (D6)');
});

// ---------- (p) default OFF: no flag file -> {enabled:false} (D9) ----------
test('(p): default OFF — with no flag file, GET /api/window returns {enabled:false}', () => {
  let diffSrc;
  if (existsSync(PATCH)) diffSrc = srcOf(PATCH);
  else if (existsSync(FIXTURE)) diffSrc = srcOf(FIXTURE);
  else assert.fail('builder must commit portal/backend-s3.patch or test/fixtures/server.mjs (D9)');
  const noFlagFalse = /(no|!|missing|not found|ENOENT)[\s\S]{0,120}false|false[\s\S]{0,120}(no|!|missing|ENOENT)/i;
  assert.ok(noFlagFalse.test(diffSrc) || /enabled:\s*false/.test(diffSrc), 'GET must return {enabled:false} when no flag file exists (D9)');
  assert.ok(/process\.env|ENV/i.test(diffSrc) || /flag/i.test(diffSrc), 'flag path must be overridable by env var (D9 test (p))');
});

// ---------- (q) off-tailnet honesty (D5/D6) ----------
test('(q): failed/timed-out POST keeps last confirmed state + plain-words error', () => {
  const app = srcOf(APP);
  assert.ok(/catch|onerror|onabort/i.test(app), 'a failure path must exist for the window POST');
  assert.ok(/needs live connection|plain/i.test(app) || /needs live connection/i.test(app), 'off-tailnet must say "needs live connection", never a fake state');
  const audit = existsSync(AUDIT) ? srcOf(AUDIT) : '';
  assert.ok(/window/i.test(audit), 'audit must state what consumes the window flag (D5)');
});

// ---------- (r) one keypress = exactly one action (B1) ----------
test('(r): surface-gated handlers — one keypress produces exactly one action (B1)', () => {
  const app = srcOf(APP), uni = srcOf(UNIVERSE);
  const gateWords = /active.?surface|current.?view|is2D|is3D|view\s*===|surface\s*===|visible|display/i;
  assert.ok(gateWords.test(app) || gateWords.test(uni), 'handlers must gate on the ACTIVE surface so one keypress = one action (B1)');
});

// ---------- (s) Tab: deterministic relation order, no trap, tabindex (D4) ----------
test('(s): Tab — tabindex on graph regions, deterministic order defined, Shift+Tab reverses, Esc releases', () => {
  need(INDEX, 'tabindex markup');
  const idx = srcOf(INDEX);
  assert.ok(/tabindex\s*=\s*["']0["']/.test(idx), '#graph/#universe must carry tabindex="0" (D4)');
  need(AUDIT, 'relation-order definition');
  const audit = srcOf(AUDIT);
  assert.ok(/relation order/i.test(audit), 'audit must define the deterministic relation order (D4)');
  const app = srcOf(APP), uni = srcOf(UNIVERSE);
  const combined = app + '\n' + uni;
  assert.ok(/shiftKey/i.test(combined), 'Shift+Tab must reverse the walk (D4)');
  assert.ok(/Escape/.test(combined), 'Esc must release focus to native order (D4: no trap)');
});

// ---------- (t) Enter/Space keep native activation (B4) — scoped to the GLOBAL handlers ----------
// B4 binds the space-explorer keydown handlers (2D: window keydown in app.js; 3D: onKeyDown in universe.js),
// not element-local handlers (e.g. the dropzone's own keydown, which legitimately activates a custom control).
function globalHandlerRegion(src, startRe) {
  const m = startRe.exec(src);
  assert.ok(m, 'global keydown handler must exist');
  return src.slice(m.index, m.index + 6000);
}
test('(t): Enter/Space never preventDefault on button/link/summary/input in the GLOBAL handlers (B4)', () => {
  const app = srcOf(APP), uni = srcOf(UNIVERSE);
  const regions = [
    globalHandlerRegion(app, /window\.addEventListener\(['"]keydown['"]/),
    globalHandlerRegion(uni, /function onKeyDown\(e\)/),
  ];
  for (const region of regions) {
    const branchesEnter = /['"]Enter['"]|e\.key\s*===?\s*['"] ['"]/.test(region);
    const callsPrevent = /preventDefault\(\)/.test(region);
    if (branchesEnter && callsPrevent) {
      assert.ok(
        /INPUT\|TEXTAREA\|SELECT\|BUTTON|BUTTON\|A\|SUMMARY|\.tagName/.test(region),
        'a native-target guard (button/link/summary/input) must gate preventDefault before Enter/Space stealing (B4)'
      );
    }
  }
});
