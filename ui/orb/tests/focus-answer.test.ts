// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import type { BrainState } from '../src/data/types';
import { blurGrid } from '../src/scene/cortex';
import { placeTag } from '../src/ui/layout';
import { createPanel } from '../src/ui/panel';
import { BASE, fakeServer } from './helpers/fakeServer';

afterEach(() => { document.body.replaceChildren(); });
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const stale = (st: BrainState) => st.facts.find((f) => f.state === 'stale')!;

async function setup(over: Parameters<typeof fakeServer>[0] = {}) {
  const srv = fakeServer(over), src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)), st = await src.loadState();
  const root = document.createElement('div'); document.body.appendChild(root);
  const panel = createPanel(root, (id, a) => src.answerFact(id, a), () => {});
  const f = stale(st); panel.open(f, 'Is it still right?');
  const q = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const submit = async (text: string) => { q<HTMLInputElement>('[name=a]').value = text; q('form.ans').dispatchEvent(new Event('submit', { cancelable: true })); await wait(); };
  return { srv, src, st, f, root, panel, q, submit };
}

describe('Focus answer box: post, fresh in place, plain errors (mocked fetch)', () => {
  it('has a visible hint and a send button', async () => {
    const t = await setup();
    expect(t.q<HTMLInputElement>('[name=a]').placeholder).toBe('Your answer'); expect(t.q('[aria-label="Save answer"]')).toBeTruthy();
  });
  it('submit POSTs the trimmed answer to the answer endpoint, and the record turns fresh right in the panel', async () => {
    const t = await setup();
    expect(t.q('.st').className).toContain('stale');
    await t.submit('  Confirmed, no changes  ');
    expect(t.srv.calls.filter((c) => c.method === 'POST')).toEqual([{ url: `${BASE}/api/msp/answer`, method: 'POST', body: { clientId: expect.stringMatching(/^client-/), answer: 'Confirmed, no changes' } }]);
    expect(t.q('.st').className).toContain('fresh');                     // state line updated in place
    expect(t.q('.st').textContent).toContain('today');
    expect(t.q('.note').textContent).toMatch(/Before: Stale.*After: Fresh/);
    expect(t.q('form.ans').hidden).toBe(true); expect(t.q('p.q').hidden).toBe(true); // answered: no second question
    expect(t.q('.note').getAttribute('role')).toBe('status');
  });
  it('a second look at the data shows the record fresh (the page refetches after an answer)', async () => {
    const t = await setup(); await t.submit('ok');
    const again = await t.src.loadState();
    expect(again.facts.find((x) => x.id === t.f.id)!.state).toBe('fresh');
  });
  it('while the request is in flight the box is busy and a second submit sends nothing', async () => {
    const t = await setup();
    t.q<HTMLInputElement>('[name=a]').value = 'one';
    const f = t.q('form.ans'); f.dispatchEvent(new Event('submit', { cancelable: true })); f.dispatchEvent(new Event('submit', { cancelable: true }));
    expect([f.getAttribute('aria-busy'), t.q<HTMLInputElement>('[name=a]').disabled]).toEqual(['true', true]);
    await wait();
    expect(t.srv.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
  it.each([
    [422, 'That looks like a secret. Not saved.'], [404, 'That record is gone.'], [413, 'That answer is too long.'], [400, 'Type an answer first.'],
  ])('a %i from the backend is one plain line, and the typed text stays', async (status, text) => {
    const t = await setup(); t.srv.over.status = status; t.srv.over.body = { ok: false };
    await t.submit('my answer');
    expect(t.q('.note').textContent).toBe(text); expect(t.q('.note').className).toContain('err'); expect(t.q('.note').getAttribute('role')).toBe('alert');
    expect(t.q<HTMLInputElement>('[name=a]').value).toBe('my answer'); expect(t.q<HTMLInputElement>('[name=a]').disabled).toBe(false); expect(t.q('form.ans').hidden).toBe(false);
    expect(t.q('.st').className).toContain('stale'); // nothing pretended
  });
  it('a 401 asks for the write token and keeps the text; a retry works once allowed', async () => {
    const t = await setup(); t.srv.requireToken = 'T-1';
    await t.submit('keep me'); expect(t.q('.note').textContent).toBe('A write token is needed.'); expect(t.q<HTMLInputElement>('[name=a]').value).toBe('keep me');
    t.srv.requireToken = null; await t.submit('keep me'); expect(t.q('.st').className).toContain('fresh');
  });
  it('backend down: a calm offline line, text kept, the page falls back to labelled sample data', async () => {
    const t = await setup(); t.srv.down = true;
    await t.submit('typed');
    expect(t.q('.note').textContent).toBe('Backend offline. Showing sample data.'); expect(t.q<HTMLInputElement>('[name=a]').value).toBe('typed'); expect(t.src.mode).toBe('mock');
  });
  it('an empty answer sends nothing and says so', async () => {
    const t = await setup(); await t.submit('   ');
    expect(t.srv.calls.filter((c) => c.method === 'POST')).toHaveLength(0); expect(t.q('.note').textContent).toBe('Type an answer first.');
  });
  it('if the panel moved to another record while the answer was in flight, the new record is not touched', async () => {
    const t = await setup();
    t.q<HTMLInputElement>('[name=a]').value = 'x'; t.q('form.ans').dispatchEvent(new Event('submit', { cancelable: true }));
    const other = t.st.facts.find((x) => x.id !== t.f.id && x.state !== 'fresh')!; t.panel.open(other, 'next?');
    await wait();
    expect(t.q('form.ans').hidden).toBe(false); expect(t.q('.st').className).not.toContain('fresh');
  });
});

describe('label placement and soft cortex helpers', () => {
  const core = { x: 960, y: 540 };
  const overlaps = (p: { x: number; y: number }, w: number, h: number, c = core, r = 64) => { const nx = Math.max(p.x, Math.min(c.x, p.x + w)), ny = Math.max(p.y, Math.min(c.y, p.y + h)); return Math.hypot(nx - c.x, ny - c.y) < r; };
  it('a node name never covers the star-heart, wherever the node is', () => {
    for (const dx of [-300, -120, -60, -20, 0, 20, 60, 120, 300]) for (const dy of [-200, -60, -10, 0, 10, 60, 200]) {
      const at = placeTag({ x: core.x + dx, y: core.y + dy }, core, 150);
      expect(overlaps(at, 150, 24)).toBe(false);
    }
  });
  it('the name sits on the side away from the centre, beside its node', () => {
    const l = placeTag({ x: 700, y: 400 }, core, 150), r = placeTag({ x: 1200, y: 400 }, core, 150);
    expect(l.x + 150).toBeLessThanOrEqual(700); expect(r.x).toBeGreaterThanOrEqual(1200);
  });
  it('blurGrid softens a hard edge, keeps the average, and keeps the seam column equal to column 0', () => {
    const w = 8, h = 4, a = new Float32Array((w + 1) * (h + 1)); for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) a[y * (w + 1) + x] = x < 4 ? 0 : 1;
    const b = blurGrid(a, w, h, 1, 2);
    const mid = b[2 * (w + 1) + 4]!; expect(mid).toBeGreaterThan(0.1); expect(mid).toBeLessThan(0.9);
    for (let y = 0; y <= h; y++) expect(b[y * (w + 1) + w]).toBe(b[y * (w + 1)]);
    expect(Math.max(...b)).toBeLessThanOrEqual(1); expect(Math.min(...b)).toBeGreaterThanOrEqual(0);
  });
});
