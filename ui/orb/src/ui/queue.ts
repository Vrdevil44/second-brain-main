import type { QueueItem } from './summary';

export interface Queue { render(items: QueueItem[], filtered?: boolean): void; toggle(): boolean; hide(): void; isOpen(): boolean; dispose(): void }

const CSS = `.lb-queue{position:absolute;z-index:3;left:var(--lb-left,16px);top:var(--lb-top,64px);width:min(224px,calc(100% - 32px));max-height:calc(100% - 120px);overflow:auto;box-sizing:border-box;background:rgba(4,6,14,.55);backdrop-filter:blur(6px);border:1px solid rgba(140,150,230,.14);border-radius:12px;padding:4px;font:13px system-ui,sans-serif;color:#c9d1e6;animation:lbin .2s ease-out}
.lb-queue[hidden]{display:none}.lb-queue ul{list-style:none;margin:0;padding:0}
.lb-queue button{display:flex;align-items:center;gap:8px;width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;border-radius:10px;padding:6px 8px;cursor:pointer}
.lb-queue button:hover{background:#111628}.lb-queue :focus-visible{outline:2px solid #7fb0ff}
.lb-queue .k{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lb-queue .a{font-size:13px;color:#ffb85a}
.lb-queue li[data-state=missing] .a{color:#8fb0ff}.lb-queue li[data-state=fresh] .a{color:#5fe0b8}.lb-queue .empty{padding:10px;color:#5fe0b8;display:flex;align-items:center;gap:8px}
@keyframes lbin{from{opacity:0;transform:translateY(6px)}}@media (prefers-reduced-motion:reduce){.lb-queue{animation:none}}
@media (max-width:560px){.lb-queue{left:8px;right:8px;width:auto;max-height:calc(100% - var(--lb-top,64px) - 8px)}}.lb-calm .lb-queue{animation:none}`;
const svg = (d: string) => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const CLOCK = 'M12 4a8 8 0 1 0 .1 0M12 7v5h4';
const ASK = 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01M12 2a10 10 0 1 0 .1 0';
const NONE = 'M10.5 4a6.5 6.5 0 1 0 .1 0M15.5 15.5L20 20M8 8l5 5M13 8l-5 5';
const LEAF = 'M5 19C5 8 12 5 20 5c0 9-5 14-15 14zM5 19l8-8';

/** Short oldest-first list of open questions. Rows are built with textContent only. */
export function createQueue(root: HTMLElement, onPick: (factId: number) => void, onChange: (open: boolean) => void = () => {}): Queue {
  const style = document.createElement('style'); style.textContent = CSS; root.appendChild(style);
  const el = document.createElement('div');
  el.className = 'lb-queue'; el.hidden = true; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Open questions'); el.setAttribute('aria-live', 'polite');
  root.appendChild(el);
  const hide = () => { if (el.hidden) return; el.hidden = true; onChange(false); };
  const render = (items: QueueItem[], filtered = false) => {
    el.dataset['count'] = String(items.length);
    if (!items.length) {
      // a filter that hides every open question is not "all clear": show a quiet "no match" instead
      const d = document.createElement('div'); d.className = 'empty'; d.setAttribute('role', 'status');
      if (filtered) { d.innerHTML = svg(NONE); d.setAttribute('aria-label', 'No matches'); d.title = 'No matches'; } else { d.innerHTML = svg(LEAF); d.append('All clear'); }
      el.replaceChildren(d); return;
    }
    const ul = document.createElement('ul');
    for (const it of items) {
      const li = document.createElement('li'); li.dataset.state = it.state; li.dataset.fact = String(it.factId);
      const b = document.createElement('button'); b.type = 'button'; b.title = it.question; b.setAttribute('aria-label', `${it.key}: ${it.question}`);
      b.innerHTML = svg(it.state === 'missing' ? ASK : it.state === 'fresh' ? LEAF : CLOCK);
      const k = document.createElement('span'); k.className = 'k'; k.textContent = it.key;
      const a = document.createElement('span'); a.className = 'a'; a.textContent = it.state === 'missing' ? '?' : it.days === 0 ? 'today' : `${it.days}d`;
      b.append(k, a); b.addEventListener('click', () => onPick(it.factId)); li.appendChild(b); ul.appendChild(li);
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
