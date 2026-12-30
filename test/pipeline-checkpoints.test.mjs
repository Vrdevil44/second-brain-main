// Phase 6D pipeline-checkpoints tests — API-seat drafted, Max reviewed.
// CONTRACT the builder must implement (scripts/pipeline-checkpoints.mjs):
//   buildCheckpointReport(root, env) -> { ts, exitCode, checkpoints: { CP1..CP5: { status, signature } } }
//   env.NOW: ISO8601 string used as "now" (deterministic; fallback real now)
//   env.RELAY_STATE_DIR: overrides default <root>/../brain-bridge
//   renderText(report, filter?) -> string; filter 'CP1'..'CP5' renders one checkpoint
//   renderJson(report) -> string; JSON with same fields (checkpoints + exitCode)
//   parseArgs(argv) -> { filter?, json?, error? }; invalid --cp sets error (CLI maps to exit 2)
// Statuses: 'PASS' | 'FAIL' | 'WARN'. exitCode: 0 all PASS/WARN; 1 any FAIL.
// Failure-signature contract: `[ts] CPn-FAIL <name>: <wrong + values> — <cause>; fix: <action>; run: <cmd>`
// Fixture formats (mirror the real repo):
//   daily-dump/<key>.md ; relay delivered-set.txt = newline-delimited keys ; delivery.log = JSONL
//   inbox/proposals/<key>.md ; .brain/.last-organizer-run = 'YYYY-MM-DD HH:MM UTC'
//   .brain/next-id = 'F-####' ; knowledge/F-####.json ; .brain/sync-log.jsonl = JSONL
//   .brain/last-merge.json = {at, merged, rejected, duplicates, ids[]}
//   core/approvals/session-log.md lines: 'APPROVAL <ts> | scope:node-merge | ids:F-0001,F-0002 | ...'
//   .brain/merge-tokens-consumed.jsonl lines: {"id":"F-0001"} (either this or an APPROVAL line covers an id)
//   .brain/tick-log/<name>.md with a 'beat: NNN' line ; .brain/core-state.json = {"beat": NNN}
//   portal/graph.json = {nodes:[], edges:[]} ; portal/live-state.json = {"beat": NNN}
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { buildCheckpointReport, renderText, renderJson, parseArgs } from '../scripts/pipeline-checkpoints.mjs';

const REPO_ROOT = new URL('..', import.meta.url).pathname;
const NOW = '2026-10-17T19:00:00Z';
const minsAgo = (m) => new Date(new Date(NOW).getTime() - m * 60 * 1000).toISOString();

function write(root, rel, content) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}
function setMtime(root, rel, iso) {
  const t = new Date(iso);
  utimesSync(join(root, rel), t, t);
}
function setupFixture() {
  const root = mkdtempSync(join(tmpdir(), 'brain-6d-'));
  write(root, '.brain/next-id', 'F-0579');
  write(root, '.brain/.last-organizer-run', '2026-10-17 18:00 UTC\n');
  write(root, '.brain/core-state.json', JSON.stringify({ beat: 100 }));
  write(root, '.brain/core-log.md', '# Core Log\n');
  write(root, '.brain/last-merge.json', JSON.stringify({ at: NOW, merged: 0, rejected: 0, duplicates: 0, ids: [] }));
  write(root, '.brain/sync-log.jsonl', JSON.stringify({ at: NOW, status: 'ok' }) + '\n');
  write(root, '.brain/merge-tokens-consumed.jsonl', '');
  write(root, '.brain/tick-log/2026-10-17.md', 'beat: 100\n- tick ok\n');
  setMtime(root, '.brain/tick-log/2026-10-17.md', minsAgo(30));
  write(root, 'daily-dump/.gitkeep', '');
  write(root, 'inbox/proposals/.gitkeep', '');
  write(root, 'knowledge/.gitkeep', '');
  write(root, 'portal/graph.json', JSON.stringify({ nodes: [], edges: [] }));
  write(root, 'portal/live-state.json', JSON.stringify({ beat: 100 }));
  write(root, 'core/approvals/session-log.md', '');
  write(root, 'relay/delivered-set.txt', '');
  write(root, 'relay/delivery.log', '');
  return root;
}
const env = (root, extra = {}) => ({ NOW, RELAY_STATE_DIR: join(root, 'relay'), ...extra });
const cp = (report, n) => report.checkpoints['CP' + n];

test('cp1 pass: all captures delivered', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'daily-dump/cap-1.md', '# cap 1');
  setMtime(root, 'daily-dump/cap-1.md', minsAgo(60));
  write(root, 'relay/delivered-set.txt', 'cap-1\n');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 1).status, 'PASS');
});

