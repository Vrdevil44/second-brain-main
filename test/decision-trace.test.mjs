// Tests for scripts/decision-trace.mjs (REA rebuild Step 0 — decision traces).
// Drafted by the Claude API seat (non-builder), reviewed and repaired by the coordinator.
// Synthetic fixtures in temp dirs only, plus one read-only smoke test against the real tree.
// node --test test/decision-trace.test.mjs — node builtins only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  extractRules,
  parseReport,
  buildEvidence,
  collectDecisions,
  traceRoot,
  writeBundle,
} from '../scripts/decision-trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');

const GATE_TEXT = `export const GATE_VERSION = 'write-gate/v1';
export function checkFact(candidate, ctx) {
  const fail = (check, code, detail, extra = {}) => failures.push({ check, code, detail, ...extra });
  // 1 specificity
  if (spec.score < SPECIFICITY_MIN) fail(1, 'SPECIFICITY_LOW', 'score too low');
  // 2 valid_from
  if (!isRealDate(c.valid_from)) fail(2, 'VALID_FROM_MISSING', 'valid_from is missing');
  // 3 source
  if (!c.source) fail(3, 'SOURCE_MISSING', 'source attribution is required');
  // 4 relations
  if (!rels.length) fail(4, 'RELATIONS_MISSING', 'at least one relation is required');
  return { pass: true };
}`;

const BRAIN_TEXT = `function gateRefusal(raw, facts, gs) {
  return codes.size ? { code: 'MERGE_UNGATED', reason: 'no write-gate evidence' } : null;
}`;

const EXTRACTED = {
  gateVersion: 'write-gate/v1',
  gateSourceSha256: 'a'.repeat(64),
  checks: [
    { n: 1, name: 'specificity', line: 4 },
    { n: 2, name: 'valid_from', line: 6 },
    { n: 3, name: 'source', line: 8 },
    { n: 4, name: 'relations', line: 10 },
  ],
  rules: [
    { check: 1, code: 'SPECIFICITY_LOW', line: 5 },
    { check: 2, code: 'VALID_FROM_MISSING', line: 7 },
    { check: 3, code: 'SOURCE_MISSING', line: 9 },
    { check: 4, code: 'RELATIONS_MISSING', line: 11 },
  ],
  mergeRules: [{ code: 'MERGE_UNGATED', line: 2 }],
  degraded: false,
};

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'decision-trace-test-'));
}

function snapshotTree(root) {
  const snap = {};
  (function walk(dir, prefix = '') {
    for (const entry of readdirSync(dir).sort()) {
      const p = join(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (statSync(p).isDirectory()) walk(p, rel);
      else snap[rel] = readFileSync(p, 'utf8');
    }
  })(root);
  return snap;
}

function seedGateSources(root) {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'write-gate.mjs'), GATE_TEXT);
  writeFileSync(join(root, 'scripts', 'brain.mjs'), BRAIN_TEXT);
}

describe('extractRules', () => {
  test('clean synthetic gate source: 4 checks, codes with lines, MERGE_UNGATED, not degraded', () => {
    const result = extractRules(GATE_TEXT, BRAIN_TEXT);
    assert.equal(result.gateVersion, 'write-gate/v1');
    assert.match(result.gateSourceSha256, /^[0-9a-f]{64}$/);
    assert.equal(result.checks.length, 4);
    assert.deepEqual(result.checks.map((c) => c.name), ['specificity', 'valid_from', 'source', 'relations']);
    assert(result.checks.every((c) => typeof c.n === 'number' && typeof c.line === 'number'));
    const byCode = new Map(result.rules.map((r) => [r.code, r]));
    assert(byCode.has('SPECIFICITY_LOW'));
    assert(byCode.has('VALID_FROM_MISSING'));
    assert(byCode.has('SOURCE_MISSING'));
    assert(byCode.has('RELATIONS_MISSING'));
    assert.equal(byCode.get('SPECIFICITY_LOW').check, 1);
    assert.equal(byCode.get('SPECIFICITY_LOW').line, 5);
    assert(result.mergeRules.some((m) => m.code === 'MERGE_UNGATED'));
    assert.equal(result.degraded, false);
  });

  test('a fail() call with a template/dynamic code marks extraction degraded', () => {
    const dynamic = GATE_TEXT.replace("fail(2, 'VALID_FROM_MISSING', 'valid_from is missing')", 'fail(2, `DYNAMIC_${x}`, \'valid_from is missing\')');
    const result = extractRules(dynamic, BRAIN_TEXT);
    assert.equal(result.degraded, true);
  });
});

