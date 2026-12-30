/**
 * test/local-max-ask-a5.test.mjs
 *
 * A5 validity-aware retrieval (Audit Fix Program 2026-10-26):
 * facts answer as current only inside their valid: window.
 * Expired or not-yet-valid facts form a last-resort pool behind
 * current facts and live echoes, are flagged stale, and are
 * labelled with their window in extractive answers.
 * Written by Max BEFORE the build (QA separation); the builder
 * may not edit this file.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { retrieveFacts, extractiveFallback, validWindowOf } from '../local-max/ask/v1/ask.mjs';

const mk = () => fs.mkdtempSync(path.join(tmpdir(), 'lm-a5-'));
const NOW = '2026-10-26';
const line = (id, valid, text, key = 'k') =>
  `[${id}] recorded:2026-10-01 ${valid ? `valid:${valid} ` : ''}status:active | ${text} | src:muse conf:stated key:${key} ev:e`;
const ECHO = '[total-echo — the system\'s own run output, settling in as external influence] ';

const FACTS = [
  line('F-1001', '2026-10-01..none', 'The venue booking for the show is confirmed at Orion Hall', 'venue-current'),
  line('F-1002', '2026-10-19..2026-10-22', 'TONIGHT only: the venue booking desk at Orion Hall takes walk-ins for the show', 'venue-tonight'),
  line('F-1003', '2027-01-15..2027-01-20', 'The winter residency at Orion Hall runs for five nights', 'venue-future'),
  line('F-1004', '2026-10-19..2026-10-22', ECHO + 'Orion Hall zephyr moth count from the overnight run output', 'echo-expired'),
  line('F-1005', '2026-10-01..none', ECHO + 'Orion Hall zephyr moth count repeated in run output', 'echo-live'),
];

function askRoot(facts = FACTS) {
  const root = mk();
  fs.mkdirSync(path.join(root, 'corpus'), { recursive: true });
  fs.writeFileSync(path.join(root, 'corpus', 'facts.jsonl'), facts.join('\n') + '\n');
  const idDir = path.join(root, 'local-max', 'identity', 'v1');
  fs.mkdirSync(idDir, { recursive: true });
  fs.writeFileSync(path.join(idDir, 'pinned.txt'), 'pinned content');
  const sha = createHash('sha256').update('pinned content').digest('hex');
  fs.writeFileSync(
    path.join(idDir, 'identity-manifest.json'),
    JSON.stringify({ format_version: 1, files: [{ file: 'local-max/identity/v1/pinned.txt', sha256: sha }] }),
  );
  return root;
}

const fids = (res) => res.hits.map((h) => h.fid);
const get = (q, facts) => retrieveFacts(q, { root: askRoot(facts), now: NOW });

describe('A5 window parsing', () => {
  it('parses both dates, open sides, absent and malformed windows', () => {
    assert.deepEqual(validWindowOf('recorded:2026-10-01 valid:2026-10-19..2026-10-22 status:active'), { from: '2026-10-19', to: '2026-10-22' });
    assert.deepEqual(validWindowOf('valid:2026-10-01..none status:active'), { from: '2026-10-01', to: null });
    assert.deepEqual(validWindowOf('valid:none..2027-01-20 status:active'), { from: null, to: '2027-01-20' });
    assert.equal(validWindowOf('recorded:2026-10-01 status:active'), null);
    assert.equal(validWindowOf('valid:soon..later status:active'), null);
  });
});

describe('A5 retrieval pools', () => {
  it('current beats expired on the same keywords', () => {
    const res = get('venue booking Orion Hall show?');
    assert.ok(fids(res).includes('F-1001'), 'current fact must hit');
    assert.ok(!fids(res).includes('F-1002'), 'expired TONIGHT fact must not serve while a current fact matches');
  });
  it('expired-only serves flagged stale', () => {
    const res = get('walk-ins booking desk?', [FACTS[1]]);
    assert.deepEqual(fids(res), ['F-1002']);
    assert.equal(res.hits[0].stale, true);
  });
  it('not-yet-valid serves flagged stale', () => {
    const res = get('winter residency nights?', [FACTS[2]]);
    assert.deepEqual(fids(res), ['F-1003']);
    assert.equal(res.hits[0].stale, true);
  });
  it('a live echo outranks an expired echo (stale pool is last)', () => {
    const res = get('zephyr moth count?');
    assert.deepEqual(fids(res), ['F-1005'], 'live echo serves from the echo pool');
    assert.equal(res.hits[0].echo, true);
    assert.ok(!res.hits[0].stale);
  });
  it('an expired echo serves only from the stale pool when nothing else matches', () => {
    const res = get('zephyr moth count?', [FACTS[3]]);
    assert.deepEqual(fids(res), ['F-1004']);
    assert.equal(res.hits[0].stale, true);
  });
});

describe('A5 extractive labels', () => {
  it('expired facts are labelled with their end date', () => {
    const res = get('walk-ins booking desk?', [FACTS[1]]);
    const fb = extractiveFallback({ question: 'walk-ins booking desk?', answer: 'Yes, walk-ins are taken.', citations: [], hits: res.hits, aliases: null });
    assert.ok(fb && fb.answer, 'fallback must engage');
    assert.match(fb.answer, /valid until 2026-10-22/);
  });
  it('future facts are labelled with their start date', () => {
    const res = get('winter residency nights?', [FACTS[2]]);
    const fb = extractiveFallback({ question: 'winter residency nights?', answer: 'It runs five nights.', citations: [], hits: res.hits, aliases: null });
    assert.ok(fb && fb.answer, 'fallback must engage');
    assert.match(fb.answer, /valid from 2027-01-15/);
  });
});
