// council-brief.mjs — P6-T5 (6C). LOCAL-ONLY: council operational data shown here, never sent to portal/ or any model/API sink. Read-only by construction.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildReport } from './ingestion-ledger.mjs';
import { readShortcomings, topicDisplay, MAX_ENTRIES } from './shortcomings-ledger.mjs';
import { readDemands } from './demands.mjs';
import { openDemands, committedCents, spentThisMonthCents, MAX_OPEN_DEMANDS, PER_DEMAND_BUDGET_USD, TOTAL_DEMAND_COMMITTED_USD, MONTHLY_DEMAND_SPEND_USD } from './demand-budget.mjs';

export const COUNCIL_BRIEF_USAGE = 'usage: brain council-brief [--json]';

// ---- time helpers: Vancouver calendar days, deterministic under BRAIN_NOW (6A convention)
const DAY_MS = 86400000;
const VAN_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' });
const vancouverDay = (v) => {
  try {
    const d = v instanceof Date ? v : new Date(v);
    if (Number.isNaN(d.getTime())) return null;
    const s = VAN_FMT.format(d);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  } catch { return null; }
};
const dayNum = (s) => Date.parse(`${s}T12:00:00Z`) / DAY_MS; // UTC noon avoids DST edges
const nowOf = (env) => {
  const raw = env && env.BRAIN_NOW;
  if (raw) { const d = new Date(raw); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
};
const fail = (code, message) => { const e = new Error(message); e.code = code; throw e; };

// ---- the FIXED proposal rule table (deterministic; owner_hint/gate are LITERALS, RC-6)
const PER_DEMAND_CAP_CENTS = Math.round(PER_DEMAND_BUDGET_USD * 100);
const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

const gapRef = (g) => `IG-${g.kind}-${g.date}`;

function ruleForGap(g) {
  const ref = gapRef(g);
  if (g.kind === 'failed-syncs') return {
    finding_ref: ref, topic: 'sync pipeline',
    plain_statement: `A sync failed on ${g.date}: ${g.detail}.`,
    improvement: 'Investigate the failed sync step so the pipeline runs clean.',
    expected_gain: 'the gap clears from the next brief',
    options: [{ version: 'investigate the failed sync', predicted_outcome: 'the failing step is identified and the next sync succeeds', est_cost_cents: 0 }],
    plan_item: 'Phase 3 sync pipeline', owner_hint: 'max', gate: 'auto',
  };
  if (g.kind === 'intake-no-sync' || g.kind === 'intake-no-tick') {
    const missing = g.kind === 'intake-no-sync' ? 'no sync ran' : 'no tick ran';
    return {
      finding_ref: ref, topic: 'intake pipeline',
      plain_statement: `Intake items arrived on ${g.date} but ${missing} that day.`,
      improvement: 'Confirm the pipeline ran for that date; rerun the missing step if needed.',
      expected_gain: 'the gap clears from the next brief',
      options: [{ version: 'confirm the pipeline ran', predicted_outcome: 'the missing step is confirmed or rerun and the gap clears', est_cost_cents: 0 }],
      plan_item: 'Phase 3 sync pipeline', owner_hint: 'max', gate: 'auto',
    };
  }
  // proposed-never-cleared and proposed-never-cleared-unknown share the one rule (no new rule kinds)
  return {
    finding_ref: ref, topic: 'validation gate',
    plain_statement: `A stale proposal is still waiting: ${g.detail}.`,
    improvement: 'Clear it (validate or reject) or escalate it so nothing stalls.',
    expected_gain: 'the stale proposal leaves the queue',
    options: [{ version: 'clear or escalate the stale proposal', predicted_outcome: 'the proposal is validated or rejected and the queue moves', est_cost_cents: 0 }],
    plan_item: 'R5 validation gate', owner_hint: 'him', gate: 'council',
  };
}

function ruleForShortcoming(r) {
  const topic = topicDisplay(r, []); // LOCAL-ONLY display: never raw question words
  if (r.status === 'candidate') return {
    finding_ref: r.id, topic,
    plain_statement: `The core spotted a shortcoming it cannot judge alone: ${topic}.`,
    improvement: 'His verdict in chat turns the candidate into a tracked shortcoming or drops it.',
    expected_gain: 'the shortcoming is accepted (tracked) or rejected with his word',
    options: [{ version: 'give your verdict in chat', predicted_outcome: 'the candidate becomes accepted or rejected', est_cost_cents: 0 }],
    plan_item: 'R12 shortcomings ledger', owner_hint: 'him', gate: 'council',
  };
  return {
    finding_ref: r.id, topic,
    plain_statement: `Tracked shortcoming still open: ${topic}.`,
    improvement: 'Resolve it through a demand the dev house delivers.',
    expected_gain: 'the shortcoming is resolved and leaves the tracked list',
    options: [{ version: 'resolve via a demand', predicted_outcome: 'a demand is filed or linked and delivered within its budget', est_cost_cents: PER_DEMAND_CAP_CENTS }],
    plan_item: 'R8 demand nodes', owner_hint: 'devhouse', gate: 'council',
  };
}

function ruleForDemand(d) {
  if (d.status === 'proposed') return {
    finding_ref: d.id, topic: d.statement,
    plain_statement: `Open demand awaiting council: ${d.statement}.`,
    improvement: 'The council approves it (work starts) or demotes it (dropped cleanly).',
    expected_gain: 'the demand moves to in-work or is demoted',
    options: [
      { version: 'council approves the demand', predicted_outcome: 'the demand moves to in-work within its budget', est_cost_cents: 0 },
      { version: 'council demotes the demand', predicted_outcome: 'the demand is demoted and nothing is spent', est_cost_cents: 0 },
    ],
    plan_item: 'R8 demand nodes', owner_hint: 'him', gate: 'council',
  };
  return {
    finding_ref: d.id, topic: d.statement,
    plain_statement: `Demand ${d.id} is ${d.status}: ${d.statement}.`,
    improvement: 'Complete the work and verify it done.',
    expected_gain: 'the demand is delivered and acquired as a permanent capability',
    options: [{ version: 'complete and verify the demand', predicted_outcome: 'the demand is delivered within its budget and verified', est_cost_cents: Math.min(Math.round(d.budget_usd * 100), PER_DEMAND_CAP_CENTS) }],
    plan_item: 'R8 demand nodes', owner_hint: 'devhouse', gate: 'council',
  };
}

function capProposal(kind) {
  if (kind === 'shortcomings') return {
    finding_ref: 'CAP-shortcomings', topic: 'shortcomings ledger capacity',
    plain_statement: `The shortcomings ledger is full (${MAX_ENTRIES} open rows). Nothing is auto-pruned.`,
    improvement: 'Demote or deliver shortcomings to free capacity.',
    expected_gain: 'open rows drop below the cap and new candidates can file again',
    options: [
      { version: 'demote low-value shortcomings', predicted_outcome: 'capacity frees and the ledger accepts new candidates', est_cost_cents: 0 },
      { version: 'deliver on tracked shortcomings', predicted_outcome: 'tracked rows resolve via demands and capacity frees', est_cost_cents: 0 },
    ],
    plan_item: 'R12/E4', owner_hint: 'him', gate: 'council',
  };
  if (kind === 'demands') return {
    finding_ref: 'CAP-demands', topic: 'demand capacity',
    plain_statement: `Open demands are at the runaway-guard cap (${MAX_OPEN_DEMANDS}). Nothing is auto-pruned.`,
    improvement: 'Demote or deliver a demand to free capacity.',
    expected_gain: 'open demands drop below the cap and new demands can file again',
    options: [
      { version: 'demote a low-value demand', predicted_outcome: 'capacity frees and new demands can file', est_cost_cents: 0 },
      { version: 'deliver an open demand', predicted_outcome: 'a demand is delivered and capacity frees', est_cost_cents: 0 },
    ],
    plan_item: 'R8 runaway guard', owner_hint: 'him', gate: 'council',
  };
  return {
    finding_ref: 'CAP-budget', topic: 'demand budget',
    plain_statement: 'Demand spending hit a cap (committed total or monthly spend). Spending is paused.',
    improvement: 'The council decides what continues; nothing resumes automatically.',
    expected_gain: 'spending resumes under council direction or stays paused',
    options: [{ version: 'council reviews demand spend', predicted_outcome: 'the council approves continued spend or keeps it paused', est_cost_cents: 0 }],
    plan_item: 'R8 runaway guard', owner_hint: 'him', gate: 'council',
  };
}

// newest 10 per topic_key within a status group (packet "newest 10", per-topic per the emotional-weight rule;
// his lossless correction is honored because every open item still gets exactly one proposal)
const newestPerTopic = (rows, n = 10) => {
  const byTopic = new Map();
  for (const r of rows) {
    const k = r.topic_key || '';
    if (!byTopic.has(k)) byTopic.set(k, []);
    byTopic.get(k).push(r);
  }
  const out = [];
  for (const rs of byTopic.values()) {
    rs.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || String(a.id).localeCompare(String(b.id)));
    out.push(...rs.slice(0, n));
  }
  out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return out;
};

