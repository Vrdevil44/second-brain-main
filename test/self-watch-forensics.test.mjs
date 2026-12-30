/**
 * test/self-watch-forensics.test.mjs
 *
 * Phase 4 (g4) hardening — death-budget escalation + forensic capture
 * (coordinator QA, written BEFORE the build; the builder may not edit
 * this file).
 *
 * The defect class: a daemon that keeps dying and being restarted is
 * "handled" forever — nobody is ever told it died seven times in a
 * day, and by the time a human looks, the pidfile, the log tail and
 * the machine state that explained the deaths are gone. The hardening
 * contract for scripts/self-watch.mjs:
 *   - every death is recorded in a rolling 24h window; more than
 *     DEATH_BUDGET deaths of one daemon inside the window is a budget
 *     breach that escalates (marker file + escalation record);
 *   - BEFORE any restart plan runs, a forensic snapshot is captured
 *     (pidfile, log tail, boot time, /tmp and memory pressure, the
 *     process table) and written as plain text under a forensics dir,
 *     so the evidence survives the restart it precedes.
 *
 * Like the sibling suite, this file imports the pure exported
 * functions and exercises THEM with fixed timestamps (no wall-clock
 * dependence), exercises collectForensics against fixture bridge
 * dirs under /tmp (never the real ~/workspace/brain-bridge), and pins
 * the runner wiring textually against the module source.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modPath = join(root, 'scripts', 'self-watch.mjs');

assert.ok(existsSync(modPath), 'scripts/self-watch.mjs must exist');
const src = readFileSync(modPath, 'utf8');
const mod = await import(modPath);

// Fixed clock for every pure-function test: no wall-clock dependence.
const NOW_ISO = '2026-11-22T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const HOUR_MS = 60 * 60 * 1000;
const isoAgo = (ms) => new Date(NOW_MS - ms).toISOString();
const deaths = (daemon, count, ageMs = HOUR_MS) =>
  Array.from({ length: count }, () => ({ daemon, at: isoAgo(ageMs) }));

describe('death window constants', () => {
  it('the window is 24 hours and the budget is 6 deaths', () => {
    assert.equal(mod.DEATH_WINDOW_MS, 24 * 60 * 60 * 1000);
    assert.equal(mod.DEATH_BUDGET, 6);
  });
});

describe('pruneDeaths: rolling 24h window over the death record', () => {
  it('keeps entries inside the window and drops entries at or beyond it', () => {
    const input = [
      { daemon: 'doorbell', at: isoAgo(0) },
      { daemon: 'doorbell', at: isoAgo(mod.DEATH_WINDOW_MS - 1) },
      { daemon: 'doorbell', at: isoAgo(mod.DEATH_WINDOW_MS) },
      { daemon: 'doorbell', at: isoAgo(mod.DEATH_WINDOW_MS + HOUR_MS) },
    ];
    const out = mod.pruneDeaths(input, NOW_MS);
    assert.deepEqual(out, [input[0], input[1]]);
  });

  it('drops unparseable entries', () => {
    const input = [
      { daemon: 'doorbell', at: 'not-a-date' },
      { daemon: 'doorbell', at: '' },
      { daemon: 'doorbell', at: isoAgo(HOUR_MS) },
    ];
    assert.deepEqual(mod.pruneDeaths(input, NOW_MS), [input[2]]);
  });

  it('returns a NEW array and does not mutate the input', () => {
    const input = deaths('doorbell', 2);
    const snapshot = input.map((d) => ({ ...d }));
    const out = mod.pruneDeaths(input, NOW_MS);
    assert.notEqual(out, input);
    assert.deepEqual(input, snapshot);
    assert.deepEqual(out, snapshot);
  });

  it('an empty record stays empty', () => {
    assert.deepEqual(mod.pruneDeaths([], NOW_MS), []);
  });
});

describe('recordDeath: append one death, pruned to the window ending at that death', () => {
  it('appends {daemon, at} after the surviving entries', () => {
    const input = [{ daemon: 'inbox-watch', at: isoAgo(2 * HOUR_MS) }];
    const out = mod.recordDeath(input, 'doorbell', NOW_ISO);
    assert.deepEqual(out, [
      { daemon: 'inbox-watch', at: isoAgo(2 * HOUR_MS) },
      { daemon: 'doorbell', at: NOW_ISO },
    ]);
  });

  it('entries older than the window ending at the new death fall off', () => {
    const input = [
      { daemon: 'doorbell', at: isoAgo(25 * HOUR_MS) },
      { daemon: 'doorbell', at: isoAgo(HOUR_MS) },
    ];
    const out = mod.recordDeath(input, 'doorbell', NOW_ISO);
    assert.deepEqual(out, [
      { daemon: 'doorbell', at: isoAgo(HOUR_MS) },
      { daemon: 'doorbell', at: NOW_ISO },
    ]);
  });

  it('does not mutate the input', () => {
    const input = deaths('doorbell', 1);
    const snapshot = input.map((d) => ({ ...d }));
    mod.recordDeath(input, 'doorbell', NOW_ISO);
    assert.deepEqual(input, snapshot);
  });
});

describe('deathsInWindow: per-daemon count inside the window', () => {
  it('counts only that daemon, only inside the window', () => {
    const input = [
      ...deaths('doorbell', 3),
      ...deaths('inbox-watch', 2),
      ...deaths('doorbell', 4, 25 * HOUR_MS),
      { daemon: 'doorbell', at: 'not-a-date' },
    ];
    assert.equal(mod.deathsInWindow(input, 'doorbell', NOW_MS), 3);
    assert.equal(mod.deathsInWindow(input, 'inbox-watch', NOW_MS), 2);
    assert.equal(mod.deathsInWindow(input, 'relay-fastpoll', NOW_MS), 0);
  });
});

describe('budgetBreach: more than DEATH_BUDGET deaths in the window escalates', () => {
  it('exactly DEATH_BUDGET deaths is NOT a breach; one more is', () => {
    assert.deepEqual(mod.budgetBreach(deaths('doorbell', mod.DEATH_BUDGET), NOW_MS), []);
    assert.deepEqual(
      mod.budgetBreach(deaths('doorbell', mod.DEATH_BUDGET + 1), NOW_MS),
      [{ daemon: 'doorbell', count: mod.DEATH_BUDGET + 1 }],
    );
  });

  it('reports every breaching daemon, sorted by count descending', () => {
    const input = [
      ...deaths('inbox-watch', 7),
      ...deaths('doorbell', 9),
      ...deaths('relay-fastpoll', 6),
    ];
    assert.deepEqual(mod.budgetBreach(input, NOW_MS), [
      { daemon: 'doorbell', count: 9 },
      { daemon: 'inbox-watch', count: 7 },
    ]);
  });

  it('deaths outside the window do not count toward the budget', () => {
    const input = [
      ...deaths('doorbell', 7, 25 * HOUR_MS),
      ...deaths('doorbell', 2),
    ];
    assert.deepEqual(mod.budgetBreach(input, NOW_MS), []);
  });

  it('no deaths, no breach', () => {
    assert.deepEqual(mod.budgetBreach([], NOW_MS), []);
  });
});

describe('collectForensics: evidence captured before the restart', () => {
  const doorbell = () => mod.DAEMONS.find((d) => d.name === 'doorbell');
  const inboxWatch = () => mod.DAEMONS.find((d) => d.name === 'inbox-watch');

  it('captures pidfile, the last 50 log lines, and machine state types', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-forensics-'));
    const d = doorbell();
    writeFileSync(join(bridgeDir, d.pidfile), '424242\n');
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
    writeFileSync(join(bridgeDir, d.log), lines.join('\n') + '\n');

    const snap = mod.collectForensics({ bridgeDir, daemon: d, nowIso: NOW_ISO });

    assert.equal(snap.at, NOW_ISO);
    assert.equal(snap.daemon, 'doorbell');
    assert.equal(typeof snap.pidfileContent, 'string');
    assert.ok(snap.pidfileContent.includes('424242'), 'pidfile content captured raw');
    assert.equal(snap.logFile, 'doorbell-watch.log');
    assert.equal(snap.logTail.length, 50, 'tail is exactly the last 50 lines');
    assert.equal(snap.logTail[0], 'line 11');
    assert.equal(snap.logTail[49], 'line 60');
    // /proc reads are environment-dependent: types only, never values.
    assert.ok(snap.btime === null || (typeof snap.btime === 'number' && snap.btime > 0),
      'btime is null or a positive number');
    assert.ok(snap.tmp === null || typeof snap.tmp.usedPct === 'number',
      'tmp is null or carries a numeric usedPct');
    assert.ok(snap.mem && typeof snap.mem === 'object', 'mem is an object');
    assert.ok(snap.mem.memAvailableKb === null || typeof snap.mem.memAvailableKb === 'number',
      'mem.memAvailableKb is null or a number');
    assert.ok(Array.isArray(snap.processes), 'processes is an array');
    assert.ok(snap.processes.every((p) => typeof p === 'string'),
      'processes entries are "pid cmdline" strings');
  });

  it('a daemon without a log field falls back to `${name}.log` (the inbox-watch case)', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-forensics-'));
    const d = inboxWatch();
    assert.ok(!('log' in d) || !d.log, 'fixture premise: inbox-watch has no log field');
    writeFileSync(join(bridgeDir, 'inbox-watch.log'), 'inbox one\ninbox two\n');

    const snap = mod.collectForensics({ bridgeDir, daemon: d, nowIso: NOW_ISO });

    assert.equal(snap.daemon, 'inbox-watch');
    assert.equal(snap.logFile, 'inbox-watch.log');
    assert.deepEqual(snap.logTail, ['inbox one', 'inbox two']);
  });

  it('never throws on an empty bridge dir: null pidfile, empty tail', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-forensics-empty-'));
    let snap;
    assert.doesNotThrow(() => {
      snap = mod.collectForensics({ bridgeDir, daemon: doorbell(), nowIso: NOW_ISO });
    });
    assert.equal(snap.at, NOW_ISO);
    assert.equal(snap.daemon, 'doorbell');
    assert.equal(snap.pidfileContent, null);
    assert.ok(snap.logFile === null || typeof snap.logFile === 'string',
      'logFile is a basename or null');
    assert.deepEqual(snap.logTail, []);
    assert.ok(Array.isArray(snap.processes), 'processes is an array');
  });
});

describe('renderForensicSnapshot: plain text a human can read cold', () => {
  const snap = {
    at: NOW_ISO,
    daemon: 'doorbell',
    pidfileContent: '424242\n',
    logFile: 'doorbell-watch.log',
    logTail: ['sweep ok', 'sweep missed', 'died mid-sweep'],
    btime: 1795230418,
    tmp: { usedPct: 61 },
    mem: { memAvailableKb: 123456 },
    processes: ['1 init'],
  };

  it('contains the daemon name, the timestamp, the pidfile content and every log tail line', () => {
    const text = mod.renderForensicSnapshot(snap);
    assert.equal(typeof text, 'string');
    assert.ok(text.includes('doorbell'), 'daemon named');
    assert.ok(text.includes(NOW_ISO), 'timestamp shown');
    assert.ok(text.includes('424242'), 'pidfile content shown');
    for (const line of snap.logTail) {
      assert.ok(text.includes(line), `log tail line shown: ${line}`);
    }
  });

  it('a missing pidfile renders as a "none" marker, not a blank', () => {
    const text = mod.renderForensicSnapshot({ ...snap, pidfileContent: null });
    assert.ok(/none/i.test(text), 'pidfile absence is marked "none"');
  });
});

describe('writeForensicSnapshot: the snapshot lands on disk under the forensics dir', () => {
  it('creates the dir if missing, writes a <daemon>.txt whose content is the render output', () => {
    const base = mkdtempSync(join(tmpdir(), 'self-watch-forensics-write-'));
    const forensicsDir = join(base, 'nested', 'forensics');
    const snap = {
      at: NOW_ISO,
      daemon: 'doorbell',
      pidfileContent: null,
      logFile: 'doorbell-watch.log',
      logTail: ['last gasp'],
      btime: null,
      tmp: null,
      mem: { memAvailableKb: null },
      processes: [],
    };
    const path = mod.writeForensicSnapshot(forensicsDir, snap);
    assert.equal(typeof path, 'string');
    assert.ok(existsSync(path), 'snapshot file exists');
    assert.ok(basename(path).includes('doorbell'), 'file name contains the daemon name');
    assert.ok(basename(path).endsWith('.txt'), 'file name ends in .txt');
    assert.equal(readFileSync(path, 'utf8'), mod.renderForensicSnapshot(snap),
      'file content equals the render output');
  });
});

describe('escalationMarker: the budget-breach record', () => {
  it('carries at/kind/budget/windowHours/breaches with the recorded budget', () => {
    const breaches = [{ daemon: 'doorbell', count: 7 }];
    assert.deepEqual(mod.escalationMarker(breaches, NOW_ISO), {
      at: NOW_ISO,
      kind: 'self-watch-escalation',
      budget: mod.DEATH_BUDGET,
      windowHours: 24,
      breaches,
    });
  });
});

describe('wiring pins: the runner records deaths, captures forensics BEFORE restarting, and escalates', () => {
  it('the forensics dir defaults under the bridge dir, with a SELF_WATCH_FORENSICS_DIR env override', () => {
    assert.ok(src.includes('SELF_WATCH_FORENSICS_DIR'), 'env override named');
    assert.ok(
      /join\(\s*BRIDGE_DIR\s*,\s*['"][^'"]*forensic/i.test(src)
        || /\$\{BRIDGE_DIR\}\/[^'"`]*forensic/i.test(src)
        || /BRIDGE_DIR\s*\+[^;\n]*forensic/i.test(src),
      'forensics default lives under the bridge dir',
    );
  });

  it('a budget breach writes the .self-watch-escalation marker in the bridge dir', () => {
    assert.ok(src.includes('.self-watch-escalation'), 'escalation marker file named');
  });

  it('the forensic capture runs BEFORE the restart plan steps in the daemon loop', () => {
    const captureIdx = src.search(/collectForensics\s*\(/);
    const planIdx = src.indexOf('runPlanStep(step, d)');
    assert.ok(captureIdx !== -1, 'collectForensics is called in the module');
    assert.ok(planIdx !== -1, 'the plan-step runner is called in the daemon loop');
    assert.ok(captureIdx < planIdx,
      'forensics are captured before the restart plan executes (evidence survives the restart)');
  });

  it('the fresh state carries a deaths array', () => {
    assert.ok(/function freshState\(\)\s*\{[\s\S]*?deaths\s*:\s*\[\]/.test(src),
      'freshState() initialises deaths: []');
  });
});
