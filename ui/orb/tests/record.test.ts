// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { MspDown, MspRefused } from '../src/data/msp';
import { NOTES_MAX, validatePatch } from '../src/data/validate';
import type { BrainState, Fact } from '../src/data/types';
import { createChanges } from '../src/ui/changes';
import { createPanel } from '../src/ui/panel';
import { buildQueue, summarize } from '../src/ui/summary';
import { BASE, fakeServer } from './helpers/fakeServer';

const make = (srv: ReturnType<typeof fakeServer>) => new HybridSource(new LiveSource(BASE, srv.fetch, 500));
const idOf = (st: BrainState, k: string) => st.facts.find((f) => f.key.includes(k))!;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
afterEach(() => { document.body.replaceChildren(); });

describe('record detail', () => {
  it('live: GET /records/:id gives state, age, date, status and the open question', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(); srv.calls.length = 0;
    const r = (await src.getRecord(idOf(st, 'Sample Three').id))!;
    expect(srv.calls.map((c) => `${c.method} ${c.url.slice(BASE.length)}`)).toEqual(['GET /api/msp/records/client-cl-003']);
    expect(r).toMatchObject({ label: 'CL-003 · Sample Three', state: 'stale', ageDays: 40, lastVerified: '2026-11-24', status: 'active', complianceReviewed: false, notes: null, question: 'CL-003 · Sample Three: please confirm.' });
  });
  it('a fresh record has no open question', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    expect((await src.getRecord(idOf(st, 'Sample One').id))!.question).toBeNull();
  });
  it('backend down: the page is on the mock and the detail comes from the mock', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv), st = await src.loadState(), f = st.facts.find((x) => x.state === 'stale')!;
    const r = (await src.getRecord(f.id))!;
    expect(src.mode).toBe('mock');
    expect(r).toMatchObject({ factId: f.id, label: f.key, state: 'stale', status: 'active', notes: null });
    expect(r.question).toContain(f.key.toLowerCase());
  });
  it('backend dies between loading and opening: says so and switches to the mock', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(); srv.down = true;
    await expect(src.getRecord(st.facts[1]!.id)).rejects.toThrow('Backend offline. Showing sample data.');
    expect(src.mode).toBe('mock');
  });
});

describe('client-side validation mirrors the server', () => {
  const bad = (p: Record<string, unknown>) => { const v = validatePatch(p); return v.ok ? null : v.message; };
  it('blocks unknown, empty, wrong-type, bad date, bad status and oversized, with plain messages', () => {
    expect(bad({ hacked: 1 })).toBe("That field can't be edited.");
    expect(bad({})).toBe('Nothing changed.');
    expect(bad({ notes: '   ' })).toBe("Notes can't be empty.");
    expect(bad({ notes: 'x'.repeat(NOTES_MAX + 1) })).toBe(`Notes are too long (1000 max, you have 1001).`);
    expect(bad({ lastVerified: '' })).toBe("Date can't be empty.");
    expect(bad({ lastVerified: '2026-02-30' })).toBe('Use a date like 2026-12-29.');
    expect(bad({ lastVerified: '30/12/2026' })).toBe('Use a date like 2026-12-29.');
    expect(bad({ complianceReviewed: 'yes' })).toBe('That switch must be on or off.');
    expect(bad({ status: 'gone' })).toBe('Pick active, attention or remediation.');
  });
  it('accepts exactly 1000 characters, a real date, booleans and the three statuses, and trims notes', () => {
    const v = validatePatch({ notes: ` ${'x'.repeat(NOTES_MAX)} `, lastVerified: '2026-12-29', complianceReviewed: false, migrationPlanConfirmed: true, status: 'remediation' });
    expect(v.ok && v.patch).toEqual({ notes: 'x'.repeat(NOTES_MAX), lastVerified: '2026-12-29', complianceReviewed: false, migrationPlanConfirmed: true, status: 'remediation' });
    for (const s of ['active', 'attention', 'remediation']) expect(validatePatch({ status: s }).ok).toBe(true);
  });
  it('an invalid edit never reaches the network', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(); srv.calls.length = 0;
    await expect(src.patchRecord(st.facts[1]!.id, { notes: '' })).rejects.toThrow("Notes can't be empty.");
    await expect(src.patchRecord(st.facts[1]!.id, { lastVerified: 'tomorrow' })).rejects.toThrow('Use a date like 2026-12-29.');
    expect(srv.calls).toHaveLength(0);
  });
});

