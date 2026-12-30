// self-growth-metrics — the ◆4 health.learn feed (design §c).
// Counts and ids ONLY, never question or demand text. Read-only: calling
// healthLearn writes nothing anywhere.
//
// Pinned definitions (test header, D1–D6):
//   (D1) Week window: rolling 7 days ending at `now` (start = now - 7d).
//   (D2) Question "touched" in the week: a question whose latest transition
//        into parked/answered/awaiting-landing falls in the week — answered
//        via answered_at; parked / awaiting-landing via the `at` of the last
//        history entry. `parked` counts the parked subset of touched.
//        `opened` counts questions created (created_at) in the week.
//   (D3) Birth proposals: demands of kind skill|research with source 'core'
//        created in the week. "Rejected" = filed-in-week proposals that are
//        now demoted via rejectDemand (status 'demoted' + a history note
//        'rejected: ...'). "Approved" = filed-in-week proposals now
//        status 'approved'.
//   (D4) Pulls: window-pulls.jsonl rows with outcome 'pulled' and ts in the
//        week. Landed facts: questions answered in the week, so
//        landedFacts.ids == questions.answered.ids.
//   (D5) Skill consults: .brain/skill-runs.jsonl rows with event 'consult'
//        and ts in the week. The file does not exist yet — report 0/empty
//        honestly. Non-consult rows never count.
//   (D6) Admission: births.admissionSkills lists the slugs from the skill
//        admission report when one exists, else [].
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readQuestions } from './question-store.mjs';
import { readDemands } from './demands.mjs';
import { admissionReport } from './skill-admission.mjs';

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const TOUCHED_STATES = ['parked', 'answered', 'awaiting-landing'];

const resolveNow = (now) => {
  if (now instanceof Date) return now;
  if (typeof now === 'string' && now.trim()) {
    const d = new Date(now);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (process.env.BRAIN_NOW) {
    const d = new Date(process.env.BRAIN_NOW);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
};

export function weekWindow(now) {
  const end = resolveNow(now);
  return { start: new Date(end.getTime() - WEEK_MS), end };
}

const inWeek = (ts, start, end) => {
  const t = Date.parse(ts);
  return !Number.isNaN(t) && t >= start.getTime() && t <= end.getTime();
};

// Tolerant JSONL reader: a missing file is empty; a malformed line is
// skipped (metrics never invents rows, and a corrupt log line must not
// take the whole feed down).
function readJsonlRows(path) {
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const r = JSON.parse(t);
      if (r && typeof r === 'object') out.push(r);
    } catch { /* skip a malformed line */ }
  }
  return out;
}

const readPullRows = (root) => readJsonlRows(join(root, '.brain', 'window-pulls.jsonl'));
const readSkillRuns = (root) => readJsonlRows(join(root, '.brain', 'skill-runs.jsonl'));

function readQuestionsSafe(root) {
  try { return readQuestions(root); } catch { return []; }
}

function readDemandsSafe(root) {
  try { return readDemands(root); } catch { return []; }
}

// The latest transition into a touched state: the last history entry, when
// it names a touched state (parked/answered/awaiting-landing). A question
// parked and then unparked has 'queued' as its last entry — not touched.
function lastTouchedTransition(row) {
  const hist = Array.isArray(row.history) ? row.history : [];
  const last = hist[hist.length - 1];
  if (!last || !TOUCHED_STATES.includes(last.state)) return null;
  return last;
}

function questionWeekStats(root, start, end) {
  const opened = [];
  const answered = [];
  const parked = [];
  const touched = [];
  const awaitingLanding = [];
  for (const q of readQuestionsSafe(root)) {
    if (inWeek(q.created_at, start, end)) opened.push(q.id);
    if (q.answered_at && inWeek(q.answered_at, start, end)) answered.push(q.id);
    const t = lastTouchedTransition(q);
    if (t && inWeek(t.at, start, end)) {
      touched.push(q.id);
      if (t.state === 'parked') parked.push(q.id);
      else if (t.state === 'awaiting-landing') awaitingLanding.push(q.id);
    }
  }
  return { opened, answered, parked, touched, awaitingLanding };
}