export function buildCouncilBrief(root, env = process.env) {
  // RC-4 uniform fail-closed: any unbuildable input fails the whole brief, never a partial one.
  if (!existsSync(join(root, '.brain'))) fail('BRAIN_MISSING', '.brain/ missing; refusing to render a partial brief');
  if (!existsSync(join(root, 'core', 'demands.jsonl'))) fail('DEMANDS_STORE_MISSING', 'core/demands.jsonl missing; a brief that cannot see demands must not render');
  const now = nowOf(env);
  const today = vancouverDay(now);

  const gaps = buildReport(root, env).gaps; // straight from the report: no re-derivation, no filtering
  const srows = readShortcomings(root); // throws STORE_CORRUPT on a bad row
  const drows = readDemands(root); // throws STORE_CORRUPT on a bad row

  const candidates = srows.filter((r) => r.status === 'candidate');
  const tracked = srows.filter((r) => r.status === 'accepted');
  const openCount = candidates.length + tracked.length;
  const resolved = srows.filter((r) => r.status === 'resolved');
  const recentlyResolved = resolved.filter((r) => {
    const d = vancouverDay(r.resolved_at);
    return d !== null && today !== null && dayNum(today) - dayNum(d) >= 0 && dayNum(today) - dayNum(d) < 30;
  });

  const open = openDemands(drows);
  const committed = committedCents(drows);
  const spentMonth = spentThisMonthCents(root, drows, now);
  const budget = {
    committed_cents: committed,
    spent_this_month_cents: spentMonth,
    caps: {
      max_open_demands: MAX_OPEN_DEMANDS,
      per_demand_budget_usd: PER_DEMAND_BUDGET_USD,
      total_committed_usd: TOTAL_DEMAND_COMMITTED_USD,
      monthly_spend_usd: MONTHLY_DEMAND_SPEND_USD,
    },
  };

  const shortcomingsCapHit = openCount >= MAX_ENTRIES;
  const demandsCapHit = open.length >= MAX_OPEN_DEMANDS;
  const budgetCapHit = committed >= Math.round(TOTAL_DEMAND_COMMITTED_USD * 100) || spentMonth >= Math.round(MONTHLY_DEMAND_SPEND_USD * 100);

  const proposals = [];
  for (const g of gaps) proposals.push({ id: `P-${gapRef(g)}`, ...ruleForGap(g) });
  for (const r of [...candidates, ...tracked]) proposals.push({ id: `P-${r.id}`, ...ruleForShortcoming(r) });
  for (const d of open) proposals.push({ id: `P-${d.id}`, ...ruleForDemand(d) });
  if (shortcomingsCapHit) proposals.push({ id: 'P-CAP-shortcomings', ...capProposal('shortcomings') });
  if (demandsCapHit) proposals.push({ id: 'P-CAP-demands', ...capProposal('demands') });
  if (budgetCapHit) proposals.push({ id: 'P-CAP-budget', ...capProposal('budget') });
  proposals.sort((a, b) => a.finding_ref.localeCompare(b.finding_ref));

  // Decisions checklist: each finding appears at most once here (priority: awaiting-verdict >
  // capHit > council-gated), so Max renders one numbered question per finding, never duplicates.
  // CAP states are the packet's explicit exception: proposal AND decisions item (RC-2).
  const candidateIds = new Set(candidates.map((r) => r.id));
  const decisions = [];
  for (const p of proposals) {
    if (p.gate !== 'council' || p.finding_ref.startsWith('CAP-')) continue;
    if (candidateIds.has(p.finding_ref)) {
      decisions.push({ kind: 'awaiting-verdict', finding_ref: p.finding_ref, topic: p.topic, reason: 'needs his word in chat', owner_hint: 'him' });
    } else {
      decisions.push({ kind: 'council-gated', finding_ref: p.finding_ref, topic: p.topic, reason: 'needs a council decision before action', owner_hint: p.owner_hint });
    }
  }
  if (shortcomingsCapHit) decisions.push({ kind: 'capHit', finding_ref: 'CAP-shortcomings', topic: 'shortcomings ledger capacity', reason: 'a full ledger is a council decision — nothing is auto-pruned', owner_hint: 'him' });
  if (demandsCapHit) decisions.push({ kind: 'capHit', finding_ref: 'CAP-demands', topic: 'demand capacity', reason: 'a full ledger is a council decision — nothing is auto-pruned', owner_hint: 'him' });
  if (budgetCapHit) decisions.push({ kind: 'capHit', finding_ref: 'CAP-budget', topic: 'demand budget', reason: 'spending is paused; the council decides', owner_hint: 'him' });

  // LOCAL-ONLY display: found.* carries topicDisplay text, never raw summaries or question words
  const safeRow = (r) => ({
    id: r.id, status: r.status, topic: topicDisplay(r, []), topic_key: r.topic_key,
    origin: r.origin, created_at: r.created_at,
    his_verdict_at: r.his_verdict_at ?? null, resolved_at: r.resolved_at ?? null, resolved_ref: r.resolved_ref ?? null,
  });

  return {
    generated_at: now.toISOString(),
    found: {
      gaps,
      shortcomings: {
        awaiting_verdict: newestPerTopic(candidates).map(safeRow),
        tracked: newestPerTopic(tracked).map(safeRow),
        recently_resolved: newestPerTopic(recentlyResolved).map(safeRow),
      },
      demands: { open, budget },
    },
    proposals,
    decisions,
  };
}

