import type { BrainState } from '../data/types';
import type { Rel } from './relations';
import type { Summary } from './summary';

export type ShellMode = 'explore' | 'map' | 'connect' | 'analyze';
export const MODES: ReadonlyArray<{ id: ShellMode; label: string; icon: string }> = [
  { id: 'explore', label: 'Explore', icon: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z' },
  { id: 'map', label: 'Map', icon: 'M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10zM12 8.5a2.2 2.2 0 1 0 .1 0' },
  { id: 'connect', label: 'Connect', icon: 'M6 12a2.2 2.2 0 1 0 .1 0M18 5a2.2 2.2 0 1 0 .1 0M18 19a2.2 2.2 0 1 0 .1 0M8 11l8-5M8 13l8 5' },
  { id: 'analyze', label: 'Analyze', icon: 'M5 20V11M12 20V5M19 20v-7' },
];
const ICON = {
  logo: 'M12 3a9 9 0 1 0 .1 0M3.6 9c5-2.4 11.7-.5 16.8 6M5 17.5c4-5 9-8 14-8.5M9 4c-1 5 1 11 6 16',
  domains: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  queue: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  search: 'M10.5 4a6.5 6.5 0 1 0 .1 0M15.5 15.5L20 20',
  dump: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  sync: 'M20 11a8 8 0 0 0-14-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5',
  send: 'M5 12h14M13 6l6 6-6 6',
  chevron: 'M9 6l6 6-6 6',
  ask: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
};
const svg = (d: string, n = 20) => `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;

export interface ShellHandlers {
  onQueue(): void; onChanges(): void; onMode(m: ShellMode): void;
  onDomain(name: string): void; /** A relation row was clicked: filter to it and light its edges. */ onRelation(kind: string): void;
  /** Sync: refetch. The button shows the result. */ onSync(): Promise<{ state: 'done' | 'offline' | 'failed'; message: string }>;
  /** Dump: save a synthetic export file. Resolves to a short message to show. */ onDump(): Promise<string>;
  /** Ask, while typing: filter the orb to matching records. Resolves to a short line to show. */ onAskType(text: string): Promise<string>;
  /** Ask, on Enter: open the matching record. Resolves to a short line to show. */ onAsk(text: string): Promise<string>;
  /** Ask cleared with Escape: drop the filter. */ onAskClear(): void;
}
export interface Shell {
  /** The slot at the top of the domains panel where the search field lives. */ searchHost: HTMLElement;
  /** Right edge of the left chrome in px, so lists can open beside it. */
  questionsButton(): HTMLButtonElement;
  setPressed(v: { queue: boolean; changes: boolean }): void;
  setMode(m: ShellMode): void;
  setDomains(state: BrainState, selected: ReadonlySet<string>): void;
  /** Relations legend: one row per kind with an icon in the relation's colour and a count of the records it touches. */ setRelations(rels: readonly Rel[], selected: ReadonlySet<string>): void;
  /** The idle Focus card: state counts, or `view` rows (Map, Connect and Analyze show their own). */ setFocusIdle(idle: boolean, base?: Summary, view?: { title: string; rows: ReadonlyArray<[string, string, string]> }): void;
  focusSearch(): void;
  /** A short line above the Ask box (role status). */ say(text: string): void;
  /** Backend down: a clear banner, the orb dimmed and labelled as sample data. `attempts` counts the retries so far. */ setOffline(on: boolean, attempts?: number): void;
  dispose(): void;
}

const CSS = `
.lb-side{position:absolute;z-index:4;left:0;top:0;bottom:0;width:56px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:8px;padding:12px 0;background:rgba(2,3,8,.88);border-right:1px solid rgba(140,150,230,.14);color:#8d97b2}
.lb-side button,.lb-top button,.lb-dock button{font:inherit}
.lb-side .lb-logo{color:#b7c3ff;margin-bottom:10px;display:flex}
.lb-side button{position:relative;display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;color:inherit;background:none;border:1px solid transparent;border-radius:12px;cursor:pointer}
.lb-side button:hover{color:#fff;background:rgba(120,130,255,.1)}
.lb-side button[aria-pressed=true]{color:#fff;background:rgba(120,130,255,.16);border-color:rgba(130,150,255,.28)}
.lb-side button[aria-pressed=true]::before{content:'';position:absolute;left:-8px;top:10px;bottom:10px;width:3px;border-radius:2px;background:#7fa0ff}
.lb-side :focus-visible,.lb-top :focus-visible,.lb-dock :focus-visible,.lb-doms :focus-visible,.lb-idle :focus-visible{outline:2px solid #7fb0ff;outline-offset:2px}
.lb-top{position:absolute;z-index:2;left:56px;right:0;top:0;height:52px;display:flex;align-items:center;gap:14px;padding:0 16px;box-sizing:border-box;font:15px system-ui,sans-serif;color:#c9d1e6;pointer-events:none}
.lb-top>*{pointer-events:auto}
.lb-top h1{margin:0;font:600 17px system-ui,sans-serif;letter-spacing:.01em;color:#e6ebff;display:flex;align-items:center;gap:8px}
.lb-top .act{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;color:#c9d1e6;background:rgba(10,13,26,.7);border:1px solid rgba(140,150,230,.2);border-radius:10px;cursor:pointer}
.lb-top .act:hover:not(:disabled){color:#fff;border-color:rgba(150,165,255,.45)}.lb-top .act:disabled{opacity:.5;cursor:default}
.lb-doms{position:absolute;z-index:2;left:64px;top:56px;width:176px;box-sizing:border-box;padding:8px;background:rgba(4,6,14,.46);border:1px solid rgba(140,150,230,.12);border-radius:12px;backdrop-filter:blur(6px);font:13px system-ui,sans-serif;color:#c9d1e6}
.lb-doms[hidden]{display:none}
.lb-doms .sh{display:flex;align-items:center;gap:6px;margin:10px 2px 4px;color:#7d87a6;font-size:12px;letter-spacing:.06em;text-transform:uppercase;background:none;border:0;cursor:pointer;width:calc(100% - 4px);padding:0;text-align:left}
.lb-doms .sh svg{transition:transform .15s}.lb-doms .sh[aria-expanded=true] svg{transform:rotate(90deg)}
.lb-doms .sh[hidden],.lb-doms .rel[hidden]{display:none}.lb-doms ul{list-style:none;margin:0;padding:0}.lb-doms ul[hidden]{display:none}
.lb-doms li button{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;height:28px;padding:0 6px;color:inherit;background:none;border:1px solid transparent;border-radius:8px;cursor:pointer;font:inherit;text-align:left}
.lb-doms li button:hover{background:rgba(120,130,255,.09)}.lb-doms li button[aria-pressed=true]{background:rgba(120,130,255,.15);border-color:rgba(130,150,255,.3)}
.lb-doms i.dot{width:9px;height:9px;border-radius:50%;flex:none;box-shadow:0 0 8px currentColor}
.lb-doms .n{margin-left:auto;color:#8d97b2;font-variant-numeric:tabular-nums}.lb-doms .flag{width:6px;height:6px;border-radius:50%;background:#ffb85a;flex:none}
.lb-doms .rel{display:flex;flex-direction:column;gap:2px}.lb-doms .rel button{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;height:26px;padding:0 6px;color:inherit;background:none;border:1px solid transparent;border-radius:8px;cursor:pointer;font:inherit;text-align:left}
.lb-doms .rel button:hover{background:rgba(120,130,255,.09)}.lb-doms .rel button[aria-pressed=true]{background:rgba(120,130,255,.15);border-color:rgba(130,150,255,.3)}
.lb-doms .rel svg{flex:none}.lb-doms .rel .n{margin-left:auto;color:#8d97b2;font-variant-numeric:tabular-nums}
.lb-doms.lb-collapsed .body{display:none}
.lb-idle{position:absolute;z-index:2;right:16px;top:64px;width:min(220px,calc(100% - 32px));box-sizing:border-box;padding:12px 14px;font:14px system-ui,sans-serif;color:#c9d1e6;background:rgba(4,6,14,.6);border:1px solid rgba(140,150,230,.14);border-radius:14px;backdrop-filter:blur(8px)}
.lb-idle[hidden]{display:none}.lb-idle .hd{display:flex;align-items:center;gap:8px;padding-bottom:10px;border-bottom:1px solid rgba(140,150,230,.14);color:#e6ebff}
.lb-idle .hd i{width:8px;height:8px;border-radius:50%;background:#8a8cff;box-shadow:0 0 8px #8a8cff}.lb-idle .hd svg{margin-left:auto;color:#5d6682}
.lb-idle .st{display:flex;justify-content:space-between;gap:6px;padding:12px 0 4px}.lb-idle .st div{display:flex;flex-direction:column;align-items:center;gap:6px;flex:1;color:#8d97b2;font-size:12px}
.lb-idle .st b{font:600 18px system-ui,sans-serif;color:#dfe6ff}.lb-idle .st i{width:8px;height:8px;border-radius:50%}
.lb-dock{position:absolute;z-index:3;left:50%;bottom:16px;transform:translateX(-50%);width:min(620px,calc(100% - 340px));display:flex;flex-direction:column;gap:10px;align-items:stretch;font:15px system-ui,sans-serif;color:#c9d1e6}
.lb-ask{display:flex;align-items:center;gap:8px;height:46px;padding:0 8px 0 14px;box-sizing:border-box;background:rgba(5,7,16,.78);border:1px solid rgba(140,150,230,.22);border-radius:14px;backdrop-filter:blur(8px);color:#8d97b2}
.lb-ask:focus-within{border-color:#7fb0ff}
.lb-ask input{flex:1;min-width:0;font:inherit;color:#e6ebff;background:none;border:0;outline:none}.lb-ask input::placeholder{color:#6b7592}
.lb-ask button{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;color:#c9d1e6;background:rgba(120,130,255,.14);border:1px solid rgba(130,150,255,.3);border-radius:10px;cursor:pointer}
.lb-top .act[aria-busy=true] svg{animation:lbspin 1s linear infinite}@keyframes lbspin{to{transform:rotate(360deg)}}.lb-calm .lb-top .act svg,.lb-top .act[data-state=offline]{animation:none}.lb-top .act[data-state=offline]{color:#ffb85a}.lb-top .act[data-state=done]{color:#5fe0b8}
@media (prefers-reduced-motion:reduce){.lb-top .act svg{animation:none!important}}
.lb-offline-note{position:absolute;z-index:3;left:50%;top:56px;transform:translateX(-50%);max-width:calc(100% - 140px);padding:6px 14px;font:13px system-ui,sans-serif;color:#ffcf8a;background:rgba(30,18,4,.78);border:1px solid rgba(255,184,90,.45);border-radius:10px;backdrop-filter:blur(6px);text-align:center}
.lb-offline-note[hidden]{display:none}.lb-offline canvas{filter:saturate(.3) brightness(.78)}
.lb-msg{align-self:center;min-height:0;max-width:100%;padding:0 12px;font-size:13px;color:#9fb0ff;background:rgba(5,7,16,.7);border:1px solid rgba(140,150,230,.2);border-radius:10px}
.lb-msg:empty{display:none}.lb-msg:not(:empty){padding:5px 12px}
.lb-modes{display:flex;gap:4px;align-self:center;padding:5px;background:rgba(5,7,16,.78);border:1px solid rgba(140,150,230,.2);border-radius:16px;backdrop-filter:blur(8px)}
.lb-modes button{display:flex;flex-direction:column;align-items:center;gap:3px;width:84px;padding:8px 4px 7px;color:#8d97b2;background:none;border:1px solid transparent;border-radius:12px;cursor:pointer;font-size:13px}
.lb-modes button:hover{color:#fff}.lb-modes button[aria-pressed=true]{color:#fff;background:rgba(120,130,255,.15);border-color:rgba(130,150,255,.28)}
.lb-modes button[aria-pressed=true]::after{content:'';display:block;width:18px;height:2px;border-radius:1px;background:#7fa0ff;margin-top:1px}
.lb-modes button:not([aria-pressed=true])::after{content:'';display:block;height:3px}
.lb-calm .lb-doms .sh svg,.lb-calm .lb-side *,.lb-calm .lb-modes *{transition:none!important}
@media (max-width:900px){.lb-idle{display:none!important}}
@media (max-width:560px){.lb-side{width:44px}.lb-side button{width:34px;height:34px}.lb-top{left:44px;padding:0 8px;gap:8px}.lb-top h1 span{display:none}.lb-top .act span{display:none}.lb-top .act{padding:0 9px}
.lb-doms{left:52px;right:8px;width:auto;top:56px}.lb-dock{left:50%;width:calc(100% - 100px)}.lb-modes button{width:auto;flex:1;padding:6px 2px}}`;

/** The chrome around the orb: icon sidebar, domains and relations panel, top bar, an idle Focus card, the Ask box and the mode bar. */
export function createShell(root: HTMLElement, h: ShellHandlers): Shell {
  const style = document.createElement('style'); style.textContent = CSS; root.appendChild(style);
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement) => { const e = document.createElement(tag); if (cls) e.className = cls; parent?.appendChild(e); return e; };
  const btn = (parent: HTMLElement, label: string, icon: string, fn: () => void, cls = '') => {
    const b = mk('button', cls, parent); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = svg(icon); b.addEventListener('click', fn); return b;
  };

  // left icon sidebar
  const side = mk('nav', 'lb-side', root); side.setAttribute('aria-label', 'Main');
  const logo = mk('span', 'lb-logo', side); logo.innerHTML = svg(ICON.logo, 28); logo.setAttribute('role', 'img'); logo.setAttribute('aria-label', 'Second Brain');
  let doms!: HTMLElement;
  const bDoms = btn(side, 'Domains', ICON.domains, () => { const open = doms.hidden; doms.hidden = !open; bDoms.setAttribute('aria-pressed', String(open)); root.style.setProperty('--lb-left', open ? '252px' : '76px'); });
  const bSearch = btn(side, 'Search', ICON.search, () => { if (doms.hidden) bDoms.click(); host.querySelector('input')?.focus(); });
  const bQueue = btn(side, 'Open questions', ICON.queue, h.onQueue);
  const bChanges = btn(side, 'Recent changes', ICON.history, h.onChanges);
  [bQueue, bChanges, bDoms].forEach((b) => b.setAttribute('aria-pressed', 'false'));
  bDoms.setAttribute('aria-pressed', 'true');
  root.style.setProperty('--lb-left', '252px');

  // top bar: title, Dump and Sync. The status strip is placed at its right end by the strip itself.
  const top = mk('header', 'lb-top', root);
  const title = mk('h1', '', top); title.innerHTML = `${svg(ICON.logo, 20)}<span>Second Brain</span>`;
  const dumpBtn = mk('button', 'act', top); dumpBtn.type = 'button'; dumpBtn.title = 'Download a synthetic export (JSON)'; dumpBtn.setAttribute('aria-label', 'Dump a synthetic export'); dumpBtn.innerHTML = `${svg(ICON.dump, 18)}<span>Dump</span>`;
  const syncBtn = mk('button', 'act', top); syncBtn.type = 'button'; syncBtn.title = 'Sync with the backend'; syncBtn.setAttribute('aria-label', 'Sync'); syncBtn.innerHTML = `${svg(ICON.sync, 18)}<span>Sync</span>`; syncBtn.dataset['state'] = 'idle';
  const syncLabel = syncBtn.querySelector('span')!;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  const setSync = (s: 'idle' | 'syncing' | 'done' | 'offline') => {
    syncBtn.dataset['state'] = s; syncLabel.textContent = { idle: 'Sync', syncing: 'Syncing', done: 'Synced', offline: 'Offline' }[s];
    syncBtn.disabled = s === 'syncing'; if (s === 'syncing') syncBtn.setAttribute('aria-busy', 'true'); else syncBtn.removeAttribute('aria-busy');
  };
  syncBtn.addEventListener('click', async () => {
    if (syncBtn.disabled) return; clearTimeout(syncTimer); setSync('syncing');
    let r: { state: 'done' | 'offline' | 'failed'; message: string };
    try { r = await h.onSync(); } catch { r = { state: 'failed', message: 'Sync failed. Try again.' }; }
    setSync(r.state === 'failed' ? 'idle' : r.state); msg.textContent = r.message;
    if (r.state === 'done') syncTimer = setTimeout(() => setSync('idle'), 2000); // brief Synced, then back to Sync
  });
  dumpBtn.addEventListener('click', async () => {
    if (dumpBtn.disabled) return; dumpBtn.disabled = true;
    try { msg.textContent = await h.onDump(); } catch { msg.textContent = 'Could not save the export.'; } finally { dumpBtn.disabled = false; }
  });

  // domains and relations panel
  doms = mk('section', 'lb-doms', root); doms.setAttribute('aria-label', 'Domains and relations');
  const host = mk('div', '', doms); host.dataset['searchHost'] = '1';
  const body = mk('div', 'body', doms);
  const dTitle = mk('button', 'sh', body); dTitle.type = 'button'; dTitle.innerHTML = `${svg(ICON.chevron, 14)}Domains`; dTitle.setAttribute('aria-expanded', 'true');
  const dList = mk('ul', '', body); dList.setAttribute('aria-label', 'Domains');
  const rTitle = mk('button', 'sh', body); rTitle.type = 'button'; rTitle.innerHTML = `${svg(ICON.chevron, 14)}Relations`; rTitle.setAttribute('aria-expanded', 'true');
  const rList = mk('div', 'rel', body); rList.setAttribute('aria-label', 'Relations');
  const fold = (t: HTMLElement, el: HTMLElement) => t.addEventListener('click', () => { const on = t.getAttribute('aria-expanded') !== 'true'; t.setAttribute('aria-expanded', String(on)); el.hidden = !on; });
  fold(dTitle, dList); fold(rTitle, rList);

  // idle Focus card (the real panel replaces it when a node is open)
  const idle = mk('section', 'lb-idle', root); idle.setAttribute('aria-label', 'Focus');
  idle.innerHTML = `<div class="hd"><i></i>Focus${svg(ICON.chevron, 16)}</div><div class="st"></div>`;
  const idleSt = idle.querySelector<HTMLElement>('.st')!;

  const offNote = mk('div', 'lb-offline-note', root); offNote.hidden = true; offNote.setAttribute('role', 'status'); offNote.setAttribute('aria-live', 'polite');
  // bottom: Ask box above the mode bar
  const dock = mk('div', 'lb-dock', root);
  const msg = mk('div', 'lb-msg', dock); msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite');
  const ask = mk('form', 'lb-ask', dock); ask.setAttribute('role', 'search'); ask.setAttribute('aria-label', 'Ask the brain');
  ask.innerHTML = svg(ICON.ask, 20);
  const input = mk('input', '', ask); input.type = 'text'; input.autocomplete = 'off'; input.dataset['ask'] = '1'; input.placeholder = 'Ask your brain'; input.setAttribute('aria-label', 'Ask your brain');
  const send = mk('button', '', ask); send.type = 'submit'; send.title = 'Ask'; send.setAttribute('aria-label', 'Ask'); send.innerHTML = svg(ICON.send, 18);
  let typeSeq = 0;
  const run = async (f: () => Promise<string>) => { const mine = ++typeSeq; let t = ''; try { t = await f(); } catch { t = 'Something went wrong. Try again.'; } if (mine === typeSeq) msg.textContent = t; };
  ask.addEventListener('submit', async (e) => { e.preventDefault(); const text = input.value.trim(); if (!text) return; send.disabled = true; try { await run(() => h.onAsk(text)); } finally { send.disabled = false; } });
  input.addEventListener('input', () => { const text = input.value; if (text.trim() === '') { typeSeq++; msg.textContent = ''; h.onAskClear(); } else void run(() => h.onAskType(text)); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (input.value) { input.value = ''; typeSeq++; msg.textContent = ''; h.onAskClear(); } else input.blur(); } });
  const modeBar = mk('div', 'lb-modes', dock); modeBar.setAttribute('role', 'group'); modeBar.setAttribute('aria-label', 'View mode');
  const modeBtns = MODES.map((m) => {
    const b = mk('button', '', modeBar); b.type = 'button'; b.dataset['mode'] = m.id; b.setAttribute('aria-pressed', String(m.id === 'explore')); b.innerHTML = `${svg(m.icon, 22)}${m.label}`;
    b.addEventListener('click', () => h.onMode(m.id)); return b;
  });

  const setPressed = (v: { queue: boolean; changes: boolean }) => { bQueue.setAttribute('aria-pressed', String(v.queue)); bChanges.setAttribute('aria-pressed', String(v.changes)); };
  const setMode = (m: ShellMode) => { modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset['mode'] === m))); };
  const setDomains = (st: BrainState, sel: ReadonlySet<string>) => {
    dList.replaceChildren(...st.regions.map((r) => {
      const li = document.createElement('li'); const b = mk('button', '', li); b.type = 'button'; b.setAttribute('aria-pressed', String(sel.has(r.name)));
      const facts = st.facts.filter((f) => f.region === r.name), open = facts.filter((f) => f.state !== 'fresh').length;
      b.title = sel.has(r.name) ? `${r.name} (filter on)` : `Show only ${r.name}`; b.setAttribute('aria-label', `${r.name}: ${facts.length} records${open ? `, ${open} open` : ''}`);
      const dot = mk('i', 'dot', b); dot.style.background = `rgb(${r.color})`; dot.style.color = `rgb(${r.color})`;
      b.append(r.name); if (open) mk('span', 'flag', b); const n = mk('span', 'n', b); n.textContent = String(facts.length);
      b.addEventListener('click', () => h.onDomain(r.name)); return li;
    }));
  };
  const setRelations = (rels: readonly Rel[], sel: ReadonlySet<string>) => {
    rTitle.hidden = rels.length === 0; rList.hidden = rels.length === 0 || rTitle.getAttribute('aria-expanded') !== 'true';
    rList.replaceChildren(...rels.slice(0, 10).map((r) => {
      const b = mk('button', ''); b.type = 'button'; b.dataset['rel'] = r.kind; b.setAttribute('aria-pressed', String(sel.has(r.kind)));
      b.title = sel.has(r.kind) ? `${r.label} (filter on)` : `Show only ${r.label.toLowerCase()}`; b.setAttribute('aria-label', `${r.label}: ${r.facts.size} records`);
      const c = `rgb(${r.color.map((n) => Math.round(n * 255)).join(',')})`;
      b.innerHTML = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round"><path d="M4 18C8 8 16 8 20 18"/><circle cx="4" cy="18" r="1.6" fill="${c}"/><circle cx="20" cy="18" r="1.6" fill="${c}"/></svg>`;
      b.append(r.label); const n = mk('span', 'n', b); n.textContent = String(r.facts.size);
      b.addEventListener('click', () => h.onRelation(r.kind)); return b;
    }));
  };
  const idleTitle = idle.querySelector<HTMLElement>('.hd')!;
  const setFocusIdle = (on: boolean, base?: Summary, view?: { title: string; rows: ReadonlyArray<[string, string, string]> }) => {
    idle.hidden = !on || !view; // quiet until a record is picked: the counts live in the top strip only, so they can never disagree
    idleTitle.firstChild!.nextSibling!.textContent = view?.title ?? 'Focus';
    idle.dataset['view'] = view ? view.title.toLowerCase() : 'focus';
    if (view) idleSt.replaceChildren(...view.rows.map(([l, n, c]) => { const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = n; const i = document.createElement('i'); i.style.background = c; d.append(b, i, l); return d; }));
    else if (base) {
      const rows: Array<[string, number, string]> = [['Fresh', base.fresh, '#5fe0b8'], ['Stale', base.stale, '#ffb85a'], ['Missing', base.missing, '#8fb0ff'], ['Flagged', base.alarm, '#ff8080']];
      idleSt.replaceChildren(...rows.map(([l, n, c]) => { const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = String(n); const i = document.createElement('i'); i.style.background = c; d.append(b, i, l); return d; }));
    }
  };
  setFocusIdle(true);
  if (window.matchMedia?.('(max-width: 560px)').matches) { doms.hidden = true; bDoms.setAttribute('aria-pressed', 'false'); root.style.setProperty('--lb-left', '56px'); } // small screens start with the orb only
  return {
    searchHost: host, questionsButton: () => bQueue, setPressed, setMode, setDomains, setRelations, setFocusIdle,
    focusSearch() { if (doms.hidden) bDoms.click(); host.querySelector('input')?.focus(); },
    say(text: string) { msg.textContent = text; },
    setOffline(on: boolean, attempts = 0) {
      root.classList.toggle('lb-offline', on); offNote.hidden = !on;
      offNote.textContent = on ? `Backend offline. This is labelled sample data, not your records. Retrying${attempts > 0 ? ` (try ${attempts})` : ''}…` : '';
    },
    dispose() { [side, top, doms, idle, dock, offNote, style].forEach((e) => e.remove()); },
  };
}
