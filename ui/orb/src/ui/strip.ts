import { isAllClear, type Summary } from './summary';

export type Mode = 'live' | 'mock';
export interface Strip { update(s: Summary, open: number, queueOpen: boolean, changesOpen?: boolean): void; setMode(m: Mode): void; dispose(): void }

const ICON = {
  fresh: 'M5 19C5 8 12 5 20 5c0 9-5 14-15 14zM5 19l8-8',
  stale: 'M12 4a8 8 0 1 0 .1 0M12 7v5h4',
  missing: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01M12 2a10 10 0 1 0 .1 0',
  alarm: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  wifi: 'M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  off: 'M3 3l18 18M5 12.5a10 10 0 0 1 5-2.7M14 10a10 10 0 0 1 5 2.5M8.5 16a5 5 0 0 1 3-1.4M15.5 16a5 5 0 0 0-1-.9M12 19.5h.01',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  queue: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
};
const COLOR = { fresh: '#5fe0b8', stale: '#ffb85a', missing: '#8fb0ff', alarm: '#ff8080' } as const;
const LABEL = { fresh: 'Fresh', stale: 'Stale', missing: 'Missing information', alarm: 'Flagged' } as const;
const svg = (d: string) => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;

/** One slim icon-led strip: fresh / stale / missing counts, a proportion bar, and the question-queue toggle. */
export function createStrip(root: HTMLElement, onToggle: () => void, onRetry: () => void = () => {}, onChanges: () => void = () => {}): Strip {
  const el = document.createElement('div');
  el.style.cssText = 'position:absolute;left:16px;top:12px;z-index:2;display:flex;flex-direction:column;gap:6px;font:15px system-ui,sans-serif;color:#c9d1e6;width:max-content;max-width:calc(100% - 32px)';
  const row = document.createElement('div'); row.style.cssText = 'display:flex;align-items:center;gap:14px';
  const bar = document.createElement('div'); bar.setAttribute('aria-hidden', 'true'); bar.style.cssText = 'display:flex;height:3px;border-radius:2px;overflow:hidden;background:#151b2e';
  const counts = document.createElement('div'); counts.style.cssText = 'display:flex;align-items:center;gap:14px';
  const btn = document.createElement('button'); btn.type = 'button';
  btn.style.cssText = 'display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 10px;color:#aab3c9;background:none;border:1px solid #222a3e;border-radius:10px;font:inherit;cursor:pointer';
  btn.addEventListener('click', onToggle);
  const link = document.createElement('button'); link.type = 'button';
  link.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;background:none;border:1px solid transparent;border-radius:10px;font:inherit;cursor:pointer';
  link.addEventListener('click', () => { if (link.dataset.mode === 'mock') onRetry(); });
  const hist = document.createElement('button'); hist.type = 'button';
  hist.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;color:#aab3c9;background:none;border:1px solid #222a3e;border-radius:10px;font:inherit;cursor:pointer';
  hist.innerHTML = svg(ICON.history); hist.title = 'Recent changes'; hist.setAttribute('aria-label', 'Recent changes'); hist.addEventListener('click', onChanges);
  row.append(counts, btn, hist, link); el.append(row, bar); root.appendChild(el);

  const update = (s: Summary, open: number, queueOpen: boolean, changesOpen = false) => {
    hist.setAttribute('aria-pressed', String(changesOpen)); hist.setAttribute('aria-expanded', String(changesOpen));
    hist.style.background = changesOpen ? '#18213a' : 'none'; hist.style.borderColor = changesOpen ? '#6ea8ff' : '#222a3e'; hist.style.color = changesOpen ? '#fff' : '#aab3c9';
    const clear = isAllClear(s);
    const kinds = clear ? (['fresh'] as const) : ( (['fresh', 'stale', 'missing', 'alarm'] as const).filter((k) => k !== 'alarm' || s.alarm > 0));
    counts.replaceChildren(...kinds.map((k) => {
      const c = document.createElement('span');
      c.setAttribute('role', 'img'); c.setAttribute('aria-label', clear ? `All clear: ${s.fresh} fresh` : `${LABEL[k]}: ${s[k]}`); c.title = clear ? 'All clear' : LABEL[k];
      c.style.cssText = `display:inline-flex;align-items:center;gap:6px;color:${COLOR[k]}`;
      c.innerHTML = svg(ICON[k]); c.append(String(s[k])); return c;
    }));
    bar.replaceChildren(...kinds.map((k) => {
      const seg = document.createElement('i'); seg.style.cssText = `display:block;height:100%;background:${COLOR[k]};width:${s.total ? (s[k] / s.total) * 100 : 0}%`; return seg;
    }));
    btn.innerHTML = svg(clear ? ICON.fresh : ICON.queue); if (!clear) btn.append(String(open));
    btn.setAttribute('aria-label', clear ? 'Open questions: none, all clear' : `Open questions: ${open}`); btn.title = clear ? 'All clear' : 'Open questions';
    btn.setAttribute('aria-pressed', String(queueOpen)); btn.setAttribute('aria-expanded', String(queueOpen));
    btn.style.background = queueOpen ? '#18213a' : 'none'; btn.style.borderColor = queueOpen ? '#6ea8ff' : '#222a3e'; btn.style.color = queueOpen ? '#fff' : '#aab3c9';
  };
  const setMode = (m: Mode) => {
    link.dataset.mode = m; link.innerHTML = svg(m === 'live' ? ICON.wifi : ICON.off);
    link.style.color = m === 'live' ? '#5fe0b8' : '#ffb85a'; link.style.cursor = m === 'live' ? 'default' : 'pointer';
    const t = m === 'live' ? 'Live: local backend' : 'Sample data: backend not reachable. Click to retry.';
    link.title = t; link.setAttribute('aria-label', t);
  };
  setMode('mock');
  return { update, setMode, dispose() { el.remove(); } };
}
