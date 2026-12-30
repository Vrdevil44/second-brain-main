// processor-budget — Phase 2C client-side budget discipline for the structuring API path. Zero dependencies.
// The API path ships OFF, so nothing here spends anything today; it exists, and is tested, so that turning
// the path on can never skip the guards. Provider-enforced caps are Phase 3/7 work.
//   - estimateTokens(): pre-call token count (conservative chars/4 heuristic; never under-counts on purpose)
//   - checkBudget(): abort-on-exceed, per call and per sync (pin: <= $0.05 per sync)
//   - ledger: .brain/processor-ledger-YYYY-MM-DD.jsonl, one JSON object per metered/dry-run event
//     (cost-tracker.md convention: Date | Seat | What ran | Cost — updated on every metered/API event)
//   - buildRequest(): prompt-caching-ready request shape (stable prefix first, cache_control on it)
//   - retrieveExamples(): 2D bank retrieval stub (general-only, top 3-5, 30-day TTL); bank is empty today
import { readFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

export const BUDGET = {
  perSyncUsd: 0.05,          // the pin
  maxInputTokens: 4000,      // per-call input ceiling
  maxOutputTokens: 600,      // per-call output ceiling (also sent as max_tokens)
  promptOverheadTokens: 400, // system prompt + examples allowance, counted on every call
  // Pessimistic ceilings for a haiku-class seat, USD per million tokens. Overestimating is the safe error.
  usdPerMTokIn: 1,
  usdPerMTokOut: 5,
};
export const MODEL = 'claude-haiku-4-5-20251001';
export const EXAMPLE_CAP = 200;
export const EXAMPLE_TTL_DAYS = 30;
export const EXAMPLES_PER_CALL = 5;

export const estimateTokens = (text) => Math.ceil(String(text ?? '').length / 4);

export function estimateCall(text, b = BUDGET) {
  const tokensIn = estimateTokens(text) + b.promptOverheadTokens;
  const tokensOut = b.maxOutputTokens;
  const usd = (tokensIn * b.usdPerMTokIn + tokensOut * b.usdPerMTokOut) / 1e6;
  return { tokensIn, tokensOut, usd };
}

export const ledgerPath = (root, date) => join(root, '.brain', `processor-ledger-${date}.jsonl`);

export function readLedger(root, date) {
  const p = ledgerPath(root, date);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

// Append one event unless an identical event (same key) is already on today's ledger — re-runs stay idempotent.
export function appendLedger(root, date, entry) {
  const key = entry.key;
  if (key && readLedger(root, date).some((e) => e.key === key)) return false;
  const p = ledgerPath(root, date);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify({ date, seat: 'Claude API', ...entry }) + '\n');
  return true;
}

export const spentToday = (root, date) => readLedger(root, date).filter((e) => e.mode === 'call').reduce((n, e) => n + (e.cost_usd || 0), 0);

// -> { ok:true, est } | { ok:false, reason, est }. `spentSync` is what this sync already spent.
export function checkBudget(text, { spentSync = 0, budget = BUDGET } = {}) {
  const est = estimateCall(text, budget);
  if (est.tokensIn > budget.maxInputTokens) return { ok: false, reason: 'BUDGET_INPUT_TOKENS', est };
  if (spentSync + est.usd > budget.perSyncUsd) return { ok: false, reason: 'BUDGET_PER_SYNC', est };
  return { ok: true, est };
}

// Stable prefix first so the cache prefix never changes between calls; per-item content last.
export const SYSTEM_PROMPT = 'Structure the user text into short atomic fact statements, one per line. '
  + 'Do not add information. Do not output a class, id, or evidence field. Output the statements only.';

export function buildRequest(text, examples = []) {
  const system = [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }];
  if (examples.length) {
    system.push({ type: 'text', text: examples.map((e) => `IN: ${e.input}\nOUT: ${e.output}`).join('\n\n'), cache_control: { type: 'ephemeral' } });
  }
  return { model: MODEL, max_tokens: BUDGET.maxOutputTokens, system, messages: [{ role: 'user', content: String(text) }] };
}

const words = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9]+/g) || []);

// 2D stub retrieval. Bank lines are JSON; `#` lines are the header. Only `general`, un-expired entries are
// ever returned (they are injected into API calls); top N by keyword overlap.
export function retrieveExamples(root, text, { now = new Date(), n = EXAMPLES_PER_CALL } = {}) {
  const p = join(root, '.brain', 'example-bank.jsonl');
  if (!existsSync(p)) return [];
  const q = words(text);
  const horizon = now.getTime() - EXAMPLE_TTL_DAYS * 86400000;
  const out = [];
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim() || l.startsWith('#')) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e?.class !== 'general' || typeof e.input !== 'string' || typeof e.output !== 'string') continue;
    if (!(Date.parse(e.created) >= horizon)) continue;
    const w = words(e.input);
    let hit = 0; for (const t of w) if (q.has(t)) hit++;
    if (hit) out.push({ e, hit });
  }
  return out.sort((a, b) => b.hit - a.hit).slice(0, Math.min(n, EXAMPLES_PER_CALL)).map((x) => x.e);
}
