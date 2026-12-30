/**
 * test/portal-dead-weight.test.mjs
 *
 * A10 (Audit Fix Program 2026-10-26): the portal tree carries
 * no unpublished, unreferenced weight. The three retired items
 * live in the archive, the published surface is unchanged, and
 * the vendor doc records the retirement. Max's guard.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(ROOT, ...p);
const exists = (...p) => fs.existsSync(at(...p));

describe('A10 portal dead weight', () => {
  it('the retired items are out of the portal tree and kept in the archive', () => {
    assert.ok(!exists('portal', 'vendor', 'three.min.js'), 'standalone three.min.js left portal/vendor');
    assert.ok(!exists('portal', 'embeddings.json'), 'embeddings.json left portal/');
    assert.ok(!exists('portal', 'self-model'), 'self-model screenshots left portal/');
    assert.ok(exists('archive', 'portal-retired', 'three.min.js'), 'three.min.js archived, not deleted');
    assert.ok(exists('archive', 'portal-retired', 'embeddings.json'), 'embeddings.json archived');
    assert.ok(exists('archive', 'portal-screenshots', 'self-model', 'live-pulse.png'), 'screenshots archived');
  });
  it('the published surface never referenced the retired items', () => {
    const html = fs.readFileSync(at('portal', 'index.html'), 'utf8');
    assert.ok(!html.includes('three.min.js'), 'index.html does not load three.min.js');
    assert.ok(!html.includes('embeddings.json'), 'index.html does not load embeddings.json');
    const wf = fs.readFileSync(at('.github', 'workflows', 'publish-portal.yml'), 'utf8');
    assert.ok(!wf.includes('three.min.js') && !wf.includes('embeddings.json'),
      'the publish copy list stays free of the retired items');
  });
  it('the vendor doc records the retirement', () => {
    const v = fs.readFileSync(at('portal', 'vendor', 'VENDOR.md'), 'utf8');
    assert.ok(v.includes('archive/portal-retired'), 'VENDOR.md points at the archive');
    assert.ok(exists('portal', 'vendor', '3d-force-graph.min.js'), 'the live bundle stays');
  });
});
