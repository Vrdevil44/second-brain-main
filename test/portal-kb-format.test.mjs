// KB formatted rendering — written by the coordinator BEFORE the build
// (QA separation; the builder runs this file, never edits it).
// Defect (owner's Chrome, 2026-11-15): the KB tab renders raw markdown as
// plain text — dictionary pipe tables show as literal pipes, no headings,
// no lists. Fix: render the section body as formatted docs with the
// existing el() helper (textContent-only DOM building). The no-innerHTML
// security invariant from test/portal-kb.test.mjs test (c) is preserved:
// the renderer must never use innerHTML, anywhere in the KB slice,
// including comments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const CSS = path.join(ROOT, 'portal', 'styles.css');
const KBDIR = path.join(ROOT, 'portal', 'knowledge-base');
const BUILDKB = path.join(ROOT, 'portal', 'build-kb.mjs');
const srcOf = (p) => readFileSync(p, 'utf8');

function kbSlice() {
  const app = srcOf(APP);
  const a = app.indexOf('// ==== KB:begin ====');
  const b = app.indexOf('// ==== KB:end ====');
  if (a === -1 || b === -1 || b <= a) return '';
  return app.slice(a, b);
}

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

function cssRule(css, selector) {
  const i = css.indexOf(selector);
  if (i === -1) return '';
  const open = css.indexOf('{', i);
  const close = css.indexOf('}', open);
  return (open === -1 || close === -1) ? '' : css.slice(open, close + 1);
}

test('KB slice renders sections through kbRenderMarkdown, never raw textContent', () => {
  const slice = kbSlice();
  assert.ok(slice.length > 0, 'KB markers required');
  assert.ok(slice.includes('kbRenderMarkdown'), 'KB slice must define kbRenderMarkdown');
  assert.ok(/kbShowSection[\s\S]{0,400}kbRenderMarkdown/.test(slice), 'kbShowSection must call kbRenderMarkdown');
  assert.ok(!slice.includes('body.textContent = sec.body'), 'kbShowSection must no longer assign the raw body as textContent');
  assert.ok(slice.includes('textContent'), 'KB bodies must still render via textContent (DOM building)');
  assert.ok(!slice.includes('innerHTML'), 'KB slice must contain no innerHTML, including in comments');
});

test('kbRenderMarkdown covers the constructs the bundle actually uses', () => {
  const body = fnBody(kbSlice(), 'kbRenderMarkdown');
  assert.ok(body.length > 0, 'kbRenderMarkdown must exist in the KB slice');
  assert.ok(/el\('h[123]'/.test(body), 'renderer must build headings');
  assert.ok(body.includes("el('table'"), 'renderer must build tables (dictionary pipe tables)');
  assert.ok(body.includes("el('ul'") && body.includes("el('ol'"), 'renderer must build lists');
  assert.ok(body.includes("el('strong'"), 'renderer must build bold');
  assert.ok(body.includes("el('code'"), 'renderer must build inline code');
  assert.ok(body.includes("el('a'"), 'renderer must build links');
  assert.ok(body.includes('<!--') || /comment/.test(body), 'renderer must strip HTML comments before parsing');
});

test('kbRenderMarkdown links are safe: only http/https/mailto, no javascript:', () => {
  const body = fnBody(kbSlice(), 'kbRenderMarkdown');
  assert.ok(body.length > 0, 'kbRenderMarkdown must exist in the KB slice');
  assert.ok(body.includes('javascript:'), 'renderer must explicitly guard against javascript: links');
  assert.ok(body.includes('https:'), 'renderer must allow https: links');
  assert.ok(body.includes('mailto:'), 'renderer must allow mailto: links');
  assert.ok(body.includes('noopener'), 'links must carry rel=noopener');
});

test('KB body CSS is formatted docs, not monospace plain text', () => {
  const css = srcOf(CSS);
  const rule = cssRule(css, '.kb-body');
  assert.ok(rule.length > 0, '.kb-body rule must exist');
  assert.ok(!/monospace/.test(rule), '.kb-body must not be monospace');
  assert.ok(!/pre-wrap/.test(rule), '.kb-body must not preserve raw whitespace');
  assert.ok(css.includes('.kb-body table') || css.includes('.kb-table'), 'KB tables need styling');
  assert.ok(css.includes('.kb-body h2') || css.includes('.kb-body h3'), 'KB headings need styling');
});

test('build-kb output carries the 12 sections incl. the 3 new draft sections', () => {
  const files = readdirSync(KBDIR).filter((f) => f.endsWith('.md')).sort();
  assert.equal(files.length, 12, 'exactly 12 knowledge-base files');
  const out = path.join(os.tmpdir(), 'kb-format-test-' + process.pid + '.json');
  execFileSync('node', [BUILDKB, out], { cwd: ROOT, encoding: 'utf8' });
  const json = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(json.sections.length, 12, 'exactly 12 sections');
  for (const id of ['how-it-works', 'faq', 'what-the-parts-are']) {
    const sec = json.sections.find((s) => s.id === id);
    assert.ok(sec, 'section ' + id + ' must exist');
    assert.ok(sec.title.trim().length > 0, 'section ' + id + ' title must be non-empty');
    assert.equal(sec.body, readFileSync(path.join(KBDIR, id + '.md'), 'utf8'), 'section ' + id + ' body must be byte-equal to its source md');
  }
  assert.ok(existsSync(path.join(KBDIR, 'how-it-works.md')), 'how-it-works.md must exist');
});
