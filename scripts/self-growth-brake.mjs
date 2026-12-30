// self-growth-brake — the ◆19 auto-brake (design §c).
// Over a rolling week the step halts itself and files one demand if the
// parked share of touched questions is > 50%, the birth-proposal rejection
// rate is > 50%, or facts-per-pull is < 0.2. Resuming needs Max's review —
// the demand is the review vehicle; the brake never auto-clears.
//
// The brake state file (.brain/self-growth-brake.json) is the guard: while
// it carries tripped:true, pickResearchQuestions returns zero picks and a
// second checkAutoBrake files no second demand. clearBrake removes it (a
// Max action).
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { addDemand } from './demands.mjs';
import { weekLearnCounts } from './self-growth-metrics.mjs';

export const BRAKE_FILE = '.brain/self-growth-brake.json';
export const BRAKE_DEMAND_BUDGET_USD = 0.01;
export const PARKED_SHARE_THRESHOLD = 0.5;
export const BIRTH_REJECTION_THRESHOLD = 0.5;
export const FACTS_PER_PULL_THRESHOLD = 0.2;

const brakePath = (root) => join(root, BRAKE_FILE);
const nowIso = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()).toISOString();

// Read-only check of the brake state file (no new coupling): true only
// when the file exists, parses, and carries tripped:true. Absent or
// corrupt reads as not tripped (fail-open — a corrupt brake file must not
// wedge picking; checkAutoBrake re-evaluates from the real stores).
export function isBrakeTripped(root) {
  try {
    const p = brakePath(root);
    if (!existsSync(p)) return false;
    const st = JSON.parse(readFileSync(p, 'utf8'));
    return st && st.tripped === true;
  } catch {
    return false;
  }
}

function readBrakeState(root) {
  try {
    const p = brakePath(root);
    if (!existsSync(p)) return null;
    const st = JSON.parse(readFileSync(p, 'utf8'));
    return st && typeof st === 'object' ? st : null;
  } catch {
    return null;
  }
}

function writeBrakeState(root, state) {
  const p = brakePath(root);
  mkdirSync(join(root, '.brain'), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, p);
}

// evaluateBrake({ touched, parked, birthFiled, birthRejected, pulls,
// landedFacts }) -> { tripped, signals: [{ rule, value, threshold }] }
// (pure; all counts over a rolling week, supplied by the caller).
// Trip iff parked/touched > 0.5 (touched > 0), OR birthRejected/birthFiled
// > 0.5 (birthFiled > 0), OR (pulls > 0 AND landedFacts/pulls < 0.2).
// Boundary: exactly 0.5 / exactly 0.2 do NOT trip. Zero denominators
// never trip their rule. `value` is the ratio.
export function evaluateBrake({ touched = 0, parked = 0, birthFiled = 0, birthRejected = 0, pulls = 0, landedFacts = 0 } = {}) {
  const signals = [];
  if (touched > 0) {
    const value = parked / touched;
    if (value > PARKED_SHARE_THRESHOLD) signals.push({ rule: 'parked-share', value, threshold: PARKED_SHARE_THRESHOLD });
  }
  if (birthFiled > 0) {
    const value = birthRejected / birthFiled;
    if (value > BIRTH_REJECTION_THRESHOLD) signals.push({ rule: 'birth-rejection', value, threshold: BIRTH_REJECTION_THRESHOLD });
  }
  if (pulls > 0) {
    const value = landedFacts / pulls;
    if (value < FACTS_PER_PULL_THRESHOLD) signals.push({ rule: 'facts-per-pull', value, threshold: FACTS_PER_PULL_THRESHOLD });
  }
  return { tripped: signals.length > 0, signals };
}

// checkAutoBrake({ root, now }) -> { ok, tripped, signals, demandId? }.
// Reads the REAL stores in a fixture root over the rolling week ending at
// `now` (ISO string or Date; BRAIN_NOW when omitted). On trip it files
// EXACTLY ONE demand (kind 'research', source 'core', budget_usd 0.01)
// whose statement names the tripped rule(s) with the numbers, and writes
// .brain/self-growth-brake.json { tripped:true, at, signals }. A second
// call while tripped files NO second demand (the brake state file is the
// guard). Never trips on an empty week.
export function checkAutoBrake({ root, now } = {}) {
  const state = readBrakeState(root);
  if (state && state.tripped === true) {
    return { ok: true, tripped: true, signals: state.signals ?? [], demandId: state.demandId };
  }
  const c = weekLearnCounts({ root, now });
  const inputs = {
    touched: c.questions.touched.length,
    parked: c.questions.parked.length,
    birthFiled: c.births.filed.length,
    birthRejected: c.births.rejected.length,
    pulls: c.pulls.pulled,
    landedFacts: c.landedFacts.count,
  };
  const { tripped, signals } = evaluateBrake(inputs);
  if (!tripped) return { ok: true, tripped: false, signals: [] };
  const parts = [];
  for (const s of signals) {
    if (s.rule === 'parked-share') {
      parts.push(`parked-share ${inputs.parked} of ${inputs.touched} touched questions parked (${s.value.toFixed(2)} > ${s.threshold})`);
    } else if (s.rule === 'birth-rejection') {
      parts.push(`birth-rejection ${inputs.birthRejected} of ${inputs.birthFiled} birth proposals rejected (${s.value.toFixed(2)} > ${s.threshold})`);
    } else if (s.rule === 'facts-per-pull') {
      parts.push(`facts-per-pull ${inputs.landedFacts} landed facts from ${inputs.pulls} pulls (${s.value.toFixed(2)} < ${s.threshold})`);
    }
  }
  const statement = `AUTO-BRAKE (self-growth): research halted — ${parts.join('; ')}. Max review required before resume.`;
  const rationale = `The self-growth auto-brake tripped over the rolling week ending ${c.week.end}: ${parts.join('; ')}. Picking is halted until Max reviews this demand and clears the brake with clearBrake. The brake never auto-clears.`;
  const filed = addDemand({ root, kind: 'research', statement, rationale, budget: BRAKE_DEMAND_BUDGET_USD, source: 'core', asksHim: false, ev: [] });
  if (!filed.ok) return { ok: false, code: filed.code, reason: filed.reason, tripped: true, signals };
  const at = nowIso();
  writeBrakeState(root, { tripped: true, at, signals, demandId: filed.demand.id });
  return { ok: true, tripped: true, signals, demandId: filed.demand.id };
}

// clearBrake({ root }) -> { ok:true, ... }: removes the brake state file
// (a Max action); after clear, picks resume. Resume needs Max's review —
// the demand is the review vehicle; never auto-clear.
export function clearBrake({ root } = {}) {
  try {
    rmSync(brakePath(root), { force: true });
  } catch (e) {
    return { ok: false, code: 'CLEAR_FAILED', reason: `could not remove the brake state file: ${e.message}` };
  }
  return { ok: true, cleared: true };
}
