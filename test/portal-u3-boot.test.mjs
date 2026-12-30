/**
 * test/portal-u3-boot.test.mjs
 *
 * U3 boot polish (owner catch 2026-10-26): the portal must paint in
 * its 3D arrangement from the first frame (no 2D-chrome flash while
 * the graph decrypts), and the 3D library's default nav hint
 * ("Left-click: rotate...") must never show. Written by Max BEFORE
 * the build (QA separation); the builder may not edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const CSS = readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');
const count = (src, needle) => src.split(needle).length - 1;

test('U3 D1: view-3d class is applied at script eval, before renderView runs', () => {
  // One occurrence already exists inside renderView; D1 adds the early one.
  assert.equal(count(APP, "document.body.classList.add('view-3d');"), 2,
    'renderView add + exactly one new early add');
  const early = APP.indexOf("document.body.classList.add('view-3d');");
  assert.ok(early > APP.indexOf("let viewMode = '3d';"), 'the first add sits with the view-mode declaration');
  assert.ok(early < APP.indexOf('async function renderView'), 'applied before any renderView call can paint');
});

test('U3 D1: the 2D fallback still removes the class when 3D fails', () => {
  assert.ok(APP.includes("viewMode = '2d';"), 'fallback path intact');
  assert.ok(count(APP, "classList.remove('view-3d')") >= 1, 'fallback removes view-3d');
});

test('U3 D2: the library nav hint is hidden by our CSS, marked as U3', () => {
  const block = CSS.split('/* ==== U3:begin ==== */')[1];
  assert.ok(block, 'styles.css has a U3 block');
  const inner = block.split('/* ==== U3:end ==== */')[0];
  assert.match(inner, /\.scene-nav-info\s*\{\s*display:\s*none\s*!important;\s*\}/);
});
