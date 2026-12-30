// Tests for scripts/classify.mjs (Phase 2A privacy classifier + egress chokepoint).
// node --test test/classify.test.mjs   — node builtins only; every test runs in a temp dir.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  classify, assertEgressAllowed, EgressError, verifyMarker, writeMarker, CLASSIFIER_VERSION, CLASS_ORDER,
} from '../scripts/classify.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'classify.mjs');
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const tmp = () => mkdtempSync(join(tmpdir(), 'classify-'));
const put = (dir, rel, content) => { const p = join(dir, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); };
const line = (id, text, extra = '') => `[${id}] 2026-10-13 active | ${text} | src:owner conf:stated key:k ev:x${extra}\n`;

describe('classify', () => {
  test('fail closed: unmatched text defaults to personal', () => {
    assert.equal(classify('the sky is blue').class, 'personal');
    assert.equal(classify({ text: 'plain note', source: 'knowledge/topics/x.md' }).class, 'personal');
  });
  test('allowlist source page -> general', () => {
    assert.equal(classify({ text: 'RRF fuses ranked lists', source: 'knowledge/library/rrf.md' }).class, 'general');
    // patterns/ prose about him is NOT general by default (fail closed)
    assert.equal(classify({ text: 'RRF fuses ranked lists', source: 'knowledge/patterns/rrf.md' }).class, 'personal');
  });
  test('explicit user tag -> general; model-emitted class ignored', () => {
    assert.equal(classify({ text: 'ships on friday', user_tag: 'general' }).class, 'general');
    assert.equal(classify({ text: 'ships on friday', class: 'general' }).class, 'personal');
  });
  test('mixed items take the highest class present', () => {
    const r = classify({ text: 'my sister has a doctor appointment, paid $40', source: 'knowledge/library/x.md' });
    assert.equal(r.class, 'sensitive-financial');
    assert.equal(classify({ text: 'my sister is visiting', source: 'knowledge/library/x.md' }).class, 'sensitive-family');
    assert.equal(classify({ text: 'doctor visit with a friend' }).class, 'sensitive-health');
  });
  test('people pages are third-party; order is locked', () => {
    assert.equal(classify({ text: 'likes tea', source: 'knowledge/people/a.md' }).class, 'third-party');
    assert.deepEqual(CLASS_ORDER, ['general', 'personal', 'third-party', 'sensitive-family', 'sensitive-health', 'sensitive-financial']);
  });
});

describe('assertEgressAllowed', () => {
  test('throws for sensitive and personal -> api', () => {
    for (const text of ['salary is 90k cad', 'doctor said rest', 'my mother called', 'just a note']) {
      assert.throws(() => assertEgressAllowed({ text }, 'api'), EgressError);
    }
  });
  test('general -> api ok; local always ok; unknown sink refused', () => {
    const g = { text: 'a pattern', source: 'knowledge/library/p.md' };
    assert.equal(assertEgressAllowed(g, 'api').class, 'general');
    assert.equal(assertEgressAllowed({ text: 'salary 90k cad' }, 'local').sink, 'local');
    assert.throws(() => assertEgressAllowed(g, 'carrier-pigeon'), /unknown sink/);
  });
  test('third-party needs a per-item consent value, and never reaches public-build', () => {
    const t = { text: 'likes tea', source: 'knowledge/people/a.md' };
    assert.throws(() => assertEgressAllowed(t, 'api'), EgressError);
    const log = [];
    assert.equal(assertEgressAllowed(t, 'api', { consent: 'ok-1', log: (e) => log.push(e) }).consented, true);
    assert.equal(log.length, 1);
    assert.throws(() => assertEgressAllowed(t, 'public-build', { consent: 'ok-1' }), EgressError);
  });
});

describe('--check CLI', () => {
  test('exit 0 on general-only, 1 on any leak', () => {
    const ok = tmp(), bad = tmp();
    try {
      put(ok, 'knowledge/library/p.md', line('F-0001', 'a reusable pattern'));
      put(bad, 'knowledge/patterns/p.md', line('F-0001', 'a reusable pattern'));
      put(bad, 'core/facts.jsonl', JSON.stringify({ id: 'F-0002', text: 'my salary is 90k cad' }) + '\n');
      assert.equal(run('--check', ok).status, 0);
      const r = run('--check', bad);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /LEAK sensitive-financial F-0002/);
    } finally { rmSync(ok, { recursive: true }); rmSync(bad, { recursive: true }); }
  });
  test('personal-by-default md fact fails; local sink passes; usage exits 2', () => {
    const d = tmp();
    try {
      put(d, 'topics/t.md', line('F-0003', 'ordinary note'));
      assert.equal(run('--check', d).status, 1);
      assert.equal(run('--check', d, '--sink', 'local').status, 0);
      assert.equal(run('--check').status, 2);
      assert.equal(run('--version').stdout.trim(), CLASSIFIER_VERSION);
    } finally { rmSync(d, { recursive: true }); }
  });
  test('invalid JSON fails closed', () => {
    const d = tmp();
    try {
      put(d, 'f.jsonl', '{not json\n');
      assert.equal(run('--check', d).status, 1);
    } finally { rmSync(d, { recursive: true }); }
  });
});

describe('marker', () => {
  const general = (d) => put(d, 'knowledge/library/l.md', line('F-0001', 'a library fact'));
  test('--marker writes hash, version, timestamp; verifyMarker accepts it', () => {
    const d = tmp();
    try {
      general(d);
      assert.equal(run('--marker', d).status, 0);
      const m = JSON.parse(readFileSync(join(d, '.brain', 'classifier-marker.json'), 'utf8'));
      assert.deepEqual(Object.keys(m).sort(), ['checkedAt', 'classifierVersion', 'inputSetHash']);
      assert.equal(verifyMarker(d).inputSetHash, m.inputSetHash);
    } finally { rmSync(d, { recursive: true }); }
  });
  test('verifyMarker rejects missing, stale, and wrong-version markers', () => {
    const d = tmp();
    try {
      general(d);
      assert.throws(() => verifyMarker(d), /missing/);
      writeMarker(d);
      put(d, 'knowledge/library/l.md', line('F-0001', 'a library fact, edited'));
      assert.throws(() => verifyMarker(d), /stale/);
      writeMarker(d);
      const p = join(d, '.brain', 'classifier-marker.json');
      const m = JSON.parse(readFileSync(p, 'utf8'));
      writeFileSync(p, JSON.stringify({ ...m, classifierVersion: '0.0' }));
      assert.throws(() => verifyMarker(d), /version mismatch/);
    } finally { rmSync(d, { recursive: true }); }
  });
  test('no marker is written when a leak exists', () => {
    const d = tmp();
    try {
      put(d, 'a.md', line('F-0009', 'my father is unwell'));
      assert.equal(run('--marker', d).status, 1);
      assert.equal(existsSync(join(d, '.brain', 'classifier-marker.json')), false);
    } finally { rmSync(d, { recursive: true }); }
  });
});
