/**
 * test/self-watch-forensics-fix.test.mjs
 *
 * QA seat (non-builder) — fail-first suite for the forensic-291 fix lane.
 * The builder may not edit this file. Written against the CURRENT
 * scripts/self-watch.mjs, where both defects below are live, so the
 * carrier tests in this file must FAIL today and pass only once the
 * builder implements the contract.
 *
 * DEFECT B (episode merging): in main(), a death episode
 * (state.daemons[name].downSince) is only cleared by a LATER run that
 * assesses the daemon alive. A verified restart inside the death run
 * does NOT clear it. Proven live 2026-11-23: inbox-watch healed
 * 03:48Z (verified), died again ~03:51Z, and the 04:02Z run restarted
 * it with NO new forensic snapshot and NO new death record (downSince
 * was still the 03:33Z stamp). Required: a verified restart closes
 * the episode in the SAME run, so the next death is a new episode.
 *
 * DEFECT A (silent empty captures): the 03:33Z triple-death produced
 * three 0-byte forensic snapshot files while the daemon-death
 * Findings cited their paths as evidence. The capture path never
 * verifies its own output and swallows section failures silently.
 * Required: (1) collectForensics records per-section failures in
 * `captureErrors`; (2) the rendered snapshot names any failed section
 * in an explicit capture-error note; (3) the runner verifies the
 * written snapshot (verifyForensicSnapshot) and, on failure, appends
 * a 'capture-error' note to the file and queues a Finding recording
 * the capture failure; (4) the daemon-death Finding cites the
 * forensics path as evidence only when verification passed (that last
 * clause is exercised indirectly: the wiring pins require the
 * verification call and the capture-failure Finding to sit in the
 * capture block, before the restart plan steps, where the death
 * Finding is composed).
 *
 * Builder's contract relied on here (exported surface only):
 *   - collectForensics(...) result gains `captureErrors`: array of
 *     {section, error}; section names include 'log tail' for the log
 *     section. A missing pidfile / log file (ENOENT) is a legitimate
 *     recorded state, NOT a capture error; any other read failure
 *     (e.g. log path is a directory -> EISDIR) IS a capture error.
 *   - renderForensicSnapshot(snap): non-empty captureErrors -> output
 *     contains a section whose header line includes 'capture error'
 *     (case-insensitive) and names each failed section; empty/absent
 *     captureErrors -> output byte-identical to today's render (so:
 *     no capture-error section at all).
 *   - writeForensicSnapshot(dir, snap): unchanged contract (returns
 *     path string; file content equals render output).
 *   - NEW verifyForensicSnapshot(path): {ok: boolean, problems: []};
 *     ok is false when the file is unreadable, empty, or missing any
 *     of '== pidfile ==', '== environment ==', or a log-tail header
 *     ('== log tail'); ok is true for a normally written snapshot.
 *
 * House style, matched to the sibling suites: node:test, fixed
 * timestamps, pure exported functions exercised directly against
 * fixture bridge dirs under /tmp (never the real brain-bridge), and
 * runner wiring pinned textually against the module source.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modPath = join(root, 'scripts', 'self-watch.mjs');

assert.ok(existsSync(modPath), 'scripts/self-watch.mjs must exist');
const src = readFileSync(modPath, 'utf8');
const mod = await import(modPath);

// The runner wiring lives in main(); scope textual pins to it so a
// helper/export elsewhere in the file cannot satisfy them by accident.
const mainIdx = src.indexOf('function main()');
assert.ok(mainIdx !== -1, 'module source must contain main()');
const mainSrc = src.slice(mainIdx);

// Fixed clock for every pure-function test: no wall-clock dependence.
const NOW_ISO = '2026-11-23T04:02:00.000Z';

const doorbell = () => mod.DAEMONS.find((d) => d.name === 'doorbell');

// A hand-built, normally-shaped snapshot (mirrors the sibling suite).
const cleanSnap = () => ({
  at: NOW_ISO,
  daemon: 'doorbell',
  pidfileContent: '424242\n',
  logFile: 'doorbell-watch.log',
  logTail: ['sweep ok', 'sweep missed', 'died mid-sweep'],
  btime: 1795230418,
  tmp: { usedPct: 61 },
  mem: { memAvailableKb: 123456 },
  processes: ['1 init'],
  captureErrors: [],
});

// ------------------------------------------------------------------
// (i) DEFECT B — episode semantics
// ------------------------------------------------------------------

describe('DEFECT B (pure level): the intended episode state machine', () => {
  // Documentation-level test: episodeAdvance + recordDeath already
  // express this machine, so this PASSES today by design. It is NOT
  // the fail-first carrier for B — the wiring pin below is, because
  // the defect is that main() never advances the episode on a
  // verified in-run restart.
  it('down fires once, alive clears, a later down is a NEW episode with a new death record', () => {
    let downSince = null;
    let deaths = [];

    const first = mod.episodeAdvance(downSince, true, '2026-11-23T03:33:00.000Z');
    assert.equal(first.fired, true, 'first death fires');
    downSince = first.downSince;
    deaths = mod.recordDeath(deaths, 'inbox-watch', '2026-11-23T03:33:00.000Z');

    const stillDown = mod.episodeAdvance(downSince, true, '2026-11-23T03:40:00.000Z');
    assert.equal(stillDown.fired, false, 'same episode does not re-fire');
    assert.equal(stillDown.downSince, '2026-11-23T03:33:00.000Z', 'original stamp kept');

    const healed = mod.episodeAdvance(downSince, false, '2026-11-23T03:48:00.000Z');
    assert.equal(healed.downSince, null, 'recovery closes the episode');
    downSince = healed.downSince;

    const second = mod.episodeAdvance(downSince, true, '2026-11-23T03:51:00.000Z');
    assert.equal(second.fired, true, 'a death after recovery is a new episode and fires again');
    assert.equal(second.downSince, '2026-11-23T03:51:00.000Z', 'new episode carries its own stamp');
    deaths = mod.recordDeath(deaths, 'inbox-watch', '2026-11-23T03:51:00.000Z');
    assert.equal(deaths.length, 2, 'both episodes are recorded as deaths');
  });
});

describe('DEFECT B (wiring pin c): a verified restart closes the episode in the SAME run', () => {
  it('near ds.lastRestart, ds.downSince is cleared conditioned on the verified/ok flag', () => {
    const idx = mainSrc.indexOf('ds.lastRestart');
    assert.ok(idx !== -1, 'the runner records ds.lastRestart in the restart block');
    // Tolerant window around the lastRestart assignment: any
    // reasonable implementation clears downSince right there, either
    // as `if (ok) { ds.downSince = null; }`,
    // `if (ok) ds.downSince = episodeAdvance(ds.downSince, false, ...).downSince`,
    // or `ds.downSince = ok ? null : ds.downSince`.
    // Today this window contains NO downSince clearing at all (the
    // only clearing is in the alive branch, far above), so this fails.
    const window = mainSrc.slice(Math.max(0, idx - 600), idx + 1000);
    assert.ok(
      /(?:if\s*\(\s*(?:ok|verified)\b[^)\n]*\)\s*\{?|\b(?:ok|verified)\s*\?)[\s\S]{0,600}?ds\.downSince\s*=\s*(?:null|episodeAdvance\s*\(\s*ds\.downSince\s*,\s*false)/.test(window),
      'a verified restart must clear ds.downSince in the same run, near the ds.lastRestart '
      + 'assignment, conditioned on the restart verification flag (ok/verified) — clearing it '
      + 'only on a later alive run merges distinct death episodes (live 2026-11-23: the '
      + '03:51Z inbox-watch death produced no new snapshot and no new death record)',
    );
  });

  it('the same-run clearing is local to the restart block, not the distant alive branch', () => {
    // Belt-and-braces against a pin that passes vacuously via the
    // alive branch: a clearing assignment must exist within the
    // restart-block window around ds.lastRestart (either side of the
    // assignment — order between recording the restart and clearing
    // the episode is the builder's choice), together with the
    // verification flag that conditions it. Today the window holds
    // no clearing at all, so this fails.
    const idx = mainSrc.indexOf('ds.lastRestart');
    assert.ok(idx !== -1, 'the runner records ds.lastRestart in the restart block');
    const window = mainSrc.slice(Math.max(0, idx - 600), idx + 1000);
    const clearing = /ds\.downSince\s*=\s*(?:null|episodeAdvance\s*\(\s*ds\.downSince\s*,\s*false)/.exec(window);
    assert.ok(clearing,
      'a ds.downSince clearing assignment must appear in the restart-block window around ds.lastRestart');
    assert.ok(/\b(ok|verified)\b/.test(window),
      'the restart-block window must reference the verification flag (ok/verified) that conditions the clearing');
  });
});

// ------------------------------------------------------------------
// (ii) DEFECT A — capture failure is recorded, rendered, and written
// ------------------------------------------------------------------

describe('DEFECT A: collectForensics records per-section capture failures', () => {
  it('a log path that is a DIRECTORY is a capture error naming the log section', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-fix-eisdir-'));
    const d = doorbell();
    writeFileSync(join(bridgeDir, d.pidfile), '424242\n');
    // Fixture premise: readFileSync on a directory throws EISDIR —
    // a real read failure, unlike a merely missing log (ENOENT).
    mkdirSync(join(bridgeDir, d.log));

    const snap = mod.collectForensics({ bridgeDir, daemon: d, nowIso: NOW_ISO });

    assert.ok(Array.isArray(snap.captureErrors),
      'collectForensics result must carry a captureErrors array');
    assert.ok(snap.captureErrors.length >= 1,
      'the failed log read must be recorded, not swallowed silently');
    const logErr = snap.captureErrors.find((e) => e && /log/i.test(String(e.section)));
    assert.ok(logErr,
      `a captureErrors entry must name the log section (got ${JSON.stringify(snap.captureErrors)})`);
    assert.ok(logErr.error !== undefined && logErr.error !== null && String(logErr.error).length > 0,
      'the capture error entry must carry the failure (an {section, error} entry)');
    // The rest of the capture still happened: forensics never throws
    // and one bad section does not blank the others.
    assert.equal(snap.daemon, 'doorbell');
    assert.ok(String(snap.pidfileContent).includes('424242'), 'pidfile section still captured');
  });

  it('absence is NOT an error: an empty bridge dir yields captureErrors = []', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-fix-empty-'));
    const snap = mod.collectForensics({ bridgeDir, daemon: doorbell(), nowIso: NOW_ISO });
    assert.ok(Array.isArray(snap.captureErrors),
      'collectForensics result must carry a captureErrors array');
    assert.deepEqual(snap.captureErrors, [],
      'a missing pidfile / missing log file (ENOENT) is a legitimate recorded state, not a capture error');
    assert.equal(snap.pidfileContent, null);
    assert.deepEqual(snap.logTail, []);
  });

  it('a clean fixture yields captureErrors = []', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-fix-clean-'));
    const d = doorbell();
    writeFileSync(join(bridgeDir, d.pidfile), '424242\n');
    writeFileSync(join(bridgeDir, d.log), 'sweep ok\nsweep missed\n');
    const snap = mod.collectForensics({ bridgeDir, daemon: d, nowIso: NOW_ISO });
    assert.ok(Array.isArray(snap.captureErrors),
      'collectForensics result must carry a captureErrors array');
    assert.deepEqual(snap.captureErrors, [], 'no section failed, so no capture errors');
    assert.deepEqual(snap.logTail, ['sweep ok', 'sweep missed']);
  });
});

describe('DEFECT A: the rendered snapshot names failed sections in a capture-error note', () => {
  it('render of a log-failed snap contains the capture-error note, names the section, keeps all headers', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-fix-render-'));
    const d = doorbell();
    writeFileSync(join(bridgeDir, d.pidfile), '424242\n');
    mkdirSync(join(bridgeDir, d.log));
    const snap = mod.collectForensics({ bridgeDir, daemon: d, nowIso: NOW_ISO });

    const text = mod.renderForensicSnapshot(snap);
    const headerLines = text.split('\n').filter((l) => /capture error/i.test(l));
    assert.ok(headerLines.length >= 1,
      'the render must contain a section/header line naming the capture error — never a silent partial file');
    // The failed section is named somewhere in the note (the header
    // line itself or the lines of that note).
    const noteStart = text.search(/capture error/i);
    const note = text.slice(noteStart, noteStart + 500);
    assert.ok(/log/i.test(note), 'the capture-error note must name the failed (log) section');
    // A partial capture still renders every normal section header.
    assert.ok(text.includes('== pidfile =='), 'pidfile header present');
    assert.ok(text.includes('== environment =='), 'environment header present');
    assert.ok(/== processes/.test(text), 'processes header present');
    assert.ok(/== log tail/.test(text), 'log tail header present');
  });

  it('render of a hand-built snap with captureErrors names each failed section', () => {
    const snap = {
      ...cleanSnap(),
      captureErrors: [
        { section: 'log tail', error: 'EISDIR: illegal operation on a directory' },
        { section: 'meminfo', error: 'EACCES: permission denied' },
      ],
    };
    const text = mod.renderForensicSnapshot(snap);
    assert.ok(text.split('\n').some((l) => /capture error/i.test(l)),
      'a header line includes "capture error" when captureErrors is non-empty');
    assert.ok(text.includes('log tail'), 'the log tail failure is named');
    assert.ok(text.includes('meminfo'), 'the meminfo failure is named');
  });

  it('a clean render has NO capture-error section (empty/absent captureErrors renders as today)', () => {
    assert.ok(!/capture error/i.test(mod.renderForensicSnapshot(cleanSnap())),
      'captureErrors = [] must not add a capture-error section');
    const noField = cleanSnap();
    delete noField.captureErrors;
    assert.ok(!/capture error/i.test(mod.renderForensicSnapshot(noField)),
      'absent captureErrors must not add a capture-error section');
  });

  it('writeForensicSnapshot of a log-failed snap produces a non-empty file containing the note', () => {
    const bridgeDir = mkdtempSync(join(tmpdir(), 'self-watch-fix-write-bridge-'));
    const outDir = mkdtempSync(join(tmpdir(), 'self-watch-fix-write-out-'));
    const d = doorbell();
    writeFileSync(join(bridgeDir, d.pidfile), '424242\n');
    mkdirSync(join(bridgeDir, d.log));
    const snap = mod.collectForensics({ bridgeDir, daemon: d, nowIso: NOW_ISO });

    const path = mod.writeForensicSnapshot(outDir, snap);
    assert.equal(typeof path, 'string');
    assert.ok(existsSync(path), 'snapshot file exists');
    assert.ok(statSync(path).size > 0, 'snapshot file is non-empty (the 03:33Z files were 0 bytes)');
    const content = readFileSync(path, 'utf8');
    assert.ok(/capture error/i.test(content), 'the written file contains the capture-error note');
    assert.equal(content, mod.renderForensicSnapshot(snap),
      'file content still equals the render output (writeForensicSnapshot contract unchanged)');
  });
});

// ------------------------------------------------------------------
// (iii) verifyForensicSnapshot
// ------------------------------------------------------------------

describe('verifyForensicSnapshot: the runner can tell a real snapshot from an empty shell', () => {
  it('is exported as a function', () => {
    assert.equal(typeof mod.verifyForensicSnapshot, 'function',
      'verifyForensicSnapshot(path) must be a new export returning {ok, problems}');
  });

  it('ok = true for a normally written snapshot', () => {
    assert.equal(typeof mod.verifyForensicSnapshot, 'function', 'verifyForensicSnapshot exported');
    const dir = mkdtempSync(join(tmpdir(), 'self-watch-fix-verify-ok-'));
    const path = mod.writeForensicSnapshot(dir, cleanSnap());
    const res = mod.verifyForensicSnapshot(path);
    assert.ok(res && typeof res === 'object', 'returns an object');
    assert.equal(res.ok, true, `a normal snapshot verifies (problems: ${JSON.stringify(res.problems)})`);
    assert.ok(Array.isArray(res.problems), 'problems is an array');
    assert.deepEqual(res.problems, [], 'no problems for a normal snapshot');
  });

  it('ok = false for a 0-byte file (the 03:33Z failure shape)', () => {
    assert.equal(typeof mod.verifyForensicSnapshot, 'function', 'verifyForensicSnapshot exported');
    const dir = mkdtempSync(join(tmpdir(), 'self-watch-fix-verify-empty-'));
    const path = join(dir, 'empty.txt');
    writeFileSync(path, '');
    assert.equal(statSync(path).size, 0, 'fixture premise: file is 0 bytes');
    const res = mod.verifyForensicSnapshot(path);
    assert.equal(res.ok, false, 'an empty snapshot must not verify');
    assert.ok(Array.isArray(res.problems) && res.problems.length >= 1,
      'the failure is explained in problems');
    assert.ok(res.problems.every((p) => typeof p === 'string'), 'problems are strings');
  });

  it('ok = false for a file with content but missing section headers', () => {
    assert.equal(typeof mod.verifyForensicSnapshot, 'function', 'verifyForensicSnapshot exported');
    const dir = mkdtempSync(join(tmpdir(), 'self-watch-fix-verify-headers-'));
    const path = join(dir, 'no-headers.txt');
    writeFileSync(path, 'forensic snapshot: doorbell at some point\nsome plausible-looking text\n');
    const res = mod.verifyForensicSnapshot(path);
    assert.equal(res.ok, false, 'content without the section headers must not verify');
    assert.ok(Array.isArray(res.problems) && res.problems.length >= 1,
      'the missing headers are reported in problems');
  });

  it('ok = false for an unreadable / missing file', () => {
    assert.equal(typeof mod.verifyForensicSnapshot, 'function', 'verifyForensicSnapshot exported');
    const dir = mkdtempSync(join(tmpdir(), 'self-watch-fix-verify-missing-'));
    const res = mod.verifyForensicSnapshot(join(dir, 'does-not-exist.txt'));
    assert.equal(res.ok, false, 'a missing snapshot must not verify');
    assert.ok(Array.isArray(res.problems) && res.problems.length >= 1,
      'the failure is explained in problems');
  });
});

// ------------------------------------------------------------------
// (iv) DEFECT A wiring pins (a) and (b)
// ------------------------------------------------------------------

describe('DEFECT A (wiring pin a): the runner verifies the snapshot and queues a capture-failure Finding', () => {
  it('verifyForensicSnapshot is called in the capture block, after the write and before the restart plan steps', () => {
    const writeIdx = mainSrc.search(/writeForensicSnapshot\s*\(/);
    const verifyIdx = mainSrc.search(/verifyForensicSnapshot\s*\(/);
    const planIdx = mainSrc.indexOf('runPlanStep(step, d)');
    assert.ok(writeIdx !== -1, 'the runner writes the forensic snapshot in main()');
    assert.ok(verifyIdx !== -1, 'the runner must call verifyForensicSnapshot in main()');
    assert.ok(planIdx !== -1, 'the restart plan steps run in main()');
    assert.ok(verifyIdx > writeIdx,
      'verification happens after the snapshot write');
    assert.ok(verifyIdx < planIdx,
      'verification happens inside the capture block, before the restart plan steps destroy/overwrite the evidence');
  });

  it('a queue(...) call whose class or key mentions forensic/capture sits in the capture block', () => {
    const writeIdx = mainSrc.search(/writeForensicSnapshot\s*\(/);
    const planIdx = mainSrc.indexOf('runPlanStep(step, d)');
    assert.ok(writeIdx !== -1 && planIdx !== -1 && planIdx > writeIdx, 'capture block located');
    const block = mainSrc.slice(writeIdx, planIdx);
    // The existing queue('daemon-death', 'daemon:<name>', ...forensics
    // <path>...) does NOT satisfy this: its class and key name the
    // death, not the capture. The capture-failure Finding must name
    // the forensic/capture failure in its class or its key.
    const m = /queue\(\s*['"`]([^'"`]*)['"`]\s*,\s*['"`]([^'"`]*)['"`]/.exec(block);
    const forensicQueue = [...block.matchAll(/queue\(\s*['"`]([^'"`]*)['"`](?:\s*,\s*['"`]([^'"`]*)['"`])?/g)]
      .find((q) => /forensic|capture/i.test(q[1] || '') || /forensic|capture/i.test(q[2] || ''));
    assert.ok(forensicQueue,
      `the capture block must queue a Finding about the capture failure (class/key mentioning `
      + `'forensic' or 'capture'), beyond the existing 'daemon-death' Finding`
      + (m ? ` — the only queue() in the block today is class '${m[1]}', key '${m[2]}'` : ''));
  });

  it('the verification / captureErrors gate is what triggers that Finding (not an unconditional queue)', () => {
    const writeIdx = mainSrc.search(/writeForensicSnapshot\s*\(/);
    const planIdx = mainSrc.indexOf('runPlanStep(step, d)');
    assert.ok(writeIdx !== -1 && planIdx !== -1 && planIdx > writeIdx, 'capture block located');
    const block = mainSrc.slice(writeIdx, planIdx);
    assert.ok(/captureErrors/.test(block),
      'the capture block must consult snap.captureErrors when deciding the snapshot is not clean evidence');
    assert.ok(/verifyForensicSnapshot\s*\(/.test(block) && /!|\.ok\b|===?\s*false/.test(block),
      'the capture block must act on a failed verification (an ok check), not merely call and ignore it');
  });
});

describe('DEFECT A (wiring pin b): a failed snapshot file gets an explicit capture-error note appended', () => {
  it("the module source contains the literal string 'capture-error' for the appended note", () => {
    assert.ok(src.includes('capture-error'),
      "the note appended to a failed snapshot file must use the literal marker 'capture-error' "
      + 'so a human (or a later grep) can find every silently-failed capture');
  });

  it("the 'capture-error' marker is used in main()'s capture/append path, not only in a comment or the renderer", () => {
    assert.ok(mainSrc.includes('capture-error'),
      "main() itself must reference 'capture-error' (the runner appends the note to the failed file)");
    const planIdx = mainSrc.indexOf('runPlanStep(step, d)');
    assert.ok(planIdx !== -1, 'the restart plan steps run in main()');
    // Any occurrence of the marker that lives in the capture block
    // (before the plan steps) and sits near a file-append/write call
    // satisfies this — the marker may be inline in the append call or
    // in a nearby note constant the append uses.
    const occurrences = [...mainSrc.matchAll(/capture-error/g)].map((m) => m.index);
    const good = occurrences.some((markerIdx) => markerIdx < planIdx
      && /appendFileSync|append|writeFileSync/.test(
        mainSrc.slice(Math.max(0, markerIdx - 600), markerIdx + 600)));
    assert.ok(good,
      "a 'capture-error' marker must appear inside the capture block (before the restart plan "
      + 'steps) next to a file-append/write call — it is appended to the failed snapshot file');
  });
});
