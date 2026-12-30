// Tests for A2: the ask bundle is canonical and drift is detectable.
// Max's tests (QA separation): the builder may not edit this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(REPO, 'local-max', 'ask', 'v1');
const TOOL = join(REPO, 'scripts', 'local-max-ask.mjs');
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

describe('ask drift guard', () => {
  test('manifest sha256 entries match the bundle files on disk', () => {
    const manifest = JSON.parse(readFileSync(join(BUNDLE, 'ask-manifest.json'), 'utf8'));
    assert.ok(Array.isArray(manifest.files) && manifest.files.length >= 4, 'manifest lists the bundle files');
    for (const e of manifest.files) {
      assert.equal(sha(join(BUNDLE, e.file)), e.sha256, `drift in ${e.file}: bundle content differs from ask-manifest.json (run the bundle build or fix the drift)`);
    }
  });
  test('scripts/local-max-ask.mjs is a tool, not a second ask implementation', () => {
    const src = readFileSync(TOOL, 'utf8');
    assert.ok(!/export\s+(async\s+)?function\s+handleAskHttp/.test(src), 'the tool must not define handleAskHttp');
    assert.ok(!/export\s+(async\s+)?function\s+ask\s*\(/.test(src), 'the tool must not define the ask implementation');
    const lines = src.split('\n').length;
    assert.ok(lines < 250, `tool should stay small, got ${lines} lines (the stale implementation was 1042)`);
  });
  test('--check exits 0 and reports ok on the committed tree', () => {
    const r = spawnSync('node', [TOOL, '--check'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /ask bundle check: ok/);
  });
  test('checkAsk reports the drifted file when bundle content differs from the manifest', async () => {
    const { mkdtempSync, cpSync, appendFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const root = mkdtempSync(join(tmpdir(), 'ask-drift-'));
    cpSync(BUNDLE, join(root, 'local-max', 'ask', 'v1'), { recursive: true });
    appendFileSync(join(root, 'local-max', 'ask', 'v1', 'ask.mjs'), '\n// tampered\n');
    const tool = await import(TOOL);
    assert.equal(typeof tool.checkAsk, 'function', 'the tool must export checkAsk({root})');
    const res = tool.checkAsk({ root });
    assert.equal(res.ok, false);
    assert.ok(res.drifted.includes('ask.mjs'), `drifted should name ask.mjs, got ${JSON.stringify(res.drifted)}`);
  });
});