describe('parseReport', () => {
  test('all four sections + Additional run + one malformed entry line', () => {
    const report = [
      '# Nightly report 2026-11-18',
      '',
      '## Merged',
      '- `inbox/file1.md` → F-2409, F-2410 on `page-id`',
      '- `inbox/file2.md` → (no new facts) on `page-id`',
      '',
      '## Rejected',
      '- `inbox/file3.md`: malformed frontmatter',
      '- `inbox/garbage.md` garbage',
      '',
      '## Quarantined',
      '- `inbox/file4.md`: secret detected in content',
      '',
      '## Duplicates skipped',
      '- `inbox/file5.md` (already F-1234, F-1235)',
      '',
      '## Additional run',
      '',
      '## Merged',
      '- `inbox/file6.md` → F-9999 on `another-page`',
    ].join('\n');
    const result = parseReport(report, '2026-11-18');
    assert.equal(result.decisions.length, 6);
    const merged = result.decisions.filter((d) => d.operation === 'merge');
    assert.equal(merged.length, 3);
    assert.equal(merged[0].target, 'inbox/file1.md');
    assert.deepEqual(merged[0].ids, ['F-2409', 'F-2410']);
    assert.equal(merged[0].page, 'page-id');
    assert.deepEqual(merged[1].ids, []);
    assert.equal(merged[1].page, 'page-id');
    assert.equal(merged[2].target, 'inbox/file6.md');
    const rejected = result.decisions.filter((d) => d.operation === 'reject');
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason, 'malformed frontmatter');
    const quarantined = result.decisions.filter((d) => d.operation === 'quarantine');
    assert.equal(quarantined.length, 1);
    assert.equal(quarantined[0].target, 'inbox/file4.md');
    const dups = result.decisions.filter((d) => d.operation === 'duplicate-skip');
    assert.equal(dups.length, 1);
    assert.deepEqual(dups[0].of, ['F-1234', 'F-1235']);
    assert.equal(result.unparsed.length, 1);
    assert.equal(result.unparsed[0].text, '- `inbox/garbage.md` garbage');
    assert(result.decisions.every((d) => d.date === '2026-11-18'));
  });
});

describe('buildEvidence', () => {
  test('merge after the gate epoch: gate pass is an inference, never an observation', () => {
    const result = buildEvidence(
      { operation: 'merge', target: 'inbox/test.md', line: 5, ids: ['F-100'], page: 'page1', date: '2026-11-18', source: 'report' },
      EXTRACTED, {},
    );
    assert.equal(result.coverage, 'partial');
    assert(!result.observations.some((o) => o.includes('gate passed') || o.includes('write-gate passed')));
    assert(result.inferences.some((inf) => inf.claim.includes('gate')));
    assert(result.inferences.every((inf) => typeof inf.basis === 'string' && inf.basis.length > 0));
    assert(result.unknowns.length > 0);
  });

  test('merge before the gate epoch (2026-10-20): no gate-pass inference, gate is unknown', () => {
    const result = buildEvidence(
      { operation: 'merge', target: 'inbox/test.md', line: 5, ids: ['F-100'], page: 'page1', date: '2026-10-11', source: 'report' },
      EXTRACTED, {},
    );
    assert.equal(result.coverage, 'partial');
    assert(!result.inferences.some((inf) => inf.claim.includes('gate')));
    assert(result.unknowns.some((u) => u.includes('gate')));
  });

  test('reject whose recorded reason names gate codes: codes are observations', () => {
    const result = buildEvidence(
      { operation: 'reject', target: 'inbox/test.md', line: 10, reason: 'MERGE_UNGATED: no write-gate evidence and inline check failed (SPECIFICITY_LOW); proposal left in place', date: '2026-11-18', source: 'report' },
      EXTRACTED, {},
    );
    assert(result.observations.some((o) => o.includes('SPECIFICITY_LOW')));
    assert(result.observations.some((o) => o.includes('MERGE_UNGATED')));
  });

  test('reject with a free-text reason: no rule is invented, attribution stays unknown', () => {
    const result = buildEvidence(
      { operation: 'reject', target: 'inbox/test.md', line: 10, reason: 'malformed frontmatter', date: '2026-11-18', source: 'report' },
      EXTRACTED, {},
    );
    assert(!result.observations.some((o) => /SPECIFICITY_LOW|VALID_FROM_MISSING|SOURCE_MISSING|RELATIONS_MISSING|MERGE_UNGATED/.test(o)));
    assert(result.unknowns.some((u) => u.includes('rule')));
  });

  test('triage row with recorded failures: coverage full, fired rules are observations', () => {
    const result = buildEvidence(
      { operation: 'gate-triage', target: 'WG-abc123', date: '2026-11-18', source: 'triage', failures: [{ check: 2, code: 'VALID_FROM_MISSING', detail: 'valid_from "" is missing or not a real YYYY-MM-DD date' }] },
      EXTRACTED, {},
    );
    assert.equal(result.coverage, 'full');
    assert(result.observations.some((o) => o.includes('VALID_FROM_MISSING') && o.includes('2')));
  });

  test('unparsed report line: coverage none', () => {
    const result = buildEvidence(
      { operation: 'unparsed', target: 'inbox/garbage.md', line: 42, text: '- `inbox/garbage.md` garbage', date: '2026-11-18', source: 'report' },
      EXTRACTED, {},
    );
    assert.equal(result.coverage, 'none');
  });

  test('evidence_id is deterministic', () => {
    const d = { operation: 'merge', target: 'inbox/test.md', line: 5, ids: ['F-100'], page: 'page1', date: '2026-11-18', source: 'report' };
    assert.equal(buildEvidence(d, EXTRACTED, {}).evidence_id, buildEvidence(d, EXTRACTED, {}).evidence_id);
  });
});

