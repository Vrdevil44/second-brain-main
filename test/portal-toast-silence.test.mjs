/**
 * test/portal-toast-silence.test.mjs
 *
 * Wave D DEFECT-2 (owner complaint 2026-11-13 ~10:08 PT): clicking an
 * Updates entry whose node is absent from the baked graph ended in an
 * error pill, "No graph node found for this update", floating over the
 * ask bar. A missing node for an update is a normal state (a newborn page
 * is not in the baked graph yet), never an error worth an overlay: the
 * focus attempt simply does nothing visible.
 * Written by the coordinator (QA) BEFORE the build; the builder may not
 * edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const INDEX = readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');
const VITALS = readFileSync(path.join(ROOT, 'portal', 'vitals.js'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

test('the confusing error pill text exists nowhere in the portal', () => {
  for (const [name, src] of [['app.js', APP], ['index.html', INDEX], ['vitals.js', VITALS], ['universe.js', UNI]]) {
    assert.ok(!src.includes('No graph node found'), `${name} must not carry the stray toast text`);
  }
});

test('the update-row focus feature itself survives (only the failure became silent)', () => {
  assert.ok(APP.includes("toast('Focused ' + fid, 'ok')"), 'a successful focus still confirms');
  assert.ok(APP.includes('BrainUniverse.focusNode'), 'the click handler still tries to focus the node');
});

test('the not-found path of the update click handler raises no error toast', () => {
  const start = APP.indexOf('Fallback: fetch commit files');
  assert.ok(start !== -1, 'the commit-files fallback block is present');
  const end = APP.indexOf('list.appendChild(li);', start);
  assert.ok(end > start, 'handler tail found');
  const tail = APP.slice(start, end);
  assert.ok(!/toast\([^)]*'err'\)/.test(tail), 'no error toast on the not-found path');
});
