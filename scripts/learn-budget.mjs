// learn-budget — the JS side of the learn budget (design §c, ◆16).
// Reads the budget.py state file (.brain/learn-budget.json) and maps the
// questions allocation to a research pick cap. Fail-open throughout: a
// missing or corrupt state file reads as null, never throws — the caller
// falls back to RESEARCH_PICK_CAP.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LEARN_BUDGET_FILE = '.brain/learn-budget.json';
export const RESEARCH_PICK_CAP_MAX = 5;

// researchPickCap(questionsAlloc) -> number (pure): alloc <= 0 -> 0; else
// clamp(floor(alloc / 3), 1, 5). So 15 -> 5 (the RESEARCH_PICK_CAP
// default — no behaviour change at the new allocation), 10 -> 3, 5 -> 1.
export function researchPickCap(questionsAlloc) {
  const alloc = Number(questionsAlloc);
  if (!Number.isFinite(alloc) || alloc <= 0) return 0;
  return Math.min(Math.max(Math.floor(alloc / 3), 1), RESEARCH_PICK_CAP_MAX);
}

// readLearnBudget(root) -> the alloc block { think, questions, triage,
// surprise, memory } from <root>/.brain/learn-budget.json (the budget.py
// state shape), or null when the file is absent, corrupt, or carries no
// alloc block. Never throws.
export function readLearnBudget(root) {
  try {
    const p = join(root, LEARN_BUDGET_FILE);
    if (!existsSync(p)) return null;
    const st = JSON.parse(readFileSync(p, 'utf8'));
    const alloc = st && typeof st === 'object' ? st.alloc : null;
    if (!alloc || typeof alloc !== 'object' || Array.isArray(alloc)) return null;
    return alloc;
  } catch {
    return null;
  }
}
