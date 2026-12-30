import type { Health } from '../data/types';
import type { Chip } from './filter';
import { summaryText } from './a11y';
import { isAllClear, type Summary } from './summary';

export type Mode = 'live' | 'mock';
export interface StripView {
  /** Counts for the current text filter (equal to `base` when nothing is typed). */
  counts: Summary;
  /** Counts for the whole graph, from the server summary or the mock. */
  base: Summary;
  open: number;
  queueOpen: boolean;
  changesOpen: boolean;
  chips: ReadonlySet<Chip>;
}
export type LockState = 'hidden' | 'none' | 'set' | 'needed' | 'rejected';
export interface StripHandlers { /** A string saves the write token, null clears it. Returns false if the token was not accepted as a header value. */ onToken(token: string | null): boolean; onQueue(): void; onRetry(): void; onChanges(): void; onChip(c: Chip): void; onQuery(text: string): void }
export interface Strip {
  /** The count chips' parent button for open questions: where focus returns after the panel closes. */ queueButton(): HTMLButtonElement; update(v: StripView): void; setMode(m: Mode): void; setHealth(h: Health): void; setLock(s: LockState): void; focusLock(): void;
  openSearch(): void; /** Put text in the search field without searching (the caller runs the search). */ setQuery(text: string): void; searchOpen(): boolean; query(): string; clearQuery(): void; clearFilter(): void; dispose(): void;
}

const ICON = {
  fresh: 'M5 19C5 8 12 5 20 5c0 9-5 14-15 14zM5 19l8-8',
  stale: 'M12 4a8 8 0 1 0 .1 0M12 7v5h4',
  missing: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01M12 2a10 10 0 1 0 .1 0',
  alarm: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  wifi: 'M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  off: 'M3 3l18 18M5 12.5a10 10 0 0 1 5-2.7M14 10a10 10 0 0 1 5 2.5M8.5 16a5 5 0 0 1 3-1.4M15.5 16a5 5 0 0 0-1-.9M12 19.5h.01',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  queue: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  search: 'M10.5 4a6.5 6.5 0 1 0 .1 0M15.5 15.5L20 20',
  close: 'M6 6l12 12M18 6L6 18',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5zM12 15v2',
  unlock: 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v9H5zM12 15v2',
  check: 'M5 12l5 5 9-10',
};
const COLOR = { fresh: '#5fe0b8', stale: '#ffb85a', missing: '#8fb0ff', alarm: '#ff8080' } as const;
const WORD = { fresh: 'Fresh', stale: 'Stale', missing: 'Missing', alarm: 'Flagged' } as const;
const LABEL = { fresh: 'Fresh', stale: 'Stale', missing: 'Missing information', alarm: 'Flagged' } as const;
const svg = (d: string) => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const BOX = 'display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;color:#aab3c9;background:none;border:1px solid #222a3e;border-radius:10px;font:inherit;cursor:pointer';

const uptime = (s: number) => (s < 90 ? `${Math.floor(s)}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 129600 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`);
export const healthLabel = (h: Health): string => {
  if (h.kind === 'mock') return 'Sample data';
  if (h.kind === 'down') return 'Backend not healthy';
  if (h.kind === 'unavailable') return 'Backend up, no health report yet';
  const bits = ['Healthy']; if (h.uptimeSeconds !== null) bits.push(`up ${uptime(h.uptimeSeconds)}`); if (h.records !== null) bits.push(`${h.records} records`); if (h.state === 'corrupt-fallback') bits.push('state reseeded');
  return bits.join(', ');
};

