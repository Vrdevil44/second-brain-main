import type { DataSource } from '../data/DataSource';
import type { Fact } from '../data/types';

export interface SyncResult { state: 'done' | 'offline' | 'failed'; message: string }
export interface SyncDeps { reload(): Promise<void>; health(): Promise<void>; mode(): 'live' | 'mock' }

/** Sync: read graph, summary, questions (and health) again. Honest about the result: Synced, Offline (sample data stays, labelled) or failed. */
export async function runSync(d: SyncDeps): Promise<SyncResult> {
  try {
    await d.reload(); await d.health();
  } catch {
    return { state: 'failed', message: 'Sync failed. Try again.' };
  }
  return d.mode() === 'live' ? { state: 'done', message: 'Synced' } : { state: 'offline', message: 'Backend offline. Showing labelled sample data.' };
}

/** Dump: save a synthetic export as a JSON file. Live backend export when up, the labelled offline sample otherwise. */
export async function runDump(src: Pick<DataSource, 'exportSnapshot'>, save: (name: string, text: string) => void): Promise<string> {
  try {
    const f = await src.exportSnapshot();
    save(f.filename, f.json);
    return f.origin === 'live' ? `Saved ${f.filename} (${f.recordCount} synthetic records)` : `Offline: saved the labelled sample export (${f.recordCount} records)`;
  } catch {
    return 'Could not save the export.';
  }
}

/** Short, calm line under the Ask box. */
export const askLine = (text: string, found: Fact[]): string => (text.trim() === '' ? '' : found.length === 0 ? 'No match' : found.length === 1 ? found[0]!.key : `${found.length} found`);

/** The record Ask opens: the first match in queue order (open questions first), else the first match. */
export function firstMatch(facts: readonly Fact[], ids: ReadonlySet<number> | null, queueOrder: readonly number[]): Fact | null {
  if (!ids || ids.size === 0) return null;
  for (const id of queueOrder) if (ids.has(id)) { const f = facts.find((x) => x.id === id); if (f) return f; }
  return facts.find((f) => ids.has(f.id)) ?? null;
}

/**
 * Backend recovery: while the page is on the labelled sample, look for the backend again with a growing wait (4 s, 8 s, then every 15 s).
 * `probe` is the normal state load, so a successful try flips the page back to live by itself. Returns a stop function.
 */
export function startRecovery(d: { mode(): 'live' | 'mock'; probe(): Promise<unknown>; onTry?(attempts: number): void; delays?: readonly number[] }): () => void {
  const delays = d.delays ?? [4000, 8000, 15000];
  let attempts = 0, stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
  const next = () => {
    if (stopped) return;
    const wait = d.mode() === 'live' ? delays[delays.length - 1]! : delays[Math.min(attempts, delays.length - 1)]!;
    timer = setTimeout(async () => {
      if (d.mode() === 'mock') { attempts++; d.onTry?.(attempts); try { await d.probe(); } catch { /* still down */ } if (d.mode() === 'live') attempts = 0; } else attempts = 0;
      next();
    }, wait);
  };
  next();
  return () => { stopped = true; clearTimeout(timer); };
}
