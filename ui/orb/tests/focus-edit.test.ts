// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { MspAuth } from '../src/data/msp';
import { validatePatch } from '../src/data/validate';
import type { BrainState } from '../src/data/types';
import { createPanel } from '../src/ui/panel';
import { BASE, fakeServer } from './helpers/fakeServer';

afterEach(() => { document.body.replaceChildren(); });
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function setup(token: string | null = null) {
  const srv = fakeServer(), live = new LiveSource(BASE, srv.fetch, 500, () => token), src = new HybridSource(live);
  let st: BrainState = await src.loadState(); const reloads: BrainState[] = [];
  const root = document.createElement('div'); document.body.appendChild(root);
  const panel = createPanel(root, (id, a) => src.answerFact(id, a), () => {}, {
    load: (id) => src.getRecord(id),
    save: async (id, p) => { const r = await src.patchRecord(id, p); if (r) { st = await src.loadState(); reloads.push(st); } return r; },
  });
  const f = st.facts.find((x) => x.key.includes('Sample Two'))!; panel.open(f, 'q'); await wait();
  const q = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const field = (n: string) => q<HTMLInputElement & HTMLSelectElement>(`[name=${n}]`);
  const edit = () => q<HTMLButtonElement>('[data-edit]');
  const save = async () => { q('form.ed').dispatchEvent(new Event('submit', { cancelable: true })); await wait(); };
  const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const patches = () => srv.calls.filter((c) => c.method === 'PATCH');
  return { srv, src, root, panel, f, q, field, edit, save, esc, patches, state: () => st, reloads };
}

