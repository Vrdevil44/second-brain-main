// God thread phase 5 (node ops) + phase 1 (thread-store op kind, dropped_total)
// — written by the coordinator BEFORE the build (QA separation; the builder
// runs this file, never edits it).
//
// Contract under test (backend/thread-ops.mjs, designed to MIRROR the ask
// path's governed staging discipline in local-max/ask/v1/ask.mjs
// stageFilingHints):
//   - validateOpInput(body, {graphIds}): shape/caps/control-char hygiene;
//     'add' requires a node id that exists in the served graph.
//   - stageOp(value, {proposalsDir, ledgerFile, graph, today?, cap?}):
//     privacy scan is a HARD refusal (throws, nothing written); the real
//     write-gate checkFact runs as a precheck and its outcome is RECORDED
//     (never silently dropped); the proposal lands in the INJECTED
//     proposalsDir only (no default fallback dir — a missing dir is an
//     error, never a silent write somewhere else); the owner's verbatim
//     order is recorded in the proposal frontmatter as the authorization;
//     ops have their OWN daily cap counted on the god-thread-op- prefix.
//   - deriveOpState(opId, {proposalsDir, ledgerFile, graph}): truthful
//     states only — 'proposed' while the staged file is present; 'merged'
//     only when the ordered text is verifiably in the graph (normalised
//     substring match); 'not-applied' when the proposal was consumed
//     without a verified match; 'unknown' when there is no ledger entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { validateOpInput, stageOp, deriveOpState, readOpLedger, OP_STATES } =
  await import(path.join(ROOT, 'backend', 'thread-ops.mjs'));
const { validateThreadRecord, writeThreadFile, readThreadFile, mergeThreadRecords } =
  await import(path.join(ROOT, 'backend', 'thread-store.mjs'));
const { stageFilingHints } = await import(path.join(ROOT, 'local-max', 'ask', 'v1', 'ask.mjs'));
const { scanPrivacy } = await import(path.join(ROOT, 'local-max', 'ask', 'v1', 'local-max-shared.mjs'));

const GRAPH = {
  nodes: [
    { id: 'place-burnaby', facts: [{ fid: 'F-9001', text: 'Burnaby is a city in British Columbia, east of Vancouver.' }] },
    { id: 'topic-zorblax', facts: [] },
  ],
};
const GRAPH_IDS = new Set(GRAPH.nodes.map((n) => n.id));
const GOOD_TEXT = 'The Zorblax flower blooms in Burnaby in April 2027, confirmed by the nursery on 2026-11-15.';
const VAGUE_TEXT = 'stuff is fine and things are good';

function tmpDirs() {
  const base = mkdtempSync(path.join(tmpdir(), 'godops-'));
  return { base, proposalsDir: path.join(base, 'proposals'), ledgerFile: path.join(base, 'ops.json') };
}

// ---------- validateOpInput ----------

test('validateOpInput: add with an existing node passes and keeps fields', () => {
  const r = validateOpInput({ op: 'add', node: 'place-burnaby', text: GOOD_TEXT, order: '/op add place-burnaby ' + GOOD_TEXT }, { graphIds: GRAPH_IDS });
  assert.equal(r.ok, true);
  assert.equal(r.value.op, 'add');
  assert.equal(r.value.node, 'place-burnaby');
  assert.equal(r.value.text, GOOD_TEXT);
});

test('validateOpInput: add to a node that does not exist is refused, nothing staged', () => {
  const r = validateOpInput({ op: 'add', node: 'place-nowhere', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'node-not-found');
});

test('validateOpInput: create requires a title and text; :: shape is the caller\u2019s job', () => {
  assert.equal(validateOpInput({ op: 'create', title: '', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).ok, false);
  assert.equal(validateOpInput({ op: 'create', title: 'New Node', text: ' ', order: 'x' }, { graphIds: GRAPH_IDS }).ok, false);
  const ok = validateOpInput({ op: 'create', title: 'Zorblax Care Guide', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.node, null);
});

test('validateOpInput: unknown op class and oversize fields are refused', () => {
  assert.equal(validateOpInput({ op: 'delete', node: 'place-burnaby', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).ok, false);
  assert.equal(validateOpInput({ op: 'add', node: 'place-burnaby', text: 'x'.repeat(2001), order: 'x' }, { graphIds: GRAPH_IDS }).ok, false);
  assert.equal(validateOpInput({ op: 'add', node: 'place-burnaby', text: GOOD_TEXT, order: 'x'.repeat(2001) }, { graphIds: GRAPH_IDS }).ok, false);
  assert.equal(validateOpInput({ op: 'create', title: 't'.repeat(201), text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).ok, false);
});

test('validateOpInput: control characters are stripped from order/title/text', () => {
  const r = validateOpInput({ op: 'add', node: 'place-burnaby', text: 'Line one.\u0007 Line two.', order: 'ord\u0000er' }, { graphIds: GRAPH_IDS });
  assert.equal(r.ok, true);
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(r.value.text));
  assert.ok(!/[\u0000-\u001F]/.test(r.value.order));
});

// ---------- stageOp ----------

test('stageOp: writes a governed proposal + ledger entry, order recorded as authorization', () => {
  const { proposalsDir, ledgerFile } = tmpDirs();
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: GOOD_TEXT, order: '/op add topic-zorblax ' + GOOD_TEXT }, { graphIds: GRAPH_IDS }).value;
  const out = stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH });
  assert.ok(out.opId && typeof out.opId === 'string');
  assert.ok(existsSync(out.file));
  assert.ok(path.resolve(out.file).startsWith(path.resolve(proposalsDir)));
  const body = readFileSync(out.file, 'utf8');
  assert.match(body, /origin: god-thread-op/);
  assert.match(body, /op: "add"/);
  assert.match(body, /target: "topic-zorblax"/);
  assert.ok(body.includes(JSON.stringify('/op add topic-zorblax ' + GOOD_TEXT)), 'verbatim order recorded (JSON-quoted)');
  assert.match(body, /direction only; the write-gate and the merge decide/);
  assert.equal(typeof out.gate.pass, 'boolean');
  assert.ok(Array.isArray(out.gate.codes));
  const ledger = readOpLedger(ledgerFile);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].opId, out.opId);
  assert.equal(ledger[0].text, GOOD_TEXT);
});

