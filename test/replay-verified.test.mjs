// Replay sleep gate: every beat baked into portal/app.js REPLAY_VERIFIED_BEATS must still be provable from the
// committed history + nightly reports (born ids == merged ids), and the writer must accept the node-id shapes the
// graph actually carries. Soundness only: a newer verifiable row missing from the list is a missed enable, not a lie.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HISTORY_REL, ID_RE, readHistory, readReports, replayVerifiedBeats, validateRow } from '../scripts/graph-history.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'portal/app.js'), 'utf8');
const baked = JSON.parse(/const REPLAY_VERIFIED_BEATS = (\[[^\]]*\]);/.exec(app)[1]);

test('every baked replay beat is provable from the reports', () => {
  const { rows } = readHistory(join(root, HISTORY_REL));
  const provable = new Set(replayVerifiedBeats(rows, readReports(root)));
  for (const b of baked) assert.ok(provable.has(b), `beat ${b} is in REPLAY_VERIFIED_BEATS but no report proves it`);
  assert.ok(baked.includes(765), 'beat 765 (the original verified row) stays');
});

test('replayVerifiedBeats refuses partial overlap and genesis', () => {
  const row = (beat, at, born, genesis) => ({ v: 1, beat, at, born_nodes: born, died_nodes: [], born_edges: [], counts: { nodes: 0, edges: 0 }, graph_blob: 'a'.repeat(40), ...(genesis ? { genesis: true } : {}) });
  const rows = [row(1, '2026-01-01T00:00:00Z', ['F-1'], true), row(2, '2026-01-02T12:00:00Z', ['F-2', 'F-3']), row(3, '2026-01-03T12:00:00Z', ['F-4'])];
  const reports = [{ date: '2026-01-02', ids: ['F-2', 'F-3'] }, { date: '2026-01-03', ids: ['F-4', 'F-9'] }];
  assert.deepEqual(replayVerifiedBeats(rows, reports), [2]);
});

test('skill-/dict- hub ids are valid history ids (the beat-1117 freeze)', () => {
  for (const id of ['skill-claude-api', 'dict-finance-ca']) assert.match(id, ID_RE);
  const r = { v: 1, beat: 2, at: 'x', born_nodes: ['skill-lookup'], died_nodes: [], born_edges: [['skill-lookup', 'domain-skills', 'DOMAIN']], counts: { nodes: 1, edges: 1 }, graph_blob: 'b'.repeat(40) };
  assert.equal(validateRow(r).ok, true);
});
