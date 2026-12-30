// @vitest-environment jsdom
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { MspAuth, parseHealth } from '../src/data/msp';
import { createTokenStore } from '../src/data/token';
import type { Fact } from '../src/data/types';
import { createPanel } from '../src/ui/panel';
import { createStrip, type StripHandlers } from '../src/ui/strip';
import { BASE, fakeServer } from './helpers/fakeServer';

const SECRET = 'TEST-ONLY-NOT-A-SECRET';
afterEach(() => { document.body.replaceChildren(); sessionStorage.clear(); vi.restoreAllMocks(); });
const make = (srv: ReturnType<typeof fakeServer>, token: () => string | null) => new HybridSource(new LiveSource(BASE, srv.fetch, 500, token));
const stale = (st: { facts: Fact[] }) => st.facts.find((f) => f.state === 'stale')!;

describe('token store', () => {
  it('keeps the token in sessionStorage only, never localStorage', () => {
    const t = createTokenStore(); t.set(SECRET);
    expect(sessionStorage.length).toBe(1); expect(localStorage.length).toBe(0);
    expect(t.get()).toBe(SECRET); expect(t.has()).toBe(true);
    t.clear();
    expect(t.get()).toBeNull(); expect(sessionStorage.length).toBe(0);
  });
  it('trims, and refuses empty, multi-line and oversized values', () => {
    const t = createTokenStore();
    expect(t.set('  abc  ')).toBe(true); expect(t.get()).toBe('abc');
    for (const bad of ['', '   ', 'a\nb', 'x'.repeat(513)]) expect(t.set(bad)).toBe(false);
    expect(t.get()).toBe('abc');
  });
  it('falls back to memory when storage is unavailable, and still clears', () => {
    const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } } as unknown as Storage;
    const t = createTokenStore(broken); expect(t.set('mem')).toBe(true); expect(t.get()).toBe('mem');
    t.clear(); expect(t.get()).toBeNull();
  });
});

describe('x-msp-write-token header', () => {
  it('is sent on POST /answer and PATCH /records/:id when a token is stored', async () => {
    const srv = fakeServer(), tok = createTokenStore(); tok.set(SECRET);
    const src = make(srv, () => tok.get()), st = await src.loadState(), f = st.facts.filter((x) => x.state === 'stale');
    await src.answerFact(f[0]!.id, 'ok'); await src.patchRecord(f[1]!.id, { notes: 'n' });
    expect(srv.tokens.map((t) => [t.method, t.url.split('/').slice(0, 4).join('/'), t.token])).toEqual([['POST', '/api/msp/answer', SECRET], ['PATCH', '/api/msp/records/client-cl-003', SECRET]].map((r) => [r[0], (r[1] as string).split('/').slice(0, 4).join('/'), r[2]]));
    expect(srv.tokens.every((t) => t.contentType === 'application/json')).toBe(true);
  });
  it('is absent when no token is stored', async () => {
    const srv = fakeServer(), src = make(srv, () => null), st = await src.loadState();
    await src.answerFact(stale(st).id, 'ok');
    expect(srv.tokens).toHaveLength(1); expect(srv.tokens[0]!.token).toBeNull();
  });
  it('is never sent on reads, and never appears in a URL', async () => {
    const srv = fakeServer(), tok = createTokenStore(); tok.set(SECRET);
    const src = make(srv, () => tok.get()); const st = await src.loadState();
    await src.getRecord(st.facts[1]!.id); await src.getHistory(8); await src.searchRecords('x'); await src.getHealth();
    expect(srv.tokens).toHaveLength(0);
    expect(srv.calls.every((c) => !c.url.includes(SECRET))).toBe(true);
  });
  it('clearing the token stops the header on the next write', async () => {
    const srv = fakeServer(), tok = createTokenStore(); tok.set(SECRET);
    const src = make(srv, () => tok.get()), st = await src.loadState(), f = st.facts.filter((x) => x.state === 'stale');
    await src.answerFact(f[0]!.id, 'one'); tok.clear(); await src.answerFact(f[1]!.id, 'two');
    expect(srv.tokens.map((t) => t.token)).toEqual([SECRET, null]);
  });
  it('a token that is set after the page loaded is used without a reload', async () => {
    const srv = fakeServer(), tok = createTokenStore();
    const src = make(srv, () => tok.get()), st = await src.loadState(), f = st.facts.filter((x) => x.state === 'stale');
    await src.answerFact(f[0]!.id, 'one'); tok.set(SECRET); await src.answerFact(f[1]!.id, 'two');
    expect(srv.tokens.map((t) => t.token)).toEqual([null, SECRET]);
  });
});