function demandWeekStats(root, start, end) {
  const filed = [];
  const approved = [];
  const rejected = [];
  for (const d of readDemandsSafe(root)) {
    if (d.source !== 'core') continue;
    if (d.kind !== 'skill' && d.kind !== 'research') continue;
    if (!inWeek(d.created_at, start, end)) continue;
    filed.push(d.id);
    if (d.status === 'approved') approved.push(d.id);
    if (d.status === 'demoted'
      && (d.history ?? []).some((h) => typeof h?.note === 'string' && h.note.startsWith('rejected:'))) {
      rejected.push(d.id);
    }
  }
  return { filed, approved, rejected };
}

function pullWeekStats(root, start, end) {
  const rows = readPullRows(root).filter((r) => inWeek(r.ts, start, end));
  const byOutcome = {};
  const itemRefs = [];
  let pulled = 0;
  for (const r of rows) {
    const outcome = typeof r.outcome === 'string' && r.outcome ? r.outcome : 'unknown';
    byOutcome[outcome] = (byOutcome[outcome] ?? 0) + 1;
    if (outcome === 'pulled') pulled += 1;
    if (typeof r.itemRef === 'string' && r.itemRef && !itemRefs.includes(r.itemRef)) itemRefs.push(r.itemRef);
  }
  return { total: rows.length, pulled, byOutcome, itemRefs };
}

function skillConsultStats(root, start, end) {
  const rows = readSkillRuns(root).filter((r) => r.event === 'consult' && inWeek(r.ts, start, end));
  const skills = [...new Set(rows.map((r) => r.skill).filter((s) => typeof s === 'string' && s))].sort();
  return { count: rows.length, skills };
}

// The full week counts (a superset of the health.learn block): the brake
// also needs touched, awaiting-landing, rejected, and the pulled-only
// count, which healthLearn does not expose.
export function weekLearnCounts({ root, now } = {}) {
  const { start, end } = weekWindow(now);
  const questions = questionWeekStats(root, start, end);
  const births = demandWeekStats(root, start, end);
  const pulls = pullWeekStats(root, start, end);
  const skillConsults = skillConsultStats(root, start, end);
  return {
    week: { start: start.toISOString(), end: end.toISOString() },
    questions,
    pulls,
    landedFacts: { count: questions.answered.length, ids: [...questions.answered] },
    births,
    skillConsults,
  };
}

function admissionSkills(root) {
  try {
    const report = admissionReport({ root });
    if (!Array.isArray(report)) return [];
    return report.map((r) => r?.slug).filter((s) => typeof s === 'string' && s);
  } catch {
    return [];
  }
}

// healthLearn({ root, now }) -> the ◆4 health.learn block: counts and ids
// only, never question or demand text. Read-only: two calls return
// identical output and write nothing.
export function healthLearn({ root, now } = {}) {
  const c = weekLearnCounts({ root, now });
  const ids = (arr) => ({ count: arr.length, ids: [...arr] });
  return {
    week: c.week,
    questions: {
      opened: ids(c.questions.opened),
      answered: ids(c.questions.answered),
      parked: ids(c.questions.parked),
    },
    pulls: {
      total: c.pulls.total,
      byOutcome: { ...c.pulls.byOutcome },
      itemRefs: [...c.pulls.itemRefs],
    },
    landedFacts: ids(c.landedFacts.ids),
    births: {
      filed: ids(c.births.filed),
      approved: ids(c.births.approved),
      admissionSkills: admissionSkills(root),
    },
    skillConsults: {
      count: c.skillConsults.count,
      skills: [...c.skillConsults.skills],
    },
  };
}
