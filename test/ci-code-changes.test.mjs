/**
 * test/ci-code-changes.test.mjs
 *
 * The CI change classifier (2026-11-15): state-only pushes skip the full suite,
 * anything that may be code runs it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasCodeChanges, STATE_FILES, STATE_PREFIXES } from '../scripts/ci-code-changes.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ci-code-changes.mjs');
const cli = (files) => execFileSync('node', [SCRIPT], { input: files.join('\n') + '\n', encoding: 'utf8' }).trim();

const AUTO_SYNC = ['portal/live-state.json', 'portal/sync-status.json'];
const CODE_PUSH = ['scripts/build-graph.mjs', 'test/build-graph.test.mjs', '.github/workflows/test.yml', 'package.json'];

describe('ci-code-changes classifier', () => {
  it('portal auto-sync files are state', () => assert.equal(hasCodeChanges(AUTO_SYNC), false));
  it('organizer / inbox / manifests / reports are state', () => {
    assert.equal(hasCodeChanges([
      '.brain/core-state.json', 'inbox/2026-11-14-2215-muse-mail-abm-cash-810.md',
      'local-max/chat/v1/chat-manifest.json', 'reports/2026-11-15.md',
    ]), false);
  });
  it('knowledge facts are data, not code', () => assert.equal(hasCodeChanges(['knowledge/people/x.md']), false));
  it('a mixed push is code', () => assert.equal(hasCodeChanges(['portal/live-state.json', 'scripts/build-graph.mjs']), true));
  it('a real code push is code', () => assert.equal(hasCodeChanges(CODE_PUSH), true));
  it('an empty list is not code', () => assert.equal(hasCodeChanges([]), false));
  it('code extensions win over any directory', () => {
    assert.equal(hasCodeChanges(['portal/app.js']), true);
    assert.equal(hasCodeChanges(['local-max/ask/v1/ask.mjs']), true);
    assert.equal(hasCodeChanges(['.brain/x.mjs']), true);
  });
  it('daily-dump and generated graph files are state', () => {
    assert.equal(hasCodeChanges(['daily-dump/2026-11-12.md']), false);
    assert.equal(hasCodeChanges(['portal/graph.json', 'portal/census.json']), false);
    assert.equal(hasCodeChanges(['portal/graph-history.jsonl']), false);
  });
  it('unknown paths default to code', () => {
    assert.equal(hasCodeChanges(['package.json']), true);
    assert.equal(hasCodeChanges(['local-max/other/file.json']), true);
  });
  it('exports the state set', () => {
    assert.ok(STATE_FILES.has('portal/live-state.json'));
    assert.ok(STATE_PREFIXES.includes('knowledge/'));
  });
});

describe('ci-code-changes CLI', () => {
  it('prints code=false for the auto-sync list', () => assert.equal(cli(AUTO_SYNC), 'code=false'));
  it('prints code=true for the code push list', () => assert.equal(cli(CODE_PUSH), 'code=true'));
});