/** One slim icon-led strip: filter chips with counts, a proportion bar, queue, changes and search toggles, live/mock and health dots. */
export interface StripOptions {
  /** Where the search field lives (it is then always shown, and the strip's own search button is hidden). */ searchHost?: HTMLElement;
  /** Slim top-right status strip for the app shell: queue, changes and search buttons live in the sidebar instead. */ slim?: boolean;
}
export function createStrip(root: HTMLElement, h: StripHandlers, o: StripOptions = {}): Strip {
  const style = document.createElement('style');
  style.textContent = `.lb-strip button:focus-visible,.lb-strip [role=img]:focus-visible{outline:2px solid #7fb0ff;outline-offset:2px}
.lb-strip .lb-field:focus-within{border-color:#7fb0ff!important}
.lb-calm .lb-strip *{transition:none!important;animation:none!important}
.lb-strip.lb-slim{left:auto!important;right:16px!important;top:8px!important}.lb-strip.lb-slim [data-slim=hide]{display:none!important}
.lb-strip .lb-sync{font-size:13px;color:inherit;white-space:nowrap}
@media (max-width:560px){.lb-strip.lb-slim{top:52px!important;left:52px!important;right:8px!important;width:auto!important;max-width:calc(100% - 60px)!important}}
@media (max-width:560px){.lb-strip:not(.lb-slim){left:8px!important;max-width:calc(100% - 16px)!important}.lb-strip input{width:100%!important}}`;
  root.appendChild(style);
  const el = document.createElement('div'); el.className = o.slim ? 'lb-strip lb-slim' : 'lb-strip';
  el.style.cssText = 'position:absolute;left:16px;top:12px;z-index:2;display:flex;flex-direction:column;gap:6px;font:15px system-ui,sans-serif;color:#c9d1e6;width:max-content;max-width:calc(100% - 32px)';
  const row = document.createElement('div'); row.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap';
  const bar = document.createElement('div'); bar.setAttribute('aria-hidden', 'true'); bar.style.cssText = 'display:flex;height:3px;border-radius:2px;overflow:hidden;background:#151b2e';
  const counts = document.createElement('div'); counts.style.cssText = 'display:flex;align-items:center;gap:6px';
  const mk = (label: string, icon: string, fn: () => void, extra = 'padding:0;width:34px') => {
    const b = document.createElement('button'); b.type = 'button'; b.style.cssText = `${BOX};${extra}`; b.innerHTML = svg(icon); b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', fn); return b;
  };
  const btn = mk('Open questions', ICON.queue, h.onQueue, 'padding:0 10px');
  const hist = mk('Recent changes', ICON.history, h.onChanges);
  const searchBtn = mk('Search', ICON.search, () => toggleSearch());
  const link = document.createElement('button'); link.type = 'button'; link.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;background:none;border:1px solid transparent;border-radius:10px;font:inherit;cursor:pointer';
  link.addEventListener('click', () => { if (link.dataset['mode'] === 'mock') h.onRetry(); });
  const dot = document.createElement('span'); dot.setAttribute('role', 'img'); dot.dataset['health'] = 'mock'; dot.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#5d6682;min-width:10px';
  const lockBtn = mk('Write token', ICON.unlock, () => toggleToken());
  [btn, hist, searchBtn].forEach((b) => { if (o.slim) b.dataset['slim'] = 'hide'; });
  if (o.searchHost) searchBtn.dataset['slim'] = 'hide';
  row.append(counts, btn, hist, searchBtn, lockBtn, link, dot);

  // one quiet sentence for screen readers (counts, filter, live or sample, health); only touched when its text changes
  const live = document.createElement('div'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
  live.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0';
  let cur: StripView | null = null, curMode: Mode = 'mock', curHealth: Health | null = null;
  const announce = () => { if (!cur) return; const t = summaryText(cur.counts, cur.base, curMode, curHealth); if (live.textContent !== t) live.textContent = t; };
  const fit = () => { root.style.setProperty('--lb-top', `${el.offsetHeight + 20}px`); }; // queue and changes open just under the strip, even when it wraps
  const sRow = document.createElement('div'); sRow.className = 'lb-field'; sRow.hidden = true; sRow.style.cssText = 'display:none;align-items:center;gap:6px;height:34px;padding:0 6px 0 10px;background:#0a0e19;border:1px solid #222a3e;border-radius:10px;color:#8d97b2';
  const input = document.createElement('input'); input.type = 'text'; input.dataset['search'] = '1'; input.setAttribute('aria-label', 'Search records'); input.placeholder = 'Search'; input.autocomplete = 'off';
  input.style.cssText = 'flex:1;min-width:0;width:100px;font:inherit;color:#c9d1e6;background:none;border:0;outline:none';
  const clear = document.createElement('button'); clear.type = 'button'; clear.title = 'Clear filter'; clear.setAttribute('aria-label', 'Clear filter'); clear.innerHTML = svg(ICON.close);
  clear.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;color:#8d97b2;background:none;border:0;border-radius:8px;cursor:pointer'; clear.hidden = true; clear.style.display = 'none';
  sRow.innerHTML = svg(ICON.search); sRow.append(input, clear);
  // write token field: password-style, one row, closes after saving so the token never stays in the page
  const tRow = document.createElement('div'); tRow.className = 'lb-field'; tRow.hidden = true; tRow.style.cssText = 'display:none;align-items:center;gap:6px;height:34px;padding:0 6px 0 10px;background:#0a0e19;border:1px solid #222a3e;border-radius:10px;color:#8d97b2';
  const tIn = document.createElement('input'); tIn.type = 'password'; tIn.dataset['token'] = '1'; tIn.setAttribute('aria-label', 'Write token'); tIn.autocomplete = 'off'; tIn.spellcheck = false; tIn.setAttribute('autocapitalize', 'off'); tIn.setAttribute('data-lpignore', 'true');
  tIn.style.cssText = 'flex:1;min-width:0;width:180px;font:inherit;color:#c9d1e6;background:none;border:0;outline:none';
  const tBtn = (label: string, icon: string, fn: () => void) => { const b = document.createElement('button'); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = svg(icon); b.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;color:#8d97b2;background:none;border:0;border-radius:8px;cursor:pointer'; b.addEventListener('click', fn); return b; };
  tRow.innerHTML = svg(ICON.lock);
  el.append(row, tRow, bar, live); if (o.searchHost) { o.searchHost.appendChild(sRow); sRow.hidden = false; sRow.style.display = 'flex'; sRow.style.width = '100%'; sRow.style.boxSizing = 'border-box'; } else el.insertBefore(sRow, tRow);
  root.appendChild(el);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fit).observe(el);

  let view: StripView | null = null;
  const toggleSearch = (force?: boolean) => {
    const on = force ?? sRow.hidden;
    if (o.searchHost) { if (on) input.focus(); else input.blur(); return; } // always shown in the panel
    sRow.hidden = !on; sRow.style.display = on ? 'flex' : 'none'; fit(); searchBtn.setAttribute('aria-pressed', String(on)); searchBtn.setAttribute('aria-expanded', String(on));
    searchBtn.style.borderColor = on ? '#6ea8ff' : '#222a3e'; searchBtn.style.color = on ? '#fff' : '#aab3c9';
    if (on) input.focus(); else { input.blur(); }
  };
  let lockState: LockState = 'none';
  const toggleToken = (force?: boolean) => {
    const on = force ?? tRow.hidden;
    tRow.hidden = !on; tRow.style.display = on ? 'flex' : 'none'; fit(); lockBtn.setAttribute('aria-expanded', String(on));
    if (on) tIn.focus(); else { tIn.value = ''; tIn.blur(); }
  };
  const saveToken = () => {
    if (tIn.value.trim() === '') { tIn.setAttribute('aria-invalid', 'true'); return; }
    const ok = h.onToken(tIn.value);
    if (!ok) { tIn.setAttribute('aria-invalid', 'true'); return; }
    tIn.removeAttribute('aria-invalid'); toggleToken(false); // the field is emptied and hidden
  };
  tRow.append(tIn, tBtn('Save token', ICON.check, saveToken), tBtn('Remove token', ICON.close, () => { h.onToken(null); toggleToken(false); }));
  tIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveToken(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggleToken(false); }
  });
  const setLock = (s: LockState) => {
    lockState = s; lockBtn.hidden = s === 'hidden'; lockBtn.style.display = s === 'hidden' ? 'none' : 'inline-flex';
    if (s === 'hidden') toggleToken(false);
    const t = { hidden: '', none: 'Write token: none', set: 'Write token set', needed: 'The server needs a write token', rejected: 'Write token not accepted' }[s];
    lockBtn.title = t; lockBtn.setAttribute('aria-label', t); lockBtn.dataset['lock'] = s;
    lockBtn.innerHTML = svg(s === 'set' ? ICON.lock : s === 'none' ? ICON.unlock : ICON.lock);
    lockBtn.style.color = s === 'set' ? '#5fe0b8' : s === 'needed' ? '#ffb85a' : s === 'rejected' ? '#ff8080' : '#aab3c9';
    lockBtn.style.borderColor = s === 'needed' ? '#ffb85a' : s === 'rejected' ? '#ff8080' : '#222a3e';
  };
  setLock('hidden');
  const sync = () => { const off = input.value === '' && !(view && view.chips.size > 0); clear.hidden = off; clear.style.display = off ? 'none' : 'inline-flex'; };
  input.addEventListener('input', () => { sync(); h.onQuery(input.value); });
  // Escape clears the search first. Only when it is already empty does it close the field.
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    if (input.value !== '') { input.value = ''; sync(); h.onQuery(''); } else toggleSearch(false);
  });
  const clearFilter = () => { const had = input.value !== ''; input.value = ''; sync(); if (had) h.onQuery(''); if (view) [...view.chips].forEach((c) => h.onChip(c)); };
  clear.addEventListener('click', () => { clearFilter(); input.focus(); });

  const update = (v: StripView) => {
    view = v; cur = v; announce(); const { counts: c, base } = v, done = isAllClear(base);
    const pressed = (b: HTMLElement, on: boolean) => { b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-expanded', String(on)); b.style.background = on ? '#18213a' : 'none'; b.style.borderColor = on ? '#6ea8ff' : '#222a3e'; b.style.color = on ? '#fff' : '#aab3c9'; };
    pressed(hist, v.changesOpen); pressed(btn, v.queueOpen);
    const kinds = done ? (['fresh'] as const) : (['fresh', 'stale', 'missing', 'alarm'] as const).filter((k) => k !== 'alarm' || base.alarm > 0);
    counts.replaceChildren(...kinds.map((k) => {
      const on = v.chips.has(k), narrowed = c[k] !== base[k];
      const chip = document.createElement(done ? 'span' : 'button');
      const lab = done ? `All clear: ${base.fresh} fresh` : `${LABEL[k]}: ${narrowed ? `${c[k]} of ${base[k]}` : c[k]}`;
      chip.setAttribute('aria-label', lab); chip.title = done ? 'All clear' : on ? `${LABEL[k]} (filter on)` : `Show only ${LABEL[k].toLowerCase()}`;
      if (!done) { (chip as HTMLButtonElement).type = 'button'; chip.setAttribute('aria-pressed', String(on)); chip.addEventListener('click', () => h.onChip(k)); } else chip.setAttribute('role', 'img');
      chip.style.cssText = `display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 8px;font:inherit;color:${COLOR[k]};background:${on ? '#18213a' : 'none'};border:1px solid ${on ? COLOR[k] : 'transparent'};border-radius:10px;cursor:${done ? 'default' : 'pointer'};opacity:${c[k] === 0 && !on ? 0.55 : 1}`;
      chip.innerHTML = svg(ICON[k]); chip.append(String(c[k])); if (!done) { const w = document.createElement('span'); w.textContent = WORD[k]; w.style.cssText = 'font-size:12px;opacity:.8'; chip.append(w); } return chip;
    }));
    bar.replaceChildren(...kinds.map((k) => {
      const seg = document.createElement('i'); seg.style.cssText = `display:block;height:100%;background:${COLOR[k]};width:${base.total ? (base[k] / base.total) * 100 : 0}%`; return seg;
    }));
    btn.innerHTML = svg(done ? ICON.fresh : ICON.queue); if (!done) { btn.append(String(v.open)); const w = document.createElement('span'); w.textContent = 'Open'; w.style.cssText = 'font-size:12px;opacity:.8'; btn.append(w); }
    btn.setAttribute('aria-label', done ? 'Open questions: none, all clear' : `Open questions: ${v.open}`); btn.title = done ? 'All clear' : 'Open questions';
    sync(); fit();
  };
  const setMode = (m: Mode) => {
    curMode = m; announce();
    link.dataset['mode'] = m; link.innerHTML = svg(m === 'live' ? ICON.wifi : ICON.off);
    if (o.slim) { const t = document.createElement('span'); t.className = 'lb-sync'; t.textContent = m === 'live' ? 'Synced' : 'Sample'; link.append(t); link.style.width = 'auto'; link.style.gap = '6px'; link.style.padding = '0 6px'; }
    link.style.color = m === 'live' ? '#5fe0b8' : '#ffb85a'; link.style.cursor = m === 'live' ? 'default' : 'pointer';
    const t = m === 'live' ? 'Live: local backend' : 'Sample data: backend not reachable. Click to retry.';
    link.title = t; link.setAttribute('aria-label', t);
  };
  const setHealth = (hl: Health) => {
    curHealth = hl; announce();
    dot.dataset['health'] = hl.kind; const label = healthLabel(hl);
    dot.title = label; dot.setAttribute('aria-label', label);
    const colour = hl.kind === 'ok' ? '#5fe0b8' : hl.kind === 'down' ? '#ff8080' : hl.kind === 'unavailable' ? '#8d97b2' : '#5d6682';
    dot.replaceChildren(); const d = document.createElement('i'); d.style.cssText = `display:block;width:8px;height:8px;border-radius:50%;background:${hl.kind === 'mock' || hl.kind === 'unavailable' ? 'transparent' : colour};border:1.5px solid ${colour}`;
    dot.append(d); if (hl.kind === 'ok' && hl.uptimeSeconds !== null) dot.append(uptime(hl.uptimeSeconds));
  };
  setMode('mock'); setHealth({ kind: 'mock', uptimeSeconds: null, records: null });
  return { queueButton: () => btn, update, setMode, setHealth, setLock, focusLock: () => lockBtn.focus(), openSearch: () => toggleSearch(true), setQuery: (text: string) => { input.value = text; sync(); }, searchOpen: () => !sRow.hidden, query: () => input.value, clearQuery: () => { if (input.value === '') return; input.value = ''; sync(); h.onQuery(''); }, clearFilter, dispose() { el.remove(); style.remove(); } };
}
