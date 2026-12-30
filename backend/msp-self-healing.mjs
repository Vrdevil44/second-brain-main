// Smallest living self-healing loop over the synthetic MSP dataset ONLY.
// 1. Staleness check (flags synthetic client records past a stated freshness window with reason + age).
// 2. Missing-info questions (exact human questions for each stale/incomplete record, no invented answers).
// 3. Conversational update (applies an answer to a local synthetic copy only, re-runs staleness, logs before/after).
//
// Hard rules: synthetic data only; never loads or touches portal/knowledge-base.json or real personal data.
import fs from "node:fs";
import path from "node:path";
import { scanPrivacy } from "./ask-stub.mjs";

export const DEFAULT_WINDOW_DAYS = 30;
export const MAX_ANSWER_LEN = 2000;
export const DEFAULT_CHANGELOG_LIMIT = 50;
export const MAX_CHANGELOG_LIMIT = 200;
export const DEFAULT_QUESTIONS_LIMIT = 50;
export const MAX_QUESTIONS_LIMIT = 200;
const DAY_MS = 86400 * 1000;

function todayUtcDate(now = new Date()) {
  return new Date(now).toISOString().slice(0, 10);
}

function diffDays(fromDateStr, toDateStr) {
  const a = Date.parse(String(fromDateStr || "") + "T00:00:00Z");
  const b = Date.parse(String(toDateStr || "") + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.floor((b - a) / DAY_MS));
}

function extractSyntheticClients(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  return nodes
    .filter((n) => n && typeof n.id === "string" && n.id.startsWith("client-"))
    .map((n) => {
      const facts = Array.isArray(n.facts) ? n.facts : [];
      const factTexts = facts.map((f) => String(f?.text || ""));
      const hasCompliance = factTexts.some((t) => /^Compliance obligations:/i.test(t));
      const hasOperationalNote = factTexts.some((t) => /^Operational note:/i.test(t));
      const isLegacyStack = factTexts.some((t) => /\bARCH-08\b/i.test(t));
      return {
        clientId: n.id,
        label: n.label || n.id,
        status: n.status || "active",
        lastVerified: n.date || null,
        factCount: facts.length,
        hasCompliance,
        hasOperationalNote,
        isLegacyStack,
        updates: []
      };
    });
}

// Loads or initializes the local synthetic working copy (never mutates portal/graph.json).
export function loadSyntheticState({ graph, stateFile }) {
  if (stateFile && fs.existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (parsed && Array.isArray(parsed.records)) return parsed;
    } catch (e) { /* re-seed below if corrupt */ }
  }
  const seeded = {
    version: 1,
    source: "synthetic-msp-copy",
    seededAt: new Date().toISOString(),
    records: extractSyntheticClients(graph)
  };
  if (stateFile) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(seeded, null, 2) + "\n", "utf8");
  }
  return seeded;
}

export function evaluateRecordStaleness(record, { windowDays = DEFAULT_WINDOW_DAYS, asOf = todayUtcDate() } = {}) {
  const ageDays = diffDays(record.lastVerified, asOf);
  const reasons = [];

  if (ageDays === null) {
    reasons.push("missing_verified_date");
  } else if (ageDays > windowDays) {
    reasons.push(`stale_past_${windowDays}d_window`);
  }

  if (!record.hasCompliance && !record.complianceReviewed) {
    reasons.push("missing_compliance_confirmation");
  }

  if (record.isLegacyStack && !record.migrationPlanConfirmed) {
    reasons.push("legacy_arch08_migration_unconfirmed");
  }

  const flagged = reasons.length > 0;
  return {
    clientId: record.clientId,
    label: record.label,
    status: flagged ? (ageDays === null || ageDays > windowDays ? "stale" : "incomplete") : "fresh",
    flagged,
    ageDays,
    lastVerified: record.lastVerified,
    windowDays,
    asOf,
    reasons,
    updatesCount: Array.isArray(record.updates) ? record.updates.length : 0
  };
}

export function runStalenessCheck({ graph, stateFile, windowDays = DEFAULT_WINDOW_DAYS, asOf = todayUtcDate() }) {
  const state = loadSyntheticState({ graph, stateFile });
  const results = state.records.map((r) => evaluateRecordStaleness(r, { windowDays, asOf }));
  const flagged = results.filter((r) => r.flagged);
  return {
    source: "synthetic-msp-copy",
    windowDays,
    asOf,
    totalRecords: results.length,
    flaggedCount: flagged.length,
    freshCount: results.length - flagged.length,
    records: results
  };
}

function primaryFieldForReasons(reasons) {
  if (reasons.includes("missing_verified_date") || reasons.some((r) => r.startsWith("stale_past_"))) return "lastVerified";
  if (reasons.includes("missing_compliance_confirmation")) return "compliance_flags";
  if (reasons.includes("legacy_arch08_migration_unconfirmed")) return "stack_archetype";
  return "general";
}

