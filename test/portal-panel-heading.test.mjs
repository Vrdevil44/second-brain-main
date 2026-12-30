// Node panel heading truncation — written by the coordinator BEFORE the
// build (QA separation; the builder runs this file, never edits it).
// Defect (owner's Chrome, 2026-11-15): a place fact panel heading clips
// mid-word ("Burrard Peninsu…" for F-1957). Root cause: build-graph
// sanitizeLabel() hard-cuts the fact text to 120 chars, and the panel shows
// that label as its heading while the full text is nowhere in graph.json.
// Fix: word-boundary truncation with an ellipsis, a `text` field carrying
// the full fact text on fact nodes, and the panel rendering that full text
// in its body.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sanitizeLabel, verifyGate } from '../scripts/build-graph.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');
const UNI = join(REPO, 'portal', 'universe.js');
const CSS = join(REPO, 'portal', 'styles.css');
const srcOf = (p) => readFileSync(p, 'utf8');
const fact = (n, text, status = 'active') => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status} | ${text} | src:test conf:observed key:k${n} ev:none`;
const fixture = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'bg-panel-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'knowledge', rel)), { recursive: true });
    writeFileSync(join(root, 'knowledge', rel), body);
  }
  return root;
};
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const graph = (root) => JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));

function fnBody(src, name) {
  const i = src.indexOf('function ' + name);
  if (i === -1) return '';
  const open = src.indexOf('{', i);
  let d = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}') { d--; if (!d) return src.slice(i, j + 1); }
  }
  return '';
}

const LONG_TEXT = 'Burnaby is a city in the Lower Mainland region of British Columbia, Canada, located in the centre of the Burrard Peninsula, east of Vancouver, and home to a large and growing population.';

test('long labels truncate at a word boundary with an ellipsis, never mid-word', () => {
  const label = sanitizeLabel(LONG_TEXT);
  assert.ok([...label].length <= 120, 'label must stay within 120 code points, got ' + [...label].length);
  assert.ok(label.endsWith('…'), 'truncated label must end with an ellipsis');
  const head = label.slice(0, -1);
  assert.equal(head, head.trimEnd(), 'no trailing space before the ellipsis');
  assert.ok(LONG_TEXT.startsWith(head), 'label head must be a prefix of the source text');
  const next = LONG_TEXT[head.length];
  assert.ok(next === ' ' || next === undefined, 'the cut must fall on a word boundary, next char is ' + JSON.stringify(next));
  assert.ok(!head.endsWith('Peninsu'), 'must not reproduce the F-1957 mid-word cut');
});

test('word-boundary cut never shrinks a label to a stub', () => {
  const label = sanitizeLabel('a'.repeat(100) + ' ' + 'word '.repeat(30));
  assert.ok([...label].length >= 60, 'long first token must fall back to a hard cut, got ' + [...label].length);
  assert.ok([...label].length <= 120, 'label must stay within 120 code points');
});

test('short labels are unchanged; secret-bearing text is redacted', () => {
  assert.equal(sanitizeLabel('short and sweet'), 'short and sweet');
  assert.equal(sanitizeLabel(`${'a'.repeat(200)} ghp_FAKEFAKEFAKE1234567890`), '[redacted]');
});

test('facts inside things carry the full text when the label is truncated', () => {
  const root = fixture({ 'topics/a.md': [fact(1, LONG_TEXT), fact(2, 'short note')].join('\n') });
  const r = build(root);
  assert.equal(r.status, 0, r.stderr);
  const g = graph(root);
  const thing = g.nodes.find((n) => Array.isArray(n.facts));
  assert.ok(thing, 'a thing node must exist');
  const long = thing.facts.find((f) => f.id === 'F-0001');
  assert.ok(long, 'F-0001 must exist inside the thing');
  assert.ok(long.label.endsWith('…'), 'long fact label must end with an ellipsis');
  assert.equal(long.text, LONG_TEXT, 'fact text must be the full relation-stripped fact text');
  const short = thing.facts.find((f) => f.id === 'F-0002');
  assert.ok(short, 'F-0002 must exist inside the thing');
  assert.equal(short.text, 'short note', 'in the thing shape every fact carries its full text');
});

test('verifyGate also guards the text field against leaks', () => {
  assert.throws(() => verifyGate([{ id: 'F-1', label: 'fine', text: 'leaked sk-ant-api03-FAKEFAKEFAKEFAKEFAKE here' }]));
  assert.doesNotThrow(() => verifyGate([{ id: 'F-1', label: 'fine', text: 'harmless note' }]));
});

test('3D node panel renders the full fact text in its body', () => {
  const body = fnBody(srcOf(UNI), 'renderNodePanel');
  assert.ok(body.length > 0, 'renderNodePanel must exist in portal/universe.js');
  assert.ok(body.includes('node.text'), 'panel must read node.text');
  assert.ok(/node\.text\s*&&/.test(body) || /node\.text \?\?/.test(body) || /if \(node\.text/.test(body), 'panel must guard node.text (old graphs have no text field)');
});

test('panel heading CSS wraps instead of clipping', () => {
  const css = srcOf(CSS);
  const i = css.indexOf('.u-title');
  assert.ok(i !== -1, '.u-title rule must exist');
  const rule = css.slice(css.indexOf('{', i), css.indexOf('}', i) + 1);
  assert.ok(!/white-space:\s*nowrap/.test(rule), '.u-title must not force nowrap');
  assert.ok(!/text-overflow:\s*ellipsis/.test(rule), '.u-title must not ellipsis-clip');
});