test('cp1 fail: relay dir missing', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = buildCheckpointReport(root, env(root, { RELAY_STATE_DIR: join(root, 'no-such-relay') }));
  assert.strictEqual(cp(report, 1).status, 'FAIL');
  assert.match(cp(report, 1).signature, /relay-unreachable/);
  assert.match(cp(report, 1).signature, /fix:/);
  assert.match(cp(report, 1).signature, /run:/);
  assert.strictEqual(report.exitCode, 1);
});

test('cp1 warn: in-flight capture never fails', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'daily-dump/cap-new.md', '# new');
  setMtime(root, 'daily-dump/cap-new.md', minsAgo(10)); // captured 10 min ago, not delivered
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 1).status, 'WARN');
  assert.strictEqual(report.exitCode, 0);
});

test('cp1 fail: stale undelivered capture', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'daily-dump/cap-old.md', '# old');
  setMtime(root, 'daily-dump/cap-old.md', minsAgo(90)); // 90 min, not delivered
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 1).status, 'FAIL');
  assert.match(cp(report, 1).signature, /cap-old/);
});

test('cp2 pass: old capture has proposal', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'daily-dump/cap-44.md', '# 44');
  setMtime(root, 'daily-dump/cap-44.md', minsAgo(26 * 60));
  write(root, 'inbox/proposals/cap-44.md', '# proposal');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 2).status, 'PASS');
});

test('cp2 fail: old capture lacks proposal', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'daily-dump/cap-44.md', '# 44');
  setMtime(root, 'daily-dump/cap-44.md', minsAgo(26 * 60));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 2).status, 'FAIL');
  assert.match(cp(report, 2).signature, /cap-44/);
  assert.match(cp(report, 2).signature, /fix:/);
  assert.match(cp(report, 2).signature, /run:/);
});

test('cp2 fail: unparseable organizer timestamp', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/.last-organizer-run', 'not-a-valid-timestamp');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 2).status, 'FAIL');
  assert.match(cp(report, 2).signature, /not-a-valid-timestamp/);
});

test('cp3 fail: counter mismatch', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/next-id', 'F-0576');
  write(root, 'knowledge/F-0578.json', JSON.stringify({ id: 'F-0578' }));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 3).status, 'FAIL');
  assert.match(cp(report, 3).signature, /F-0576/);
  assert.match(cp(report, 3).signature, /F-0578/);
  assert.match(cp(report, 3).signature, /counter mismatch/);
});

test('cp3 fail: sync-log tail invalid JSON', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/sync-log.jsonl', 'this is not json\n');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 3).status, 'FAIL');
  assert.match(cp(report, 3).signature, /sync-log\.jsonl/);
});

test('cp3 fail: missing approval evidence', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/last-merge.json', JSON.stringify({ at: NOW, merged: 2, rejected: 0, duplicates: 0, ids: ['F-0555', 'F-0556'] }));
  write(root, 'core/approvals/session-log.md', '# no approval lines\n');
  write(root, '.brain/merge-tokens-consumed.jsonl', '');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 3).status, 'FAIL');
  assert.match(cp(report, 3).signature, /F-0555/);
});

test('cp3 pass: happy path (token covers merged ids)', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/last-merge.json', JSON.stringify({ at: NOW, merged: 2, rejected: 0, duplicates: 0, ids: ['F-0555', 'F-0556'] }));
  write(root, '.brain/merge-tokens-consumed.jsonl', JSON.stringify({ id: 'F-0555' }) + '\n' + JSON.stringify({ id: 'F-0556' }) + '\n');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 3).status, 'PASS');
});

test('cp3 pass: approval line covers merged ids', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/last-merge.json', JSON.stringify({ at: NOW, merged: 1, rejected: 0, duplicates: 0, ids: ['F-0555'] }));
  write(root, 'core/approvals/session-log.md', 'APPROVAL 2026-10-17T10:00:00Z | scope:node-merge | ids:F-0555 | session:x | said:"ok"\n');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 3).status, 'PASS');
});

test('cp3 fail: pending proposal cap exceeded', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 51; i++) write(root, `inbox/proposals/p-${i}.md`, '# p');
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 3).status, 'FAIL');
  assert.match(cp(report, 3).signature, /51/);
});

test('cp4 pass: fresh tick, beat >= core-state', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 4).status, 'PASS');
});

test('cp4 fail: stale tick-log', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  setMtime(root, '.brain/tick-log/2026-10-17.md', minsAgo(3 * 60));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 4).status, 'FAIL');
  assert.match(cp(report, 4).signature, /fix:/);
});

