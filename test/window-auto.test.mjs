/**
 * test/window-auto.test.mjs
 *
 * Phase 7, task T7.5 — coordinator QA, written BEFORE the build; the
 * builder may not edit this file.
 *
 * The law (breakdown T7.5 + owner 2026-11-19): the outward window's
 * default is OFF and the owner's manual OFF is SUPREME — never
 * overridden. When ~10 PUBLIC-verification questions pile up in the
 * buffer, the brain may open the window for ONE short run, work the
 * buffer off, and close it again. Personal-context questions never go
 * out; they route inside (they are not even counted toward the buffer).
 *
 * The proven case in this suite is the supremacy one: with the owner's
 * explicit OFF marker present and a buffer of 25, the runner stands
 * down, the switch file is NEVER created, and zero fetches happen.
 *
 * Everything runs on temp-root fixtures with a fetch double. The real
 * .brain/window-pull-enabled is never touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

let auto;
test.before(async () => { auto = await import('../scripts/window-auto.mjs'); });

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
const switchPath = (root) => join(root, '.brain', 'window-pull-enabled');
const ownerOffPath = (root) => join(root, '.brain', 'window-owner-off');
const auditPath = (root) => join(root, '.brain', 'window-auto.jsonl');
const wikiStub = (counter) => async () => {
  if (counter) counter.n++;
  return { ok: true, text: async () => JSON.stringify(['Paris', ['Paris'], ['Capital of France'], ['https://en.wikipedia.org/wiki/Paris']]) };
};

// ---------- the pure decision -------------------------------------------------------

test('decision: the owner manual OFF stands down at ANY buffer size (the supreme case)', () => {
  const d = auto.windowAutoDecision({ enabled: false, ownerOff: true, publicQueued: 25, lastAutoAt: null, now: Date.parse('2026-11-21T06:00:00Z') });
  assert.equal(d.run, false);
  assert.equal(d.reason, 'owner-off');
});

test('decision: window already open by the owner — no auto action', () => {
  const d = auto.windowAutoDecision({ enabled: true, ownerOff: false, publicQueued: 25, lastAutoAt: null, now: Date.parse('2026-11-21T06:00:00Z') });
  assert.equal(d.run, false);
  assert.equal(d.reason, 'already-open');
});

test('decision: below the ~10 buffer nothing opens; at the buffer one run is allowed', () => {
  const now = Date.parse('2026-11-21T06:00:00Z');
  assert.equal(auto.WINDOW_AUTO_THRESHOLD, 10, 'the buffer threshold is ~10');
  const below = auto.windowAutoDecision({ enabled: false, ownerOff: false, publicQueued: 9, lastAutoAt: null, now });
  assert.equal(below.run, false);
  assert.equal(below.reason, 'below-buffer');
  const at = auto.windowAutoDecision({ enabled: false, ownerOff: false, publicQueued: 10, lastAutoAt: null, now });
  assert.equal(at.run, true, 'a full buffer triggers exactly one short run');
});

test('decision: a recent auto run cools down (no open-close flapping)', () => {
  const now = Date.parse('2026-11-21T06:00:00Z');
  const d = auto.windowAutoDecision({ enabled: false, ownerOff: false, publicQueued: 30, lastAutoAt: now - 60 * 1000, now });
  assert.equal(d.run, false);
  assert.equal(d.reason, 'cooldown');
  const later = auto.windowAutoDecision({ enabled: false, ownerOff: false, publicQueued: 30, lastAutoAt: now - 7 * 60 * 60 * 1000, now });
  assert.equal(later.run, true, 'after the cooldown the buffer may trigger again');
});

// ---------- the buffer counts public questions only ---------------------------------

test('publicWindowQueue: personal-context questions are not counted and never queued', () => {
  const root = mkdtempSync(join(tmpdir(), 'wauto-'));
  writeDemands(root, []);
  writeQuestions(root, [
    ...generalQuestions(4),
    ...Array.from({ length: 12 }, (_, i) => questionRow({ id: 'Q-2' + String(i).padStart(3, '0'), question: 'My Salary Delay', class: 'personal' })),
    questionRow({ id: 'Q-3000', question: 'Paris France', state: 'answered' }),
  ]);
  const q = auto.publicWindowQueue(root);
  assert.equal(q.length, 4, 'only the 4 queued general questions count, got ' + q.length);
  assert.ok(q.every((i) => i.class === 'general'), 'every counted item is general class');
});

// ---------- the runner ----------------------------------------------------------------

test('runner: owner OFF marker + full buffer — stands down, switch never created, zero fetches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wauto-'));
  writeDemands(root, []);
  writeQuestions(root, generalQuestions(12));
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(ownerOffPath(root), JSON.stringify({ enabled: false, at: '2026-11-21T05:00:00Z', by: 'owner' }));
  const counter = { n: 0 };
  const out = await auto.runWindowAuto({ root, fetch: wikiStub(counter), sleep: async () => {}, now: new Date('2026-11-21T06:00:00Z') });
  assert.equal(out.decision.run, false);
  assert.equal(out.decision.reason, 'owner-off');
  assert.equal(counter.n, 0, 'zero fetches under the owner OFF');
  assert.ok(!existsSync(switchPath(root)), 'the switch file was never created');
  const audit = readFileSync(auditPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(audit.some((r) => r.action === 'stand-down' && r.reason === 'owner-off'), 'the stand-down is on the audit trail');
});

test('runner: full public buffer — one short run, buffer worked, window closed again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wauto-'));
  writeDemands(root, []);
  writeQuestions(root, generalQuestions(10));
  const counter = { n: 0 };
  const out = await auto.runWindowAuto({ root, fetch: wikiStub(counter), sleep: async () => {}, now: new Date('2026-11-21T06:00:00Z') });
  assert.equal(out.decision.run, true, 'the run was authorised by the decision, got ' + JSON.stringify(out.decision));
  assert.ok(counter.n > 0, 'the run actually fetched (worked the buffer)');
  assert.ok(existsSync(join(root, '.brain', 'window-pulls.jsonl')), 'pulls were logged by the run');
  assert.ok(!existsSync(switchPath(root)), 'the window is closed again after the run (switch file removed)');
  const audit = readFileSync(auditPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(audit.some((r) => r.action === 'auto-run'), 'the auto run is on the audit trail');
});

test('runner: a personal-only buffer never opens the window', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wauto-'));
  writeDemands(root, []);
  writeQuestions(root, Array.from({ length: 15 }, (_, i) => questionRow({ id: 'Q-2' + String(i).padStart(3, '0'), question: 'My Salary Delay', class: 'personal' })));
  const counter = { n: 0 };
  const out = await auto.runWindowAuto({ root, fetch: wikiStub(counter), sleep: async () => {}, now: new Date('2026-11-21T06:00:00Z') });
  assert.equal(out.decision.run, false, 'personal-context questions route inside, never out');
  assert.equal(counter.n, 0);
  assert.ok(!existsSync(switchPath(root)));
});