describe('collectDecisions', () => {
  test('newest first, limit applies, untraced rejected files counted', () => {
    const root = makeTempDir();
    try {
      mkdirSync(join(root, 'reports'), { recursive: true });
      mkdirSync(join(root, 'inbox', 'rejected'), { recursive: true });
      mkdirSync(join(root, 'inbox', 'triage', 'resolved'), { recursive: true });
      writeFileSync(join(root, 'reports', '2026-11-17.md'), '## Merged\n- `inbox/file1.md` → F-100 on `page-a`\n- `inbox/file2.md` → F-101 on `page-a`\n');
      writeFileSync(join(root, 'reports', '2026-11-18.md'), '## Merged\n- `inbox/file3.md` → F-102 on `page-b`\n');
      writeFileSync(join(root, 'inbox', 'rejected', 'file4.md'), 'content\nREJECTED: some reason\n');
      const result = collectDecisions(root, { limit: 2 });
      assert.equal(result.decisions.length, 2);
      assert.equal(result.decisions[0].target, 'inbox/file3.md');
      assert.equal(result.decisions[1].target, 'inbox/file1.md');
      assert.equal(result.triageCount, 0);
      assert.equal(result.rejectedFilesUntraced, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('traceRoot', () => {
  test('end-to-end on a fixture root: summary counts add up', () => {
    const root = makeTempDir();
    try {
      seedGateSources(root);
      mkdirSync(join(root, 'reports'), { recursive: true });
      mkdirSync(join(root, 'inbox', 'triage', 'resolved'), { recursive: true });
      mkdirSync(join(root, 'inbox', 'rejected'), { recursive: true });
      writeFileSync(join(root, 'reports', '2026-11-18.md'), '## Merged\n- `inbox/file1.md` → F-100 on `page1`\n\n## Rejected\n- `inbox/file2.md`: bad data\n');
      const result = traceRoot(root, { limit: 50 });
      assert.equal(result.gateVersion, 'write-gate/v1');
      assert(Array.isArray(result.rules));
      assert.equal(result.rules.length, 4);
      const s = result.summary;
      assert.equal(s.full + s.partial + s.none, s.decisions_traced);
      assert.equal(s.decisions_traced, result.records.length);
      assert.equal(s.extraction_degraded, false);
      assert.equal(s.rules_extracted, 5); // 4 gate codes + MERGE_UNGATED
      for (const record of result.records) {
        assert(Array.isArray(record.observations));
        assert(Array.isArray(record.unknowns));
        assert(['full', 'partial', 'none'].includes(record.coverage));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('read-only: fixture tree is byte-identical after a run', () => {
    const root = makeTempDir();
    try {
      seedGateSources(root);
      mkdirSync(join(root, 'reports'), { recursive: true });
      mkdirSync(join(root, 'inbox', 'triage', 'resolved'), { recursive: true });
      mkdirSync(join(root, 'inbox', 'rejected'), { recursive: true });
      writeFileSync(join(root, 'reports', '2026-11-18.md'), '## Merged\n- `inbox/file1.md` → F-100 on `page1`\n');
      const before = snapshotTree(root);
      traceRoot(root, { limit: 50 });
      assert.deepEqual(snapshotTree(root), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('writeBundle', () => {
  test('writes once, refuses to overwrite (wx)', () => {
    const root = makeTempDir();
    try {
      const p = join(root, 'bundle.json');
      writeBundle(p, { ok: true });
      assert.throws(() => writeBundle(p, { ok: true }), /EEXIST/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('refuses targets inside knowledge/, core/ and inbox/', () => {
    const root = makeTempDir();
    try {
      for (const seg of ['knowledge', 'core', 'inbox']) {
        assert.throws(() => writeBundle(join(root, seg, 'bundle.json'), { ok: true }));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('real-tree smoke test', () => {
  test('traceRoot on the real repo runs and yields well-formed records', () => {
    const result = traceRoot(REPO_ROOT, { limit: 50 });
    assert(result.records.length > 0);
    assert.equal(result.summary.decisions_traced, result.records.length);
    assert.equal(result.summary.extraction_degraded, false);
    for (const record of result.records) {
      assert(Array.isArray(record.observations));
      assert(Array.isArray(record.unknowns));
      assert(['full', 'partial', 'none'].includes(record.coverage));
    }
  });
});