test('cp4 fail: beat drift (tick beat < core-state beat)', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/tick-log/2026-10-17.md', 'beat: 90\n- old\n');
  setMtime(root, '.brain/tick-log/2026-10-17.md', minsAgo(30));
  write(root, '.brain/core-state.json', JSON.stringify({ beat: 100 }));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 4).status, 'FAIL');
});

test('cp5 pass: graph fresh, floors hold', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'knowledge/F-0100.json', JSON.stringify({ id: 'F-0100' }));
  setMtime(root, 'knowledge/F-0100.json', minsAgo(120));
  write(root, 'portal/graph.json', JSON.stringify({ nodes: Array(100).fill({}), edges: Array(50).fill({}) }));
  setMtime(root, 'portal/graph.json', minsAgo(30));
  write(root, 'portal/live-state.json', JSON.stringify({ beat: 100 }));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 5).status, 'PASS');
});

test('cp5 fail: stale graph', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'knowledge/F-0100.json', JSON.stringify({ id: 'F-0100' }));
  setMtime(root, 'knowledge/F-0100.json', minsAgo(30));
  write(root, 'portal/graph.json', JSON.stringify({ nodes: Array(100).fill({}), edges: Array(50).fill({}) }));
  setMtime(root, 'portal/graph.json', minsAgo(6 * 60));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 5).status, 'FAIL');
  assert.match(cp(report, 5).signature, /graph/);
});

test('cp5 fail: node floor breached', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, 'portal/graph.json', JSON.stringify({ nodes: Array(10).fill({}), edges: Array(50).fill({}) }));
  setMtime(root, 'portal/graph.json', minsAgo(5));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 5).status, 'FAIL');
});

test('multi-fail aggregation: exit 1, both signatures', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/.last-organizer-run', 'bad-timestamp');
  setMtime(root, '.brain/tick-log/2026-10-17.md', minsAgo(3 * 60));
  const report = buildCheckpointReport(root, env(root));
  assert.strictEqual(cp(report, 2).status, 'FAIL');
  assert.strictEqual(cp(report, 4).status, 'FAIL');
  assert.strictEqual(report.exitCode, 1);
  assert.ok(cp(report, 2).signature.length > 0);
  assert.ok(cp(report, 4).signature.length > 0);
  const text = renderText(report);
  assert.match(text, /CP2-FAIL/);
  assert.match(text, /CP4-FAIL/);
});

test('--cp filter renders one checkpoint', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = buildCheckpointReport(root, env(root));
  const args = parseArgs(['--cp', 'CP1']);
  assert.strictEqual(args.filter, 'CP1');
  assert.strictEqual(args.json, false);
  const text = renderText(report, args.filter);
  assert.match(text, /CP1/);
  assert.doesNotMatch(text, /CP2/);
});

test('--cp CP9 is a usage error', (t) => {
  const args = parseArgs(['--cp', 'CP9']);
  assert.ok(args.error);
  assert.match(args.error, /CP9/);
});

test('--json and text carry the same results', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = buildCheckpointReport(root, env(root));
  const text = renderText(report);
  const parsed = JSON.parse(renderJson(report));
  assert.ok(text.length > 0);
  assert.strictEqual(parsed.exitCode, report.exitCode);
  for (const n of [1, 2, 3, 4, 5]) {
    assert.strictEqual(parsed.checkpoints['CP' + n].status, report.checkpoints['CP' + n].status);
  }
});

test('all timestamps carry [ts] prefix', (t) => {
  const root = setupFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, '.brain/.last-organizer-run', 'bad-timestamp');
  const report = buildCheckpointReport(root, env(root));
  const text = renderText(report);
  for (const line of text.split('\n')) {
    if (/CP\d-(FAIL|WARN)/.test(line)) assert.match(line, /^\[\d{4}-\d{2}-\d{2}T/);
  }
});

test('grep-pins: read-only, local-only, no portal/github refs', (t) => {
  const source = readFileSync(join(REPO_ROOT, 'scripts', 'pipeline-checkpoints.mjs'), 'utf8');
  assert.doesNotMatch(source, /writeFileSync/);
  assert.doesNotMatch(source, /appendFileSync/);
  assert.doesNotMatch(source, /fs\.writeFile/);
  assert.doesNotMatch(source, /fetch\s*\(/);
  assert.doesNotMatch(source, /child_process/);
  assert.doesNotMatch(source, /process\.chdir/);
  assert.doesNotMatch(source, /mkdtemp/);
  assert.doesNotMatch(source, /portal\//);
  assert.doesNotMatch(source, /\.github/);
  assert.match(source, /LOCAL-ONLY/);
});
