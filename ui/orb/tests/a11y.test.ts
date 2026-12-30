// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Fact } from '../src/data/types';
import { focusables, summaryText, trapTab, watchCalm } from '../src/ui/a11y';
import { createPanel } from '../src/ui/panel';
import { createQueue } from '../src/ui/queue';
import { createStrip, type StripHandlers } from '../src/ui/strip';
import type { Chip } from '../src/ui/filter';

afterEach(() => { document.body.replaceChildren(); document.documentElement.className = ''; });
const fact: Fact = { id: 1, nodeId: 'n1', region: 'Network', kind: 'client', key: 'CL-002 · Sample Two', value: '2026-11-24', source: 's', daysSinceVerified: 36, state: 'stale' };
const tab = (el: Element, shift = false) => { const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
const record = { load: async () => null, save: async () => null };
const mountPanel = (withRecord = false) => {
  const root = document.createElement('div'); document.body.appendChild(root);
  const opener = document.createElement('button'); opener.textContent = 'opener'; root.appendChild(opener);
  const panel = createPanel(root, async () => null, () => {}, withRecord ? record : undefined);
  return { root, opener, panel, el: root.querySelector<HTMLElement>('.lb-panel')! };
};

describe('panel focus trap', () => {
  it('only reaches visible, enabled controls (the hidden edit form and a disabled edit button are skipped)', () => {
    const t = mountPanel(true); t.panel.open(fact, 'q');
    const names = focusables(t.el).map((n) => n.getAttribute('aria-label'));
    expect(names).toEqual(['Close', 'Your answer', 'Save answer']); // edit button is disabled until the record loads
  });
  it('Tab from the last control wraps to the first, Shift+Tab from the first wraps to the last', () => {
    const t = mountPanel(); t.panel.open(fact, 'q');
    const list = focusables(t.el), first = list[0]!, last = list[list.length - 1]!;
    last.focus(); expect(tab(last).defaultPrevented).toBe(true); expect(document.activeElement).toBe(first);
    expect(tab(first, true).defaultPrevented).toBe(true); expect(document.activeElement).toBe(last);
  });
  it('Tab in the middle is left alone, so the browser moves focus normally', () => {
    const t = mountPanel(); t.panel.open(fact, 'q');
    const mid = focusables(t.el)[1]!; mid.focus();
    expect(tab(mid).defaultPrevented).toBe(false);
  });
  it('trapTab ignores other keys, and pulls focus in when it is outside', () => {
    const t = mountPanel(); t.panel.open(fact, 'q'); t.opener.focus();
    expect(trapTab({ key: 'a', shiftKey: false, preventDefault() {} }, t.el)).toBe(false);
    expect(trapTab({ key: 'Tab', shiftKey: false, preventDefault() {} }, t.el)).toBe(true);
    expect(t.el.contains(document.activeElement)).toBe(true);
  });
});

describe('focus returns to what opened the panel', () => {
  it('Escape returns focus to the opener the caller named (a node or the queue control)', () => {
    const t = mountPanel(); t.panel.open(fact, 'q', () => t.opener);
    expect(t.el.contains(document.activeElement)).toBe(true);
    esc(); expect(t.el.hidden).toBe(true); expect(document.activeElement).toBe(t.opener);
  });
  it('the close button does the same', () => {
    const t = mountPanel(); t.panel.open(fact, 'q', () => t.opener);
    t.el.querySelector<HTMLButtonElement>('[data-x]')!.click();
    expect(document.activeElement).toBe(t.opener);
  });
  it('without a named opener it returns to whatever had focus when the panel opened', () => {
    const t = mountPanel(); t.opener.focus(); t.panel.open(fact, 'q');
    esc(); expect(document.activeElement).toBe(t.opener);
  });
  it('stepping to another record keeps the first way back', () => {
    const t = mountPanel(); t.opener.focus(); t.panel.open(fact, 'q');
    t.panel.open({ ...fact, id: 2, key: 'CL-003' }, 'q2');
    esc(); expect(document.activeElement).toBe(t.opener);
  });
  it('an opener that has gone from the page is skipped without an error', () => {
    const t = mountPanel(); t.panel.open(fact, 'q', () => { const gone = document.createElement('button'); return gone; });
    expect(() => esc()).not.toThrow();
  });
  it('Escape in the search field does not close the panel behind it', () => {
    const t = mountPanel(); t.panel.open(fact, 'q');
    const s = document.createElement('input'); s.dataset['search'] = '1'; document.body.appendChild(s);
    s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(t.el.hidden).toBe(false);
  });
});

describe('aria-live summary', () => {
  const mount = () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const h: StripHandlers = { onToken: () => true, onQueue() {}, onRetry() {}, onChanges() {}, onChip() {}, onQuery() {} };
    const strip = createStrip(root, h);
    const sum = { fresh: 8, stale: 7, missing: 3, alarm: 1, total: 19 };
    const view = (over = {}) => strip.update({ counts: sum, base: sum, open: 11, queueOpen: false, changesOpen: false, chips: new Set<Chip>(), ...over });
    return { root, strip, view, sum, region: () => root.querySelector<HTMLElement>('[role=status][aria-live=polite]')! };
  };
  it('is a polite, atomic status region that sighted users never see', () => {
    const t = mount();
    expect([t.region().getAttribute('aria-live'), t.region().getAttribute('aria-atomic')]).toEqual(['polite', 'true']);
    expect(t.region().style.overflow).toBe('hidden'); expect(t.region().style.width).toBe('1px');
  });
  it('says the counts, and live or sample data', () => {
    const t = mount(); t.view();
    expect(t.region().textContent).toBe('8 fresh, 7 stale, 3 missing, 1 flagged. Sample data.');
    t.strip.setMode('live'); t.strip.setHealth({ kind: 'ok', uptimeSeconds: 7260, records: 10 });
    expect(t.region().textContent).toBe('8 fresh, 7 stale, 3 missing, 1 flagged. Live data. Healthy, up 2h.');
  });
  it('updates when a count changes (an answer clears a flag)', () => {
    const t = mount(); t.view();
    const after = { fresh: 9, stale: 6, missing: 3, alarm: 1, total: 19 };
    t.view({ counts: after, base: after });
    expect(t.region().textContent).toContain('9 fresh, 6 stale');
  });
  it('mentions a filter, and reports health problems in words', () => {
    const t = mount(); t.strip.setMode('live');
    t.view({ counts: { fresh: 0, stale: 2, missing: 0, alarm: 0, total: 2 } });
    expect(t.region().textContent).toContain('Showing 2 of 19');
    t.strip.setHealth({ kind: 'down', uptimeSeconds: null, records: null });
    expect(t.region().textContent).toContain('Backend not healthy');
  });
  it('does not touch the region when nothing changed, so a repeated health poll is not re-announced', () => {
    const t = mount(); t.strip.setMode('live'); t.view(); t.strip.setHealth({ kind: 'ok', uptimeSeconds: 7260, records: 10 });
    const node = t.region().firstChild; let mutations = 0;
    new MutationObserver(() => { mutations++; }).observe(t.region(), { childList: true, characterData: true, subtree: true });
    t.strip.setHealth({ kind: 'ok', uptimeSeconds: 7270, records: 10 }); t.view();
    expect(t.region().firstChild).toBe(node);
    return new Promise<void>((r) => setTimeout(() => { expect(mutations).toBe(0); r(); }, 0));
  });
  it('summaryText is one short sentence with no markup', () => {
    const s = { fresh: 19, stale: 0, missing: 0, alarm: 0, total: 19 };
    expect(summaryText(s, s, 'mock', null)).toBe('19 fresh, 0 stale, 0 missing. Sample data.');
  });
});

