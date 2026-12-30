// UI-2 hover fix — anchored source guards for the portal (browser scripts, so
// we assert on source content, never line numbers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../portal/app.js', import.meta.url), 'utf8');
const uni = readFileSync(new URL('../portal/universe.js', import.meta.url), 'utf8');

test('2D: hover wins over selection', () => {
  assert.match(app, /const focus = hovered \|\| selected;/);
  assert.doesNotMatch(app, /const focus = selected \|\| hovered;/);
});

test('3D: computeFocusSet anchors on hover before selection', () => {
  const m = uni.match(/function computeFocusSet\(\) \{[\s\S]*?\n  \}\n/);
  assert.ok(m, 'computeFocusSet found');
  assert.match(m[0], /S\.hovered \|\| S\.selected/);
  assert.doesNotMatch(uni, /S\.selected \|\| S\.hovered/);
});

test('3D: hover dim 0.10, pinned dim 0.15, anchor-chosen', () => {
  assert.match(uni, /const DIM_HOVER = 0\.10?;/);
  assert.match(uni, /const DIM = 0\.15;/);
  assert.match(uni, /S\.hovered \? DIM_HOVER : DIM/);
});

test('hover-change guards still present', () => {
  assert.match(app, /if \(n !== hovered\)/);
  assert.match(uni, /if \(S\.hovered === id\) return;/);
});

test('Escape handlers release selection (not bare Escape)', () => {
  assert.match(app, /['"]Escape['"][\s\S]{0,400}selectNode\(null\)/);
  assert.match(uni, /['"]Escape['"][\s\S]{0,400}closePanel\(\)/);
});

test('Escape handlers skip form fields', () => {
  assert.match(app, /INPUT\|TEXTAREA\|SELECT[\s\S]{0,300}selectNode\(null\)/);
  assert.match(uni, /INPUT\|TEXTAREA\|SELECT[\s\S]{0,200}closePanel\(\)/);
});

// ---- UI-2.1: hover modality + idle auto-rotate resume ----
const hoverHandlers = () => {
  const a = uni.match(/\.onNodeHover\([\s\S]*?\.onLinkClick/);
  assert.ok(a, 'hover handlers found');
  return a[0];
};

test('no touch-capability gate in hover handlers or 2D hover', () => {
  assert.doesNotMatch(hoverHandlers(), /maxTouchPoints|ontouchstart/);
  assert.doesNotMatch(app, /maxTouchPoints|ontouchstart/);
});

test('modality guard: capture-phase listeners, hover skips only on touch', () => {
  assert.match(hoverHandlers(), /S\.modality === 'touch'/);
  assert.match(uni, /addEventListener\('pointermove', S\.onModality, true\)/);
  assert.match(uni, /removeEventListener\('pointermove', s\.onModality, true\)/);
  assert.match(uni, /prev === 'touch'/);
});

test('idle-resume: 3.5s timer with hover/selection/panel exceptions', () => {
  assert.match(uni, /const IDLE_RESUME_MS = 3500;/);
  assert.match(uni, /S\.hovered \|\| S\.hoverLink \|\| S\.selected \|\| S\.panelNode \|\| !S\.panel\.hidden/);
  assert.doesNotMatch(uni, /\{ once: true \}\);\s*\} catch/);
  const m = uni.match(/function closePanel\(\) \{[\s\S]*?\n  \}\n/);
  assert.match(m[0], /armResume\(\)/);
  assert.match(uni, /clearTimeout\(s\.idleTimer\)/);
  assert.match(uni, /cancelAnimationFrame\(s\.rampRaf\)/);
});

test('hover dim reaches halos; DIM_HOVER stays 0.10', () => {
  assert.match(uni, /const DIM_HOVER = 0\.10;/);
  assert.match(uni, /focusOpacity\(n\.id, dim\);\n\s*const boost/);
  const m = uni.match(/function paintLiveHalos[\s\S]*?focusOpacity\(n\.id, dim\)/);
  assert.ok(m, 'live halo painter uses hover dim');
});