describe('401: token needed', () => {
  it('missing token: MspAuth "A write token is needed." and the page stays live', async () => {
    const srv = fakeServer(); srv.requireToken = SECRET;
    const src = make(srv, () => null), st = await src.loadState();
    await expect(src.answerFact(stale(st).id, 'ok')).rejects.toThrowError(new MspAuth(false));
    await expect(src.patchRecord(stale(st).id, { notes: 'x' })).rejects.toThrow('A write token is needed.');
    expect(src.mode).toBe('live');
  });
  it('wrong token: "That write token was not accepted." and the message never contains the token', async () => {
    const srv = fakeServer(); srv.requireToken = SECRET;
    const src = make(srv, () => 'wrong-value-123'), st = await src.loadState();
    const err = await src.answerFact(stale(st).id, 'ok').catch((e) => e as MspAuth);
    expect(err).toBeInstanceOf(MspAuth); expect((err as MspAuth).rejected).toBe(true);
    expect((err as MspAuth).message).toBe('That write token was not accepted.');
    expect((err as MspAuth).message).not.toContain('wrong-value-123');
  });
  it('the right token works', async () => {
    const srv = fakeServer(); srv.requireToken = SECRET;
    const src = make(srv, () => SECRET), st = await src.loadState();
    expect((await src.answerFact(stale(st).id, 'ok'))!.after.state).toBe('fresh');
  });
  it('a 401 keeps the typed text in the answer box and in the edit fields, with the short message', async () => {
    const srv = fakeServer(); srv.requireToken = SECRET;
    const src = make(srv, () => null), st = await src.loadState(), root = document.createElement('div'); document.body.appendChild(root);
    const panel = createPanel(root, (id, a) => src.answerFact(id, a) as never, () => {}, { load: (id) => src.getRecord(id), save: (id, p) => src.patchRecord(id, p) });
    panel.open(stale(st), 'q'); await new Promise((r) => setTimeout(r, 5));
    const note = root.querySelector('.note')!, wait = () => new Promise((r) => setTimeout(r, 5));
    const ans = root.querySelector<HTMLInputElement>('[name=a]')!; ans.value = 'my typed answer';
    root.querySelector('form.ans')!.dispatchEvent(new Event('submit', { cancelable: true })); await wait();
    expect(note.textContent).toBe('A write token is needed.'); expect(ans.value).toBe('my typed answer');
    root.querySelector<HTMLButtonElement>('[data-edit]')!.click();
    const nt = root.querySelector<HTMLInputElement>('[name=notes]')!; nt.value = 'my typed note';
    root.querySelector('form.ed')!.dispatchEvent(new Event('submit', { cancelable: true })); await wait();
    expect(note.textContent).toBe('A write token is needed.'); expect(nt.value).toBe('my typed note');
  });
  it('mock mode never asks for a token and never sends one', async () => {
    const srv = fakeServer(); srv.down = true; srv.requireToken = SECRET;
    const src = make(srv, () => null), st = await src.loadState();
    const res = await src.answerFact(stale(st).id, 'ok');
    expect(res!.after.state).toBe('fresh'); expect(src.mode).toBe('mock');
  });
  it('health from the live fake says whether the server wants a token', async () => {
    const off = fakeServer(); off.health = 'ok';
    const a = make(off, () => null); await a.loadState(); expect((await a.getHealth()).writeAuth).toBe(false);
    const on = fakeServer(); on.health = 'ok'; on.requireToken = SECRET;
    const b = make(on, () => null); await b.loadState(); expect((await b.getHealth()).writeAuth).toBe(true);
  });
  it('health tells whether the server wants a token', () => {
    expect(parseHealth({ ok: true, writeAuth: 'enabled' }).writeAuth).toBe(true);
    expect(parseHealth({ ok: true, writeAuth: 'disabled' }).writeAuth).toBe(false);
    expect(parseHealth({ ok: true, writeAuth: true }).writeAuth).toBe(true);
    expect(parseHealth({ ok: true, writeAuth: 'maybe' }).writeAuth).toBeNull();
    expect(parseHealth({ ok: true }).writeAuth).toBeNull();
  });
});