describe('focus rings and the strip on a small screen', () => {
  it('chrome controls get a visible ring; the search and token rows show one while they hold focus', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    createStrip(root, { onToken: () => true, onQueue() {}, onRetry() {}, onChanges() {}, onChip() {}, onQuery() {} });
    const css = [...root.querySelectorAll('style')].map((s) => s.textContent).join('');
    expect(css).toContain('.lb-strip button:focus-visible');
    expect(css).toContain('outline:2px solid');
    expect(css).toContain('.lb-field:focus-within');
    expect(root.querySelectorAll('.lb-field')).toHaveLength(2);
  });
  it('the queue and changes list open just under the strip, whatever height it has', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    createStrip(root, { onToken: () => true, onQueue() {}, onRetry() {}, onChanges() {}, onChip() {}, onQuery() {} });
    expect(root.style.getPropertyValue('--lb-top')).toMatch(/^\d+px$/);
    createQueue(root, () => {});
    expect(root.querySelector('style:last-of-type')!.textContent).toContain('top:var(--lb-top,64px)');
  });
  it('panel, queue, changes and strip all have a narrow-screen rule', () => {
    for (const f of ['panel', 'queue', 'changes', 'strip']) expect(readFileSync(`src/ui/${f}.ts`, 'utf8')).toContain('max-width:560px');
    expect(readFileSync('src/ui/panel.ts', 'utf8')).toMatch(/max-width:560px\)\{\.lb-panel\{z-index:5;left:8px;right:8px;top:auto;bottom:8px/);
  });
});

describe('reduced motion', () => {
  const fakeMq = (matches: boolean) => { const l: Array<() => void> = []; const mq = { matches, addEventListener: (_: string, f: () => void) => { l.push(f); }, removeEventListener() {} } as unknown as MediaQueryList; return { mq, flip: (v: boolean) => { (mq as { matches: boolean }).matches = v; l.forEach((f) => f()); } }; };
  it('puts a lb-calm class on the page when the user asks for less motion, and takes it off again', () => {
    const root = document.createElement('div'), m = fakeMq(true), w = watchCalm(root, m.mq);
    expect([root.classList.contains('lb-calm'), root.dataset['calm'], w.isCalm()]).toEqual([true, 'true', true]);
    m.flip(false); expect([root.classList.contains('lb-calm'), root.dataset['calm']]).toEqual([false, 'false']);
    m.flip(true); expect(root.classList.contains('lb-calm')).toBe(true);
  });
  it('is off when the browser cannot say', () => {
    const root = document.createElement('div'); watchCalm(root, null);
    expect(root.classList.contains('lb-calm')).toBe(false);
  });
  it('the page CSS goes still under lb-calm and under the media query, and nothing moves layout', () => {
    for (const f of ['panel', 'queue', 'changes']) { const s = readFileSync(`src/ui/${f}.ts`, 'utf8'); expect(s).toContain('prefers-reduced-motion'); expect(s).toMatch(/\.lb-calm \.lb-\w+\{animation:none\}/); }
    const orb = readFileSync('src/scene/orb.ts', 'utf8');
    expect(orb).toContain('.lb-calm .lb-mark');
    expect(orb).toContain("r.visible = !still.matches");           // ripples off
    expect(orb).toContain('const pulse = still.matches ? 0');      // heart beat off
    expect(orb).toContain('if (!still.matches && !hold && !hover) yaw'); // idle turn off
  });
  it('the calm rules only touch motion: no width, height, margin or position inside them', () => {
    const rules = [...readFileSync('src/ui/strip.ts', 'utf8').matchAll(/\.lb-calm [^{]+\{([^}]*)\}/g)].map((m) => m[1]!);
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r).toMatch(/^(transition|animation):none(!important)?(;(transition|animation):none(!important)?)?$/);
  });
});
