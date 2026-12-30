import { createSource } from './data';
import { toGraph } from './data/graph';
import type { BrainState, Fact } from './data/types';
import { createOrb } from './scene/orb';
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
  const src = createSource();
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
  const health = async () => { strip.setHealth(await src.getHealth()); };
  // After any answer or save the strip, queue, orb and changes are rebuilt from a fresh read of the server.
  const reload = async () => { state = await src.loadState(); orb.setState(state); await recompute(); await loadChanges(); void health(); };
  const pick = (f: Fact) => {
    openId = f.id; lastIndex = items.findIndex((i) => i.factId === f.id);
    orb.focus(f.id); orb.hold(true);
    panel.open(f, state.asks.find((a) => a.factId === f.id)?.question ?? `Is ${f.key.toLowerCase()} still right?`);
  };
  const go = (id: number) => { const f = state.facts.find((x) => x.id === id); if (f) pick(f); };

  const queue = createQueue(root, (id) => { queue.hide(); go(id); }, () => paint());
  const changes = createChanges(root, () => paint());
  const strip = createStrip(root, {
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
    } finally {
      if (src.mode === 'mock') strip.setMode('mock');
    }
  }, () => { orb.hold(false); }, {
    load: (id) => src.getRecord(id),
    save: async (id, patch) => { const r = await src.patchRecord(id, patch); if (r) await reload(); return r; },
  });
  const orb = createOrb(root, state, { onPick: pick });
  // The ids of one data source mean nothing to the other, so an open panel is locked (its text stays on screen) and the page reloads.
  src.onMode((m) => { strip.setMode(m); panel.freeze(m === 'mock' ? 'Backend offline. Showing sample data.' : 'Backend is back. Reopen the record.'); void reload(); });
  strip.setMode(src.mode);
  createKeys((dir) => {
    const next = step(items, openId, dir, lastIndex);
    if (next) go(next.factId);
  }, () => strip.openSearch());
  // Escape clears a search first (after an open panel, which closes first), before the queue or changes list close.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && strip.query() !== '' && !(e.target as HTMLElement | null)?.dataset?.['search']) { e.preventDefault(); strip.clearQuery(); }
  }, true);
  paint();
  void health();
  // Every 15 s: on the mock, look for the backend (it goes live by itself); when live, refresh the health dot.
  setInterval(() => { if (src.mode === 'mock') void src.loadState(); else void health(); }, 15000);
}
void boot();
