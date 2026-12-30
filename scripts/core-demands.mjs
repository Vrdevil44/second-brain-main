// core-demands.mjs — the core files its gaps through the governed demand store.
// planCoreDemands is pure; fileCoreDemands (async) and fileCoreDemandsSync
// (core-think's sync pass) read the store, plan, enforce the core ceiling and
// apply. Statements and rationales carry ids and counts only — never question
// text or fact text.
import { createHash } from 'node:crypto';
import { addDemand, readDemands } from './demands.mjs';
import { readQuestions } from './question-store.mjs';

export const OPEN_DEMAND_STATUSES = new Set(['proposed', 'approved', 'in-work']);
export const CORE_CEILING = 8;
const MAX_PER_PASS = 3;
const OPEN_QUESTION_STATES = new Set(['queued', 'asked']);

// demands: the array from demands.mjs readDemands. Pure.
export function countOpenCoreDemands(demands) {
  return demands.filter((d) => d.source === 'core' && OPEN_DEMAND_STATUSES.has(d.status)).length;
}

const questionKey = (text) => `q:${createHash('sha1').update(String(text)).digest('hex').slice(0, 12)}`;
const danglingKey = (d) => `${d.source}→${d.target}`;

function isDemanded(allDemands, key) {
  return allDemands.some((row) => (OPEN_DEMAND_STATUSES.has(row.status) || row.status === 'demoted')
    && ((typeof row.statement === 'string' && row.statement.includes(key))
      || (Array.isArray(row.ev) && row.ev.includes(key))));
}

// Pure — no IO.
export function planCoreDemands({
  contradictions = [], dangling = [], openQuestions = [], openDemands = [],
  allDemands = [], meshCovered = new Set(), maxPerPass = MAX_PER_PASS,
} = {}) {
  const filings = [];
  const skipped = [];

  if (openQuestions.length && !openDemands.some((d) => d.asks_him === true)) {
    const token = questionKey(openQuestions[0].question);
    if (isDemanded(allDemands, token)) {
      skipped.push({ coverKey: token, reason: 'already-demanded' });
    } else {
      filings.push({
        kind: 'research', budget: 0.01, asksHim: true, source: 'core', coverKey: token,
        statement: `Owner-answerable: the core holds an open question ${token} that only the owner can answer. Surface it for an answer.`,
        rationale: 'The core keeps at least one owner-answerable demand open while a question is waiting.',
        ev: [token],
      });
    }
  }

  const consider = (coverKey, build) => {
    if (meshCovered.has(coverKey)) { skipped.push({ coverKey, reason: 'covered-by-mesh-channel' }); return; }
    if (isDemanded(allDemands, coverKey)) { skipped.push({ coverKey, reason: 'already-demanded' }); return; }
    if (filings.length >= maxPerPass) { skipped.push({ coverKey, reason: 'cap' }); return; }
    filings.push({ kind: 'research', budget: 0.01, asksHim: false, source: 'core', coverKey, ...build() });
  };

  for (const c of contradictions) {
    consider(c.id, () => ({
      statement: `Contradiction ${c.id}: superseded but still wired into the mesh (${c.edges ?? 0} edges). Rewire or cut.`,
      rationale: 'The mesh carries no dead weight; a superseded fact must not keep live edges.',
      ev: [c.id],
    }));
  }
  for (const d of dangling) {
    const key = danglingKey(d);
    consider(key, () => ({
      statement: `Broken wire ${key}: the target does not exist. Repair the reference or cut the edge.`,
      rationale: 'A dangling edge rots trust in the whole mesh.',
      ev: [d.source, d.target],
    }));
  }
  return { filings, skipped };
}

// Shared by the async and sync paths: read defaults, plan, apply the ceiling.
function prepare({ root, contradictions, dangling, meshCovered, openQuestions, openDemands, allDemands }) {
  const demands = allDemands ?? readDemands(root);
  const open = openDemands ?? demands.filter((d) => OPEN_DEMAND_STATUSES.has(d.status));
  const questions = openQuestions ?? readQuestions(root).filter((q) => OPEN_QUESTION_STATES.has(q.state));
  const plan = planCoreDemands({ contradictions, dangling, openQuestions: questions, openDemands: open, allDemands: demands, meshCovered });
  const ceilinged = countOpenCoreDemands(demands) >= CORE_CEILING;
  return { plan, ceilinged };
}

function classify(result, coverKey, out) {
  if (result && result.ok === true && result.demand) out.filed.push({ coverKey, demand: result.demand });
  else if (result && (result.refused === true || result.ok === false)) out.refused.push({ coverKey, code: result.code || 'REFUSED' });
}

const toArgs = (root, f) => ({
  root, kind: f.kind, statement: f.statement, rationale: f.rationale,
  budget: f.budget, source: f.source, asksHim: f.asksHim, ev: f.ev,
});
const defaultImpl = (args) => addDemand(args);

export async function fileCoreDemands({
  root, contradictions = [], dangling = [], meshCovered = new Set(),
  openQuestions, openDemands, allDemands, fileImpl,
} = {}) {
  const { plan, ceilinged } = prepare({ root, contradictions, dangling, meshCovered, openQuestions, openDemands, allDemands });
  const out = { filed: [], refused: [], skipped: plan.skipped };
  if (ceilinged) {
    out.refused = plan.filings.map((f) => ({ coverKey: f.coverKey, code: 'CORE_CEILING' }));
    return out;
  }
  const impl = fileImpl ?? defaultImpl;
  for (const f of plan.filings) {
    try {
      classify(await impl(toArgs(root, f)), f.coverKey, out);
    } catch (err) {
      out.refused.push({ coverKey: f.coverKey, code: (err && err.code) || 'WRITE_FAILED' });
    }
  }
  return out;
}

// Sync twin for core-think. The apply loop is duplicated on purpose: the async
// path must await a possibly-async fileImpl, this one cannot.
export function fileCoreDemandsSync({ root, contradictions = [], dangling = [], meshCovered = new Set() } = {}) {
  const { plan, ceilinged } = prepare({ root, contradictions, dangling, meshCovered });
  const out = { filed: [], refused: [], skipped: plan.skipped };
  if (ceilinged) {
    out.refused = plan.filings.map((f) => ({ coverKey: f.coverKey, code: 'CORE_CEILING' }));
    return out;
  }
  for (const f of plan.filings) {
    try {
      classify(addDemand(toArgs(root, f)), f.coverKey, out);
    } catch (err) {
      out.refused.push({ coverKey: f.coverKey, code: (err && err.code) || 'WRITE_FAILED' });
    }
  }
  return out;
}