describe('PATCH success and refetch', () => {
  it('sends only the changed fields to PATCH /records/:id', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(); srv.calls.length = 0;
    await src.patchRecord(idOf(st, 'Sample Three').id, { notes: 'Called the owner', status: 'attention' });
    expect(srv.calls).toEqual([{ url: `${BASE}/api/msp/records/client-cl-003`, method: 'PATCH', body: { notes: 'Called the owner', status: 'attention' } }]);
  });
  it('a date edit that makes the record fresh reconciles strip, queue and changelog after the refetch', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    const r = (await src.patchRecord(idOf(st, 'Sample Two').id, { lastVerified: '2026-12-29' }))!;
    expect([r.state, r.ageDays, r.lastVerified]).toEqual(['fresh', 1, '2026-12-29']);
    srv.calls.length = 0;
    const st2 = await src.loadState(), ch = await src.getHistory(8), sum = summarize(st2);
    expect(srv.calls.map((c) => c.url.slice(BASE.length).split('?')[0]).sort()).toEqual(['/api/msp/changelog', '/api/msp/graph', '/api/msp/questions', '/api/msp/summary']);
    expect([sum.fresh, sum.stale, sum.missing]).toEqual([2, 1, 1]);
    expect(sum.fresh).toBe(src.summary!.fresh);
    expect(buildQueue(st2).map((i) => i.key)).toEqual(['CL-004 · Sample Four', 'CL-003 · Sample Three']);
    expect(ch.map((c) => [c.action, c.detail])).toEqual([['Edited', 'CL-002 · Sample Two']]);
  });
  it('clearing the compliance switch reason drops the missing-info flag but keeps the age flag', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    const r = (await src.patchRecord(idOf(st, 'Sample Three').id, { complianceReviewed: true }))!;
    expect([r.state, r.complianceReviewed]).toEqual(['stale', true]);
  });
  it('the changes list shows an edit with a pencil and an answer with a check', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    await src.answerFact(idOf(st, 'Sample Two').id, 'ok');
    await src.patchRecord(idOf(st, 'Sample Four').id, { status: 'attention' });
    const root = document.createElement('div'); document.body.appendChild(root);
    const c = createChanges(root); c.render(await src.getHistory(8));
    const rows = [...root.querySelectorAll('li')];
    expect(rows.map((r) => r.querySelector('.k')!.textContent)).toEqual(['CL-004 · Sample Four', 'CL-002 · Sample Two']);
    expect(rows.map((r) => r.title.split(' ')[0])).toEqual(['Edited', 'Answered']);
    expect(rows[0]!.querySelector('path')!.getAttribute('d')).not.toBe(rows[1]!.querySelector('path')!.getAttribute('d'));
  });
});