export function generateMissingInfoQuestions({
  graph,
  stateFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate(),
  limit = DEFAULT_QUESTIONS_LIMIT
}) {
  const cap = Math.min(MAX_QUESTIONS_LIMIT, Math.max(1, Number(limit) || DEFAULT_QUESTIONS_LIMIT));
  const report = runStalenessCheck({ graph, stateFile, windowDays, asOf });
  const allQuestions = [];

  for (const r of report.records) {
    if (!r.flagged) continue;
    const prompts = [];
    for (const reason of r.reasons) {
      if (reason === "missing_verified_date") {
        prompts.push("No verification date is recorded. When was this client's documentation last verified, and is it still current?");
      } else if (reason.startsWith("stale_past_")) {
        prompts.push(`Last verified ${r.ageDays} days ago (${r.lastVerified}), past the ${r.windowDays}-day freshness window. Please confirm current user/device counts, stack status, and any operational changes.`);
      } else if (reason === "missing_compliance_confirmation") {
        prompts.push("No compliance flags are recorded. Confirm whether this client has any regulatory or cyber-insurance obligations, or confirm none apply.");
      } else if (reason === "legacy_arch08_migration_unconfirmed") {
        prompts.push("Client is on legacy archetype ARCH-08. What is the target migration window to move off ARCH-08?");
      }
    }
    allQuestions.push({
      questionId: `Q-${r.clientId}`,
      clientId: r.clientId,
      label: r.label,
      field: primaryFieldForReasons(r.reasons),
      status: r.status,
      ageDays: r.ageDays,
      lastVerified: r.lastVerified,
      reasons: r.reasons,
      question: `${r.label}: ${prompts.join(" ")}`
    });
  }

  // Oldest first: missing/null lastVerified first, then highest ageDays, then deterministic clientId.
  allQuestions.sort((a, b) => {
    const aAge = a.ageDays === null ? Number.MAX_SAFE_INTEGER : a.ageDays;
    const bAge = b.ageDays === null ? Number.MAX_SAFE_INTEGER : b.ageDays;
    if (bAge !== aAge) return bAge - aAge;
    return a.clientId.localeCompare(b.clientId);
  });

  const questions = allQuestions.slice(0, cap);
  return {
    source: "synthetic-msp-copy",
    windowDays,
    asOf,
    total: allQuestions.length,
    count: questions.length,
    questionCount: allQuestions.length,
    limit: cap,
    questions
  };
}

export function validateWindowAndAsOf({ windowDays, asOf } = {}) {
  let w = DEFAULT_WINDOW_DAYS;
  if (windowDays !== undefined && windowDays !== null && windowDays !== "") {
    const n = Number(windowDays);
    if (!Number.isInteger(n) || n < 1 || n > 3650) {
      return { ok: false, status: 400, error: "windowDays must be an integer between 1 and 3650" };
    }
    w = n;
  }
  let d = todayUtcDate();
  if (asOf !== undefined && asOf !== null && asOf !== "") {
    const s = String(asOf).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) {
      return { ok: false, status: 400, error: "asOf must be a valid YYYY-MM-DD date" };
    }
    d = s;
  }
  return { ok: true, windowDays: w, asOf: d };
}