test('stageOp: gate precheck RECORDS a specificity failure for vague text (alignment with the ask path)', () => {
  const { proposalsDir, ledgerFile } = tmpDirs();
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: VAGUE_TEXT, order: '/op add topic-zorblax ' + VAGUE_TEXT }, { graphIds: GRAPH_IDS }).value;
  const out = stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH });
  assert.equal(out.gate.pass, false);
  assert.ok(out.gate.codes.includes('SPECIFICITY_LOW'), 'op precheck must surface SPECIFICITY_LOW, got ' + out.gate.codes.join(','));
  // alignment: the ask path's own staging records the same code for the same text
  const askDir = mkdtempSync(path.join(tmpdir(), 'godops-ask-'));
  const f = stageFilingHints({ text: VAGUE_TEXT, source: 'god-thread-alignment-probe' }, askDir, { inboxDir: askDir, knownIds: new Set() });
  const askBody = readFileSync(f, 'utf8');
  assert.match(askBody, /SPECIFICITY_LOW/);
});

test('stageOp: privacy-bearing text is a HARD refusal — nothing is written (alignment with the ask path)', () => {
  const { proposalsDir, ledgerFile, base } = tmpDirs();
  const bad = 'Reach me at owner-private-9283@example.com about the Zorblax order.';
  assert.ok(scanPrivacy(bad).length > 0, 'fixture must actually trip the privacy scan');
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: bad, order: '/op add topic-zorblax ' + bad }, { graphIds: GRAPH_IDS }).value;
  assert.throws(() => stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH }), /privacy-refused/);
  assert.ok(!existsSync(proposalsDir) || readdirSync(proposalsDir).length === 0, 'no proposal file may be written');
  assert.ok(!existsSync(ledgerFile), 'no ledger entry may be written');
  rmSync(base, { recursive: true, force: true });
});

test('stageOp: the date-mask deviation is narrow — a real phone number still refuses, an ISO date stages', () => {
  // Designed deviation from the ask path, recorded in the lane receipt:
  // scanPrivacy's phone pattern matches bare ISO dates, and facts are dated
  // by nature, so stageOp masks strict yyyy-mm-dd before scanning. Every
  // other pattern must behave exactly like the ask path.
  const { proposalsDir, ledgerFile } = tmpDirs();
  const phone = 'My number is 604-555-0134, add it to the Zorblax node please.';
  assert.ok(scanPrivacy(phone).length > 0);
  const vp = validateOpInput({ op: 'add', node: 'topic-zorblax', text: phone, order: '/op add topic-zorblax ' + phone }, { graphIds: GRAPH_IDS }).value;
  assert.throws(() => stageOp(vp, { proposalsDir, ledgerFile, graph: GRAPH }), /privacy-refused/);
  const dated = 'The Zorblax festival in Burnaby runs on 2027-04-15 at the night garden gate.';
  const vd = validateOpInput({ op: 'add', node: 'topic-zorblax', text: dated, order: '/op add topic-zorblax ' + dated }, { graphIds: GRAPH_IDS }).value;
  const out = stageOp(vd, { proposalsDir, ledgerFile, graph: GRAPH });
  assert.ok(existsSync(out.file), 'an ISO-dated fact must stage');
});

test('stageOp: refuses to stage without an injected proposalsDir (no fallback write path)', () => {
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).value;
  assert.throws(() => stageOp(v, { ledgerFile: '/tmp/never.json', graph: GRAPH }));
  assert.throws(() => stageOp(v, { proposalsDir: '', ledgerFile: '/tmp/never.json', graph: GRAPH }));
});

test('stageOp: ops have their own daily cap on the god-thread-op- prefix', () => {
  const { proposalsDir, ledgerFile } = tmpDirs();
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).value;
  stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH, cap: 2 });
  stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH, cap: 2 });
  assert.throws(() => stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH, cap: 2 }), /daily proposal cap/);
});