describe('server refusal keeps what was typed', () => {
  it('maps the backend error codes to plain messages', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(), id = idOf(st, 'Sample Two').id;
    // bypass the client check to prove the server messages too
    const live = new LiveSource(BASE, srv.fetch, 500); await live.loadState();
    await expect(live.patchRecord(id, { notes: 'sk-secret-1' })).rejects.toThrowError(new MspRefused('That looks like a secret. Not saved.'));
    expect(src.mode).toBe('live');
  });
  const mount = async (srv: ReturnType<typeof fakeServer>) => {
    const src = make(srv), st = await src.loadState(), root = document.createElement('div'); document.body.appendChild(root);
    const panel = createPanel(root, (id, a) => src.answerFact(id, a) as never, () => {}, { load: (id) => src.getRecord(id), save: (id, p) => src.patchRecord(id, p) });
    const fact: Fact = idOf(st, 'Sample Two'); panel.open(fact, 'q'); await tick(5);
    const $ = (n: string) => root.querySelector<HTMLInputElement>(`[name=${n}]`)!;
    const edit = root.querySelector<HTMLButtonElement>('[data-edit]')!;
    const save = async () => { root.querySelector<HTMLFormElement>('form.ed')!.dispatchEvent(new Event('submit', { cancelable: true })); await tick(5); };
    return { src, root, panel, $, edit, save, note: root.querySelector('.note')!, fact };
  };
  it('a secret in notes is refused by the server: message shown, text still in the field, nothing changed', async () => {
    const t = await mount(fakeServer());
    t.edit.click(); t.$('notes').value = 'token sk-secret-999';
    await t.save();
    expect(t.note.textContent).toBe('That looks like a secret. Not saved.');
    expect(t.$('notes').value).toBe('token sk-secret-999');
    expect((await t.src.getRecord(t.fact.id))!.notes).toBeNull();
  });
  it('an oversized note is stopped on the page with a plain message and stays typed', async () => {
    const srv = fakeServer(), t = await mount(srv); srv.calls.length = 0;
    t.edit.click(); t.$('notes').value = 'x'.repeat(1001);
    await t.save();
    expect(t.note.textContent).toBe('Notes are too long (1000 max, you have 1001).');
    expect(t.$('notes').value).toHaveLength(1001);
    expect(srv.calls).toHaveLength(0);
  });
  it('an empty note, a bad date and no change each get a plain message', async () => {
    const t = await mount(fakeServer());
    t.edit.click(); await t.save();
    expect(t.note.textContent).toBe('Nothing changed.');
    t.$('lastVerified').value = '2026-99-99'; await t.save();
    expect(t.note.textContent).toBe('Use a date like 2026-12-29.');
    expect(t.$('lastVerified').value).toBe('2026-99-99');
  });
  it('backend down on save: offline message, text kept, and the page switches to the mock', async () => {
    const srv = fakeServer(), t = await mount(srv);
    t.edit.click(); t.$('notes').value = 'keep this'; srv.down = true;
    await t.save();
    expect(t.note.textContent).toBe('Backend offline. Showing sample data.');
    expect(t.$('notes').value).toBe('keep this');
    expect(t.src.mode).toBe('mock');
  });
  it('a good save shows before and after and updates the detail line', async () => {
    const t = await mount(fakeServer());
    t.edit.click(); t.$('lastVerified').value = '2026-12-29';
    await t.save();
    expect([...t.note.querySelectorAll('div')].map((d) => d.textContent)).toEqual(['Before: Stale · 36d · 2026-11-24', 'After: Fresh · 1d · 2026-12-29']);
    expect(t.root.querySelector('.st')!.className).toContain('fresh');
  });
  it('freeze locks the forms but leaves the typed text on screen', async () => {
    const t = await mount(fakeServer());
    t.edit.click(); t.$('notes').value = 'mid-edit'; t.panel.freeze('Backend offline. Showing sample data.');
    expect(t.$('notes').disabled).toBe(true); expect(t.$('notes').value).toBe('mid-edit');
    expect(t.edit.disabled).toBe(true);
    expect(t.note.textContent).toBe('Backend offline. Showing sample data.');
  });
});

describe('mock record edit (backend down)', () => {
  it('edits locally with the same rules, and the edit shows in the local changes list', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv), st = await src.loadState(), f = st.facts.find((x) => x.state === 'stale')!;
    const r = (await src.patchRecord(f.id, { lastVerified: new Date().toISOString().slice(0, 10), notes: 'Checked by phone', status: 'attention' }))!;
    expect([r.state, r.notes, r.status]).toEqual(['fresh', 'Checked by phone', 'attention']);
    await expect(src.patchRecord(f.id, { notes: '' })).rejects.toThrow("Notes can't be empty.");
    expect((await src.getHistory(8)).map((h) => [h.action, h.detail])).toEqual([['Edited', f.key]]);
    expect(summarize(await src.loadState()).stale).toBe(6);
  });
  it('unknown ids give nothing', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv); await src.loadState();
    expect(await src.getRecord(9999)).toBeNull();
    expect(await src.patchRecord(9999, { notes: 'x' })).toBeNull();
  });
});
