import { createSource } from './data';
import { toGraph } from './data/graph';
import type { BrainState, Fact } from './data/types';
import { createOrb } from './scene/orb';
import { createChanges } from './ui/changes';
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

  const refresh = () => {
    const g = toGraph(state); // typed graph adapter: same shape from live or mock
    const sum = summarizeGraph(g);
    items = queueFromGraph(g);
    strip.update(sum, items.length, queue.isOpen(), changes.isOpen());
    queue.render(items);
    orb.setQuiet(isAllClear(sum));
  };
  const loadChanges = async () => { if (changes.isOpen()) changes.render(await src.getHistory(8)); };
  // After any answer the strip, queue and orb are rebuilt from a fresh read of the server, not from local clearing.
  const reload = async () => { state = await src.loadState(); orb.setState(state); refresh(); await loadChanges(); };
  const pick = (f: Fact) => {
    openId = f.id; lastIndex = items.findIndex((i) => i.factId === f.id);
    orb.focus(f.id); orb.hold(true);
    panel.open(f, state.asks.find((a) => a.factId === f.id)?.question ?? `Is ${f.key.toLowerCase()} still right?`);
  };
  const go = (id: number) => { const f = state.facts.find((x) => x.id === id); if (f) pick(f); };

  const queue = createQueue(root, (id) => { queue.hide(); go(id); }, () => refresh());
  const changes = createChanges(root, () => refresh());
  const strip = createStrip(root, () => { changes.hide(); queue.toggle(); }, () => void reload(), () => {
    queue.hide();
    if (changes.toggle()) void loadChanges();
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
    // after a save the strip, queue, orb and changes list are rebuilt from a fresh read of the server
    save: async (id, patch) => { const r = await src.patchRecord(id, patch); if (r) await reload(); return r; },
  });
  const orb = createOrb(root, state, { onPick: pick });
  // The ids of one data source mean nothing to the other, so an open panel is locked (its text stays on screen) and the page reloads.
  src.onMode((m) => { strip.setMode(m); panel.freeze(m === 'mock' ? 'Backend offline. Showing sample data.' : 'Backend is back. Reopen the record.'); void reload(); });
  strip.setMode(src.mode);
  createKeys((dir) => {
    const next = step(items, openId, dir, lastIndex);
    if (next) go(next.factId);
  });
  refresh();
  // While on the mock, look for the backend every 15 s. It switches to live by itself when it appears.
  setInterval(() => { if (src.mode === 'mock') void src.loadState(); }, 15000);
}
void boot();
