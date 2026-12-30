import type { HistoryItem } from '../data/types';
import { ago } from './ago';

export interface Changes { render(items: HistoryItem[]): void; toggle(): boolean; hide(): void; isOpen(): boolean; dispose(): void }

const CSS = `.lb-changes{position:absolute;z-index:3;left:var(--lb-left,16px);top:var(--lb-top,64px);width:min(280px,calc(100% - 32px));max-height:calc(100% - 120px);overflow:auto;box-sizing:border-box;background:#070a13;border:1px solid #222a3e;border-radius:14px;padding:6px;font:15px system-ui,sans-serif;color:#c9d1e6;animation:lbin .2s ease-out}
.lb-changes[hidden]{display:none}.lb-changes ul{list-style:none;margin:0;padding:0}
.lb-changes li{display:flex;align-items:center;gap:8px;padding:9px 10px;color:#5fe0b8}
.lb-changes .k{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#c9d1e6}.lb-changes .a{font-size:13px;color:#8d97b2}
.lb-changes .empty{padding:10px;color:#5d6682;display:flex;align-items:center;gap:8px}
@media (prefers-reduced-motion:reduce){.lb-changes{animation:none}}
@media (max-width:560px){.lb-changes{left:8px;right:8px;width:auto;max-height:calc(100% - var(--lb-top,64px) - 8px)}}.lb-calm .lb-changes{animation:none}`;
const svg = (d: string) => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
export const ICON_HISTORY = 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2';
const CHECK = 'M5 12l5 5 9-10';
const PENCIL = 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4';

/** Newest-first list of recent answers and edits: a check or pencil, the record, and how long ago. Rows use textContent only. */
export function createChanges(root: HTMLElement, onChange: (open: boolean) => void = () => {}): Changes {
  const style = document.createElement('style'); style.textContent = CSS; root.appendChild(style);
  const el = document.createElement('div');
  el.className = 'lb-changes'; el.hidden = true; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Recent changes'); el.setAttribute('aria-live', 'polite');
  root.appendChild(el);
  const hide = () => { if (el.hidden) return; el.hidden = true; onChange(false); };
  const render = (items: HistoryItem[]) => {
    if (!items.length) {
      const d = document.createElement('div'); d.className = 'empty'; d.setAttribute('role', 'status'); d.setAttribute('aria-label', 'No changes yet'); d.title = 'No changes yet';
      d.innerHTML = svg(ICON_HISTORY); el.replaceChildren(d); return;
    }
    const ul = document.createElement('ul');
    for (const it of items) {
      const li = document.createElement('li'); li.title = `${it.action} ${it.ts}`;
      li.innerHTML = svg(it.action === 'Edited' ? PENCIL : CHECK);
      const k = document.createElement('span'); k.className = 'k'; k.textContent = it.detail;
      const a = document.createElement('span'); a.className = 'a'; a.textContent = ago(it.ts);
      li.append(k, a); ul.appendChild(li);
    }
    el.replaceChildren(ul);
  };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) hide(); };
  window.addEventListener('keydown', key);
  return {
    render, hide, isOpen: () => !el.hidden,
    toggle() { el.hidden = !el.hidden; onChange(!el.hidden); return !el.hidden; },
    dispose() { window.removeEventListener('keydown', key); el.remove(); style.remove(); },
  };
}
