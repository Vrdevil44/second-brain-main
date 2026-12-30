import { createSource } from './data';
import { createTokenStore } from './data/token';
import { MspAuth } from './data/msp';
import { toGraph } from './data/graph';
import type { BrainState, Fact, Health } from './data/types';
import { createOrb } from './scene/orb';
import { watchCalm } from './ui/a11y';
import { askLine, firstMatch, runDump, runSync, startRecovery } from './ui/actions';
import { createChanges } from './ui/changes';
import { saveFile } from './ui/download';
import { createTextFilters, localMatch, visibleIds, type Chip } from './ui/filter';
import { createKeys } from './ui/keys';
import { step } from './ui/nav';
import { createPanel } from './ui/panel';
import { createQueue } from './ui/queue';
import { relations, touched } from './ui/relations';
import { createShell, type ShellMode } from './ui/shell';
import { createStrip } from './ui/strip';
import { isAllClear, chipList, queueFromGraph, tallyFromSummary, tallyOf, type QueueItem } from './ui/summary';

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
  let panelOpen = false, mode: ShellMode = 'explore';
  const domainSel = new Set<string>(), relSel = new Set<string>();
  let relKey = '';
  let items: QueueItem[] = [];
  let openId: number | null = null, lastIndex = -1;
  // filter: typed text (matched by the server when it can, else here) and the chips that are on
  // Search and Ask are two separate filters (see createTextFilters): typing in one never touches the other.
  const tf = createTextFilters();
  let seq = 0, askSeq = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const chips = new Set<Chip>();

  const paint = () => {
    const g = toGraph(state); // typed graph adapter: same shape from live or mock
    const base = src.summary ? tallyFromSummary(src.summary) : tallyOf(g); // Synced: the backend's own summary. Offline sample: counted from the sample. One tally for strip, open button, queue and domains.
    let visible = visibleIds(g, tf.combined(), chips);
    if (domainSel.size) { // a domain picked in the left panel narrows everything else
      const inDomain = new Set(state.facts.filter((f) => domainSel.has(f.region)).map((f) => f.id));
      visible = visible ? new Set([...visible].filter((id) => inDomain.has(id))) : inDomain;
    }
    const rels = relations(state.edges, new Set(state.facts.map((f) => f.nodeId)));
    [...relSel].forEach((k) => { if (!rels.some((r) => r.kind === k)) relSel.delete(k); });
    const tn = touched(rels, relSel); // a chosen relation narrows to the records it touches, and lights its arcs on the orb
    if (tn) { const ids = new Set(state.facts.filter((f) => tn.has(f.nodeId)).map((f) => f.id)); visible = visible ? new Set([...visible].filter((id) => ids.has(id))) : ids; }
    const key = [...relSel].sort().join('|'); if (key !== relKey) { relKey = key; orb.setRelations(relSel); }
    shell.setRelations(rels, relSel);
    items = queueFromGraph(g).filter((i) => !visible || visible.has(i.factId));
    strip.update({ counts: base, base, open: base.open, queueOpen: queue.isOpen(), changesOpen: changes.isOpen(), chips });
    queue.render(chips.size ? chipList(g, visible) : items, visible !== null); // a chip opens the records that make its count
    shell.setDomains(state, domainSel); shell.setPressed({ queue: queue.isOpen(), changes: changes.isOpen() }); const rgb = (c: readonly number[]) => `rgb(${c.map((n) => Math.round(n * 255)).join(',')})`;
    const view = mode === 'map' ? { title: 'Domains', rows: state.regions.map((r) => [r.name, String(state.facts.filter((f) => f.region === r.name).length), `rgb(${r.color})`] as [string, string, string]).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 4) }
      : mode === 'connect' ? { title: 'Relations', rows: rels.slice(0, 4).map((r) => [r.label, String(r.facts.size), rgb(r.color)] as [string, string, string]) }
      : mode === 'analyze' ? { title: 'Staleness', rows: ([['Fresh', base.fresh, '#5fe0b8'], ['Stale', base.stale, '#ffb85a'], ['Missing', base.missing, '#8fb0ff'], ['Flagged', base.alarm, '#ff8080']] as const).map(([l, n, c]) => [l, base.total ? `${Math.round((n / base.total) * 100)}%` : '0%', c] as [string, string, string]) }
      : undefined;
    shell.setFocusIdle(!panelOpen, base, view);
    orb.setQuiet(isAllClear(base));
    orb.setFilter(visible);
  };
  // Search (left panel field) and Ask (bottom box) each run their own match; neither writes into the other's text.
  const match = async (q: string): Promise<Set<number> | null> => (await src.searchRecords(q)) ?? localMatch(toGraph(state), q); // server when it can, else what is loaded
  const recomputeSearch = async () => {
    const mine = ++seq, q = tf.search.text.trim();
    if (!q) { tf.setSearch('', null); paint(); return; }
    const ids = await match(q);
    if (mine !== seq) return;
    tf.setSearch(q, ids); paint();
  };
  const recomputeAsk = async () => {
    const mine = ++askSeq, q = tf.ask.text.trim();
    if (!q) { tf.clearAsk(); paint(); return; }
    const ids = await match(q);
    if (mine !== askSeq) return;
    tf.setAsk(q, ids); paint();
  };
  const recompute = async () => { await Promise.all([recomputeSearch(), recomputeAsk()]); };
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
    return shell.questionsButton();
  };
  const pick = (f: Fact, origin: Origin = 'marker') => {
    openId = f.id; lastIndex = items.findIndex((i) => i.factId === f.id); panelOpen = true; shell.setFocusIdle(false);
    if (narrow?.matches) { queue.hide(); changes.hide(); } // on a small screen the panel takes the space
    orb.focus(f.id); orb.hold(true);
    panel.open(f, state.asks.find((a) => a.factId === f.id)?.question ?? `Is ${f.key.toLowerCase()} still right?`, backTo(f.id, origin));
  };
  const go = (id: number, origin: Origin = 'keys') => { const f = state.facts.find((x) => x.id === id); if (f) pick(f, origin); };

  const askFilter = async (text: string): Promise<string> => {
    tf.ask.text = text; await recomputeAsk(); // never writes into the Search field
    const ids = tf.ask.ids ?? new Set<number>();
    return askLine(text, state.facts.filter((f) => ids.has(f.id)));
  };
  const shell = createShell(root, {
    onQueue: () => { changes.hide(); queue.toggle(); },
    onChanges: () => { queue.hide(); if (changes.toggle()) void loadChanges(); },
    onMode: (m) => { mode = m; orb.setMode(m); shell.setMode(m); paint(); },
    onRelation: (kind) => { if (relSel.has(kind)) relSel.delete(kind); else relSel.add(kind); paint(); },
    onDomain: (name) => { if (domainSel.has(name)) domainSel.delete(name); else domainSel.add(name); paint(); },
    onSync: () => runSync({ reload, health, mode: () => src.mode }),
    onDump: () => runDump(src, saveFile),
    // Ask: typing filters the orb to matching records (same search as the panel), Enter opens the first match in Focus, Escape clears
    onAskType: (text) => askFilter(text),
    onAsk: async (text) => {
      const line = await askFilter(text);
      const first = firstMatch(state.facts, tf.ask.ids, items.map((i) => i.factId));
      if (first) go(first.id, 'keys');
      return line || 'No match';
    },
    onAskClear: () => { tf.clearAsk(); askSeq++; paint(); },
  });
  const queue = createQueue(root, (id) => { queue.hide(); go(id, 'queue'); }, () => paint());
  const changes = createChanges(root, () => paint());
  const strip = createStrip(root, {
    onToken: (t) => { if (t === null) tokens.clear(); else if (!tokens.set(t)) return false; rejected = false; lock(); return true; },
    onQueue: () => { changes.hide(); queue.toggle(); },
    onRetry: () => void reload(),
    onChanges: () => { queue.hide(); if (changes.toggle()) void loadChanges(); },
    onChip: (c) => { if (chips.has(c)) chips.delete(c); else chips.add(c); if (c === 'stale' || c === 'missing' || c === 'fresh') { if (chips.has(c)) { changes.hide(); if (!queue.isOpen()) queue.toggle(); } else if (!chips.has('stale') && !chips.has('missing') && !chips.has('fresh')) queue.hide(); } paint(); }, // the stale list opens only from its chip
    onQuery: (t) => { tf.search.text = t; clearTimeout(timer); if (t.trim() === '') void recomputeSearch(); else timer = setTimeout(() => void recomputeSearch(), 150); },
  }, { searchHost: shell.searchHost, slim: true });
  const panel = createPanel(root, async (factId, answer) => {
    try {
      const res = await src.answerFact(factId, answer);
      if (res) await reload();
      return res;
    } catch (e) { askToken(e); throw e;
    } finally {
      if (src.mode === 'mock') strip.setMode('mock');
    }
  }, () => { orb.hold(false); panelOpen = false; shell.setFocusIdle(true); }, {
    load: (id) => src.getRecord(id),
    save: async (id, patch) => { try { const r = await src.patchRecord(id, patch); if (r) await reload(); return r; } catch (e) { askToken(e); throw e; } },
  });
  const orb = createOrb(root, state, { onPick: (f) => pick(f, 'marker') });
  // The ids of one data source mean nothing to the other, so an open panel is locked (its text stays on screen) and the page reloads.
  src.onMode((m) => { strip.setMode(m); shell.setOffline(m === 'mock'); lock(); panel.freeze(m === 'mock' ? 'Backend offline. Showing sample data.' : 'Backend is back. Reopen the record.'); void reload(); });
  strip.setMode(src.mode); shell.setOffline(src.mode === 'mock'); lock(); orb.setMode(mode); shell.setMode(mode);
  createKeys((dir) => {
    const next = step(items, openId, dir, lastIndex);
    if (next) go(next.factId);
  }, () => shell.focusSearch());
  // Escape clears a search first (after an open panel, which closes first), before the queue or changes list close.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && strip.query() !== '' && !(e.target as HTMLElement | null)?.dataset?.['search'] && !(e.target as HTMLElement | null)?.dataset?.['token'] && !(e.target as HTMLElement | null)?.dataset?.['ask']) { e.preventDefault(); strip.clearQuery(); }
  }, true);
  paint();
  void health();
  // Backend down: the page says so, and looks for the backend again (4 s, 8 s, then every 15 s). It goes live by itself. When live, the health dot refreshes every 15 s.
  startRecovery({ mode: () => src.mode, probe: () => src.loadState(), onTry: (n) => shell.setOffline(true, n) });
  setInterval(() => { if (src.mode === 'live') void health(); }, 15000);
}
void boot();