describe('lock control', () => {
  const mount = () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const saved: Array<string | null> = []; let accept = true;
    const h: StripHandlers = { onToken: (t) => { if (t !== null && !accept) return false; saved.push(t); return true; }, onQueue() {}, onRetry() {}, onChanges() {}, onChip() {}, onQuery() {} };
    const strip = createStrip(root, h);
    return { root, strip, saved, reject: () => { accept = false; }, lock: () => root.querySelector<HTMLButtonElement>('[data-lock]')!, field: () => root.querySelector<HTMLInputElement>('[data-token]')! };
  };
  it('is hidden on the mock, and each state has its own quiet title', () => {
    const t = mount(); expect(t.lock().hidden).toBe(true);
    const titles: Record<string, string> = { none: 'Write token: none', set: 'Write token set', needed: 'The server needs a write token', rejected: 'Write token not accepted' };
    for (const [s, title] of Object.entries(titles)) { t.strip.setLock(s as never); expect([t.lock().hidden, t.lock().title, t.lock().getAttribute('aria-label')]).toEqual([false, title, title]); }
    t.strip.setLock('hidden'); expect(t.lock().hidden).toBe(true);
  });
  it('the field is password-style, hidden until the lock is clicked, with autofill off', () => {
    const t = mount(); t.strip.setLock('none');
    expect(t.field().type).toBe('password'); expect(t.field().autocomplete).toBe('off'); expect(t.field().parentElement!.style.display).toBe('none');
    t.lock().click(); expect(t.field().parentElement!.style.display).toBe('flex');
  });
  it('Enter saves, then the field is emptied and closed so the token does not stay in the page', () => {
    const t = mount(); t.strip.setLock('none'); t.lock().click();
    t.field().value = SECRET; t.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(t.saved).toEqual([SECRET]); expect(t.field().value).toBe(''); expect(t.field().parentElement!.style.display).toBe('none');
    expect(document.body.innerHTML).not.toContain(SECRET);
  });
  it('an empty or refused value does not close the field and is marked invalid', () => {
    const t = mount(); t.strip.setLock('none'); t.lock().click();
    t.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(t.field().getAttribute('aria-invalid')).toBe('true'); expect(t.saved).toEqual([]);
    t.reject(); t.field().value = 'x'; t.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(t.field().parentElement!.style.display).toBe('flex');
  });
  it('the remove button clears the token; Escape closes the field and empties it', () => {
    const t = mount(); t.strip.setLock('set'); t.lock().click();
    t.root.querySelector<HTMLButtonElement>('[aria-label="Remove token"]')!.click();
    expect(t.saved).toEqual([null]);
    t.lock().click(); t.field().value = 'half'; t.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect([t.field().value, t.field().parentElement!.style.display]).toEqual(['', 'none']);
  });
  it('focusLock moves focus to the lock button', () => {
    const t = mount(); t.strip.setLock('needed'); t.strip.focusLock();
    expect(document.activeElement).toBe(t.lock());
  });
});

describe('the token is nowhere it should not be', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n: string) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('source: no console output, localStorage or cookies; sessionStorage only in token.ts; the header name only in LiveSource', () => {
    const files = walk('src').filter((f) => f.endsWith('.ts'));
    for (const f of files) {
      const txt = readFileSync(f, 'utf8');
      expect([f, /console\./.test(txt)]).toEqual([f, false]);
      expect([f, /localStorage|document\.cookie/.test(txt)]).toEqual([f, false]);
      expect([f, /sessionStorage/.test(txt)]).toEqual([f, f.endsWith('token.ts')]);
      expect([f, /x-msp-write-token/.test(txt)]).toEqual([f, f.endsWith('LiveSource.ts')]);
    }
  });
  it.skipIf(!existsSync('dist/index.html'))('the build holds no token value (only the header name and the storage key)', () => {
    const dist = readFileSync('dist/index.html', 'utf8');
    expect(dist).not.toContain(SECRET);
    expect(dist.match(/x-msp-write-token/g)?.length).toBe(1);
    expect(dist).not.toMatch(/localStorage/);
  });
});
