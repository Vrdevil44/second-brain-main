import type { Answered, Fact, RecordDetail, RecordPatch, RecordStatus } from '../data/types';
import { DOMAINS, validatePatch } from '../data/validate';
import { shownDate } from './ago';
import { trapTab } from './a11y';

export interface RecordApi {
  load(factId: number): Promise<RecordDetail | null>;
  save(factId: number, patch: RecordPatch): Promise<RecordDetail | null>;
}
/** `opener` says where focus goes when the panel closes; by default it is whatever had focus when it opened. */
export interface Panel { open(fact: Fact, question: string, opener?: () => HTMLElement | null): void; close(): void; /** Lock the forms (data source changed) but keep what was typed on screen. */ freeze(message: string): void; dispose(): void }

const ICON = {
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  clock: 'M12 4a8 8 0 1 0 .1 0M12 7v5h4',
  ask: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01M12 2a10 10 0 1 0 .1 0',
  leaf: 'M5 19C5 8 12 5 20 5c0 9-5 14-15 14zM5 19l8-8',
  tag: 'M4 12V4h8l8 8-8 8zM8 8h.01',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  cal: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4',
  shield: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z',
  route: 'M6 19a2 2 0 1 0 .1 0M18 5a2 2 0 1 0 .1 0M8 19h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6',
  note: 'M6 4h9l4 4v12H6zM9 12h7M9 16h5',
  active: 'M5 12l5 5 9-10',
  attention: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  remediation: 'M14 6a4 4 0 0 0-5 5l-5 5 3 3 5-5a4 4 0 0 0 5-5l-3 2-2-2z',
};
const svg = (d: string, n = 20) =>
  `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const STATUSES: Array<[RecordStatus, string]> = [['active', 'Active'], ['attention', 'Attention'], ['remediation', 'Remediation']];

const CSS = `.lb-panel{position:absolute;z-index:3;right:16px;top:64px;width:min(256px,calc(100% - 32px));box-sizing:border-box;background:rgba(4,6,14,.62);backdrop-filter:blur(10px);border:1px solid rgba(140,150,230,.18);border-radius:14px;padding:14px;color:#c9d1e6;font:15px system-ui,sans-serif;animation:lbin .2s ease-out}
.lb-panel[hidden],.lb-panel [hidden]{display:none!important}.lb-panel h2{font-size:16px;margin:0;flex:1}.lb-panel .cap{display:flex;align-items:center;gap:8px;padding-bottom:8px;margin-bottom:6px;border-bottom:1px solid rgba(140,150,230,.14);color:#8d97b2;font-size:13px}.lb-panel .cap i{width:8px;height:8px;border-radius:50%;background:#8a8cff;box-shadow:0 0 8px #8a8cff}
.lb-panel .hd{display:flex;align-items:center;gap:4px}.lb-panel .st{display:flex;align-items:center;gap:6px;margin:8px 0 6px;color:#ffb85a}
.lb-panel .st.missing{color:#8fb0ff}.lb-panel .st.fresh{color:#5fe0b8}.lb-panel .st .d{margin-left:auto;font-size:13px;color:#8d97b2}.lb-panel p{margin:6px 0 10px;max-height:9em;overflow:auto}
.lb-panel .row{display:flex;gap:8px;align-items:center}.lb-panel form{display:flex;flex-direction:column;gap:8px}
.lb-panel form.ans{flex-direction:row}.lb-panel input[type=text]{flex:1;min-width:0;width:100%;box-sizing:border-box;font:inherit;color:inherit;background:#0a0e19;border:1px solid #222a3e;border-radius:10px;padding:9px 12px}
.lb-panel select{flex:1;min-width:0;font:inherit;color:inherit;background:#0a0e19;border:1px solid #222a3e;border-radius:10px;padding:8px 10px}
.lb-panel label{display:flex;align-items:center;gap:8px;color:#8d97b2;flex:1}.lb-panel label:has(input[type=checkbox]){flex:0 0 auto;cursor:pointer}.lb-panel input[type=checkbox]{width:18px;height:18px;accent-color:#6ea8ff}
.lb-panel button{display:inline-flex;align-items:center;justify-content:center;min-width:40px;height:40px;color:#aab3c9;background:none;border:1px solid transparent;border-radius:10px;cursor:pointer}
.lb-panel button:hover:not(:disabled){background:#111628;color:#fff}.lb-panel button:disabled,.lb-panel input:disabled{opacity:.5;cursor:default}
.lb-panel .go{background:#18213a;border-color:#6ea8ff;color:#fff}.lb-panel .seg{display:flex;gap:6px}.lb-panel .seg button{flex:1;border-color:#222a3e}.lb-panel .seg button[aria-checked=true]{background:#18213a;border-color:#6ea8ff;color:#fff}
.lb-panel [data-edit][aria-pressed=true]{background:#18213a;border-color:#6ea8ff;color:#fff}
.lb-panel :focus-visible{outline:2px solid #7fb0ff}.lb-panel .note{margin-top:10px;font-size:14px;line-height:1.6}
.lb-panel .note div{color:#8d97b2}.lb-panel .note .after{color:#5fe0b8}.lb-panel .note.err{color:#ffb4a8}.lb-panel form[aria-busy=true]{opacity:.7}
@keyframes lbin{from{opacity:0;transform:translateY(6px)}}@media (prefers-reduced-motion:reduce){.lb-panel{animation:none}}.lb-calm .lb-panel{animation:none}
@media (max-width:560px){.lb-panel{z-index:5;left:8px;right:8px;top:auto;bottom:8px;width:auto;max-height:62%;overflow:auto}}`;

const word = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const when = (d: number) => (d === 0 ? 'today' : `${d}d`);
const line = (state: string, days: number, value: string | null) => { const v = shownDate(value, days); return `${word(state)} · ${when(days)}${v ? ` · ${v}` : ''}`; };

interface Draft { name: string; domain: string; lastVerified: string; complianceReviewed: boolean; migrationPlanConfirmed: boolean; status: RecordStatus | ''; notes: string }

/** One small panel: record detail, the exact question with an answer box, and an edit mode for the allow-listed fields. Text set with textContent only. */
export function createPanel(
  root: HTMLElement,
  onSubmit: (factId: number, answer: string) => Promise<Answered | null>,
  onClose: () => void = () => {},
  record?: RecordApi,
): Panel {
  const style = document.createElement('style'); style.textContent = CSS; root.appendChild(style);
  const el = document.createElement('div');
  el.className = 'lb-panel'; el.hidden = true; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Open question');
  const editBtn = record ? `<button type="button" data-edit aria-label="Edit record" aria-pressed="false" title="Edit record" disabled>${svg(ICON.edit)}</button>` : '';
  el.innerHTML = `<div class="cap"><i></i>Focus</div><div class="hd"><h2></h2>${editBtn}<button type="button" data-x aria-label="Close" title="Close">${svg(ICON.close)}</button></div>
<div class="st"></div><p class="q"></p>
<form class="row ans"><input type="text" name="a" aria-label="Your answer" placeholder="Your answer" autocomplete="off"><button class="go" type="submit" aria-label="Save answer" title="Save answer">${svg(ICON.check)}</button></form>
<form class="ed" hidden>
<label title="Name">${svg(ICON.tag)}<input type="text" name="name" aria-label="Name" autocomplete="off" maxlength="120"></label>
<label title="Domain">${svg(ICON.grid)}<select name="domain" aria-label="Domain">${DOMAINS.map((d) => `<option value="${d}">${word(d)}</option>`).join('')}</select></label>
<label title="Last verified">${svg(ICON.cal)}<input type="text" name="lastVerified" aria-label="Last verified" placeholder="YYYY-MM-DD" inputmode="numeric" autocomplete="off"></label>
<div class="row"><label title="Compliance reviewed">${svg(ICON.shield)}<input type="checkbox" name="complianceReviewed" aria-label="Compliance reviewed"></label>
<label title="Migration plan confirmed">${svg(ICON.route)}<input type="checkbox" name="migrationPlanConfirmed" aria-label="Migration plan confirmed"></label></div>
<div class="seg" role="radiogroup" aria-label="Status">${STATUSES.map(([k, n]) => `<button type="button" role="radio" aria-checked="false" data-status="${k}" aria-label="${n}" title="${n}">${svg(ICON[k])}</button>`).join('')}</div>
<label title="Notes">${svg(ICON.note)}<input type="text" name="notes" aria-label="Notes" autocomplete="off"></label>
<div class="row"><button class="go" type="submit" aria-label="Save changes" title="Save changes" style="flex:1">${svg(ICON.check)}</button></div></form>
<div class="note" aria-live="polite"></div>`;
  root.appendChild(el);
  const $ = <T extends Element>(q: string) => el.querySelector(q) as T;
  const title = $<HTMLElement>('h2'), st = $<HTMLElement>('.st'), q = $<HTMLElement>('.q'), form = $<HTMLFormElement>('form.ans'), ed = $<HTMLFormElement>('form.ed');
  const input = $<HTMLInputElement>('input[name=a]'), note = $<HTMLElement>('.note'), editToggle = el.querySelector<HTMLButtonElement>('[data-edit]');
  const f = (n: string) => ed.elements.namedItem(n) as HTMLInputElement;
  const dom = ed.elements.namedItem('domain') as HTMLSelectElement;
  const segs = [...el.querySelectorAll<HTMLButtonElement>('[data-status]')];
  let returnTo: (() => HTMLElement | null) | null = null;
  let current: Fact | null = null, loaded: RecordDetail | null = null, editing = false, answered = false, frozen = false, status: RecordStatus | '' = '';
  const drafts = new Map<number, string>();   // typed answers survive Escape and stepping to another question
  const editDrafts = new Map<number, Draft>(); // so do half-made edits

  const readDraft = (): Draft => ({ name: f('name').value, domain: dom.value, lastVerified: f('lastVerified').value, complianceReviewed: f('complianceReviewed').checked, migrationPlanConfirmed: f('migrationPlanConfirmed').checked, status, notes: f('notes').value });
  const fillDraft = (d: Draft) => {
    f('name').value = d.name; dom.value = d.domain; f('lastVerified').value = d.lastVerified; f('complianceReviewed').checked = d.complianceReviewed; f('migrationPlanConfirmed').checked = d.migrationPlanConfirmed; f('notes').value = d.notes; setStatus(d.status);
  };
  const fromRecord = (r: RecordDetail): Draft => ({ name: r.label, domain: r.domain ?? 'projects', lastVerified: r.lastVerified ?? '', complianceReviewed: r.complianceReviewed, migrationPlanConfirmed: r.migrationPlanConfirmed, status: r.status ?? '', notes: r.notes ?? '' });
  function setStatus(s: RecordStatus | '') { status = s; segs.forEach((b) => b.setAttribute('aria-checked', String(b.dataset['status'] === s))); }
  const stash = () => { if (!current) return; drafts.set(current.id, input.value); if (loaded) editDrafts.set(current.id, readDraft()); };

  const paintState = (state: string, days: number, date: string | null) => {
    st.className = `st ${state}`; st.innerHTML = svg(state === 'fresh' ? ICON.leaf : state === 'stale' ? ICON.clock : ICON.ask, 18);
    const t = document.createElement('span'); t.textContent = state === 'fresh' ? when(days) : state === 'stale' ? `${days}d` : '?'; st.append(t);
    const shown = shownDate(date, days); if (shown) { const d = document.createElement('span'); d.className = 'd'; d.textContent = shown; st.append(d); }
  };
  const showMode = () => {
    ed.hidden = !editing; form.hidden = editing || answered; q.hidden = editing;
    editToggle?.setAttribute('aria-pressed', String(editing));
  };
  const lock = (on: boolean) => { el.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('input, select, .go, [data-status]').forEach((c) => { c.disabled = on; }); };

  const close = () => {
    if (current) stash();
    const back = returnTo?.() ?? null; returnTo = null;
    el.hidden = true; current = null; loaded = null; editing = false; answered = false; frozen = false; onClose();
    // focus goes back to what opened the panel, so a keyboard user is not dropped at the top of the page
    if (back && back.isConnected) back.focus();
  };
  const open = (fact: Fact, question: string, opener?: () => HTMLElement | null) => {
    stash();
    if (el.hidden) { const prev = document.activeElement as HTMLElement | null; returnTo = opener ?? (() => (prev && prev !== document.body ? prev : null)); }
    else if (opener) returnTo = opener; // stepping to another record keeps the original way back
    current = fact; loaded = null; editing = false; answered = false; frozen = false; lock(false);
    title.textContent = fact.key; paintState(fact.state, fact.daysSinceVerified, null);
    q.textContent = question; note.replaceChildren(); input.value = drafts.get(fact.id) ?? ''; showMode();
    if (editToggle) editToggle.disabled = true;
    el.hidden = false; input.focus();
    if (record) {
      const id = fact.id;
      void record.load(id).then((r) => {
        if (!r || current?.id !== id) return;
        loaded = r; paintState(r.state, r.ageDays, r.lastVerified); if (r.question) q.textContent = r.question;
        fillDraft(editDrafts.get(id) ?? fromRecord(r)); if (editToggle && !frozen) editToggle.disabled = false;
      }).catch(() => { /* offline: the detail from the loaded data stays on screen, edit stays off */ });
    }
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!current || frozen) return;
    if (form.getAttribute('aria-busy') === 'true') return; // one submit at a time
    const asked = current;
    let res: Answered | null;
    note.className = 'note'; note.setAttribute('role', 'status');
    form.setAttribute('aria-busy', 'true'); lock(true);
    try { res = await onSubmit(asked.id, input.value); }
    catch (err) { form.removeAttribute('aria-busy'); if (current === asked && !frozen) lock(false); note.className = 'note err'; note.setAttribute('role', 'alert'); note.textContent = err instanceof Error && err.message ? err.message : 'Not saved.'; return; } // typed text stays
    form.removeAttribute('aria-busy'); if (current === asked && !frozen) lock(false);
    if (current !== asked) return; // the panel moved on while the answer was in flight
    if (!res) { note.textContent = 'Type an answer first.'; return; }
    drafts.delete(asked.id);
    answered = true; form.hidden = true; q.hidden = true;
    paintState(res.after.state, res.after.daysSinceVerified, null); // the record turns fresh right here
    const a = document.createElement('div'), b = document.createElement('div');
    a.textContent = `Before: ${line(res.before.state, res.before.daysSinceVerified, res.before.value)}`; b.textContent = `After: ${line(res.after.state, res.after.daysSinceVerified, res.after.value)}`; b.className = 'after';
    note.replaceChildren(a, b);
  });

  const cancelEdit = () => { // Escape in edit mode: the typed changes are dropped, the saved values come back, nothing is sent
    if (!current) return;
    editing = false; note.className = 'note'; note.replaceChildren(); if (loaded) fillDraft(fromRecord(loaded)); editDrafts.delete(current.id); showMode(); editToggle?.focus();
  };
  editToggle?.addEventListener('click', () => { if (editing) { cancelEdit(); return; } editing = true; note.replaceChildren(); showMode(); f('name').focus(); });
  segs.forEach((b) => b.addEventListener('click', () => setStatus(b.dataset['status'] as RecordStatus)));
  ed.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!current || !loaded || !record || frozen) return;
    // only what changed is sent; the same checks as the backend run first and stop a bad edit here
    const d = readDraft(), o = fromRecord(loaded), patch: Record<string, unknown> = {};
    if (d.name.trim() !== o.name.trim()) patch['name'] = d.name;
    if (d.domain !== o.domain) patch['domain'] = d.domain;
    if (d.lastVerified.trim() !== o.lastVerified) patch['lastVerified'] = d.lastVerified;
    if (d.complianceReviewed !== o.complianceReviewed) patch['complianceReviewed'] = d.complianceReviewed;
    if (d.migrationPlanConfirmed !== o.migrationPlanConfirmed) patch['migrationPlanConfirmed'] = d.migrationPlanConfirmed;
    if (d.status !== o.status && d.status !== '') patch['status'] = d.status;
    if (d.notes.trim() !== o.notes) patch['notes'] = d.notes;
    const v = validatePatch(patch);
    if (!v.ok) { note.className = 'note err'; note.setAttribute('role', 'alert'); note.textContent = v.message; return; }
    const before = loaded;
    note.className = 'note'; note.setAttribute('role', 'status'); ed.setAttribute('aria-busy', 'true'); lock(true);
    try {
      const r = await record.save(current.id, v.patch);
      if (!r) { note.className = 'note err'; note.textContent = 'That record is gone.'; return; }
      title.textContent = r.label; loaded = r; editDrafts.delete(current.id); fillDraft(fromRecord(r)); paintState(r.state, r.ageDays, r.lastVerified);
      if (r.question) q.textContent = r.question;
      const a = document.createElement('div'), b = document.createElement('div');
      a.textContent = `Before: ${line(before.state, before.ageDays, before.lastVerified)}`; b.textContent = `After: ${line(r.state, r.ageDays, r.lastVerified)}`; b.className = 'after';
      note.replaceChildren(a, b);
    } catch (err) { note.className = 'note err'; note.setAttribute('role', 'alert'); note.textContent = err instanceof Error && err.message ? err.message : 'Not saved.'; } // typed text stays in the fields; the saved record is unchanged
    finally { ed.removeAttribute('aria-busy'); if (!frozen) lock(false); }
  });

  $<HTMLButtonElement>('[data-x]').addEventListener('click', close);
  el.addEventListener('keydown', (e) => { trapTab(e, el); });
  const key = (e: KeyboardEvent) => { const tgt = (e.target as HTMLElement | null)?.dataset; if (tgt?.['search'] || tgt?.['token']) return; if (e.key === 'Escape' && !el.hidden) { e.preventDefault(); if (editing) cancelEdit(); else close(); } }; // capture: the panel closes first, the queue stays
  window.addEventListener('keydown', key, true);
  return {
    open, close,
    freeze(message: string) { if (el.hidden) return; frozen = true; lock(true); if (editToggle) editToggle.disabled = true; note.textContent = message; },
    dispose() { window.removeEventListener('keydown', key, true); el.remove(); style.remove(); },
  };
}
