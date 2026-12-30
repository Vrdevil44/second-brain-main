/**
 * test/self-watch.test.mjs
 *
 * Phase 4 (g4) — 24x7 self-watch, supervisor core (coordinator QA,
 * written BEFORE the build; the builder may not edit this file).
 *
 * The defect class (master plan Step 4): the brain's daemons die
 * without a reboot and a human notices; the live heartbeat is written
 * every 15 minutes and read by nobody; a stalled live-state beat
 * passes silently. scripts/self-watch.mjs is the supervisor: it
 * consumes the heartbeat, restarts dead brain-bridge daemons by the
 * proven procedure, and files one Finding per incident.
 *
 * The supervisor module is import-safe (its main runs only when the
 * file is executed directly), so this suite imports the pure decision
 * functions and exercises THEM, then pins the wiring textually (probe
 * targets, findings path, plan-step dispatch). The restart procedure
 * it must encode is the one proven in AGENTS.md: absolute-path start;
 * stop and start as separate calls; ps/proc check before any stop on
 * a stale pidfile (cross-kill hazard); aliveness by LOG ACTIVITY,
 * never by ps alone (PID-namespace blindness).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modPath = join(root, 'scripts', 'self-watch.mjs');

assert.ok(existsSync(modPath), 'scripts/self-watch.mjs must exist');
const src = readFileSync(modPath, 'utf8');
const mod = await import(modPath);

const FRESH = 60 * 1000; // a log written a minute ago
const STALE = 60 * 60 * 1000; // a log silent for an hour

describe('daemon registry pins the proven procedure facts', () => {
  it('covers exactly the three brain-bridge daemons with their real pidfiles', () => {
    assert.ok(Array.isArray(mod.DAEMONS), 'DAEMONS exported');
    const byName = Object.fromEntries(mod.DAEMONS.map((d) => [d.name, d]));
    assert.deepEqual(Object.keys(byName).sort(), ['doorbell', 'inbox-watch', 'relay-fastpoll']);
    // The pidfile names are the ones the watch scripts themselves use
    // (.doorbell.pid, NOT .doorbell-watch.pid — the recorded trap).
    assert.equal(byName['doorbell'].pidfile, '.doorbell.pid');
    assert.equal(byName['inbox-watch'].pidfile, '.inbox-watch.pid');
    assert.equal(byName['relay-fastpoll'].pidfile, '.relay-fastpoll.pid');
    assert.equal(byName['doorbell'].script, 'doorbell-watch.sh');
    assert.equal(byName['inbox-watch'].script, 'inbox-watch.sh');
    assert.equal(byName['relay-fastpoll'].script, 'relay-fastpoll.sh');
  });
});

describe('assessDaemon: aliveness by log activity, proc as cross-check', () => {
  it('a fresh log means alive even when proc is blind', () => {
    assert.equal(mod.assessDaemon({ logAgeMs: FRESH, proc: 'unreadable', quietOk: false }), 'alive');
    assert.equal(mod.assessDaemon({ logAgeMs: FRESH, proc: 'gone', quietOk: false }), 'alive');
  });

  it('a matching proc means alive even when the log is quiet', () => {
    assert.equal(mod.assessDaemon({ logAgeMs: STALE, proc: 'match', quietOk: true }), 'alive');
    assert.equal(mod.assessDaemon({ logAgeMs: STALE, proc: 'match', quietOk: false }), 'alive');
  });

  it('stale log + pid gone = dead; stale log + pid reused by another process = dead', () => {
    assert.equal(mod.assessDaemon({ logAgeMs: STALE, proc: 'gone', quietOk: false }), 'dead');
    assert.equal(mod.assessDaemon({ logAgeMs: STALE, proc: 'other', quietOk: false }), 'dead');
    assert.equal(mod.assessDaemon({ logAgeMs: null, proc: 'gone', quietOk: false }), 'dead');
  });

  it('stale log + unreadable proc = unknown (hands off, never a ps-only verdict)', () => {
    assert.equal(mod.assessDaemon({ logAgeMs: STALE, proc: 'unreadable', quietOk: false }), 'unknown');
    assert.equal(mod.assessDaemon({ logAgeMs: STALE, proc: 'unreadable', quietOk: true }), 'unknown');
    assert.equal(mod.assessDaemon({ logAgeMs: null, proc: 'unreadable', quietOk: true }), 'unknown');
  });

  it('thresholds are the recorded ones', () => {
    assert.equal(mod.LOG_FRESH_MS, 5 * 60 * 1000);
    assert.equal(mod.assessDaemon({ logAgeMs: mod.LOG_FRESH_MS, proc: 'gone', quietOk: false }), 'alive');
    assert.equal(mod.assessDaemon({ logAgeMs: mod.LOG_FRESH_MS + 1, proc: 'gone', quietOk: false }), 'dead');
  });
});

describe('planRestart: the proven procedure, cross-kill safe', () => {
  it('missing pidfile or dead pid: clear the stale pidfile, then start; never stop', () => {
    assert.deepEqual(mod.planRestart({ pid: 'missing' }), ['delete-pidfile', 'start']);
    assert.deepEqual(mod.planRestart({ pid: 'gone' }), ['delete-pidfile', 'start']);
  });

  it('pid reused by ANOTHER process: delete the pidfile only, NEVER stop (cross-kill hazard)', () => {
    const plan = mod.planRestart({ pid: 'other' });
    assert.deepEqual(plan, ['delete-pidfile', 'start']);
    assert.ok(!plan.includes('stop'), 'a reused pid must never be stopped');
  });

  it('pid verified as this daemon (hung): stop and start as SEPARATE steps', () => {
    assert.deepEqual(mod.planRestart({ pid: 'match' }), ['stop', 'start']);
  });

  it('pid ownership unreadable: hands off, empty plan', () => {
    assert.deepEqual(mod.planRestart({ pid: 'unreadable' }), []);
  });
});

describe('beatStalled: a frozen beat while heartbeats stay fresh', () => {
  const base = { beat: 2618, prevBeat: 2618, sinceMs: 46 * 60 * 1000, syncAgeMs: 2 * 60 * 1000, mindAgeMs: 60 * 1000 };

  it('the Nov 19 pattern (beat frozen ~46 min, heartbeats fresh) is a stall', () => {
    assert.equal(mod.beatStalled(base), true);
  });

  it('a beat that advanced is not a stall', () => {
    assert.equal(mod.beatStalled({ ...base, beat: 2619 }), false);
  });

  it('a short freeze is not yet a stall', () => {
    assert.equal(mod.beatStalled({ ...base, sinceMs: 10 * 60 * 1000 }), false);
    assert.equal(mod.beatStalled({ ...base, sinceMs: mod.STALL_MS }), true);
  });

  it('stale heartbeats mean the stall is unproven (the box may simply be down)', () => {
    assert.equal(mod.beatStalled({ ...base, syncAgeMs: 60 * 60 * 1000 }), false);
    assert.equal(mod.beatStalled({ ...base, mindAgeMs: 60 * 60 * 1000 }), false);
    assert.equal(mod.beatStalled({ ...base, syncAgeMs: null }), false);
    assert.equal(mod.beatStalled({ ...base, mindAgeMs: null }), false);
  });
});

describe('episodeAdvance: one Finding per incident episode, never per poll', () => {
  it('fires only on the alive->down transition', () => {
    assert.deepEqual(mod.episodeAdvance(null, true, '2026-11-20T00:00:00Z'), { downSince: '2026-11-20T00:00:00Z', fired: true });
    assert.deepEqual(mod.episodeAdvance('2026-11-20T00:00:00Z', true, '2026-11-20T00:15:00Z'), { downSince: '2026-11-20T00:00:00Z', fired: false });
    assert.deepEqual(mod.episodeAdvance('2026-11-20T00:00:00Z', false, '2026-11-20T00:30:00Z'), { downSince: null, fired: false });
    assert.deepEqual(mod.episodeAdvance(null, false, '2026-11-20T00:30:00Z'), { downSince: null, fired: false });
  });
});

describe('makeFinding: the Phase 2 Finding record shape', () => {
  it('carries at/class/source/key/detail with source self-watch', () => {
    const f = mod.makeFinding({ at: '2026-11-20T00:00:00Z', cls: 'daemon-death', key: 'daemon:doorbell', detail: 'doorbell log silent 42 min; restarted, sweeps resumed' });
    assert.deepEqual(f, {
      at: '2026-11-20T00:00:00Z',
      class: 'daemon-death',
      source: 'self-watch',
      key: 'daemon:doorbell',
      detail: 'doorbell log silent 42 min; restarted, sweeps resumed',
    });
  });
});

describe('recovery verification: fastpoll second-precision stamps', () => {
  it('the fastpoll recovery comparison allows stamp-precision slack', () => {
    // Live incident 2026-11-20: fastpoll restarted and logged
    // "fastpoll started" in the same second the restart began; its stamp
    // has no fractional part, so a strict >= against a millisecond
    // restart timestamp read as NOT verified even though it was running.
    assert.ok(/fastpoll[\s\S]{0,600}sinceMs - 2000/.test(src),
      'the fastpoll recovery comparison must allow 2s of stamp-precision slack');
  });
});

describe('wiring pins: the runner consumes, files and triggers what the phase requires', () => {
  it('the box probe reads the live heartbeat artefacts (T4.1 consumption)', () => {
    for (const name of ['offline-beat.json', 'live-health.json', 'bridge-last-sync', 'mind-heartbeat']) {
      assert.ok(src.includes(name), `probe must read ${name}`);
    }
  });

  it('findings are appended to the canonical box findings stream', () => {
    assert.ok(src.includes('/root/brain/runtime/findings.jsonl'), 'findings target the box findings.jsonl');
  });

  it('the health.learn artefact is refreshed from the consolidate clone (T4.2 trigger)', () => {
    assert.ok(src.includes('/root/brain/consolidate'), 'compute runs in the consolidate clone');
    assert.ok(src.includes('health-learn.mjs'), 'compute invokes scripts/health-learn.mjs');
  });

  it('plan steps dispatch stop and start as separate calls', () => {
    assert.ok(src.includes('step === "stop"') || src.includes("step === 'stop'"), 'stop dispatched as its own step');
    assert.ok(src.includes('step === "start"') || src.includes("step === 'start'"), 'start dispatched as its own step');
  });

  it('the supervisor keeps its own state file in the bridge dir', () => {
    assert.ok(src.includes('.self-watch-state.json'), 'state file named');
  });
});