test('stageOp: ask-path proposal files in the same dir do NOT consume the op cap', () => {
  const { proposalsDir, ledgerFile } = tmpDirs();
  mkdirSync(proposalsDir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  for (let i = 0; i < 3; i++) writeFileSync(path.join(proposalsDir, `local-max-ask-${day}T1000${i}-aaaa000${i}.md`), 'ask hint');
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).value;
  stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH, cap: 1 });
  assert.throws(() => stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH, cap: 1 }), /daily proposal cap/);
});

// ---------- deriveOpState ----------

test('deriveOpState: proposed while staged; merged when the text is verifiably in the graph; not-applied when consumed without a match', () => {
  const { proposalsDir, ledgerFile } = tmpDirs();
  const v = validateOpInput({ op: 'add', node: 'topic-zorblax', text: GOOD_TEXT, order: 'x' }, { graphIds: GRAPH_IDS }).value;
  const { opId, file } = stageOp(v, { proposalsDir, ledgerFile, graph: GRAPH });
  let s = deriveOpState(opId, { proposalsDir, ledgerFile, graph: GRAPH });
  assert.equal(s.state, 'proposed');
  // consumed, not in graph -> not-applied (honest: may be rejected or altered)
  rmSync(file);
  s = deriveOpState(opId, { proposalsDir, ledgerFile, graph: GRAPH });
  assert.equal(s.state, 'not-applied');
  // in graph (normalised: case/punctuation differences must not hide a merge)
  const g2 = { nodes: [{ id: 'topic-zorblax', facts: [{ fid: 'F-9999', text: 'the zorblax flower blooms in burnaby in april 2027 confirmed by the nursery on 2026 11 15' }] }, ...GRAPH.nodes] };
  s = deriveOpState(opId, { proposalsDir, ledgerFile, graph: g2 });
  assert.equal(s.state, 'merged');
  assert.ok(s.detail.includes('topic-zorblax'), 'detail names where the fact landed');
});

test('deriveOpState: unknown op id reads unknown, never a guessed state', () => {
  const { proposalsDir, ledgerFile } = tmpDirs();
  const s = deriveOpState('op-19000101-deadbeef', { proposalsDir, ledgerFile, graph: GRAPH });
  assert.equal(s.state, 'unknown');
  assert.ok(OP_STATES.includes('proposed') && OP_STATES.includes('merged') && OP_STATES.includes('not-applied') && OP_STATES.includes('unknown'));
});

// ---------- thread-store: kind 'op' + dropped_total ----------

const OP_RECORD = {
  id: 'op-turn-1', ts: 1794700000000, kind: 'op', question: '/op add topic-zorblax ' + GOOD_TEXT,
  answer: 'Op proposed: add a fact to topic-zorblax. The write gate and the merge decide.',
  op: { opId: 'op-20261115-abcd1234', op: 'add', node: 'topic-zorblax', title: null, text: GOOD_TEXT, state: 'proposed', gate: { pass: true, codes: [] } },
};

test('thread-store: a valid op record validates; malformed op records are rejected', () => {
  assert.ok(validateThreadRecord(OP_RECORD));
  assert.equal(validateThreadRecord({ ...OP_RECORD, op: { ...OP_RECORD.op, op: 'delete' } }), null);
  assert.equal(validateThreadRecord({ ...OP_RECORD, op: { ...OP_RECORD.op, state: 'done!!' } }), null);
  assert.equal(validateThreadRecord({ ...OP_RECORD, op: { ...OP_RECORD.op, opId: 'x' } }), null);
  assert.equal(validateThreadRecord({ ...OP_RECORD, op: undefined }), null);
});

test('thread-store: dropped_total accumulates honestly when the 500 cap trims history', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'godthread-'));
  const file = path.join(dir, 'thread.json');
  const recs = [];
  for (let i = 0; i < 505; i++) recs.push({ id: 'r' + i, ts: 1000 + i, kind: 'brain', answer: 'note ' + i });
  writeThreadFile(file, { records: recs });
  let env = readThreadFile(file);
  assert.equal(env.records.length, 500);
  assert.ok(env.dropped_total >= 5, 'dropped_total must count the trimmed turns, got ' + env.dropped_total);
  const before = env.dropped_total;
  const more = [...env.records, ...Array.from({ length: 10 }, (_, i) => ({ id: 'n' + i, ts: 5000 + i, kind: 'brain', answer: 'new ' + i }))];
  writeThreadFile(file, { records: more, dropped_total: before });
  env = readThreadFile(file);
  assert.ok(env.dropped_total >= before + 10, 'dropped_total accumulates across writes');
  // merge keeps the count too
  const merged = mergeThreadRecords({ records: env.records, dropped_total: env.dropped_total }, { records: [], dropped_total: 0 });
  assert.ok(merged.dropped_total >= env.dropped_total);
  rmSync(dir, { recursive: true, force: true });
});