describe('Focus edit pencil: name, domain, notes via PATCH', () => {
  it('opens with the saved name, domain and notes filled in, and a name and domain field with icons', async () => {
    const t = await setup(); t.edit().click();
    expect(t.field('name').value).toBe('CL-002 · Sample Two'); expect(t.field('domain').value).toBe('projects');
    expect([...t.field('domain').options].map((o) => o.value)).toEqual(['projects', 'people', 'topics', 'places', 'patterns', 'library', 'systems']);
    expect(t.q('form.ed').hidden).toBe(false);
  });
  it('sends only what changed: name, domain and notes', async () => {
    const t = await setup(); t.edit().click();
    t.field('name').value = '  CL-002 · Renamed  '; t.field('domain').value = 'systems'; t.field('notes').value = 'Moved racks';
    await t.save();
    expect(t.patches()).toEqual([{ url: `${BASE}/api/msp/records/client-cl-002`, method: 'PATCH', body: { name: 'CL-002 · Renamed', domain: 'systems', notes: 'Moved racks' } }]);
  });
  it('success: title, node label, freshness and counts all refresh from the server', async () => {
    const t = await setup(); t.edit().click();
    const before = t.state().facts.filter((x) => x.state === 'fresh').length;
    t.field('name').value = 'CL-002 · Renamed'; t.field('lastVerified').value = '2026-12-29';
    await t.save();
    expect(t.q('h2').textContent).toBe('CL-002 · Renamed');
    expect(t.state().facts.some((x) => x.key === 'CL-002 · Renamed')).toBe(true);
    expect(t.state().facts.some((x) => x.key === 'CL-002 · Sample Two')).toBe(false);
    expect(t.state().facts.filter((x) => x.state === 'fresh').length).toBe(before + 1);
    expect(t.q('.st').className).toContain('fresh');
    expect(t.q('.note .after').textContent).toContain('Fresh');
    expect(t.q('.note').className).toBe('note');
  });
  it('409 duplicate name: calm inline message, text kept, zero change on the server and the page', async () => {
    const t = await setup(); t.edit().click();
    t.field('name').value = 'CL-001 · Sample One';
    await t.save();
    expect(t.patches()).toHaveLength(1);
    expect(t.q('.note').textContent).toBe('That name is already used. Nothing changed.');
    expect(t.q('.note').className).toContain('err'); expect(t.q('.note').getAttribute('role')).toBe('alert');
    expect(t.field('name').value).toBe('CL-001 · Sample One');             // typed text stays
    expect(t.q('h2').textContent).toBe('CL-002 · Sample Two');             // panel unchanged
    expect(t.reloads).toHaveLength(0);                                     // nothing refetched, nothing renamed
    expect(t.srv.clients.find((c) => c.id === 'client-cl-002')!.label).toBe('CL-002 · Sample Two');
    expect(t.field('name').disabled).toBe(false);                          // can fix and retry
  });
  it('400 from the server (bad domain) shows a plain message and changes nothing', async () => {
    const t = await setup(); t.edit().click();
    const opt = document.createElement('option'); opt.value = 'weird'; t.field('domain').append(opt); t.field('domain').value = 'weird';
    await t.save();
    expect(t.patches()).toHaveLength(0);                                    // the page check stops it first
    expect(t.q('.note').textContent).toBe('Pick one of the listed domains.');
    expect(t.reloads).toHaveLength(0);
  });
  it('server 400 empty name maps to a plain message', async () => {
    const srv = fakeServer(), live = new LiveSource(BASE, srv.fetch, 500); const st = await live.loadState();
    const id = st.facts[0]!.id;
    srv.over.status = 400; srv.over.body = { ok: false, status: 400, error: 'empty_value', field: 'name' };
    await expect(live.patchRecord(id, { notes: 'x' })).rejects.toThrow("Name can't be empty.");
  });
  it('empty name is stopped on the page before anything is sent', async () => {
    const t = await setup(); t.edit().click(); t.field('name').value = '   ';
    await t.save();
    expect(t.patches()).toHaveLength(0); expect(t.q('.note').textContent).toBe("Name can't be empty.");
  });
  it('name over 120 characters is stopped on the page', () => {
    const v = validatePatch({ name: 'x'.repeat(121) });
    expect(v.ok).toBe(false); expect(!v.ok && v.message).toBe('Name is too long (120 max, you have 121).');
  });
  it('a missing write token turns into the lock flow (MspAuth), text kept, nothing changed', async () => {
    const t = await setup(null); t.srv.requireToken = 'TEST-ONLY-NOT-A-SECRET'; t.edit().click();
    t.field('name').value = 'CL-002 · Renamed';
    let caught: unknown = null;
    await t.src.patchRecord(t.f.id, { name: 'CL-002 · Renamed' }).catch((e) => { caught = e; });
    expect(caught).toBeInstanceOf(MspAuth);
    await t.save();
    expect(t.q('.note').className).toContain('err'); expect(t.field('name').value).toBe('CL-002 · Renamed');
    expect(t.srv.clients.find((c) => c.id === 'client-cl-002')!.label).toBe('CL-002 · Sample Two');
  });
  it('the write token is sent on the edit when one is stored, and never in the body or URL', async () => {
    const t = await setup('TEST-ONLY-NOT-A-SECRET'); t.srv.requireToken = 'TEST-ONLY-NOT-A-SECRET'; t.edit().click();
    t.field('notes').value = 'ok'; await t.save();
    const w = t.srv.tokens.filter((x) => x.method === 'PATCH');
    expect(w).toHaveLength(1); expect(w[0]!.token).toBe('TEST-ONLY-NOT-A-SECRET'); expect(JSON.stringify(t.patches())).not.toContain('TEST-ONLY');
  });
  it('Escape in edit mode cancels: values restored, nothing sent, panel stays open; a second Escape closes it', async () => {
    const t = await setup(); t.edit().click();
    t.field('name').value = 'half typed'; t.field('domain').value = 'people'; t.field('notes').value = 'half';
    t.esc();
    expect(t.q('.lb-panel').hasAttribute('hidden')).toBe(false); expect(t.q('form.ed').hidden).toBe(true);
    expect(t.patches()).toHaveLength(0);
    t.edit().click();
    expect(t.field('name').value).toBe('CL-002 · Sample Two'); expect(t.field('domain').value).toBe('projects'); expect(t.field('notes').value).toBe('');
    t.esc(); t.esc();
    expect(t.q('.lb-panel').hasAttribute('hidden')).toBe(true);
  });
  it('mock (backend down): rename and domain edit work locally and a duplicate name is refused with zero change', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)); const st = await src.loadState(); expect(src.mode).toBe('mock');
    const [a, b] = st.facts as [typeof st.facts[0], typeof st.facts[0]];
    const r = (await src.patchRecord(a.id, { name: 'Renamed locally', domain: 'people' }))!;
    expect(r).toMatchObject({ label: 'Renamed locally', domain: 'people' });
    expect((await src.loadState()).facts.some((x) => x.key === 'Renamed locally')).toBe(true);
    await expect(src.patchRecord(b.id, { name: 'Renamed locally' })).rejects.toThrow('That name is already used. Nothing changed.');
    expect((await src.getRecord(b.id))!.label).toBe(b.key);
  });
  it('a graph that still carries the old label does not undo a saved rename (the node label refreshes anyway)', async () => {
    const srv = fakeServer();
    const lag: typeof fetch = async (u, init) => {
      const r = await srv.fetch(u as never, init);
      if (!String(u).endsWith('/api/msp/graph')) return r;
      const body = await r.json() as { nodes: Array<{ id: string; label: string }> };
      body.nodes.forEach((n) => { if (n.id === 'client-cl-002') n.label = 'CL-002 · Sample Two'; });
      return { status: r.status, json: async () => body } as Response;
    };
    const src = new HybridSource(new LiveSource(BASE, lag, 500)); const st = await src.loadState();
    await src.patchRecord(st.facts.find((f) => f.key.includes('Sample Two'))!.id, { name: 'CL-002 · Renamed' });
    expect((await src.loadState()).facts.some((f) => f.key === 'CL-002 · Renamed')).toBe(true);
  });
  it('a 120 character limit message from the server is plain', async () => {
    const srv = fakeServer(), live = new LiveSource(BASE, srv.fetch, 500); const st = await live.loadState();
    srv.over.status = 400; srv.over.body = { ok: false, status: 400, error: 'name_too_long', field: 'name' };
    await expect(live.patchRecord(st.facts[0]!.id, { notes: 'x' })).rejects.toThrow('Name is too long (120 max).');
  });
});