export function renderBriefText(b) {
  const L = [];
  L.push('A. WHAT THE CORE FOUND');
  L.push(`generated at ${b.generated_at}`);
  L.push('');
  L.push(`gaps (${b.found.gaps.length}):`);
  for (const g of b.found.gaps) L.push(`- [${g.kind}] ${g.date ?? 'no date'}: ${g.detail}`);
  if (!b.found.gaps.length) L.push('- none');
  const s = b.found.shortcomings;
  L.push('');
  L.push(`shortcomings awaiting his verdict (${s.awaiting_verdict.length}):`);
  for (const r of s.awaiting_verdict) L.push(`- ${r.id} :: ${r.topic}`);
  if (!s.awaiting_verdict.length) L.push('- none');
  L.push(`shortcomings tracked (${s.tracked.length}):`);
  for (const r of s.tracked) L.push(`- ${r.id} :: ${r.topic}`);
  if (!s.tracked.length) L.push('- none');
  L.push(`shortcomings recently resolved (${s.recently_resolved.length}):`);
  for (const r of s.recently_resolved) L.push(`- ${r.id} :: ${r.topic} (by ${r.resolved_ref ?? 'note'})`);
  if (!s.recently_resolved.length) L.push('- none');
  L.push('');
  L.push(`open demands (${b.found.demands.open.length}):`);
  for (const d of b.found.demands.open) L.push(`- ${d.id} [${d.status}] :: ${d.statement}`);
  if (!b.found.demands.open.length) L.push('- none');
  L.push('');
  L.push('B. WHAT IT PROPOSES');
  L.push('meri ye kamjori hai: the core states each shortcoming plainly, then the council decides.');
  for (const p of b.proposals) {
    L.push('');
    L.push(`[${p.id}] addresses ${p.finding_ref} :: ${p.topic} (owner: ${p.owner_hint}, gate: ${p.gate})`);
    L.push(`  ${p.plain_statement}`);
    L.push(`  improvement: ${p.improvement}`);
    L.push(`  expected gain: ${p.expected_gain}`);
    for (const o of p.options) L.push(`  option: ${o.version} -> ${o.predicted_outcome} [${dollars(o.est_cost_cents)}]`);
    L.push(`  plan: ${p.plan_item}`);
  }
  if (!b.proposals.length) L.push('- nothing to propose');
  L.push('');
  L.push('C. WHAT IT COSTS');
  const bg = b.found.demands.budget;
  L.push(`demand spend this month: ${dollars(bg.spent_this_month_cents)} of ${dollars(Math.round(bg.caps.monthly_spend_usd * 100))} cap; committed: ${dollars(bg.committed_cents)} of ${dollars(Math.round(bg.caps.total_committed_usd * 100))} cap.`);
  L.push('standing frame: brain API budget target ~$10/mo, hard cap $40-50/mo (provider-enforced).');
  L.push('this brief: $0.00 (deterministic; no model, no network, no subprocess).');
  for (const p of b.proposals) {
    const cost = Math.max(...p.options.map((o) => o.est_cost_cents));
    L.push(`- [${p.id}] ${dollars(cost)} :: ${p.options.map((o) => o.version).join(' / ')}`);
  }
  L.push('');
  L.push('D. DECISIONS FOR THE COUNCIL');
  b.decisions.forEach((d, i) => {
    L.push(`${i + 1}. [${d.kind}] ${d.finding_ref} :: ${d.topic} — ${d.reason} (owner: ${d.owner_hint})`);
  });
  if (!b.decisions.length) L.push('- nothing awaiting the council');
  return L.join('\n');
}

export function main(argv, root, env = process.env) {
  const args = argv.slice(2);
  const flags = { json: false };
  for (const a of args) {
    if (a === '--json') flags.json = true;
    else if (a === '--help' || a === '-h') { console.log(COUNCIL_BRIEF_USAGE); return 0; }
    else { console.error(COUNCIL_BRIEF_USAGE); return 2; }
  }
  let brief;
  try {
    brief = buildCouncilBrief(root, env);
  } catch (e) {
    console.error(`council-brief cannot be built: ${e.message}`);
    return 1;
  }
  if (flags.json) console.log(JSON.stringify(brief, null, 2));
  else console.log(renderBriefText(brief));
  return 0;
}
