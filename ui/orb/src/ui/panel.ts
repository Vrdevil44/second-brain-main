import type { Answered, Fact } from '../data/types';

export interface Panel { open(fact: Fact, question: string): void; close(): void; dispose(): void }

const ICON = {
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  clock: 'M12 4a8 8 0 1 0 .1 0M12 7v5h4',
  ask: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01M12 2a10 10 0 1 0 .1 0',
};
const svg = (d: string, n = 20) =>
  `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;

const CSS = `.lb-panel{position:absolute;z-index:3;right:16px;top:56px;width:min(300px,calc(100% - 32px));box-sizing:border-box;background:#070a13;border:1px solid #222a3e;border-radius:14px;padding:14px;color:#c9d1e6;font:15px system-ui,sans-serif;animation:lbin .2s ease-out}
.lb-panel[hidden],.lb-panel form[hidden]{display:none}.lb-panel h2{font-size:16px;margin:0;flex:1}
.lb-panel .hd{display:flex;align-items:center;gap:8px}.lb-panel .st{display:flex;align-items:center;gap:6px;margin:8px 0 6px;color:#ffb85a}
.lb-panel .st.missing{color:#8fb0ff}.lb-panel p{margin:6px 0 10px;max-height:9em;overflow:auto}
.lb-panel .row{display:flex;gap:8px}.lb-panel input{flex:1;min-width:0;font:inherit;color:inherit;background:#0a0e19;border:1px solid #222a3e;border-radius:10px;padding:9px 12px}
.lb-panel button{display:inline-flex;align-items:center;justify-content:center;min-width:40px;height:40px;color:#aab3c9;background:none;border:1px solid transparent;border-radius:10px;cursor:pointer}
.lb-panel button:hover{background:#111628;color:#fff}.lb-panel .go{background:#18213a;border-color:#6ea8ff;color:#fff}
.lb-panel :focus-visible{outline:2px solid #7fb0ff}.lb-panel .note{margin-top:10px;font-size:14px;line-height:1.6}
.lb-panel .note div{color:#8d97b2}.lb-panel .note .after{color:#5fe0b8}
@keyframes lbin{from{opacity:0;transform:translateY(6px)}}@media (prefers-reduced-motion:reduce){.lb-panel{animation:none}}`;

const word = (f: Fact) => f.state[0]!.toUpperCase() + f.state.slice(1);
const when = (f: Fact) => (f.daysSinceVerified === 0 ? 'today' : `${f.daysSinceVerified}d`);
const line = (f: Fact) => `${word(f)} · ${when(f)}${f.value === '' ? '' : ` · ${f.value}`}`;

/** One small panel: the exact question, an answer box, then a before/after note. Text set with textContent only. */
export function createPanel(
  root: HTMLElement,
  onSubmit: (factId: number, answer: string) => Promise<Answered | null>,
  onClose: () => void = () => {},
): Panel {
  const style = document.createElement('style'); style.textContent = CSS; root.appendChild(style);
  const el = document.createElement('div');
  el.className = 'lb-panel'; el.hidden = true; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Open question');
  el.innerHTML = `<div class="hd"><h2></h2><button type="button" data-x aria-label="Close" title="Close">${svg(ICON.close)}</button></div>
<div class="st"></div><p class="q"></p>
<form class="row"><input name="a" aria-label="Your answer" autocomplete="off"><button class="go" type="submit" aria-label="Save answer" title="Save answer">${svg(ICON.check)}</button></form>
<div class="note" aria-live="polite"></div>`;
  root.appendChild(el);
  const $ = <T extends Element>(q: string) => el.querySelector(q) as T;
  const title = $<HTMLElement>('h2'), st = $<HTMLElement>('.st'), q = $<HTMLElement>('.q'), form = $<HTMLFormElement>('form');
  const input = $<HTMLInputElement>('input'), note = $<HTMLElement>('.note');
  let current: Fact | null = null;
  const drafts = new Map<number, string>(); // typed text survives Escape and reopening

  const close = () => { if (current) drafts.set(current.id, input.value); el.hidden = true; current = null; onClose(); };
  const open = (f: Fact, question: string) => {
    if (current) drafts.set(current.id, input.value);
    current = f; title.textContent = f.key;
    st.className = `st ${f.state}`; st.innerHTML = svg(f.state === 'stale' ? ICON.clock : ICON.ask, 18);
    const t = document.createElement('span'); t.textContent = f.state === 'stale' ? `${f.daysSinceVerified}d` : '?'; st.append(t);
    q.textContent = question; note.replaceChildren(); form.hidden = false; input.value = drafts.get(f.id) ?? ''; el.hidden = false; input.focus();
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!current) return;
    let res: Answered | null;
    try { res = await onSubmit(current.id, input.value); }
    catch (err) { note.textContent = err instanceof Error && err.message ? err.message : 'Not saved.'; return; }
    if (!res) { note.textContent = 'Type an answer first.'; return; }
    drafts.delete(current.id);
    form.hidden = true;
    const a = document.createElement('div'), b = document.createElement('div');
    a.textContent = `Before: ${line(res.before)}`; b.textContent = `After: ${line(res.after)}`; b.className = 'after';
    note.replaceChildren(a, b);
  });
  $<HTMLButtonElement>('[data-x]').addEventListener('click', close);
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !el.hidden) { e.preventDefault(); close(); } }; // capture: the panel closes first, the queue stays
  window.addEventListener('keydown', key, true);
  return { open, close, dispose() { window.removeEventListener('keydown', key, true); el.remove(); style.remove(); } };
}
