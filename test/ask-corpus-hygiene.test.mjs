// Ask corpus hygiene tests (Max, QA separation): excluded statuses and
// pointer stubs must never reach retrieval, on either corpus layout.
// Known leaks these pin: parseFactJsonRow maps only state 'superseded'
// (retracted/retired/dormant JSONL rows become 'active'), the INACTIVE set
// lacks 'dormant', and status:active pointer stubs pass the corpus filter.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retrieveFacts } from '../local-max/ask/v1/ask.mjs';

const hitIds = (res) => res.hits.map((h) => h.fid || (h.f && h.f.fid) || h.id);
const line = (n, status, text) => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status} | ${text} | src:test conf:stated key:k${n} ev:none`;
const row = (n, state, text) => JSON.stringify({ id: `F-${String(n).padStart(4, '0')}`, text, state, conf: 'stated', key: `k${n}` });

describe('ask corpus hygiene', () => {
  test('repo layout: only the live control fact is retrieved', () => {
    const base = mkdtempSync(join(tmpdir(), 'ask-repo-'));
    mkdirSync(join(base, 'knowledge', 'topics'), { recursive: true });
    mkdirSync(join(base, 'core'), { recursive: true });
    writeFileSync(join(base, 'knowledge', 'topics', 'a.md'), [
      line(1, 'active', 'zqxw control live fact'),
      line(2, 'dormant', 'zqxw dormant fact'),
      line(3, 'superseded', 'zqxw superseded fact'),
      line(4, 'retired', 'zqxw retired fact'),
      line(5, 'active', 'Moved: zqxw stub now lives elsewhere (canonical F-0001). This page keeps only the link.'),
      line(6, 'active', 'Pointer only: zqxw stub, see canonical F-0001'),
    ].join('\n'));
    writeFileSync(join(base, 'core', 'facts.jsonl'), [
      row(7, 'retracted', 'zqxw retracted row'),
      row(8, 'dormant', 'zqxw dormant row'),
      row(9, 'superseded', 'zqxw superseded row'),
    ].join('\n'));
    const res = retrieveFacts('zqxw', { factsRoot: base, semantic: false });
    assert.deepEqual(hitIds(res), ['F-0001']);
  });

  test('flat layout: only the live control row is retrieved', () => {
    const base = mkdtempSync(join(tmpdir(), 'ask-flat-'));
    mkdirSync(join(base, 'corpus'), { recursive: true });
    writeFileSync(join(base, 'corpus', 'facts.jsonl'), [
      row(1, 'active', 'zqxw control'),
      row(2, 'retracted', 'zqxw retracted'),
      row(3, 'retired', 'zqxw retired'),
      row(4, 'dormant', 'zqxw dormant'),
      row(5, 'superseded', 'zqxw superseded'),
    ].join('\n'));
    const res = retrieveFacts('zqxw', { factsRoot: base, semantic: false });
    assert.deepEqual(hitIds(res), ['F-0001']);
  });
});
