/**
 * test/portal-mobile-a8.test.mjs
 *
 * A8 (Audit Fix Program 2026-10-26): mobile ergonomics — the
 * <=640px layer gives interactive controls a 44px touch floor,
 * and the canvas uses 100dvh so mobile browser chrome cannot
 * clip the universe. Desktop density is untouched. Static CSS
 * guards in the house style. Max's tests (QA separation);
 * the rule parser below follows the Claude review's fold
 * (selector-exact matching, mobile blocks parsed by braces).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');

// Inner text of every @media (max-width: 640px) block.
function mobileInner(src) {
  let out = '';
  let idx = 0;
  for (;;) {
    const at = src.indexOf('@media (max-width: 640px)', idx);
    if (at < 0) break;
    let i = src.indexOf('{', at);
    let depth = 0;
    const bodyStart = i + 1;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    out += src.slice(bodyStart, i) + '\n';
    idx = i + 1;
  }
  return out;
}
// Flat rule list: [{selectors: [...], body}] from CSS text with
// no nested blocks (media bodies qualify once unwrapped).
function parseRules(text) {
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    // Selector captures can carry leading comments or at-rule
    // statements from the gap after the previous rule; clean them.
    const clean = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').split(';').pop().trim().replace(/\s+/g, ' ');
    rules.push({
      selectors: m[1].split(',').map(clean).filter(Boolean),
      body: m[2],
    });
  }
  return rules;
}
// Remove every @media block (brace-matched) to get the base layer.
function stripMedia(src) {
  let out = '';
  let idx = 0;
  for (;;) {
    const at = src.indexOf('@media', idx);
    if (at < 0) { out += src.slice(idx); break; }
    out += src.slice(idx, at);
    let i = src.indexOf('{', at);
    let depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) { i++; break; }
    }
    idx = i;
  }
  return out;
}
const mobileRules = parseRules(mobileInner(css));
const baseRules = parseRules(stripMedia(css));
// A selector can appear in several rules (cascade); static checks
// read the merged bodies, later rules overriding by position.
const mBody = (sel) => mobileRules.filter((r) => r.selectors.includes(sel)).map((r) => r.body).join('\n');
const bBody = (sel) => baseRules.filter((r) => r.selectors.includes(sel)).map((r) => r.body).join('\n');

describe('A8 mobile ergonomics', () => {
  it('the canvas sizes to the dynamic viewport', () => {
    const graph = bBody('#graph');
    assert.ok(graph.includes('height: 100vh'), '100vh fallback stays');
    assert.ok(graph.includes('height: 100dvh'), '100dvh declared');
    assert.ok(graph.indexOf('height: 100vh') < graph.indexOf('height: 100dvh'),
      'dvh comes after the vh fallback so it wins where supported');
  });
  it('buttons and icon buttons reach the 44px floor on mobile', () => {
    assert.ok(mBody('button').includes('min-height: 44px'), 'blanket button rule sets min-height 44px');
    const icon = mBody('.btn-icon');
    assert.ok(icon.includes('min-width: 44px') && icon.includes('min-height: 44px'), '.btn-icon is 44x44 on mobile');
    assert.ok(mBody('.btn-small').includes('min-height: 44px'), '.btn-small reaches 44px tall on mobile');
    const rm = mBody('.file-remove');
    assert.ok(rm.includes('min-width: 44px') && rm.includes('min-height: 44px'), '.file-remove is 44x44 on mobile');
    const ubi = mBody('.u-btn-icon');
    assert.ok(ubi.includes('min-width: 44px') && ubi.includes('min-height: 44px'), '.u-btn-icon (panel close) is 44x44 on mobile');
    assert.ok(mBody('.topbar-actions .btn-primary').includes('44px'), 'topbar primary reaches 44px on mobile');
  });
  it('the ask bar controls reach the floor on mobile', () => {
    for (const sel of ['.askbar-go', '.askbar-close', '.askbar-cite-btn']) {
      assert.ok(mBody(sel).includes('min-height: 44px'), `${sel} reaches 44px tall on mobile`);
    }
    assert.ok(mBody('.askbar-input').includes('min-height: 44px'), '.askbar-input reaches 44px tall on mobile');
  });
  it('desktop density is untouched', () => {
    assert.ok(bBody('.btn').includes('height: 38px'), 'base .btn stays 38px');
    assert.ok(bBody('.btn-small').includes('height: 30px'), 'base .btn-small stays 30px');
    assert.ok(bBody('.btn-icon').includes('width: 38px'), 'base .btn-icon stays 38px wide');
    assert.ok(bBody('.file-remove').includes('width: 28px'), 'base .file-remove stays 28px');
    assert.ok(bBody('.brand-mark').includes('width: 28px'), 'the decorative brand mark stays 28px');
  });
});
