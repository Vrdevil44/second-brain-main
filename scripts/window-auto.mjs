#!/usr/bin/env node
// window-auto — opens the outward window by itself when the PUBLIC queue buffer is full.
// Owner supremacy: .brain/window-owner-off always wins. Personal-context items are never
// counted toward the buffer and never attempted. The window is closed again after the run.
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildQueue, runWindowPull, MAX_FETCH_PER_RUN } from './window-pull.mjs';

export const WINDOW_AUTO_THRESHOLD = 10;
export const WINDOW_AUTO_COOLDOWN_MS = 6 * 60 * 60 * 1000;

const toMs = (t) => (t instanceof Date ? t.getTime() : Number(t));

export function windowAutoDecision({ enabled, ownerOff, publicQueued, lastAutoAt, now, threshold = WINDOW_AUTO_THRESHOLD, cooldownMs = WINDOW_AUTO_COOLDOWN_MS } = {}) {
  if (ownerOff) return { run: false, reason: 'owner-off' };
  if (enabled) return { run: false, reason: 'already-open' };
  if (publicQueued < threshold) return { run: false, reason: 'below-buffer' };
  if (lastAutoAt != null && toMs(now) - toMs(lastAutoAt) < cooldownMs) return { run: false, reason: 'cooldown' };
  return { run: true, reason: 'buffer-full' };
}

export function publicWindowQueue(root) {
  return buildQueue({ root }).filter((item) => item.class === 'general');
}

export function readWindowAutoState(root) {
  try {
    const p = join(root, '.brain', 'window-auto.jsonl');
    if (!existsSync(p)) return null;
    const lines = readFileSync(p, 'utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      let r;
      try { r = JSON.parse(lines[i]); } catch { continue; }
      if (r && r.action === 'auto-run') {
        const ms = Date.parse(r.ts);
        if (!Number.isNaN(ms)) return ms;
      }
    }
    return null;
  } catch { return null; }
}

export async function runWindowAuto({ root, fetch, sleep, now, threshold, cooldownMs } = {}) {
  const clock = now instanceof Date ? now : new Date(now ?? Date.now());
  const enabled = existsSync(join(root, '.brain', 'window-pull-enabled'));
  const ownerOff = existsSync(join(root, '.brain', 'window-owner-off'));
  const queue = publicWindowQueue(root);
  const decision = windowAutoDecision({ enabled, ownerOff, publicQueued: queue.length, lastAutoAt: readWindowAutoState(root), now: clock, threshold, cooldownMs });
  const audit = (row) => {
    mkdirSync(join(root, '.brain'), { recursive: true });
    appendFileSync(join(root, '.brain', 'window-auto.jsonl'), JSON.stringify({ ts: clock.toISOString(), ...row }) + '\n');
  };
  if (!decision.run) {
    if (decision.reason === 'owner-off') audit({ action: 'stand-down', reason: 'owner-off' });
    return { decision };
  }
  // supremacy re-check immediately before opening
  if (existsSync(join(root, '.brain', 'window-owner-off'))) {
    audit({ action: 'stand-down', reason: 'owner-off' });
    return { decision: { run: false, reason: 'owner-off' } };
  }
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(join(root, '.brain', 'window-pull-enabled'), JSON.stringify({ enabled: true, at: clock.toISOString(), by: 'window-auto' }) + '\n');
  let result = null;
  try {
    result = await runWindowPull({ root, fetch, sleep, now: clock, limit: MAX_FETCH_PER_RUN });
  } finally {
    rmSync(join(root, '.brain', 'window-pull-enabled'), { force: true });
  }
  audit({ action: 'auto-run', outcome: result ? result.outcome : null, counts: result ? result.counts : null });
  return { decision, result };
}

// The awake-loop seam (core-think calls this once per think pass). The
// owner's OFF marker short-circuits BEFORE the runner is invoked:
// standing down is silent (no audit row, no queue read, no fetch, no
// switch file). Otherwise the runner is started and left to finish on
// its own; a synchronous throw or an async rejection inside the auto
// path is swallowed here, so it can never break the think pass.
export function runWindowAutoCycle({ root, impl, fetch, sleep } = {}) {
  try {
    if (existsSync(join(root, '.brain', 'window-owner-off'))) {
      return { ran: false, reason: 'owner-off' };
    }
    const p = (impl || runWindowAuto)({ root, fetch, sleep });
    if (p && typeof p.catch === 'function') p.catch(() => {});
    return { ran: true, reason: 'started' };
  } catch {
    return { ran: false, reason: 'error' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--root');
  const root = i > -1 && process.argv[i + 1] ? process.argv[i + 1] : process.cwd();
  runWindowAuto({ root }).then((r) => console.log(JSON.stringify(r.decision)));
}
