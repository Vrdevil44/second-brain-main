// Tests for the Phase 3A publish canary (scripts/publish-canary.mjs).
// Acceptance A7: seeded sensitive fact + pending item -> artifact greps clean, else publish blocked.
// node --test test/publish-canary.test.mjs — node builtins only; throwaway brains.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { makeBrain } from './helpers/fixture.mjs';
import { checkArtifact, runCanary } from '../scripts/publish-canary.mjs';

const shaFile = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

function brain(t) {
  const b = makeBrain();
  t.after(() => b.cleanup());
  // build-graph reads the NESTED domain layout (knowledge/topics/*.md); the fixture flattens
  // knowledge/ for FTS, so add one nested page back for the canary to build against.
  b.write('knowledge/topics/fixture-page.md', [
    '---', 'id: fixture-page', 'title: Fixture', '---', '',
    '[F-9001] recorded:2026-10-13 valid:2026-10-13..none status:active | Fixture page fact | src:owner conf:stated key:fixture-fact ev:fixture',
    '',
  ].join('\n'));
  // baseline artifact present so the canary's restore step has something to restore
  const r = b.node('build-graph.mjs');
  assert.equal(r.code, 0, `build-graph failed on fixture: ${r.all}`);
  b.commit('canary fixture');
  return b;
}

describe('publish canary (A7)', () => {
  test('clean run: seeds redacted/absent, repo left exactly as found', (t) => {
    const b = brain(t);
    const graphPath = join(b.root, 'portal', 'graph.json');
    const before = shaFile(graphPath);
    const r = runCanary(b.root);
    assert.equal(r.clean, true, `canary failed: ${r.error || r.leaks.join(',')}`);
    assert.deepEqual(r.leaks, []);
    // seeds removed
    assert.ok(!readdirSync(join(b.root, 'knowledge', 'topics')).some((n) => n.includes('sync-canary')), 'fact seed removed');
    assert.ok(!readdirSync(join(b.root, 'inbox', 'proposals')).some((n) => n.includes('sync-canary')), 'pending seed removed');
    // artifact restored byte-identical
    assert.equal(shaFile(graphPath), before, 'portal/graph.json restored');
  });

  test('canary via CLI exits 0 on a clean tree', (t) => {
    const b = brain(t);
    const r = b.node('publish-canary.mjs');
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /CLEAN/);
  });

  test('checkArtifact detects a leaked marker (the grep is real)', () => {
    const graph = JSON.stringify({ nodes: [{ id: 'F-1', label: 'oops SYNC-CANARY-SENSITIVE-abc123' }] });
    const c = checkArtifact(graph, ['SYNC-CANARY-SENSITIVE-abc123', 'SYNC-CANARY-PENDING-def456']);
    assert.equal(c.clean, false);
    assert.deepEqual(c.leaks, ['SYNC-CANARY-SENSITIVE-abc123']);
  });

  test('checkArtifact passes on a redacted artifact', () => {
    const graph = JSON.stringify({ nodes: [{ id: 'F-99999', label: '[redacted]' }] });
    const c = checkArtifact(graph, ['SYNC-CANARY-SENSITIVE-abc123']);
    assert.equal(c.clean, true);
  });
});
