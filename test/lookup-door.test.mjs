import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLookupCmd, loadDoorFacts } from '../scripts/lookup.mjs';
import { retrieveFacts } from '../local-max/ask/v1/ask.mjs';
import { checkAsk } from '../scripts/local-max-ask.mjs';
import { makeFixtureRoot, pad384 } from './helpers-retrieval-fixture.mjs';

process.env.BRAIN_DOOR_LOG = 'off';
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const contract = async (root, q, extra = [], opts = {}) => {
  const r = await runLookupCmd({ root, args: [q, '--contract', '--no-rerank', ...extra], ...opts });
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const NOW = '2026-11-09';

test('door answers from ACTIVE facts only: superseded and dormant never surface by default', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const d = await contract(root, 'chrysler bumper', [], { deps: { now: NOW } });
  assert.equal(d.status, 'ok');
  const ids = d.hits.map((h) => h.id);
  assert.equal(ids[0], 'F-0002');
  assert.ok(!ids.includes('F-0003'), 'superseded fact leaked');
  assert.ok(!ids.includes('F-0004'), 'dormant fact leaked');
  for (const h of d.hits) { assert.equal(h.status, 'active'); assert.equal(typeof h.score, 'number'); assert.ok(h.id && h.text); }
});

test('--history lists superseded facts labelled, in a separate list, never mixed into hits', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const d = await contract(root, 'chrysler bumper', ['--history'], { deps: { now: NOW } });
  assert.ok(d.history.some((h) => h.id === 'F-0003' && h.status === 'superseded'));
  assert.ok(!d.hits.some((h) => h.id === 'F-0003'));
  assert.equal((await contract(root, 'chrysler bumper', [], { deps: { now: NOW } })).history, undefined);
  const bad = await runLookupCmd({ root, args: ['x', '--history'] });
  assert.equal(bad.code, 1);
});

test('below the relevance floor the door answers Unrecorded (contract, legacy json, text)', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const d = await contract(root, 'quantum zebra migration', [], { deps: { now: NOW } });
  assert.deepEqual([d.status, d.hits], ['unrecorded', []]);
  // a name the brain has never seen next to words it knows: still not an answer
  const d2 = await contract(root, 'what is the name of the Chrysler pet iguana', [], { deps: { now: NOW } });
  assert.equal(d2.status, 'unrecorded');
  const t = await runLookupCmd({ root, args: ['quantum zebra migration', '--no-rerank'], deps: { now: NOW } });
  assert.deepEqual([t.code, t.stdout], [0, 'Unrecorded\n']);
  const j = await runLookupCmd({ root, args: ['quantum zebra migration', '--json', '--no-rerank'], deps: { now: NOW } });
  assert.equal(j.stdout, '[]\n');
});

test('MOVE stubs: the canonical TARGET is ranked, inheriting the stub score; the stub never answers alone', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const d = await contract(root, 'garage visit content moved to the car page', [], { deps: { now: NOW } });
  const f6 = d.hits.find((h) => h.id === 'F-0006');
  assert.ok(f6, 'target missing');
  assert.ok(!d.hits.some((h) => h.id === 'F-0005'), 'stub answered on its own');
  assert.ok(d.hits.filter((h) => h.id === 'F-0006').length === 1, 'target not deduped');
});

test('unresolvable stubs (no canonical id, cycle) rank below every real fact and are labelled pointer', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const d = await contract(root, 'loop stub lives elsewhere Max persona SOUL.md Chrysler', [], { deps: { now: NOW } });
  const ptr = d.hits.filter((h) => h.pointer);
  assert.ok(ptr.length >= 1);
  const lastReal = d.hits.map((h) => !h.pointer).lastIndexOf(true);
  const firstPtr = d.hits.findIndex((h) => h.pointer);
  assert.ok(lastReal < firstPtr, 'a pointer outranked a real fact');
});

