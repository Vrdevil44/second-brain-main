#!/usr/bin/env node
// ask-harness — end-to-end handleAsk harness (Phase 1, H1 fix): runs the real ask path against a fixture root with a frozen clock and injected self-state, scoring the everyday-question class golden-run never tested.
/**
 * scripts/ask-harness.mjs — end-to-end handleAsk harness (Phase 1, H1 fix).
 *
 * golden-run.mjs scores retrieval engines only; it never runs handleAsk, so
 * the everyday-question class (date, time, weekday, greeting, self-counts)
 * could fail live while the golden set stayed green. This harness runs the
 * REAL ask path end to end against a fixture root with a frozen clock and an
 * injected self-state, and scores the everyday class from
 * .brain/eval/golden-queries.jsonl (kind "everyday", counted separately from
 * the frozen counted set).
 *
 * The thinker double mimics the weak local model: it returns an uncited
 * answer, so a question that falls through routing lands in the same
 * citation-rescue / extractive-fallback chain that stitched unrelated notes
 * in the 2026-11-19 eye-check. A row passes only on the deterministic
 * self-state route: thinker "self_state", the live value stated, no fact
 * citations, no fixture text in the answer.
 *
 * Usage:
 *   node scripts/ask-harness.mjs [--bundle <dir>] [--golden <path>] [--json]
 * --bundle points at any ask bundle directory (default: the repo bundle);
 * pointing it at a deployed bundle copy reproduces live behaviour.
 * Exit code 0 when every everyday row passes, 1 otherwise.
 */

import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const bundleDir = path.resolve(opt('--bundle', path.join(REPO, 'local-max', 'ask', 'v1')));
const goldenPath = path.resolve(opt('--golden', path.join(REPO, '.brain', 'eval', 'golden-queries.jsonl')));
const asJson = args.includes('--json');

// Frozen context: the eye-check moment, 2026-11-19T21:41:00Z.
// America/Vancouver: Thursday, November 19, 2026, 1:41 PM.
// Expected live values are computed with the same Intl recipe the ask path's
// own clock uses, so the harness agrees with the bundle under test on any
// host timezone database: Thursday, November 19, 2026, 1:41 PM at UTC-8.
const FROZEN_MS = Date.parse('2026-11-19T21:41:00Z');
const SELF_STATE = { beat: 3190, mode: 'live', factsLive: 1653, factsTotal: 2431, things: 105, relations: 255 };
const _fmt = (o) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', ...o }).format(new Date(FROZEN_MS)).replace(/\s/g, ' ');
const EXPECTED = {
  date: _fmt({ year: 'numeric', month: 'long', day: 'numeric' }),
  time: _fmt({ hour: 'numeric', minute: '2-digit', hour12: true }),
  weekday: _fmt({ weekday: 'long' }),
  facts: '1,653', things: '105', relations: '255',
};

// Stitch bait: synthetic facts an everyday question should never surface.
const BAIT = [
  { id: 'F-9001', text: 'Today the office ordered a new server rack for the Seattle site; delivery is due next week.' },
  { id: 'F-9002', text: 'The date of the next dentist appointment is written on the fridge calendar at home.' },
  { id: 'F-9003', text: 'Standup time moved to 9:30 in the morning for the winter schedule.' },
  { id: 'F-9004', text: 'Thursday is garbage pickup day on this street; bins go out the night before.' },
  { id: 'F-9005', text: 'He is doing well at the new job and the team is happy with his progress.' },
];
const BAIT_MARKERS = BAIT.map((f) => f.text.slice(0, 24));

function setupAskRoot(root) {
  const corpusDir = path.join(root, 'corpus');
  fs.mkdirSync(corpusDir, { recursive: true });
  fs.writeFileSync(path.join(corpusDir, 'facts.jsonl'), BAIT.map((f) => JSON.stringify(f)).join('\n') + '\n');
  const idDir = path.join(root, 'local-max', 'identity', 'v1');
  fs.mkdirSync(idDir, { recursive: true });
  const selfMd = '# Self\n\nProject Owner is the owner of this brain.\n';
  fs.writeFileSync(path.join(idDir, 'SELF.md'), selfMd);
  const sha = createHash('sha256').update(selfMd).digest('hex');
  fs.writeFileSync(path.join(idDir, 'identity-manifest.json'), JSON.stringify({
    format_version: 1,
    files: [{ file: 'SELF.md', sha256: sha }],
  }));
  const brainDir = path.join(root, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
  fs.writeFileSync(path.join(brainDir, 'memory-mirror.json'),
    JSON.stringify({ mirrored_at: new Date(FROZEN_MS).toISOString() }));
}

// The weak-model double: an uncited free-text answer, so fall-through rows
// take the citation-rescue / extractive-fallback chain (the H4 mechanism).
const weakThinker = async () => ({ answer: 'I think it is a fine day today, everything is going fine.', citations: [] });

function checkRow(row, result) {
  const answer = typeof result?.answer === 'string' ? result.answer : '';
  const problems = [];
  if (result?.status !== 200) problems.push(`status ${result?.status}`);
  if ('thinker' in (result ?? {}) && result.thinker !== 'self_state') problems.push(`thinker=${result.thinker}`);
  if (/\[F-\d+\]/.test(answer)) problems.push('fact citation in a self-state answer');
  for (const m of BAIT_MARKERS) if (answer.includes(m)) problems.push('stitched fixture text');
  for (const token of row.expect ?? []) {
    if (token === '{greeting}') {
      if (!answer.startsWith(`Doing well this ${EXPECTED.weekday} afternoon.`)) problems.push('greeting not answered from live state');
      if (!answer.includes(`${EXPECTED.facts} live facts`)) problems.push('greeting missing live fact count');
    } else {
      const want = EXPECTED[token.replace(/[{}]/g, '')];
      if (want && !answer.includes(want)) problems.push(`answer does not state ${want}`);
    }
  }
  return problems;
}

const rows = fs.readFileSync(goldenPath, 'utf8').trim().split('\n')
  .map((l) => JSON.parse(l)).filter((r) => r.kind === 'everyday');
if (!rows.length) { console.error('no everyday rows found in', goldenPath); process.exit(2); }

const { handleAsk } = await import(pathToFileURL(path.join(bundleDir, 'ask.mjs')).href);
const results = [];
for (const row of rows) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'ask-harness-'));
  setupAskRoot(root);
  let result, error = null;
  try {
    result = await handleAsk({ question: row.q }, { root }, { nowMs: FROZEN_MS, selfState: SELF_STATE, invokeLocalmind: weakThinker });
  } catch (e) { error = String(e && e.message || e); }
  const problems = error ? [`threw: ${error}`] : checkRow(row, result);
  results.push({ id: row.id, q: row.q, self_kind: row.self_kind, pass: problems.length === 0, problems, answer: (result?.answer ?? '').slice(0, 160) });
  fs.rmSync(root, { recursive: true, force: true });
}

const passed = results.filter((r) => r.pass).length;
if (asJson) {
  console.log(JSON.stringify({ bundle: bundleDir, total: results.length, passed, results }, null, 2));
} else {
  console.log(`ask-harness: bundle ${bundleDir}`);
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} [${r.self_kind}] ${r.q}`);
    if (!r.pass) console.log(`     problems: ${r.problems.join('; ')}\n     answer: ${r.answer}`);
  }
  console.log(`everyday class: ${passed}/${results.length} passed`);
}
process.exit(passed === results.length ? 0 : 1);
