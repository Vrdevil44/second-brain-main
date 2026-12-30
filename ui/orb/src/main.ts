import { createSource } from './data';
import { createTokenStore } from './data/token';
import { MspAuth } from './data/msp';
import { toGraph } from './data/graph';
import type { BrainState, Fact, Health } from './data/types';
import { createOrb } from './scene/orb';
import { watchCalm } from './ui/a11y';
import { createChanges } from './ui/changes';
import { chipCounts, localMatch, visibleIds, type Chip } from './ui/filter';
import { createKeys } from './ui/keys';
import { step } from './ui/nav';
import { createPanel } from './ui/panel';
import { createQueue } from './ui/queue';
import { createStrip } from './ui/strip';
import { isAllClear, queueFromGraph, summarizeGraph, type QueueItem } from './ui/summary';

// Orb view. Reads the local synthetic MSP backend when it is up, the built-in synthetic mock when it is not.
// No storage. Chrome is icon-led, text-light.
async function boot() {
  const root = document.getElementById('app')!;
  root.style.position = 'relative';
  watchCalm(root); // reduced motion: class on the page, the orb reads the same query itself
  const narrow = window.matchMedia ? window.matchMedia('(max-width: 560px)') : null;
  const tokens = createTokenStore(); // session only: gone when the tab closes
  const src = createSource(() => tokens.get());
  let rejected = false, needed = false, lastHealth: Health | null = null;
  let state: BrainState = await src.loadState();
  let items: QueueItem[] = [];
  let openId: number | null = null, lastIndex = -1;
  // filter: typed text (matched by the server when it can, else here) and the chips that are on
  let query = '', textIds: Set<number> | null = null, seq = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const chips = new Set<Chip>();

  const paint = () => {
    const g = toGraph(state); // typed graph adapter: same shape from live or mock
    const base = summarizeGraph(g), visible = visibleIds(g, textIds, chips);
    items = queueFromGraph(g).filter((i) => !visible || visible.has(i.factId));
    strip.update({ counts: chipCounts(g, textIds), base, open: items.length, queueOpen: queue.isOpen(), changesOpen: changes.isOpen(), chips });
    queue.render(items, visible !== null);
    orb.setQuiet(isAllClear(base));
    orb.setFilter(visible);
  };
  const recompute = async () => {
    const mine = ++seq, q = query.trim();
    if (!q) { textIds = null; paint(); return; }
    const found = await src.searchRecords(q); // null: no records endpoint yet (or down), so filter what is loaded
    if (mine !== seq) return;
    textIds = found ?? localMatch(toGraph(state), q);
    paint();
  };
  const loadChanges = async () => { if (changes.isOpen()) changes.render(await src.getHistory(8)); };
  // lock icon: hidden on the mock (it never asks), otherwise none / set / needed (the server says so, or a write was refused) / rejected
  const lock = () => strip.setLock(src.mode === 'mock' ? 'hidden' : tokens.has() ? (rejected ? 'rejected' : 'set') : needed || lastHealth?.writeAuth === true ? 'needed' : 'none');
  const health = async () => { lastHealth = await src.getHealth(); strip.setHealth(lastHealth); lock(); };
  // a 401 keeps the typed text (the panel shows the short message) and moves focus to the lock
  const askToken = (e: unknown) => { if (e instanceof MspAuth) { rejected = e.rejected; needed = true; lock(); strip.focusLock(); } };
  // After any answer or save the strip, queue, orb and changes are rebuilt from a fresh read of the server.
  const reload = async () => { state = await src.loadState(); orb.setState(state); await recompute(); await loadChanges(); void health(); };
  // Where focus goes when the panel closes: the node that opened it, or the queue control. Looked up at close time, since nodes are rebuilt.
  type Origin = 'marker' | 'queue' | 'keys';
  const backTo = (id: number, origin: Origin): (() => HTMLElement | null) => () => {
    const mark = origin === 'marker' ? document.querySelector<HTMLElement>(`.lb-mark[data-fact="${id}"]`) : null;
    if (mark && mark.style.visibility !== 'hidden') return mark;
    return strip.queueButton();
  };
  const pick = (f: Fact, origin: Origin = 'marker') => {
    openId = f.id; lastIndex = items.findIndex((i) => i.factId === f.id);
    if (narrow?.matches) { queue.hide(); changes.hide(); } // on a small screen the panel takes the space
    orb.focus(f.id); orb.hold(true);
    panel.open(f, state.asks.find((a) => a.factId === f.id)?.question ?? `Is ${f.key.toLowerCase()} still right?`, backTo(f.id, origin));
  };
  const go = (id: number, origin: Origin = 'keys') => { const f = state.facts.find((x) => x.id === id); if (f) pick(f, origin); };

  const queue = createQueue(root, (id) => { queue.hide(); go(id, 'queue'); }, () => paint());
  const changes = createChanges(root, () => paint());
  const strip = createStrip(root, {
    onToken: (t) => { if (t === null) tokens.clear(); else if (!tokens.set(t)) return false; rejected = false; lock(); return true; },
    onQueue: () => { changes.hide(); queue.toggle(); },
    onRetry: () => void reload(),
    onChanges: () => { queue.hide(); if (changes.toggle()) void loadChanges(); },
    onChip: (c) => { if (chips.has(c)) chips.delete(c); else chips.add(c); paint(); },
    onQuery: (t) => { query = t; clearTimeout(timer); if (t.trim() === '') void recompute(); else timer = setTimeout(() => void recompute(), 150); },
  });
  const panel = createPanel(root, async (factId, answer) => {
    try {
      const res = await src.answerFact(factId, answer);
      if (res) await reload();
      return res;
    } catch (e) { askToken(e); throw e;
    } finally {
      if (src.mode === 'mock') strip.setMode('mock');
    }
  }, () => { orb.hold(false); }, {
    load: (id) => src.getRecord(id),
    save: async (id, patch) => { try { const r = await src.patchRecord(id, patch); if (r) await reload(); return r; } catch (e) { askToken(e); throw e; } },
  });
  const orb = createOrb(root, state, { onPick: (f) => pick(f, 'marker') });
  // The ids of one data source mean nothing to the other, so an open panel is locked (its text stays on screen) and the page reloads.
  src.onMode((m) => { strip.setMode(m); lock(); panel.freeze(m === 'mock' ? 'Backend offline. Showing sample data.' : 'Backend is back. Reopen the record.'); void reload(); });
  strip.setMode(src.mode); lock();
  createKeys((dir) => {
    const next = step(items, openId, dir, lastIndex);
    if (next) go(next.factId);
  }, () => strip.openSearch());
  // Escape clears a search first (after an open panel, which closes first), before the queue or changes list close.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && strip.query() !== '' && !(e.target as HTMLElement | null)?.dataset?.['search'] && !(e.target as HTMLElement | null)?.dataset?.['token']) { e.preventDefault(); strip.clearQuery(); }
  }, true);
  paint();
  void health();
  // Every 15 s: on the mock, look for the backend (it goes live by itself); when live, refresh the health dot.
  setInterval(() => { if (src.mode === 'mock') void src.loadState(); else void health(); }, 15000);
}
void boot();