test('echo facts and expired-window facts surface only as a labelled reserve (ask rule), and a live window is not stale', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const e = await contract(root, 'nightly consolidate merged proposals', [], { deps: { now: NOW } });
  assert.deepEqual(e.hits.map((h) => [h.id, h.echo]), [['F-0007', true]]);
  const s = await contract(root, 'insurance auto-pays', [], { deps: { now: NOW } });
  assert.equal(s.hits[0].id, 'F-0008');
  assert.equal(s.hits[0].stale, true);
  assert.equal(s.hits[0].window_note, 'until 2026-02-01');
  const live = await contract(root, 'insurance auto-pays', [], { deps: { now: '2026-01-15' } });
  assert.equal(live.hits[0].stale, undefined);
});

test('the door ranks with the same core as ask: identical hit F-IDs and order for a query no stub touches', async () => {
  const root = makeFixtureRoot({ indexKind: 'door' });
  const qv = pad384([0, 0, 1, 0]);
  const ask = retrieveFacts('father savings', { root, now: NOW, queryVec: qv.slice(0, 4) });
  const door = await contract(root, 'father savings', [], { deps: { now: NOW, embedBatch: async () => [qv] } });
  assert.deepEqual(door.hits.map((h) => h.id), ask.hits.map((h) => h.fid));
});

test('--contract score is the deterministic fusion score and rerank_score is separate (Wave 7 overlap gate threshold)', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const a = await contract(root, 'chrysler bumper', [], { deps: { now: NOW } });
  const b = await contract(root, 'chrysler bumper', [], { deps: { now: NOW } });
  assert.deepEqual(a, b);
  for (const h of a.hits) assert.equal(h.rerank_score, undefined);
  const ranked = await runLookupCmd({
    root, args: ['chrysler bumper', '--contract'], deps: { now: NOW, rerankOne: async () => 7 },
  });
  const r = JSON.parse(ranked.stdout);
  assert.ok(r.hits.every((h, i) => h.rerank_score === 7 || i >= 10));
  assert.deepEqual(r.hits.map((h) => h.score), a.hits.map((h) => h.score), 'score must not move with rerank');
});

test('legacy --json keeps its shape: array of {id, score, fusion_score, rerank_score, text}', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  const r = await runLookupCmd({ root, args: ['chrysler bumper', '--json', '--no-rerank'], deps: { now: NOW } });
  const arr = JSON.parse(r.stdout);
  assert.ok(Array.isArray(arr) && arr.length);
  assert.deepEqual(Object.keys(arr[0]), ['id', 'score', 'fusion_score', 'rerank_score', 'text']);
  assert.match(arr[0].text, /^\[F-0002\] recorded:/);
});

// ---- C8: the door's reach equals the ask bundle's reach -------------------------------------------
test('REACH: planted secrets in inbox/, .brain internals, core prose, daily-dump/ are never returned', async () => {
  const secrets = {
    'inbox/pending.md': '[F-9001] recorded:2026-11-01 valid:2026-11-01..none status:active | SECRET_INBOX pending proposal about the Chrysler | src:muse conf:stated key:s1\n',
    '.brain/core-state.json': '{"note":"SECRET_BRAIN_INTERNAL Chrysler"}\n',
    '.brain/brain.db-note.md': '[F-9002] recorded:2026-11-01 valid:2026-11-01..none status:active | SECRET_BRAIN_MD Chrysler | src:muse conf:stated key:s2\n',
    'core/identity.md': '[F-9003] recorded:2026-11-01 valid:2026-11-01..none status:active | SECRET_IDENTITY Chrysler | src:muse conf:stated key:s3\n',
    'core/hot.md': '[F-9004] recorded:2026-11-01 valid:2026-11-01..none status:active | SECRET_HOT Chrysler | src:muse conf:stated key:s4\n',
    'daily-dump/2026-11-01.md': '[F-9005] recorded:2026-11-01 valid:2026-11-01..none status:active | SECRET_DUMP Chrysler | src:muse conf:stated key:s5\n',
    'scripts/note.md': '[F-9006] recorded:2026-11-01 valid:2026-11-01..none status:active | SECRET_SCRIPTS Chrysler | src:muse conf:stated key:s6\n',
  };
  const root = makeFixtureRoot({ indexKind: 'door', extra: secrets });
  const everything = [];
  for (const q of ['Chrysler', 'SECRET_INBOX', 'SECRET_BRAIN_INTERNAL', 'SECRET_BRAIN_MD', 'SECRET_IDENTITY', 'SECRET_HOT', 'SECRET_DUMP', 'SECRET_SCRIPTS pending proposal identity']) {
    for (const flags of [['--contract', '--history'], ['--json'], []]) {
      const r = await runLookupCmd({ root, args: [q, '--no-rerank', ...flags], deps: { now: NOW, embedBatch: async () => [pad384([1, 0, 0, 0])] } });
      everything.push(r.stdout, r.stderr);
    }
  }
  const all = everything.join('\n');
  assert.ok(!/SECRET_/.test(all), 'a secret outside knowledge/ + core/facts.jsonl was returned');
  assert.ok(!/F-900\d/.test(all));
  // and the loader itself only ever reads knowledge/**/*.md fact lines + core/facts.jsonl
  assert.ok(loadDoorFacts(root).every((f) => !/^F-90/.test(f.fid)));
});

