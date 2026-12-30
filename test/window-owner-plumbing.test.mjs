/**
 * test/window-owner-plumbing.test.mjs
 *
 * Phase 7 follow-up lane — coordinator QA, written BEFORE the build; the
 * builder may not edit this file.
 *
 * The gap (Phase 7 flag 1): scripts/window-auto.mjs stands down absolutely
 * when the owner-off marker (.brain/window-owner-off under the root the
 * module runs against) is present — but nothing wrote that marker. The
 * owner's portal toggle lands in backend/server.mjs writeWindowFlag()
 * (POST /api/window -> /root/brain/runtime/window-flag.json), a different
 * artefact in a different tree. Wiring the auto module into the think
 * pass without plumbing the toggle first could read the owner's hand-set
 * OFF as "no marker = default" and auto-open against his will.
 *
 * The law (owner 2026-11-19, restated for this lane): the manual OFF is
 * supreme and never overridden; default OFF; auto-open only at a ~10
 * general-question buffer. His current hand-set state is OFF ("Outward
 * window: not allowed", verified in his portal settings 2026-11-21).
 *
 * This suite pins:
 *  - backend/window-owner.mjs: the marker sync the toggle path uses
 *    (OFF writes the marker, allow clears it, it never throws);
 *  - server.mjs: writeWindowFlag also syncs the marker, the marker is
 *    born matching the already-set flag at startup, and the flag's own
 *    bytes/response stay exactly as they were;
 *  - scripts/window-auto.mjs runWindowAutoCycle: the awake-loop seam —
 *    marker present => stand down BEFORE the runner is invoked (silent:
 *    no audit row, no queue read, no fetch, no switch file), and any
 *    failure inside the auto path can never break the cycle;
 *  - scripts/core-think.mjs: the think pass calls the seam once, guarded;
 *  - the REAL repo artefacts: the committed marker matches the owner's
 *    current hand-set OFF, and the wired seam stands down on the real
 *    root as production stands today.
 *
 * Everything runs on temp-root fixtures with a fetch double, plus
 * read-only checks against the real repo root. The owner's real outward
 * state is never flipped; no live pull is ever run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');

let owner; // backend/window-owner.mjs (the build under test)
let auto;  // scripts/window-auto.mjs (Phase 7 module + the new seam)
test.before(async () => {
  owner = await import('../backend/window-owner.mjs');
  auto = await import('../scripts/window-auto.mjs');
});

const serverSrc = () => readFileSync(join(REPO, 'backend', 'server.mjs'), 'utf8');
const thinkSrc = () => readFileSync(join(REPO, 'scripts', 'core-think.mjs'), 'utf8');

const questionRow = (over = {}) => ({
  id: 'Q-0001', question: 'Paris France', answer: null, asked_to: 'max', priority: 'normal',
  state: 'queued', ttl_days: 30, created_at: '2025-01-09T10:00:00Z', answered_at: null,
  linked_demand_id: null, ev: [], class: 'general', source: 'max',
  history: [{ state: 'queued', at: '2025-01-09T10:00:00Z', note: 'test' }], ...over,
});
function writeQuestions(root, rows) {
  const dir = join(root, 'core');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'demand-questions.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}
function writeDemands(root, rows) {
  const dir = join(root, 'core');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'demands.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}
const generalQuestions = (n) => Array.from({ length: n }, (_, i) => questionRow({ id: 'Q-' + String(i + 1).padStart(4, '0'), question: 'Paris France ' + 'ABCDE'[i % 5] + ' Region' }));
const markerPath = (root) => join(root, '.brain', 'window-owner-off');
const switchPath = (root) => join(root, '.brain', 'window-pull-enabled');
const auditPath = (root) => join(root, '.brain', 'window-auto.jsonl');
const wikiStub = (counter) => async () => {
  if (counter) counter.n++;
  return { ok: true, text: async () => JSON.stringify(['Paris', ['Paris'], ['Capital of France'], ['https://en.wikipedia.org/wiki/Paris']]) };
};

// ---------- the marker sync module ---------------------------------------------------

test('marker sync: owner OFF writes the marker (owner JSON, atomic, parent dirs created)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wown-'));
  const mp = join(dir, 'repo', '.brain', 'window-owner-off'); // parent dirs do not exist yet
  const r = owner.syncWindowOwnerOff({ markerPath: mp, enabled: false, at: '2026-11-21T14:00:00Z' });
  assert.equal(r, 'written');
  assert.ok(existsSync(mp), 'marker file exists after an OFF sync');
  const body = JSON.parse(readFileSync(mp, 'utf8'));
  assert.equal(body.enabled, false, 'marker records enabled:false');
  assert.equal(body.by, 'owner', 'marker records the owner as the actor');
  assert.equal(body.at, '2026-11-21T14:00:00Z', 'marker carries the toggle time');
  assert.ok(!existsSync(mp + '.tmp'), 'no temp file is left behind (atomic rename)');
});

test('marker sync: owner allow clears the marker; clearing an absent marker is a no-op', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wown-'));
  const mp = join(dir, '.brain', 'window-owner-off');
  owner.syncWindowOwnerOff({ markerPath: mp, enabled: false, at: '2026-11-21T14:00:00Z' });
  assert.ok(existsSync(mp));
  assert.equal(owner.syncWindowOwnerOff({ markerPath: mp, enabled: true, at: '2026-11-21T15:00:00Z' }), 'cleared');
  assert.ok(!existsSync(mp), 'marker is gone after an allow sync');
  assert.equal(owner.syncWindowOwnerOff({ markerPath: mp, enabled: true, at: '2026-11-21T15:01:00Z' }), 'cleared', 'clearing twice still succeeds');
});

test('marker sync: never throws — a broken path reports error and the toggle survives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wown-'));
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'a file, not a directory');
  const mp = join(blocker, '.brain', 'window-owner-off'); // mkdir under a file must fail
  let r;
  assert.doesNotThrow(() => { r = owner.syncWindowOwnerOff({ markerPath: mp, enabled: false, at: '2026-11-21T14:00:00Z' }); });
  assert.equal(r, 'error', 'failure is reported as data, never thrown into the toggle path');
});

test('marker path: default is the box repo .brain the auto module reads; env override wins', () => {
  assert.equal(owner.windowOwnerOffPath({}), '/root/brain/repo/.brain/window-owner-off',
    'default marker path = /root/brain/repo/.brain (core-think root on the box, heartbeat.sh BRAIN_ROOT)');
  assert.equal(owner.windowOwnerOffPath({ BRAIN_WINDOW_OWNER_OFF: '/tmp/somewhere/marker' }), '/tmp/somewhere/marker',
    'BRAIN_WINDOW_OWNER_OFF overrides, mirroring BRAIN_WINDOW_FLAG');
});

// ---------- the server toggle path -----------------------------------------------------

test('server: writeWindowFlag also syncs the owner-off marker (the toggle is plumbed)', () => {
  const src = serverSrc();
  assert.ok(/from\s+["']\.\/window-owner\.mjs["']/.test(src), 'server imports the marker sync from ./window-owner.mjs');
  assert.ok(/windowOwnerOffPath\(\)/.test(src), 'server derives the marker path via windowOwnerOffPath() (env-overridable)');
  const fnAt = src.indexOf('function writeWindowFlag');
  assert.ok(fnAt > -1, 'writeWindowFlag still exists');
  const fnBody = src.slice(fnAt, fnAt + 1200);
  assert.ok(/syncWindowOwnerOff\(/.test(fnBody), 'writeWindowFlag calls syncWindowOwnerOff — every toggle moves the marker too');
});

test('server: the marker is born matching the flag the owner already set (startup init)', () => {
  const src = serverSrc();
  assert.ok(/syncWindowOwnerOff\(\{\s*markerPath:\s*WINDOW_OWNER_OFF,\s*enabled:\s*readWindowFlag\(\)/.test(src),
    'one startup sync seeds the marker from the current flag, so a pre-plumbing OFF is never read as consent');
});

test('server: the flag itself is byte-compatible — storage shape and /api/window responses unchanged', () => {
  const src = serverSrc();
  assert.ok(/JSON\.stringify\(\{\s*enabled:\s*!!enabled,\s*at\s*\}\)/.test(src), 'flag file still stores exactly {enabled, at}');
  assert.ok(/fs\.renameSync\(tmp,\s*WINDOW_FLAG\)/.test(src), 'flag write is still atomic (temp + rename)');
  assert.ok(/res\.end\(JSON\.stringify\(\{\s*enabled:\s*readWindowFlag\(\)\s*\}\)\)/.test(src), 'GET /api/window still returns {enabled} from the flag');
  assert.ok(/res\.end\(JSON\.stringify\(\{\s*enabled:\s*data\.enabled\s*\}\)\)/.test(src), 'POST /api/window still returns {enabled} from the request');
});

// ---------- the awake-loop seam ---------------------------------------------------------

test('cycle seam: owner OFF marker + 12-question buffer — stands down before the runner, silent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wown-'));
  writeDemands(root, []);
  writeQuestions(root, generalQuestions(12));
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(markerPath(root), JSON.stringify({ enabled: false, at: '2026-11-21T05:00:00Z', by: 'owner' }));
  let implCalls = 0;
  const counter = { n: 0 };
  const r = auto.runWindowAutoCycle({
    root,
    impl: (opts) => { implCalls++; return auto.runWindowAuto({ ...opts, fetch: wikiStub(counter), sleep: async () => {} }); },
  });
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'owner-off');
  assert.equal(implCalls, 0, 'the runner is never even invoked under the owner OFF');
  assert.equal(counter.n, 0, 'zero fetches');
  assert.ok(!existsSync(switchPath(root)), 'no switch file is created');
  assert.ok(!existsSync(auditPath(root)), 'standing down is silent — the wired path writes no audit row');
});

test('cycle seam: no marker — the runner is started exactly once, with the root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wown-'));
  const seen = [];
  const r = auto.runWindowAutoCycle({ root, impl: (opts) => { seen.push(opts); return Promise.resolve({ decision: { run: false, reason: 'below-buffer' } }); } });
  assert.equal(r.ran, true);
  assert.equal(seen.length, 1, 'runner started exactly once per cycle');
  assert.equal(seen[0].root, root, 'runner receives the cycle root');
});

test('cycle seam: fail-soft — a synchronously throwing auto module cannot break the cycle', () => {
  const root = mkdtempSync(join(tmpdir(), 'wown-'));
  let r;
  assert.doesNotThrow(() => { r = auto.runWindowAutoCycle({ root, impl: () => { throw new Error('auto boom'); } }); });
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'error', 'the failure is reported as data, not thrown into the think pass');
});

test('cycle seam: fail-soft — a rejecting auto module cannot break the cycle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wown-'));
  const r = auto.runWindowAutoCycle({ root, impl: async () => { throw new Error('auto async boom'); } });
  assert.equal(r.ran, true, 'the cycle returns normally; the rejection is swallowed by the seam');
  await new Promise((res) => setTimeout(res, 25)); // an unhandled rejection would fail this file
});

// ---------- core-think wiring ------------------------------------------------------------

test('core-think: the think pass calls the cycle seam once, guarded', () => {
  const src = thinkSrc();
  assert.ok(/import\s*\{\s*runWindowAutoCycle\s*\}\s*from\s*['"]\.\/window-auto\.mjs['"]/.test(src),
    'core-think imports runWindowAutoCycle from ./window-auto.mjs');
  const fnAt = src.indexOf('export function runThinkPass()');
  assert.ok(fnAt > -1, 'runThinkPass still exists');
  const body = src.slice(fnAt);
  assert.ok(/try\s*\{\s*runWindowAutoCycle\(\{\s*root:\s*ROOT\s*\}\)/.test(body),
    'the seam is called once per think pass, inside a try block (fail-soft at the call site too)');
});

// ---------- the real artefacts: production as it stands today ------------------------------

test('real artefacts: the committed marker matches the owner current hand-set OFF; the wired seam stands down on the real root', () => {
  const mp = markerPath(REPO);
  assert.ok(existsSync(mp), 'the repo carries the initialized owner-off marker (his current state is OFF)');
  const body = JSON.parse(readFileSync(mp, 'utf8'));
  assert.equal(body.enabled, false, 'the initialized marker records enabled:false');
  assert.ok(!existsSync(switchPath(REPO)), 'no window-pull-enabled switch file exists in the real repo');

  const decision = auto.windowAutoDecision({
    enabled: existsSync(switchPath(REPO)),
    ownerOff: existsSync(mp),
    publicQueued: 12, // a full buffer, hypothetically
    lastAutoAt: null,
    now: Date.now(),
  });
  assert.equal(decision.run, false, 'with production state as it stands today, the decision is stand-down');
  assert.equal(decision.reason, 'owner-off');

  const r = auto.runWindowAutoCycle({ root: REPO });
  assert.equal(r.ran, false, 'the wired seam stands down on the real root');
  assert.equal(r.reason, 'owner-off');
  assert.ok(!existsSync(switchPath(REPO)), 'the seam created no switch file in the real repo');
});