export function buildSyntheticOrbGraph({
  graph,
  stateFile,
  changelogFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  const staleness = runStalenessCheck({ graph, stateFile, windowDays: w, asOf: d });
  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  const evalById = new Map(staleness.records.map((r) => [r.clientId, r]));

  const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const rawEdges = Array.isArray(graph?.edges) ? graph.edges : [];

  const nodes = rawNodes
    .map((n) => {
      const ev = evalById.get(n.id);
      if (!ev) {
        return {
          id: n.id,
          label: n.label,
          domain: n.domain,
          kind: n.kind,
          size: n.size,
          gravity: n.gravity,
          factCount: n.factCount || 0,
          isClientRecord: false
        };
      }
      const isStale = ev.flagged && (ev.ageDays === null || ev.ageDays > w);
      const hasMissingInfo =
        ev.reasons.includes("missing_verified_date") ||
        ev.reasons.includes("missing_compliance_confirmation") ||
        ev.reasons.includes("legacy_arch08_migration_unconfirmed");
      const state = !ev.flagged ? "fresh" : isStale ? "stale" : "missing-info";
      return {
        id: n.id,
        label: n.label,
        domain: n.domain,
        kind: n.kind,
        size: n.size,
        gravity: n.gravity,
        factCount: n.factCount || 0,
        isClientRecord: true,
        state,
        hasMissingInfo,
        ageDays: ev.ageDays,
        lastVerified: ev.lastVerified,
        reasons: ev.reasons,
        openQuestionField: ev.flagged ? primaryFieldForReasons(ev.reasons) : null,
        openQuestionId: ev.flagged ? `Q-${ev.clientId}` : null
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const edges = rawEdges
    .map((e) => ({
      source: e.source,
      target: e.target,
      type: e.type,
      weight: e.weight
    }))
    .sort((a, b) => `${a.source}|${a.target}|${a.type}`.localeCompare(`${b.source}|${b.target}|${b.type}`));

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    windowDays: w,
    asOf: d,
    summary,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges
  };
}

export function getSyntheticSummary({
  graph,
  stateFile,
  changelogFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const report = runStalenessCheck({ graph, stateFile, windowDays, asOf });
  const changelog = readChangelog({ changelogFile, limit: 1 });
  let fresh = 0;
  let stale = 0;
  let missingInfo = 0;
  for (const r of report.records) {
    if (!r.flagged) {
      fresh++;
      continue;
    }
    if (r.ageDays === null || r.ageDays > windowDays) stale++;
    if (
      r.reasons.includes("missing_verified_date") ||
      r.reasons.includes("missing_compliance_confirmation") ||
      r.reasons.includes("legacy_arch08_migration_unconfirmed")
    ) {
      missingInfo++;
    }
  }
  return {
    source: "synthetic-msp-copy",
    windowDays,
    asOf,
    totalRecords: report.totalRecords,
    fresh,
    stale,
    missingInfo,
    openQuestions: report.flaggedCount,
    changelogTotal: changelog.total
  };
}

export function applyConversationalUpdate({
  graph,
  stateFile,
  changelogFile,
  clientId,
  answer,
  questionId = null,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  if (typeof clientId !== "string" || !clientId.trim()) {
    return { ok: false, status: 400, error: "clientId is required" };
  }
  if (typeof answer !== "string") {
    return { ok: false, status: 400, error: "answer must be a non-empty string" };
  }
  const cid = clientId.trim();
  const ans = answer.trim();
  if (!ans) {
    return { ok: false, status: 400, error: "answer must not be empty or whitespace" };
  }
  if (ans.length > MAX_ANSWER_LEN) {
    return { ok: false, status: 413, error: `answer exceeds ${MAX_ANSWER_LEN} character limit`, maxLength: MAX_ANSWER_LEN, actualLength: ans.length };
  }

  const priv = scanPrivacy(ans);
  if (!priv.clean) {
    return { ok: false, status: 422, error: "privacy_refused", patterns: priv.patterns };
  }

  const state = loadSyntheticState({ graph, stateFile });
  const rec = state.records.find((r) => r.clientId.toLowerCase() === cid.toLowerCase());
  if (!rec) return { ok: false, status: 404, error: `synthetic client not found: ${cid}` };

  const before = evaluateRecordStaleness(rec, { windowDays, asOf });

  // Apply the human-supplied answer to the local synthetic copy only.
  rec.lastVerified = asOf;
  rec.complianceReviewed = true;
  if (rec.isLegacyStack) rec.migrationPlanConfirmed = true;
  if (!Array.isArray(rec.updates)) rec.updates = [];
  const updateEntry = {
    at: new Date().toISOString(),
    asOf,
    questionId: questionId || `Q-${rec.clientId}`,
    answer: ans
  };
  rec.updates.push(updateEntry);
  rec.factCount = (rec.factCount || 0) + 1;

  if (stateFile) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", "utf8");
  }

  const after = evaluateRecordStaleness(rec, { windowDays, asOf });
  const logEntry = {
    at: updateEntry.at,
    source: "synthetic-msp-copy",
    clientId: rec.clientId,
    questionId: updateEntry.questionId,
    answer: ans,
    before: { status: before.status, flagged: before.flagged, ageDays: before.ageDays, reasons: before.reasons },
    after: { status: after.status, flagged: after.flagged, ageDays: after.ageDays, reasons: after.reasons }
  };

  if (changelogFile) {
    fs.mkdirSync(path.dirname(changelogFile), { recursive: true });
    fs.appendFileSync(changelogFile, JSON.stringify(logEntry) + "\n", "utf8");
  }

  const remaining = generateMissingInfoQuestions({ graph, stateFile, windowDays, asOf });
  return {
    ok: true,
    status: 200,
    clientId: rec.clientId,
    before,
    after,
    remainingQuestions: remaining.questionCount,
    logEntry
  };
}

export function readChangelog({ changelogFile, limit = DEFAULT_CHANGELOG_LIMIT } = {}) {
  const cap = Math.min(MAX_CHANGELOG_LIMIT, Math.max(1, Number(limit) || DEFAULT_CHANGELOG_LIMIT));
  if (!changelogFile || !fs.existsSync(changelogFile)) {
    return { source: "synthetic-msp-copy", total: 0, count: 0, limit: cap, entries: [] };
  }
  const raw = fs.readFileSync(changelogFile, "utf8").trim();
  if (!raw) {
    return { source: "synthetic-msp-copy", total: 0, count: 0, limit: cap, entries: [] };
  }
  const parsed = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { parsed.push(JSON.parse(line)); } catch (e) { /* ignore corrupt line */ }
  }
  const newestFirst = parsed.reverse();
  const entries = newestFirst.slice(0, cap);
  return {
    source: "synthetic-msp-copy",
    total: newestFirst.length,
    count: entries.length,
    limit: cap,
    entries
  };
}