test('REACH: the bundle file list equals the manifest list and every sha matches', () => {
  const dir = join(REPO, 'local-max', 'ask', 'v1');
  const manifest = JSON.parse(readFileSync(join(dir, 'ask-manifest.json'), 'utf8'));
  const listed = manifest.files.map((f) => f.file).sort();
  const onDisk = readdirSync(dir).filter((n) => n !== 'ask-manifest.json').sort();
  assert.deepEqual(onDisk, listed, 'bundle files differ from the manifest list');
  assert.ok(listed.includes('retrieval-core.mjs'), 'the one new bundle file (shared ranking core) must be listed');
  assert.deepEqual(checkAsk({ root: REPO }), { ok: true, drifted: [] });
});

test('REACH: the ask bundle never imports the door, and history is not reachable from ask (no history option exists)', () => {
  const askSrc = readFileSync(join(REPO, 'local-max', 'ask', 'v1', 'ask.mjs'), 'utf8');
  assert.ok(!/lookup\.mjs|door-log|semantic-retrieval/.test(askSrc.replace(/\/\/.*$/gm, '')));
  const imports = [...askSrc.matchAll(/^import[^;]*from '([^']+)';/gms)].map((m) => m[1]).filter((m) => m.startsWith('.'));
  // Phase D d4 (directed): the bundle allowlist gains './seat-budget.mjs',
  // the pure seat-cap split module ask.mjs delegates its cap check to. The
  // intent is unchanged: no door import, no history reachability.
  assert.deepEqual(imports.sort(), ['./local-max-shared.mjs', './retrieval-core.mjs', './seat-budget.mjs', './write-gate.mjs']);
  const root = makeFixtureRoot({ withIndex: false });
  const base = retrieveFacts('chrysler bumper', { root, now: NOW });
  const withHistory = retrieveFacts('chrysler bumper', { root, now: NOW, history: true, includeSuperseded: true });
  assert.deepEqual(withHistory, base, 'ask retrieval changed with a history option');
  assert.ok(!base.hits.some((h) => h.fid === 'F-0003'));
});

test('the door is read-only: no knowledge/ writes, no FTS index created, only the call log may appear', async () => {
  const root = makeFixtureRoot({ indexKind: 'door' });
  const snap = (dir) => readdirSync(dir, { recursive: true }).sort().map((p) => {
    try { return `${p}:${readFileSync(join(dir, p), 'utf8').length}`; } catch { return p; }
  });
  const before = snap(root);
  process.env.BRAIN_DOOR_LOG = 'on';
  try { await runLookupCmd({ root, args: ['chrysler bumper', '--contract', '--no-rerank'], deps: { now: NOW, embedBatch: async () => [pad384([1, 0, 0, 0])] } }); }
  finally { process.env.BRAIN_DOOR_LOG = 'off'; }
  const after = snap(root);
  assert.deepEqual(after.filter((p) => !before.includes(p)), ['.brain/door-log.jsonl:' + readFileSync(join(root, '.brain', 'door-log.jsonl'), 'utf8').length]);
  assert.ok(!existsSync(join(root, '.brain', 'brain.db')));
});
