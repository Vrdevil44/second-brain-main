// Batch 2 (2026-11-15) — One Bar behaviour + Updates/left-panel overlap.
// Static-contract style, same as portal-onebar.test.mjs. Written by the
// coordinator BEFORE the build (QA separation): the builder may not edit
// this file. Defects measured live in the owner's Chrome, 2026-11-15:
//  F1a empty One Bar renders ~135-145px tall, fixed height
//  F1b Enter sends instead of inserting a newline; growth invisible
//  F1c question text stays in the input after an answer arrives
//  F2  open Updates panel covers the bottom of the left panel
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(ROOT, 'portal', f), 'utf8');
const APP = read('app.js');
const HTML = read('index.html');
const CSS = read('styles.css');

const between = (src, a, b) => {
  const i = src.indexOf(a);
  const j = src.indexOf(b);
  return i === -1 || j <= i ? '' : src.slice(i, j);
};
const block = (css, selRe) => {
  const m = selRe.exec(css);
  return m ? m[1] : '';
};

// ---------------- FIX 1: One Bar ----------------

test('F1a: .askbar-input overrides the global textarea min-height', () => {
  const b = block(CSS, /\.askbar-input\s*\{([^}]*)\}/);
  assert.ok(b, '.askbar-input rule exists');
  assert.match(b, /min-height:\s*0(px)?\s*;/,
    '.askbar-input must declare min-height: 0 so the global textarea min-height (140px) cannot pin the bar tall');
});

test('F1a: the global textarea rule (dump panel) keeps its 140px min-height', () => {
  assert.match(CSS, /textarea\s*\{\s*resize:\s*vertical;\s*min-height:\s*140px;\s*\}/,
    'global textarea rule must stay for the dump composer; fix the askbar override, not the global rule');
});

test('F1a: autosize still sizes from scrollHeight capped at 120px', () => {
  const S4 = between(APP, '// ==== S4:begin ====', '// ==== S4:end ====');
  assert.match(S4, /ta\.style\.height = Math\.min\(ta\.scrollHeight, 120\) \+ 'px';/);
});

test('F1b: the bar keydown handler never submits on Enter; Escape still closes the panel', () => {
  const handler = between(APP, "bar.addEventListener('keydown'", 'askBar.initMic();');
  assert.ok(handler.length > 0, 'initAskBar keydown handler found');
  assert.doesNotMatch(handler, /askBar\.submit\(\)/,
    'Enter must insert a newline (native textarea behaviour); sending is the Ask button');
  assert.doesNotMatch(handler, /'Enter'/, 'no Enter branch may remain in the bar keydown handler');
  assert.match(handler, /'Escape'/, 'Escape-to-close-panel behaviour must be preserved');
  assert.match(handler, /askBar\.closePanel\(\)/);
});

test('F1b: the Ask button remains the send control', () => {
  assert.match(APP, /\$\('#askbar-go'\)\.addEventListener\('click', \(\) => \{ askBar\.submit\(\); \}\);/);
});

test('F1b: textarea enterkeyhint matches newline semantics', () => {
  const tag = /<textarea[^>]*id="askbar-input"[^>]*>/.exec(HTML);
  assert.ok(tag, 'askbar textarea tag found');
  assert.match(tag[0], /enterkeyhint="enter"/);
  assert.doesNotMatch(tag[0], /enterkeyhint="send"/);
});

test('F1c: submit clears the input after the fetch completes, then re-runs onInput', () => {
  const submit = between(APP, 'askBar.submit = async function', 'askBar.onResponse = function');
  assert.ok(submit.length > 0, 'askBar.submit body found');
  const iFetch = submit.indexOf('await fetch(');
  const iClear = submit.indexOf("input.value = '';");
  assert.ok(iFetch !== -1, 'submit still fetches the ask endpoint');
  assert.ok(iClear > iFetch,
    'input must be cleared on the completed-send path (after the fetch), so a network failure keeps the text for retry');
  assert.ok(submit.indexOf('askBar.onInput();', iClear) > iClear,
    'after clearing, onInput() must run so the bar shrinks back to one line and the counter resets');
});

// ---------------- FIX 2: Updates panel vs left panel ----------------

test('F2: a shared cap variable for the open bottom stack exists', () => {
  assert.match(CSS, /--bstack-open-max\s*:/, 'define --bstack-open-max once; both rules below consume it');
});

// The Batch 2 F2 rules live in one marked section, scoped to desktop widths:
// at max-width 640px .u-left is top-anchored (bottom: auto) and the stack has
// its own 50vh caps, so the lift must not apply there (Claude review catch).
const B2 = (() => {
  const i = CSS.indexOf('/* Batch 2');
  return i === -1 ? '' : CSS.slice(i, i + 3000);
})();

test('F2: the open bottom stack is height-capped by the shared variable', () => {
  assert.match(B2, /#bottom-stack\.updates-open\s*\{[^}]*max-height:\s*var\(--bstack-open-max\)\s*;/);
});

test('F2: the stack log can shrink inside the cap (min-height 0, it already scrolls)', () => {
  assert.match(CSS, /#bottom-stack \.updates-log\s*\{[^}]*min-height:\s*0(px)?\s*;/);
});

test('F2: the stack hud can shrink inside the cap too (min-height 0)', () => {
  assert.match(B2, /#bottom-stack\.updates-open \.hud\s*\{[^}]*min-height:\s*0(px)?\s*;/);
});

test('F2: while Updates is open, the left panel bottom lifts above the stack using the same variable', () => {
  assert.match(B2, /body:has\(#bottom-stack\.updates-open\)\s*\.u-left\s*\{[^}]*bottom:[^}]*var\(--bstack-open-max\)/,
    '.u-left must end above the open stack; neither panel may be hidden or covered');
});

test('F2: the lift is scoped to min-width 641px (mobile .u-left is top-anchored)', () => {
  const iMedia = B2.indexOf('@media (min-width: 641px)');
  const iLift = B2.indexOf('body:has(#bottom-stack.updates-open)');
  assert.ok(iMedia !== -1, 'Batch 2 section opens a min-width 641px media block');
  assert.ok(iLift > iMedia, 'the .u-left lift rule sits inside that media block');
});

test('F2: neither panel is hidden by the fix (existing open-state display rules intact)', () => {
  assert.match(CSS, /#bottom-stack\.updates-open \.updates-log\s*\{\s*display:\s*block;\s*\}/);
  assert.match(CSS, /#bottom-stack\.updates-open \.hud\s*\{\s*display:\s*block;\s*\}/);
  assert.doesNotMatch(CSS, /\.u-left\s*\{[^}]*display:\s*none/);
});
