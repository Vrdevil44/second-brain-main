// Smallest living self-healing loop over the synthetic MSP dataset ONLY.
// 1. Staleness check (flags synthetic client records past a stated freshness window with reason + age).
// 2. Missing-info questions (exact human questions for each stale/incomplete record, no invented answers).
// 3. Conversational update (applies an answer to a local synthetic copy only, re-runs staleness, logs before/after).
//
// Hard rules: synthetic data only; never loads or touches portal/knowledge-base.json or real personal data.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { scanPrivacy } from "./ask-stub.mjs";

export const DEFAULT_RATE_LIMIT_MAX = 30;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60000;

export function createWriteRateLimiter({
  maxWrites = Number(process.env.MSP_RATE_LIMIT_MAX) || DEFAULT_RATE_LIMIT_MAX,
  windowMs = Number(process.env.MSP_RATE_LIMIT_WINDOW_MS) || DEFAULT_RATE_LIMIT_WINDOW_MS
} = {}) {
  const cap = Math.max(1, Math.floor(Number(maxWrites) || DEFAULT_RATE_LIMIT_MAX));
  const win = Math.max(1000, Math.floor(Number(windowMs) || DEFAULT_RATE_LIMIT_WINDOW_MS));
  const buckets = new Map();

  return {
    cap,
    windowMs: win,
    check(ip, now = Date.now()) {
      const key = String(ip || "127.0.0.1");
      const cutoff = now - win;
      const prev = (buckets.get(key) || []).filter((t) => t > cutoff);
      if (prev.length >= cap) {
        const oldest = prev[0];
        const retryAfterSec = Math.max(1, Math.ceil((oldest + win - now) / 1000));
        buckets.set(key, prev);
        return { ok: false, status: 429, error: "rate_limited", retryAfterSec };
      }
      prev.push(now);
      buckets.set(key, prev);
      return { ok: true, remaining: cap - prev.length };
    }
  };
}

export function makeRequestId(incoming) {
  const s = typeof incoming === "string" ? incoming.trim() : "";
  if (/^[A-Za-z0-9_-]{1,32}$/.test(s)) return s;
  return randomUUID().slice(0, 12);
}

export function mspSecurityHeaders(requestId, extra = {}) {
  return Object.assign(
    {
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Request-Id": String(requestId || ""),
      "Access-Control-Expose-Headers": "X-Request-Id, Retry-After"
    },
    extra
  );
}

export function formatMspAccessLog({ requestId, method, pathname, status, durationMs }) {
  // Never log query strings, tokens, headers, or request bodies.
  return JSON.stringify({
    type: "msp_access",
    requestId: String(requestId || ""),
    method: String(method || "GET"),
    path: String(pathname || "/").split("?")[0],
    status: Number(status) || 0,
    ms: Math.max(0, Math.round(Number(durationMs) || 0))
  });
}

export function isWriteAuthEnabled(token = process.env.MSP_WRITE_TOKEN) {
  return typeof token === "string" && token.trim().length > 0;
}

export function verifyMspWriteToken(provided, expected = process.env.MSP_WRITE_TOKEN) {
  if (!isWriteAuthEnabled(expected)) return { ok: true, enabled: false };
  if (typeof provided !== "string" || !provided.trim()) {
    return { ok: false, enabled: true, status: 401, error: "unauthorized_write" };
  }
  const a = createHash("sha256").update(provided.trim(), "utf8").digest();
  const b = createHash("sha256").update(expected.trim(), "utf8").digest();
  if (!timingSafeEqual(a, b)) {
    return { ok: false, enabled: true, status: 401, error: "unauthorized_write" };
  }
  return { ok: true, enabled: true };
}

export const DEFAULT_WINDOW_DAYS = 30;
export const SNAPSHOT_SCHEMA_VERSION = "msp-snapshot.v1";
export const MAX_ANSWER_LEN = 2000;
export const MAX_PATCH_NOTES_LEN = 1000;
export const MAX_IMPORT_RECORDS = 500;
export const MAX_IMPORT_CHANGELOG = 2000;
export const DEFAULT_CHANGELOG_LIMIT = 50;
export const MAX_CHANGELOG_LIMIT = 200;
export const DEFAULT_QUESTIONS_LIMIT = 50;
export const MAX_QUESTIONS_LIMIT = 200;
export const PATCH_ALLOWED_FIELDS = Object.freeze([
  "name",
  "domain",
  "relations",
  "notes",
  "lastVerified",
  "complianceReviewed",
  "migrationPlanConfirmed",
  "status"
]);
export const CREATE_ALLOWED_FIELDS = Object.freeze([
  "name",
  "domain",
  "relations",
  "notes",
  "status",
  "lastVerified"
]);
const ALLOWED_DOMAINS = new Set(["projects", "people", "topics", "places", "patterns", "library", "systems"]);
export const SNAPSHOT_RECORD_ALLOWED_FIELDS = Object.freeze([
  "clientId",
  "label",
  "domain",
  "relations",
  "status",
  "lastVerified",
  "factCount",
  "hasCompliance",
  "hasOperationalNote",
  "isLegacyStack",
  "complianceReviewed",
  "migrationPlanConfirmed",
  "notes",
  "updates"
]);
const ALLOWED_STATUS_VALUES = new Set(["active", "attention", "remediation"]);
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

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

export function resetSyntheticState({ stateFile, changelogFile } = {}) {
  const cleared = [];
  for (const f of [stateFile, changelogFile]) {
    if (!f) continue;
    try {
      if (fs.existsSync(f)) {
        fs.rmSync(f, { force: true });
        cleared.push(f);
      }
    } catch (e) {
      console.warn(`[msp-self-healing] failed to remove ${f}: ${e.message}`);
    }
  }
  return { ok: true, cleared };
}

// Loads or initializes the local synthetic working copy (never mutates portal/graph.json).
// Missing or corrupt state files fall back to the synthetic seed cleanly with a log line.
export function loadSyntheticState({ graph, stateFile }) {
  if (stateFile && fs.existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (parsed && Array.isArray(parsed.records)) return parsed;
      console.warn(`[msp-self-healing] corrupt state file (${stateFile}): missing records array — falling back to synthetic seed`);
    } catch (e) {
      console.warn(`[msp-self-healing] corrupt state file (${stateFile}): ${e.message} — falling back to synthetic seed`);
    }
  }
  const seeded = {
    version: 1,
    source: "synthetic-msp-copy",
    seededAt: new Date().toISOString(),
    records: extractSyntheticClients(graph)
  };
  if (stateFile) {
    writeJsonAtomic(stateFile, seeded);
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
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + "T00:00:00Z") : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s) {
      return { ok: false, status: 400, error: "asOf must be a valid YYYY-MM-DD date" };
    }
    d = s;
  }
  return { ok: true, windowDays: w, asOf: d };
}

function resolveRelationEdge(sourceId, rawRel, sortedNodes) {
  const text = String(rawRel || "").trim();
  if (!text) return null;

  let relation = "RELATED_TO";
  let targetQuery = text;
  const typedMatch = text.match(/^([A-Z][A-Z0-9_]{1,31})\s+(.+)$/);
  if (typedMatch) {
    relation = typedMatch[1];
    targetQuery = typedMatch[2].trim();
  }

  const qLower = targetQuery.toLowerCase();
  let targetNode = sortedNodes.find((n) => n.id.toLowerCase() === qLower);
  if (!targetNode) {
    const archMatch = targetQuery.match(/\b(ARCH-\d{2})\b/i);
    if (archMatch) {
      const archId = `pattern-${archMatch[1].toLowerCase()}`;
      targetNode = sortedNodes.find((n) => n.id.toLowerCase() === archId);
      if (targetNode && relation === "RELATED_TO") relation = "RUNS_STACK";
    }
  }
  if (!targetNode) {
    targetNode = sortedNodes.find(
      (n) => n.name.toLowerCase() === qLower || n.name.toLowerCase().includes(qLower)
    );
  }
  if (!targetNode || targetNode.id === sourceId) return null;
  return {
    source: sourceId,
    target: targetNode.id,
    relation,
    type: relation,
    weight: 1.2
  };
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
  const staticIds = new Set(rawNodes.map((n) => n && n.id).filter(Boolean));
  const state = loadSyntheticState({ graph, stateFile });
  const stateById = new Map(state.records.map((r) => [r.clientId, r]));

  const mappedNodes = rawNodes.map((n) => {
    const ev = evalById.get(n.id);
    const rec = stateById.get(n.id);
    if (!ev) {
      return {
        id: n.id,
        name: n.label,
        label: n.label,
        domain: n.domain,
        status: "reference",
        stalenessDays: 0,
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
    const stateVal = !ev.flagged ? "fresh" : isStale ? "stale" : "missing-info";
    const resolvedName = (rec && rec.label) || n.label;
    const resolvedDomain = (rec && rec.domain) || n.domain;
    return {
      id: n.id,
      name: resolvedName,
      label: resolvedName,
      domain: resolvedDomain,
      status: stateVal,
      stalenessDays: ev.ageDays,
      kind: n.kind,
      size: n.size,
      gravity: n.gravity,
      factCount: (rec && rec.factCount) || n.factCount || 0,
      isClientRecord: true,
      state: stateVal,
      hasMissingInfo,
      ageDays: ev.ageDays,
      lastVerified: ev.lastVerified,
      reasons: ev.reasons,
      openQuestionField: ev.flagged ? primaryFieldForReasons(ev.reasons) : null,
      openQuestionId: ev.flagged ? `Q-${ev.clientId}` : null
    };
  });

  // Include newly created synthetic records from local working state so graph reconciles 1:1 with summary
  const extraEdges = [];
  for (const rec of state.records) {
    if (staticIds.has(rec.clientId)) continue;
    const ev = evalById.get(rec.clientId);
    if (!ev) continue;
    const isStale = ev.flagged && (ev.ageDays === null || ev.ageDays > w);
    const hasMissingInfo =
      ev.reasons.includes("missing_verified_date") ||
      ev.reasons.includes("missing_compliance_confirmation") ||
      ev.reasons.includes("legacy_arch08_migration_unconfirmed");
    const stateVal = !ev.flagged ? "fresh" : isStale ? "stale" : "missing-info";
    mappedNodes.push({
      id: rec.clientId,
      name: rec.label,
      label: rec.label,
      domain: rec.domain || "projects",
      status: stateVal,
      stalenessDays: ev.ageDays,
      kind: "project",
      size: 10,
      gravity: 0.62,
      factCount: rec.factCount || 0,
      isClientRecord: true,
      state: stateVal,
      hasMissingInfo,
      ageDays: ev.ageDays,
      lastVerified: ev.lastVerified,
      reasons: ev.reasons,
      openQuestionField: ev.flagged ? primaryFieldForReasons(ev.reasons) : null,
      openQuestionId: ev.flagged ? `Q-${ev.clientId}` : null
    });
    if (staticIds.has("msp-aldercrest")) {
      extraEdges.push({
        source: rec.clientId,
        target: "msp-aldercrest",
        relation: "SERVED_BY",
        type: "SERVED_BY",
        weight: 1.5
      });
    }
  }

  const nodes = mappedNodes.sort((a, b) => a.id.localeCompare(b.id));
  const nodeIds = new Set(nodes.map((n) => n.id));

  // Derive deterministic edges from synthetic record relations (only when both endpoints exist)
  for (const rec of state.records) {
    if (!Array.isArray(rec.relations) || !nodeIds.has(rec.clientId)) continue;
    for (const rel of rec.relations) {
      const resolved = resolveRelationEdge(rec.clientId, rel, nodes);
      if (resolved) extraEdges.push(resolved);
    }
  }

  const edgeByKey = new Map();
  for (const e of [...rawEdges, ...extraEdges]) {
    if (!e || !nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
    const relation = e.relation || e.type || "RELATED_TO";
    const key = `${e.source}|${e.target}|${relation}`;
    if (!edgeByKey.has(key)) {
      edgeByKey.set(key, {
        source: e.source,
        target: e.target,
        relation,
        type: e.type || relation,
        weight: typeof e.weight === "number" ? e.weight : 1
      });
    }
  }

  const edges = Array.from(edgeByKey.values()).sort((a, b) =>
    `${a.source}|${a.target}|${a.relation}`.localeCompare(`${b.source}|${b.target}|${b.relation}`)
  );

  const counts = computeSyntheticCounts({
    graph,
    stateFile,
    changelogFile,
    windowDays: w,
    asOf: d,
    report: staleness
  });

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    windowDays: w,
    asOf: d,
    counts,
    summary,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges
  };
}

const MISSING_INFO_REASONS = new Set([
  "missing_verified_date",
  "missing_compliance_confirmation",
  "legacy_arch08_migration_unconfirmed"
]);

export function hasMissingInfoReasons(reasons) {
  return Array.isArray(reasons) && reasons.some((r) => MISSING_INFO_REASONS.has(r));
}

export function isRecordFresh(ev) {
  return Boolean(ev && !ev.flagged);
}

export function isRecordStale(ev, windowDays = DEFAULT_WINDOW_DAYS) {
  return Boolean(ev && ev.flagged && (ev.ageDays === null || ev.ageDays > windowDays));
}

export function isRecordMissingInfo(ev) {
  return Boolean(ev && ev.flagged && hasMissingInfoReasons(ev.reasons));
}

export function computeSyntheticCounts({
  graph,
  stateFile,
  changelogFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate(),
  report = null
}) {
  const staleness = report || runStalenessCheck({ graph, stateFile, windowDays, asOf });
  const changelog = readChangelog({ changelogFile, limit: 1 });
  let fresh = 0;
  let stale = 0;
  let missingInfo = 0;
  for (const r of staleness.records) {
    if (isRecordFresh(r)) {
      fresh++;
      continue;
    }
    if (isRecordStale(r, windowDays)) stale++;
    if (isRecordMissingInfo(r)) missingInfo++;
  }
  return {
    totalRecords: staleness.totalRecords,
    fresh,
    stale,
    missingInfo,
    openQuestions: staleness.flaggedCount,
    changelogTotal: changelog.total
  };
}

export function getSyntheticSummary({
  graph,
  stateFile,
  changelogFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const counts = computeSyntheticCounts({ graph, stateFile, changelogFile, windowDays, asOf });
  return {
    source: "synthetic-msp-copy",
    windowDays,
    asOf,
    ...counts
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
    writeJsonAtomic(stateFile, state);
  }

  const after = evaluateRecordStaleness(rec, { windowDays, asOf });
  const logEntry = {
    at: updateEntry.at,
    source: "synthetic-msp-copy",
    action: "answer",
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
  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });
  return {
    ok: true,
    status: 200,
    clientId: rec.clientId,
    before,
    after,
    remainingQuestions: remaining.questionCount,
    summary,
    logEntry
  };
}

const CHANGELOG_SAFE_FIELDS = [
  "at", "source", "action", "clientId", "label", "domain", "questionId",
  "answer", "patchedFields", "before", "after", "schemaVersion", "recordCount", "importedChecksum",
  "dumpId", "title", "linkedClients", "syncedAt"
];

function sanitizeChangelogEntry(raw) {
  const clean = {};
  for (const k of CHANGELOG_SAFE_FIELDS) {
    if (raw[k] !== undefined) clean[k] = raw[k];
  }
  if (!clean.action) clean.action = clean.patchedFields ? "patch" : clean.answer ? "answer" : "update";
  return clean;
}

export function readChangelog({
  changelogFile,
  limit,
  graph = null,
  stateFile = null,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
} = {}) {
  let cap = DEFAULT_CHANGELOG_LIMIT;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_CHANGELOG_LIMIT) {
      return { ok: false, status: 400, error: `limit must be an integer between 1 and ${MAX_CHANGELOG_LIMIT}` };
    }
    cap = n;
  }

  let newestFirst = [];
  if (changelogFile && fs.existsSync(changelogFile)) {
    const raw = fs.readFileSync(changelogFile, "utf8").trim();
    if (raw) {
      const parsed = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj && typeof obj === "object" && !Array.isArray(obj)) parsed.push(sanitizeChangelogEntry(obj));
        } catch (e) { /* ignore corrupt line */ }
      }
      newestFirst = parsed.reverse();
    }
  }

  const entries = newestFirst.slice(0, cap);
  const out = {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    total: newestFirst.length,
    count: entries.length,
    limit: cap,
    entries
  };
  if (graph) {
    out.summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });
  }
  return out;
}

function formatRecordDetail(rec, ev, windowDays) {
  const isStale = isRecordStale(ev, windowDays);
  const hasMissingInfo = isRecordMissingInfo(ev);
  const state = isRecordFresh(ev) ? "fresh" : isStale ? "stale" : "missing-info";

  let openQuestion = null;
  if (ev.flagged) {
    const prompts = [];
    for (const reason of ev.reasons) {
      if (reason === "missing_verified_date") {
        prompts.push("No verification date is recorded. When was this client's documentation last verified, and is it still current?");
      } else if (reason.startsWith("stale_past_")) {
        prompts.push(`Last verified ${ev.ageDays} days ago (${ev.lastVerified}), past the ${ev.windowDays}-day freshness window. Please confirm current user/device counts, stack status, and any operational changes.`);
      } else if (reason === "missing_compliance_confirmation") {
        prompts.push("No compliance flags are recorded. Confirm whether this client has any regulatory or cyber-insurance obligations, or confirm none apply.");
      } else if (reason === "legacy_arch08_migration_unconfirmed") {
        prompts.push("Client is on legacy archetype ARCH-08. What is the target migration window to move off ARCH-08?");
      }
    }
    openQuestion = `${ev.label}: ${prompts.join(" ")}`;
  }

  return {
    clientId: rec.clientId,
    name: rec.label,
    label: rec.label,
    domain: rec.domain || "projects",
    relations: Array.isArray(rec.relations) ? rec.relations : [],
    status: rec.status || "active",
    state,
    flagged: ev.flagged,
    hasMissingInfo,
    ageDays: ev.ageDays,
    lastVerified: rec.lastVerified,
    reasons: ev.reasons,
    openQuestionField: ev.flagged ? primaryFieldForReasons(ev.reasons) : null,
    openQuestionId: ev.flagged ? `Q-${rec.clientId}` : null,
    openQuestion,
    complianceReviewed: Boolean(rec.complianceReviewed || rec.hasCompliance),
    migrationPlanConfirmed: Boolean(rec.migrationPlanConfirmed || !rec.isLegacyStack),
    notes: rec.notes || null,
    factCount: rec.factCount || 0,
    updatesCount: Array.isArray(rec.updates) ? rec.updates.length : 0
  };
}

export function getSyntheticRecord({
  graph,
  stateFile,
  changelogFile = null,
  clientId,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  const cid = typeof clientId === "string" ? clientId.trim() : "";
  if (!cid) return { ok: false, status: 400, error: "record id is required" };

  const state = loadSyntheticState({ graph, stateFile });
  const rec = state.records.find((r) => r.clientId.toLowerCase() === cid.toLowerCase());
  if (!rec) return { ok: false, status: 404, error: `synthetic record not found: ${cid}` };

  const ev = evaluateRecordStaleness(rec, { windowDays: w, asOf: d });
  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    windowDays: w,
    asOf: d,
    record: formatRecordDetail(rec, ev, w),
    summary
  };
}

export function patchSyntheticRecord({
  graph,
  stateFile,
  changelogFile,
  clientId,
  patch,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  const cid = typeof clientId === "string" ? clientId.trim() : "";
  if (!cid) return { ok: false, status: 400, error: "record id is required" };
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { ok: false, status: 400, error: "patch body must be a JSON object" };
  }

  const keys = Object.keys(patch);
  if (keys.length === 0) {
    return { ok: false, status: 400, error: "patch body must include at least one allowed field", allowedFields: PATCH_ALLOWED_FIELDS };
  }

  const unknown = keys.filter((k) => !PATCH_ALLOWED_FIELDS.includes(k));
  if (unknown.length > 0) {
    return { ok: false, status: 400, error: "unknown_field", fields: unknown, allowedFields: PATCH_ALLOWED_FIELDS };
  }

  const cleanPatch = {};
  for (const k of keys) {
    const val = patch[k];
    if (k === "name") {
      if (typeof val !== "string") return { ok: false, status: 400, error: "invalid_type", field: k, expected: "string" };
      const trimmed = val.trim();
      if (!trimmed) return { ok: false, status: 400, error: "empty_value", field: k };
      if (trimmed.length > 120) return { ok: false, status: 400, error: "name_too_long", field: k, maxLength: 120 };
      const priv = scanPrivacy(trimmed);
      if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", field: k, patterns: priv.patterns };
      cleanPatch.label = trimmed;
    } else if (k === "domain") {
      if (typeof val !== "string") return { ok: false, status: 400, error: "invalid_type", field: k, expected: "string" };
      const dom = val.trim().toLowerCase();
      if (!ALLOWED_DOMAINS.has(dom)) return { ok: false, status: 400, error: "invalid_value", field: k, allowedValues: Array.from(ALLOWED_DOMAINS) };
      cleanPatch.domain = dom;
    } else if (k === "relations") {
      if (!Array.isArray(val) || val.length > 10) {
        return { ok: false, status: 400, error: "invalid_relations", field: k, expected: "array of up to 10 strings" };
      }
      const cleanRels = [];
      for (let i = 0; i < val.length; i++) {
        const rel = val[i];
        if (typeof rel !== "string" || !rel.trim() || rel.trim().length > 120) {
          return { ok: false, status: 400, error: "invalid_relation_item", field: k, index: i };
        }
        const priv = scanPrivacy(rel);
        if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", field: k, index: i, patterns: priv.patterns };
        cleanRels.push(rel.trim());
      }
      cleanPatch.relations = cleanRels;
    } else if (k === "notes") {
      if (typeof val !== "string") return { ok: false, status: 400, error: "invalid_type", field: k, expected: "string" };
      const trimmed = val.trim();
      if (!trimmed) return { ok: false, status: 400, error: "empty_value", field: k };
      if (trimmed.length > MAX_PATCH_NOTES_LEN) {
        return { ok: false, status: 413, error: `notes exceeds ${MAX_PATCH_NOTES_LEN} character limit`, field: k, maxLength: MAX_PATCH_NOTES_LEN, actualLength: trimmed.length };
      }
      const priv = scanPrivacy(trimmed);
      if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", field: k, patterns: priv.patterns };
      cleanPatch.notes = trimmed;
    } else if (k === "lastVerified") {
      if (typeof val !== "string") return { ok: false, status: 400, error: "invalid_type", field: k, expected: "YYYY-MM-DD" };
      const s = val.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) {
        return { ok: false, status: 400, error: "invalid_date", field: k, expected: "YYYY-MM-DD" };
      }
      cleanPatch.lastVerified = s;
    } else if (k === "complianceReviewed" || k === "migrationPlanConfirmed") {
      if (typeof val !== "boolean") return { ok: false, status: 400, error: "invalid_type", field: k, expected: "boolean" };
      cleanPatch[k] = val;
    } else if (k === "status") {
      if (typeof val !== "string") return { ok: false, status: 400, error: "invalid_type", field: k, expected: "string" };
      const s = val.trim().toLowerCase();
      if (!ALLOWED_STATUS_VALUES.has(s)) {
        return { ok: false, status: 400, error: "invalid_value", field: k, allowedValues: Array.from(ALLOWED_STATUS_VALUES) };
      }
      cleanPatch.status = s;
    }
  }

  const state = loadSyntheticState({ graph, stateFile });
  const rec = state.records.find((r) => r.clientId.toLowerCase() === cid.toLowerCase());
  if (!rec) return { ok: false, status: 404, error: `synthetic record not found: ${cid}` };

  if (cleanPatch.label) {
    const dup = state.records.find(
      (r) => r.clientId !== rec.clientId && String(r.label || "").trim().toLowerCase() === cleanPatch.label.toLowerCase()
    );
    if (dup) {
      return { ok: false, status: 409, error: "duplicate_record_name", existingId: dup.clientId };
    }
  }

  const before = evaluateRecordStaleness(rec, { windowDays: w, asOf: d });

  Object.assign(rec, cleanPatch);
  if (cleanPatch.relations !== undefined) {
    rec.isLegacyStack = cleanPatch.relations.some((r) => /\bARCH-08\b/i.test(r));
  }
  if (!Array.isArray(rec.updates)) rec.updates = [];
  const at = new Date().toISOString();
  rec.updates.push({ at, asOf: d, action: "patch", fields: cleanPatch });

  if (stateFile) {
    writeJsonAtomic(stateFile, state);
  }

  const after = evaluateRecordStaleness(rec, { windowDays: w, asOf: d });
  const logEntry = {
    at,
    source: "synthetic-msp-copy",
    action: "patch",
    clientId: rec.clientId,
    patchedFields: cleanPatch,
    before: { status: before.status, flagged: before.flagged, ageDays: before.ageDays, reasons: before.reasons },
    after: { status: after.status, flagged: after.flagged, ageDays: after.ageDays, reasons: after.reasons }
  };

  if (changelogFile) {
    fs.mkdirSync(path.dirname(changelogFile), { recursive: true });
    fs.appendFileSync(changelogFile, JSON.stringify(logEntry) + "\n", "utf8");
  }

  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    clientId: rec.clientId,
    patchedFields: Object.keys(cleanPatch),
    before,
    after,
    record: formatRecordDetail(rec, after, w),
    summary,
    logEntry
  };
}

const ALLOWED_RECORD_STATES = new Set(["fresh", "stale", "missing-info", "missing"]);
const ALLOWED_RECORD_SORTS = new Set(["oldest", "newest", "id"]);

export function listSyntheticRecords({
  graph,
  stateFile,
  changelogFile,
  state: stateFilter,
  q,
  sort = "oldest",
  limit = 50,
  offset = 0,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  let normState = null;
  if (stateFilter !== undefined && stateFilter !== null && stateFilter !== "") {
    const s = String(stateFilter).trim().toLowerCase();
    if (!ALLOWED_RECORD_STATES.has(s)) {
      return { ok: false, status: 400, error: "invalid_state", allowedValues: Array.from(ALLOWED_RECORD_STATES) };
    }
    normState = s;
  }

  let normSort = "oldest";
  if (sort !== undefined && sort !== null && sort !== "") {
    const s = String(sort).trim().toLowerCase();
    if (!ALLOWED_RECORD_SORTS.has(s)) {
      return { ok: false, status: 400, error: "invalid_sort", allowedValues: Array.from(ALLOWED_RECORD_SORTS) };
    }
    normSort = s;
  }

  let normLimit = 50;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 200" };
    }
    normLimit = n;
  }

  let normOffset = 0;
  if (offset !== undefined && offset !== null && offset !== "") {
    const n = Number(offset);
    if (!Number.isInteger(n) || n < 0) {
      return { ok: false, status: 400, error: "offset must be a non-negative integer" };
    }
    normOffset = n;
  }

  let normQ = "";
  if (q !== undefined && q !== null && q !== "") {
    const s = String(q).trim();
    if (s.length > 200) {
      return { ok: false, status: 400, error: "q must be at most 200 characters" };
    }
    normQ = s.toLowerCase();
  }

  const st = loadSyntheticState({ graph, stateFile });
  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });

  let items = st.records.map((rec) => {
    const ev = evaluateRecordStaleness(rec, { windowDays: w, asOf: d });
    return { detail: formatRecordDetail(rec, ev, w), ev };
  });

  if (normState) {
    items = items.filter(({ ev }) => {
      if (normState === "missing-info" || normState === "missing") return isRecordMissingInfo(ev);
      if (normState === "stale") return isRecordStale(ev, w);
      return isRecordFresh(ev);
    });
  }

  items = items.map(({ detail }) => detail);

  if (normQ) {
    items = items.filter((r) => {
      const hay = [r.clientId, r.label, r.notes || "", r.openQuestion || "", ...(r.reasons || [])]
        .join(" ")
        .toLowerCase();
      return hay.includes(normQ);
    });
  }

  items.sort((a, b) => {
    if (normSort === "id") return a.clientId.localeCompare(b.clientId);
    const aAge = a.ageDays === null ? Number.MAX_SAFE_INTEGER : a.ageDays;
    const bAge = b.ageDays === null ? Number.MAX_SAFE_INTEGER : b.ageDays;
    if (normSort === "newest") {
      if (aAge !== bAge) return aAge - bAge;
      return a.clientId.localeCompare(b.clientId);
    }
    // oldest first (default)
    if (bAge !== aAge) return bAge - aAge;
    return a.clientId.localeCompare(b.clientId);
  });

  const matched = items.length;
  const page = items.slice(normOffset, normOffset + normLimit);

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    windowDays: w,
    asOf: d,
    total: summary.totalRecords,
    matched,
    count: page.length,
    limit: normLimit,
    offset: normOffset,
    sort: normSort,
    counts: {
      fresh: summary.fresh,
      stale: summary.stale,
      missingInfo: summary.missingInfo,
      openQuestions: summary.openQuestions
    },
    records: page
  };
}

export function getSyntheticHealth({
  graph,
  stateFile,
  version = null,
  commit = null,
  writeAuth = isWriteAuthEnabled() ? "enabled" : "disabled",
  uptimeSeconds = Math.floor(process.uptime())
}) {
  let stateStatus = "seed-only";
  if (stateFile && fs.existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      stateStatus = parsed && Array.isArray(parsed.records) ? "persisted" : "corrupt-fallback";
    } catch (e) {
      stateStatus = "corrupt-fallback";
    }
  }
  const datasetRecordCount = extractSyntheticClients(graph).length;
  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    version,
    commit,
    datasetRecordCount,
    stateStatus,
    writeAuth: writeAuth === "enabled" ? "enabled" : "disabled",
    uptimeSeconds: Math.max(0, Math.floor(Number(uptimeSeconds) || 0))
  };
}

function writeTextAtomic(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, filePath);
}

export function computeSnapshotChecksum({ schemaVersion, records, changelog }) {
  const canonical = JSON.stringify({ schemaVersion, records, changelog });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function readAllChangelogEntries(changelogFile) {
  if (!changelogFile || !fs.existsSync(changelogFile)) return [];
  const raw = fs.readFileSync(changelogFile, "utf8").trim();
  if (!raw) return [];
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch (e) {}
  }
  return out;
}

export function exportSyntheticSnapshot({ graph, stateFile, changelogFile }) {
  const state = loadSyntheticState({ graph, stateFile });
  const records = state.records.map((r) => {
    const clean = {};
    for (const k of SNAPSHOT_RECORD_ALLOWED_FIELDS) {
      if (r[k] !== undefined) clean[k] = r[k];
    }
    return clean;
  });
  const changelog = readAllChangelogEntries(changelogFile);
  const schemaVersion = SNAPSHOT_SCHEMA_VERSION;
  const checksum = computeSnapshotChecksum({ schemaVersion, records, changelog });
  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    schemaVersion,
    exportedAt: new Date().toISOString(),
    recordCount: records.length,
    changelogCount: changelog.length,
    checksum,
    records,
    changelog
  };
}

export function importSyntheticSnapshot({
  graph,
  stateFile,
  changelogFile,
  snapshot,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return { ok: false, status: 400, error: "snapshot must be a JSON object" };
  }
  if (snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    return {
      ok: false,
      status: 400,
      error: "unsupported_schema_version",
      expected: SNAPSHOT_SCHEMA_VERSION,
      received: snapshot.schemaVersion ?? null
    };
  }
  if (!Array.isArray(snapshot.records) || snapshot.records.length < 1 || snapshot.records.length > MAX_IMPORT_RECORDS) {
    return { ok: false, status: 400, error: `records must be an array of 1..${MAX_IMPORT_RECORDS} items` };
  }
  if (!Array.isArray(snapshot.changelog) || snapshot.changelog.length > MAX_IMPORT_CHANGELOG) {
    return { ok: false, status: 400, error: `changelog must be an array of 0..${MAX_IMPORT_CHANGELOG} items` };
  }
  if (typeof snapshot.checksum !== "string" || !/^[0-9a-f]{64}$/i.test(snapshot.checksum.trim())) {
    return { ok: false, status: 400, error: "invalid_checksum_format" };
  }

  const expectedChecksum = computeSnapshotChecksum({
    schemaVersion: snapshot.schemaVersion,
    records: snapshot.records,
    changelog: snapshot.changelog
  });
  if (snapshot.checksum.trim().toLowerCase() !== expectedChecksum) {
    return { ok: false, status: 400, error: "checksum_mismatch" };
  }

  const allowedSet = new Set(SNAPSHOT_RECORD_ALLOWED_FIELDS);
  const cleanRecords = [];
  for (let i = 0; i < snapshot.records.length; i++) {
    const r = snapshot.records[i];
    if (!r || typeof r !== "object" || Array.isArray(r)) {
      return { ok: false, status: 400, error: "invalid_record", index: i };
    }
    const unknown = Object.keys(r).filter((k) => !allowedSet.has(k));
    if (unknown.length > 0) {
      return { ok: false, status: 400, error: "unknown_record_field", index: i, fields: unknown };
    }
    if (typeof r.clientId !== "string" || !r.clientId.trim().startsWith("client-")) {
      return { ok: false, status: 400, error: "invalid_client_id", index: i };
    }
    if (typeof r.label !== "string" || !r.label.trim()) {
      return { ok: false, status: 400, error: "invalid_label", index: i };
    }
    if (r.notes !== undefined && r.notes !== null) {
      if (typeof r.notes !== "string" || r.notes.length > MAX_PATCH_NOTES_LEN) {
        return { ok: false, status: 400, error: "invalid_notes", index: i };
      }
      const priv = scanPrivacy(r.notes);
      if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", index: i, patterns: priv.patterns };
    }
    cleanRecords.push({
      clientId: r.clientId.trim(),
      label: r.label.trim(),
      status: typeof r.status === "string" ? r.status : "active",
      lastVerified: r.lastVerified ?? null,
      factCount: Number.isFinite(Number(r.factCount)) ? Number(r.factCount) : 0,
      hasCompliance: Boolean(r.hasCompliance),
      hasOperationalNote: Boolean(r.hasOperationalNote),
      isLegacyStack: Boolean(r.isLegacyStack),
      ...(r.complianceReviewed !== undefined ? { complianceReviewed: Boolean(r.complianceReviewed) } : {}),
      ...(r.migrationPlanConfirmed !== undefined ? { migrationPlanConfirmed: Boolean(r.migrationPlanConfirmed) } : {}),
      ...(r.notes !== undefined ? { notes: r.notes } : {}),
      updates: Array.isArray(r.updates) ? r.updates : []
    });
  }

  for (let i = 0; i < snapshot.changelog.length; i++) {
    const entry = snapshot.changelog[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, status: 400, error: "invalid_changelog_entry", index: i };
    }
  }

  const beforeSummary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });

  const newState = {
    version: 1,
    source: "synthetic-msp-copy",
    importedAt: new Date().toISOString(),
    records: cleanRecords
  };
  if (stateFile) {
    writeJsonAtomic(stateFile, newState);
  }

  const importLogEntry = {
    at: newState.importedAt,
    source: "synthetic-msp-copy",
    action: "import",
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    recordCount: cleanRecords.length,
    importedChecksum: expectedChecksum,
    before: { fresh: beforeSummary.fresh, stale: beforeSummary.stale, openQuestions: beforeSummary.openQuestions }
  };

  if (changelogFile) {
    const allEntries = [...snapshot.changelog, importLogEntry];
    writeTextAtomic(changelogFile, allEntries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }

  const afterSummary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });
  importLogEntry.after = { fresh: afterSummary.fresh, stale: afterSummary.stale, openQuestions: afterSummary.openQuestions };

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    recordCount: cleanRecords.length,
    checksum: expectedChecksum,
    beforeSummary,
    afterSummary,
    logEntry: importLogEntry
  };
}

export function getSyntheticMeta({
  graph,
  graphRawBuffer,
  stateFile,
  changelogFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  let stateSource = "seed";
  if (stateFile && fs.existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (parsed && Array.isArray(parsed.records)) stateSource = "local-file";
    } catch (e) {}
  }

  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  const seedBuf = Buffer.isBuffer(graphRawBuffer)
    ? graphRawBuffer
    : Buffer.from(JSON.stringify(graph || {}), "utf8");
  const seedDatasetHash = createHash("sha256").update(seedBuf).digest("hex");

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    windowDays: w,
    asOf: d,
    stateSource,
    seedDatasetHash,
    counts: {
      totalRecords: summary.totalRecords,
      fresh: summary.fresh,
      stale: summary.stale,
      missingInfo: summary.missingInfo,
      openQuestions: summary.openQuestions,
      changelogTotal: summary.changelogTotal
    }
  };
}

const MAX_SEARCH_Q_LEN = 200;

// Question words carry no signal ("Who is Lucia Fernandez?" must not match
// every record whose facts contain "is"); dropped from search/ask tokens.
const ASK_STOPWORDS = new Set([
  "who", "what", "where", "when", "why", "how", "is", "are", "the", "a",
  "an", "of", "for", "to", "in", "on", "at", "me", "tell", "about",
  "show", "find", "does", "do", "did", "their", "by",
  // Possessive tail ("manager's clients", "Lucia's clients") splits
  // into a bare "s" token; without this the aggregate vocabulary
  // check failed on it and the ask fell into token noise.
  "s"
]);

// Token-to-text match is word-based, not substring: "alder"
// is a client name word (CL-002 Alder Manufacturing) but only
// a substring of "Aldercrest", the MSP itself, so substring
// matching made "search Alder" lead with the Aldercrest card
// and match all 10 records through their SERVED_BY relation.
// Exact word, plus a simple plural tail either way ("device"
// ~ "devices", "clients" ~ "client").
function tokenInText(text, tok) {
  if (!text || !tok) return false;
  for (const word of text.split(/[^a-z0-9-]+/)) {
    if (!word) continue;
    if (word === tok || word === `${tok}s` || word === `${tok}es`
      || tok === `${word}s` || tok === `${word}es`) return true;
    // Hyphen compounds match on a segment boundary: "arch-08"
    // finds "DR-ARCH-08", "cl-001" finds "client-cl-001".
    if (word.includes("-")
      && (word.startsWith(`${tok}-`) || word.endsWith(`-${tok}`)
        || word.includes(`-${tok}-`))) return true;
  }
  return false;
}

// A truncated name fragment ("search Mac", "search Johans",
// "search Fernan") matched nothing under word-only matching:
// the user typed the start of MacLeod / Johansson / Fernandez
// and got a no-match (or, for Mac, unrelated documentation).
// Prefix matching on name-bearing fields (label, relations)
// fixes that, with one guard: a token that IS a complete label
// word somewhere ("alder" is CL-002's name word) never prefix-
// matches a longer word ("aldercrest"), so the exact name keeps
// winning and the Aldercrest card stays out of "search Alder".
function tokenPrefixInText(text, tok) {
  if (!text || !tok || tok.length < 2) return false;
  for (const word of text.split(/[^a-z0-9-]+/)) {
    if (!word) continue;
    if (word.length > tok.length && word.startsWith(tok)) return true;
    if (word.includes("-")
      && word.split("-").some((seg) => seg.length > tok.length && seg.startsWith(tok))) return true;
  }
  return false;
}

function labelWordSet(graph) {
  const words = new Set();
  for (const n of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    for (const w of String(n?.label || "").toLowerCase().split(/[^a-z0-9-]+/)) {
      if (w) words.add(w);
    }
  }
  return words;
}

// Two-letter fragments ("search Jo", "search Lu", "search Ro")
// are allowed only in the explicit search shape: bare Hinglish
// filler ("ka", "se", "ki") must never prefix-match a name word
// (Seattle, Security) inside an ordinary ask.
function prefixAllowed(tok, exactLabelWords, allowShort = false) {
  return tok.length >= (allowShort ? 2 : 3)
    && tok !== "search" && !exactLabelWords.has(tok);
}

function buildGraphContextIndex(graph) {
  const nodesById = new Map();
  for (const n of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (n && n.id) nodesById.set(n.id, n);
  }
  const relTextByClient = new Map();
  for (const e of Array.isArray(graph?.edges) ? graph.edges : []) {
    if (!e || !e.source || !e.target) continue;
    for (const [selfId, otherId] of [[e.source, e.target], [e.target, e.source]]) {
      if (!String(selfId).startsWith("client-")) continue;
      const other = nodesById.get(otherId);
      const piece = `${e.type || ""} ${other?.label || otherId} ${other?.domain || ""}`;
      relTextByClient.set(selfId, (relTextByClient.get(selfId) || "") + " " + piece);
    }
  }
  return { nodesById, relTextByClient };
}

// Devanagari-script asks ("कुल कितने क्लाइंट हैं", "मैनेजर वाइज़
// डिवाइस बताओ") tokenized to nothing — the splitter keeps only
// [a-z0-9-] — so every such question 400'd with "at least one
// searchable token" while the same words in Roman Hinglish
// answered direct. Transliterate known Devanagari words onto
// their Roman Hinglish equivalents at the search entry point
// (Ask flows through here, so search.q carries the Roman form
// to every downstream builder); unknown Devanagari words stay
// as-is and drop out of tokenization exactly as before, and
// Devanagari digits map onto ASCII digits.
const DEVANAGARI_WORDS = new Map([
  ["कुल", "kul"], ["कितने", "kitne"], ["कितना", "kitna"],
  ["कितनी", "kitni"], ["क्लाइंट", "client"], ["क्लाइंट्स", "clients"],
  ["क्लाइंटों", "clients"], ["डिवाइस", "devices"],
  ["डिवाइसेज़", "devices"], ["यूज़र", "users"], ["यूजर", "users"],
  ["यूज़र्स", "users"], ["मैनेजर", "manager"], ["मैनेजर्स", "managers"],
  ["वाइज़", "wise"], ["वाइज", "wise"], ["बताओ", "batao"],
  ["बताइए", "batao"], ["दिखाओ", "dikhao"], ["संख्या", "sankhya"],
  ["गिनती", "ginati"], ["जोड़", "jod"], ["सब", "sab"],
  ["सारे", "saare"], ["मिला", "mila"], ["मिलाकर", "milakar"],
  ["के", "ke"], ["का", "ka"], ["की", "ki"], ["को", "ko"],
  ["में", "mein"], ["है", "hai"], ["हैं", "hain"], ["और", "aur"],
  ["या", "ya"], ["भी", "bhi"], ["वाला", "wala"], ["वाले", "wale"],
  ["वाली", "wali"], ["सबसे", "sabse"], ["ज़्यादा", "zyada"],
  ["ज्यादा", "zyada"], ["कम", "kam"], ["कौन", "kaun"],
  ["किस", "kis"], ["क्या", "kya"], ["कब", "kab"],
  ["कहाँ", "kahan"], ["क्यों", "kyun"], ["कैसे", "kaise"],
  ["शहर", "sheher"], ["लोग", "log"], ["ध्यान", "dhyaan"],
  ["मदद", "madad"], ["चाहिए", "chahiye"], ["ज़रूरी", "zaroori"],
  ["जरूरी", "zaroori"], ["जानकारी", "jaankari"],
  ["अधूरा", "adhura"], ["पूरा", "pura"], ["सवाल", "sawaal"],
  ["पुराना", "purana"], ["नया", "naya"], ["बड़ा", "bada"],
  ["छोटा", "chhota"], ["दूसरा", "dusra"], ["तीसरा", "teesra"],
  ["पहला", "pehle"], ["पहले", "pehle"], ["टेक", "tech"],
  ["लीड", "lead"], ["इंडस्ट्री", "industry"], ["स्टैक", "stack"],
  ["हर", "har"], ["औसत", "ausat"], ["आगे", "aage"],
  ["पीछे", "peeche"], ["ऊपर", "upar"], ["नीचे", "neeche"],
  ["नहीं", "nahi"], ["बिना", "bina"], ["अलावा", "alawa"],
  ["छोड़", "chhod"], ["बाकी", "baaki"], ["हाल", "haal"],
  ["अगला", "agla"], ["जगह", "jagah"], ["संबंध", "sambandh"],
  ["बीच", "beech"], ["खुले", "khule"], ["बदलाव", "badlaav"],
  // State plurals + call forms ("कौन से क्लाइंट पुराने/अधूरे
  // हैं", "किस क्लाइंट को पहले कॉल करूँ") and demo manager
  // names in script ("केविन के क्लाइंट"): the singulars were
  // mapped, these fell out into a generic matched list.
  ["से", "se"], ["पुराने", "purane"], ["पुरानी", "purani"],
  ["अधूरे", "adhure"], ["अधूरी", "adhoori"], ["पूरे", "poore"],
  ["नए", "naye"], ["बड़े", "bade"], ["बड़ी", "badi"],
  ["छोटे", "chhote"], ["छोटी", "chhoti"], ["कॉल", "call"],
  ["करूँ", "karu"], ["करूं", "karu"], ["करना", "karna"],
  ["केविन", "kevin"], ["टॉम", "tom"], ["लूसिया", "lucia"],
  ["लू", "lu"],
  ["हरप्रीत", "harpreet"],
  // Queue + word-number + place/industry names in script
  // ("कतार में पहला कौन है", "कतार के पहले तीन क्लाइंट",
  // "कैलगरी/हेल्थकेयर के क्लाइंट"): कतार fell out so the
  // queue intent never fired, तीन fell out of the slice,
  // and script place names matched nothing.
  ["कतार", "queue"], ["तीन", "teen"], ["दो", "do"],
  ["चार", "chaar"], ["पाँच", "paanch"], ["पांच", "paanch"],
  ["कैलगरी", "calgary"], ["हेल्थकेयर", "healthcare"],
  // Tech-lead names + domain/list/sync/dump words in script
  // ("यूकी/एमिली के क्लाइंट" totals + people cards,
  // "डोमेन की सूची बताओ" trailing people cards, "सिंक/डंप
  // कैसे करूँ" totals only): manager names were mapped,
  // these fell out.
  ["यूकी", "yuki"], ["एमिली", "emily"],
  ["मार्कस", "marcus"], ["आयशा", "aisha"],
  ["क्रिस", "chris"], ["डोमेन", "domains"],
  ["सूची", "list"], ["सिंक", "sync"], ["डंप", "dump"],
  // Client/company names + search/settings/changed words in
  // script ("रोसी के डिवाइस", "खोज कैसे करूँ", "सेटिंग कहाँ है",
  // "क्या बदला है"): names fell out so the totals/per-client
  // list answered, खोज/सेटिंग/बदला matched nothing.
  ["रोसी", "rossi"], ["फैब्रिकेशन", "fabrication"],
  ["फाउंडेशन", "foundation"], ["एल्डर", "alder"],
  ["मैकलियोड", "macleod"], ["लिंडग्रेन", "lindgren"],
  ["अहमद", "ahmed"], ["जुनिपर", "juniper"],
  ["जोहानसन", "johansson"], ["वेस्टब्रुक", "westbrook"],
  ["बर्चफील्डलाइन", "birchfieldline"],
  ["क्लियरवाटरलाइन", "clearwaterline"],
  ["खोज", "search"], ["सेटिंग", "settings"],
  ["बदला", "badla"], ["बदले", "badle"],
  ["हिस्सा", "hissa"],
  // Median in script ("रोसी के डिवाइस का मीडियन") dropped the
  // median line; Roman "median" already answered direct.
  ["मीडियन", "median"],
  // Pair-verdict possessives + profile words in script
  // ("Ahmed aur Alder mein ज़्यादा devices किसके hain",
  // "मैच्योरिटी किसका ज़्यादा है", "टियर किसका बड़ा है"):
  // किसके/किसका fell out, so the Devanagari verdict answered
  // only side-by-side lines while Roman led with the winner.
  ["किसके", "kiske"], ["किसका", "kiska"], ["किसकी", "kiski"],
  ["टियर", "tier"], ["मैच्योरिटी", "maturity"],
  // Holder-roster + workload words in script ("clients
  // किसके पास हैं", "वर्कलोड कितना है", "रोस्टर दिखाओ"):
  // पास/वर्कलोड/रोस्टर fell out, so the mixed-script roster
  // answered matched-record noise while the Roman form
  // answered the roster.
  ["पास", "paas"], ["वर्कलोड", "workload"], ["रोस्टर", "roster"]
]);
// Punjabi in Gurmukhi script gets the same treatment onto
// Roman Punjabi/Hinglish ("ਕੁੱਲ ਕਿੰਨੇ ਕਲਾਇੰਟ ਹਨ", "ਮੈਨੇਜਰ
// ਵਾਈਜ਼ ਡਿਵਾਈਸ ਦੱਸੋ" 400'd exactly like Devanagari did).
const GURMUKHI_WORDS = new Map([
  ["ਕੁੱਲ", "kul"], ["ਕਿੰਨੇ", "kinne"], ["ਕਿੰਨਾ", "kinna"],
  ["ਕਿੰਨੀ", "kinni"], ["ਕਲਾਇੰਟ", "client"],
  ["ਕਲਾਇੰਟਾਂ", "clients"], ["ਡਿਵਾਈਸ", "devices"],
  ["ਯੂਜ਼ਰ", "users"], ["ਮੈਨੇਜਰ", "manager"],
  ["ਮੈਨੇਜਰਾਂ", "managers"], ["ਵਾਈਜ਼", "wise"],
  ["ਦੱਸੋ", "dasso"], ["ਵਿਖਾਓ", "dikhao"],
  ["ਸੰਖਿਆ", "sankhya"], ["ਗਿਣਤੀ", "ginati"],
  ["ਜੋੜ", "jod"], ["ਸਾਰੇ", "saare"], ["ਸਭ", "sab"],
  ["ਮਿਲਾ", "mila"], ["ਦੇ", "de"], ["ਦਾ", "da"],
  ["ਦੀ", "di"], ["ਨੂੰ", "nu"], ["ਵਿੱਚ", "vich"],
  ["ਹੈ", "hai"], ["ਹਨ", "han"], ["ਅਤੇ", "ate"],
  ["ਵੀ", "vi"], ["ਤੋਂ", "ton"], ["ਜ਼ਿਆਦਾ", "zyada"],
  ["ਘੱਟ", "ghatt"], ["ਕੌਣ", "kaun"], ["ਕਿਹੜੇ", "kehde"],
  ["ਕਿਹੜਾ", "kehda"], ["ਕਿਸ", "kis"], ["ਕੀ", "ki"],
  ["ਕਦੋਂ", "kadon"], ["ਕਿੱਥੇ", "kitthe"],
  ["ਸ਼ਹਿਰ", "sheher"], ["ਲੋਕ", "log"],
  ["ਧਿਆਨ", "dhyaan"], ["ਮਦਦ", "madad"],
  ["ਚਾਹੀਦਾ", "chahida"], ["ਜ਼ਰੂਰੀ", "zaroori"],
  ["ਜਾਣਕਾਰੀ", "jaankari"], ["ਅਧੂਰੇ", "adhure"],
  ["ਅਧੂਰਾ", "adhura"], ["ਪੂਰਾ", "pura"],
  ["ਸਵਾਲ", "sawaal"], ["ਪੁਰਾਣੇ", "purane"],
  ["ਪੁਰਾਣਾ", "purana"], ["ਨਵਾਂ", "nava"],
  ["ਨਵੇਂ", "nave"], ["ਵੱਡਾ", "vadda"],
  ["ਛੋਟਾ", "chhota"], ["ਪਹਿਲਾਂ", "pehle"],
  ["ਪਹਿਲੇ", "pehle"], ["ਦੂਜਾ", "dooja"],
  ["ਤੀਜਾ", "teeja"], ["ਟੈਕ", "tech"],
  ["ਲੀਡ", "lead"], ["ਇੰਡਸਟਰੀ", "industry"],
  ["ਹਰ", "har"], ["ਔਸਤ", "ausat"], ["ਅੱਗੇ", "agge"],
  ["ਪਿੱਛੇ", "pichhe"], ["ਉੱਪਰ", "upar"],
  ["ਹੇਠਾਂ", "hethan"], ["ਨਹੀਂ", "nahi"],
  ["ਬਿਨਾਂ", "bina"], ["ਬਾਕੀ", "baaki"],
  ["ਅਗਲਾ", "agla"], ["ਕਾਲ", "call"],
  // ਪਹਿਲਾਂ/ਕਰਾਂ map onto the canonical pehle/karu the call
  // intent keys on ("ਕਿਸ ਕਲਾਇੰਟ ਨੂੰ ਪਹਿਲਾਂ ਕਾਲ ਕਰਾਂ" stray
  // decision card as pehlan/karan); queue, word-number and
  // place/industry names in script like Devanagari above.
  ["ਕਰਾਂ", "karu"], ["ਕੇਵਿਨ", "kevin"],
  ["ਹਰਪ੍ਰੀਤ", "harpreet"], ["ਕਤਾਰ", "queue"],
  ["ਪਹਿਲਾ", "pehle"], ["ਤਿੰਨ", "teen"],
  ["ਕੈਲਗਰੀ", "calgary"], ["ਹੈਲਥਕੇਅਰ", "healthcare"],
  // Remaining manager/tech-lead names + domain/list/sync/
  // dump/how words in script ("ਟੌਮ/ਲੂਸੀਆ/ਯੂਕੀ/ਐਮਿਲੀ ਦੇ
  // ਕਲਾਇੰਟ" stray decision card, "ਡੋਮੇਨ ਕਿੰਨੇ ਹਨ" trailing
  // matched list, "ਸਿੰਕ/ਡੰਪ ਕਿਵੇਂ ਕਰਾਂ" totals only).
  ["ਟੌਮ", "tom"], ["ਲੂਸੀਆ", "lucia"], ["ਲੂ", "lu"],
  ["ਯੂਕੀ", "yuki"], ["ਐਮਿਲੀ", "emily"],
  ["ਮਾਰਕਸ", "marcus"], ["ਆਇਸ਼ਾ", "aisha"],
  ["ਕ੍ਰਿਸ", "chris"], ["ਡੋਮੇਨ", "domains"],
  ["ਸੂਚੀ", "list"], ["ਸਿੰਕ", "sync"],
  ["ਡੰਪ", "dump"], ["ਕਿਵੇਂ", "kaise"],
  // Client/company names + search/settings/changed words in
  // script, same fall-out as Devanagari above ("ਰੋਸੀ ਦੇ
  // ਡਿਵਾਈਸ", "ਖੋਜ ਕਿਵੇਂ ਕਰਾਂ", "ਸੈਟਿੰਗ ਕਿੱਥੇ ਹੈ", "ਕੀ ਬਦਲਿਆ
  // ਹੈ" stray people cards / no-match).
  ["ਰੋਸੀ", "rossi"], ["ਫੈਬਰੀਕੇਸ਼ਨ", "fabrication"],
  ["ਫਾਊਂਡੇਸ਼ਨ", "foundation"], ["ਐਲਡਰ", "alder"],
  ["ਮੈਕਲਿਓਡ", "macleod"], ["ਲਿੰਡਗ੍ਰੇਨ", "lindgren"],
  ["ਅਹਿਮਦ", "ahmed"], ["ਜੂਨੀਪਰ", "juniper"],
  ["ਜੋਹਾਨਸਨ", "johansson"], ["ਵੈਸਟਬਰੁੱਕ", "westbrook"],
  ["ਖੋਜ", "search"], ["ਸੈਟਿੰਗ", "settings"],
  ["ਬਦਲਿਆ", "badla"], ["ਹਾਲ", "haal"],
  ["ਹਿੱਸਾ", "hissa"],
  // Median in script, same fall-out as Devanagari above.
  ["ਮੀਡੀਅਨ", "median"],
  // Holder-roster + workload words in script ("ਕਲਾਇੰਟ
  // ਕਿਸਦੇ ਕੋਲ ਹਨ", "ਵਰਕਲੋਡ ਕਿਸ ਕਿਸ ਦਾ ਕਿੰਨਾ ਹੈ", "ਹਰ
  // ਬੰਦੇ ਦਾ ਵਰਕਲੋਡ"): ਕੋਲ/ਕਿਸਦੇ/ਵਰਕਲੋਡ/ਬੰਦੇ fell out, so
  // the Gurmukhi roster/workload answered matched-record
  // noise while the Devanagari/Roman forms answered direct.
  ["ਕੋਲ", "paas"], ["ਕਿਸਦੇ", "kiske"],
  ["ਵਰਕਲੋਡ", "workload"], ["ਰੋਸਟਰ", "roster"],
  ["ਬੰਦੇ", "bande"], ["ਬੰਦਾ", "banda"]
]);
function transliterateDevanagari(text) {
  let out = text;
  if (/[\u0900-\u097F]/.test(out)) {
    out = out
      .replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d)))
      .replace(/[\u0900-\u097F]+/g, (w) => DEVANAGARI_WORDS.get(w) || w);
  }
  if (/[\u0A00-\u0A7F]/.test(out)) {
    out = out
      .replace(/[੦-੯]/g, (d) => String("੦੧੨੩੪੫੬੭੮੯".indexOf(d)))
      .replace(/[\u0A00-\u0A7F]+/g, (w) => GURMUKHI_WORDS.get(w) || w);
  }
  return out;
}

export function searchSyntheticRecords({
  graph,
  stateFile,
  q,
  limit = 20,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  if (typeof q !== "string" || !q.trim()) {
    return { ok: false, status: 400, error: "q is required" };
  }
  const cleanQ = transliterateDevanagari(q.trim());
  if (cleanQ.length > MAX_SEARCH_Q_LEN) {
    return { ok: false, status: 400, error: `q must be at most ${MAX_SEARCH_Q_LEN} characters` };
  }

  let cap = 20;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 100" };
    }
    cap = n;
  }

  const qLower = cleanQ.toLowerCase();
  const allTokens = qLower.split(/[^a-z0-9-]+/).filter(Boolean);
  const meaningful = allTokens.filter((t) => !ASK_STOPWORDS.has(t));
  const tokens = meaningful.length ? meaningful : allTokens;
  if (tokens.length === 0) {
    return { ok: false, status: 400, error: "q must contain at least one searchable token" };
  }

  const allowShortPrefix = tokens.includes("search");
  const st = loadSyntheticState({ graph, stateFile });
  const { nodesById, relTextByClient } = buildGraphContextIndex(graph);
  const exactLabelWords = labelWordSet(graph);
  const scored = [];

  for (const rec of st.records) {
    const ev = evaluateRecordStaleness(rec, { windowDays: w, asOf: d });
    const detail = formatRecordDetail(rec, ev, w);
    const gNode = nodesById.get(rec.clientId);
    const labelText = `${rec.clientId} ${rec.label}`.toLowerCase();
    const domainText = `${rec.domain || gNode?.domain || "projects"} ${rec.status || ""}`.toLowerCase();
    const relText = `${relTextByClient.get(rec.clientId) || ""} ${(Array.isArray(rec.relations) ? rec.relations.join(" ") : "")}`.toLowerCase();
    const factText = (Array.isArray(gNode?.facts) ? gNode.facts.map((f) => f.text || "").join(" ") : "").toLowerCase();
    const notesText = String(rec.notes || "").toLowerCase();
    const staleText = `${detail.state} ${(detail.reasons || []).join(" ")} ${detail.openQuestion || ""}`.toLowerCase();

    let score = 0;
    const matchedFields = [];
    const mark = (field, pts) => {
      score += pts;
      if (!matchedFields.includes(field)) matchedFields.push(field);
    };

    if (labelText.includes(qLower)) mark("label", 10);
    for (const tok of tokens) {
      if (tokenInText(labelText, tok)) mark("label", 4);
      else if (prefixAllowed(tok, exactLabelWords, allowShortPrefix) && tokenPrefixInText(labelText, tok)) mark("label", 3);
      if (tokenInText(domainText, tok)) mark("domain", 3);
      if (tokenInText(relText, tok)) mark("relations", 3);
      else if (prefixAllowed(tok, exactLabelWords, allowShortPrefix) && tokenPrefixInText(relText, tok)) mark("relations", 2);
      if (tokenInText(factText, tok)) mark("facts", 2);
      if (tokenInText(notesText, tok)) mark("notes", 2);
      if (tokenInText(staleText, tok)) mark("staleness", 1);
    }

    if (score > 0) {
      scored.push({
        clientId: detail.clientId,
        name: detail.label,
        label: detail.label,
        domain: detail.domain,
        state: detail.state,
        hasMissingInfo: detail.hasMissingInfo,
        ageDays: detail.ageDays,
        lastVerified: detail.lastVerified,
        score,
        matchedFields,
        openQuestionField: detail.openQuestionField,
        openQuestionId: detail.openQuestionId,
        openQuestion: detail.openQuestion,
        notes: detail.notes
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aAge = a.ageDays === null ? Number.MAX_SAFE_INTEGER : a.ageDays;
    const bAge = b.ageDays === null ? Number.MAX_SAFE_INTEGER : b.ageDays;
    if (bAge !== aAge) return bAge - aAge;
    return a.clientId.localeCompare(b.clientId);
  });

  const results = scored.slice(0, cap);
  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    q: cleanQ,
    windowDays: w,
    asOf: d,
    totalMatches: scored.length,
    count: results.length,
    limit: cap,
    results
  };
}

// Ask also answers from the graph itself (people, places, topics, patterns),
// not only the 10 client records: "Who is Lucia Fernandez?" must return her
// node facts and relations, the way the original Second Brain Ask answered
// from notes. Client nodes are skipped here; they are the records above.
function searchGraphNodes(graph, cleanQ, cap) {
  const qLower = cleanQ.toLowerCase();
  const tokens = qLower.split(/[^a-z0-9-]+/).filter((t) => t && !ASK_STOPWORDS.has(t));
  if (tokens.length === 0) return { total: 0, results: [] };
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelById = new Map(nodes.filter((n) => n?.id).map((n) => [n.id, n.label || n.id]));
  const exactLabelWords = labelWordSet(graph);
  const scored = [];
  for (const node of nodes) {
    if (!node?.id || String(node.id).startsWith("client-")) continue;
    const label = String(node.label || node.id);
    const labelLower = label.toLowerCase();
    const domainText = `${node.domain || ""} ${node.kind || ""}`.toLowerCase();
    const facts = (Array.isArray(node.facts) ? node.facts : [])
      .map((f) => String(f?.text || f?.label || "").trim()).filter(Boolean);
    const factText = facts.join(" ").toLowerCase();
    const relations = edges
      .filter((e) => e && (e.source === node.id || e.target === node.id))
      .map((e) => `${labelById.get(e.source) || e.source} ${e.type || "RELATED_TO"} ${labelById.get(e.target) || e.target}`);
    const relText = relations.join(" ").toLowerCase();
    let score = 0;
    const matchedFields = [];
    const mark = (field, pts) => {
      score += pts;
      if (!matchedFields.includes(field)) matchedFields.push(field);
    };
    if (labelLower && qLower.includes(labelLower)) mark("label", 20);
    for (const tok of tokens) {
      if (tokenInText(labelLower, tok)) mark("label", 6);
      else if (prefixAllowed(tok, exactLabelWords, tokens.includes("search")) && tokenPrefixInText(labelLower, tok)) mark("label", 5);
      if (tokenInText(domainText, tok)) mark("domain", 3);
      if (tokenInText(factText, tok)) mark("facts", 2);
      if (tokenInText(relText, tok)) mark("relations", 1);
    }
    // Threshold keeps relation-only noise out (e.g. "Rossi" must not pull in
    // every person related to a Rossi client).
    if (score >= 4) {
      scored.push({
        id: node.id, label, domain: node.domain || null, kind: node.kind || null,
        score, matchedFields, facts: facts.slice(0, 3),
        relations: relations.slice(0, 8), relationsTotal: relations.length
      });
    }
  }
  scored.sort((a, b) => (b.score - a.score) || a.label.localeCompare(b.label));
  return { total: scored.length, results: scored.slice(0, cap) };
}

// Aggregate questions ("how many clients?", "what domains exist?", "show me
// people") are about the whole graph, not one record: answer them from the
// summary counts and domain lists instead of a misleading no-match. Only
// fires when every word is aggregate vocabulary, so a named-entity question
// ("who manages Rossi?") never takes this path.
const AGGREGATE_VOCAB = new Set([
  "which", "many", "count", "counts", "total", "totals", "grand", "number", "list", "all",
  "exist", "exists", "there", "clients", "client", "records", "record",
  "nodes", "node", "things", "thing", "facts", "fact", "relations",
  "relation", "domains", "domain", "people", "person", "places", "place",
  "topics", "topic", "projects", "project", "patterns", "pattern",
  "library", "systems", "system", "stale", "fresh", "missing", "info",
  "open", "questions", "question", "needs", "need", "needing", "attention", "oldest",
  "newest", "overdue", "urgent", "priority", "pending", "unanswered",
  "verified", "unverified", "recent", "recently", "waiting", "flagged",
  "action", "actions", "next", "first", "manages", "managed", "manager",
  "managers", "most", "fewest", "least", "busiest", "busy", "per", "each",
  "changed", "changes", "change", "update", "updates", "changelog", "should", "i",
  "information", "hello", "hi", "hey", "help", "can", "you", "capabilities",
  "thank", "thanks", "bye", "goodbye", "ok", "okay", "yes", "no",
  "great", "nice", "cool", "types", "type", "kinds", "kind",
  "has", "graph", "overview", "summary", "status", "old", "data",
  "last", "updated", "was", "this", "freshness", "not", "without",
  "any", "anything", "every", "have", "complete", "incomplete",
  "tech", "lead", "leads", "verification", "verify", "everything",
  "know", "give", "locations", "location", "cities", "city", "regions",
  "region", "industries", "industry", "stacks", "stack", "archetypes",
  "archetype", "standards", "standard", "compliance", "frameworks",
  "framework", "users", "user", "devices", "device", "biggest",
  "largest", "smallest", "common", "popular", "sites", "site",
  "average", "mean", "median", "across", "combined", "altogether", "sum",
  "connections", "connection", "connected", "linked", "links", "related",
  "relationships", "relationship", "we", "support", "supported", "supports",
  "with", "share", "shared", "sharing", "same", "age", "aged", "days",
  "day", "grouped", "group", "groups", "together",
  "percentage", "percent", "proportion", "manage", "remaining", "tech-led",
  // Connectors between two state qualifiers ("stale but not missing
  // info", "fresh or stale", "neither fresh nor stale"): without
  // these the double-state ask fell out of the aggregate vocabulary
  // into token noise and the second qualifier never applied.
  "and", "or", "but", "both", "either", "neither", "nor",
  // Difference asks ("how many more stale than fresh clients?",
  // "clients that are stale or fresh"): without more/than/that the
  // ask fell out of the vocabulary into a stray node card.
  "more", "than", "fewer", "less", "that",
  // Top-N ranking asks ("top 3 managers by client count"): without
  // top/by the ask fell out of the vocabulary into a stray node card.
  "top", "by",
  // Footprint threshold asks ("clients over 50 users", "at least
  // 100 users", "under 30 users"): without these the threshold ask
  // fell out of the vocabulary instead of filtering the ranking.
  "over", "above", "under", "below", "greater", "minimum",
  "maximum", "exceeding", "exceed", "exceeds",
  // Overall person ranking ("which person works on the most
  // clients overall?"): without these the ask fell out of the
  // vocabulary into a stray node card.
  "person", "people", "overall", "works", "work", "working",
  // Footprint slice / ordinal / range asks ("bottom 3 clients by
  // users", "second largest client", "clients with between 50 and
  // 100 users", "range of users"): without these the ask fell out
  // of the vocabulary into a decision-record card.
  "bottom", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth",
  "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first", "thirty-second", "thirty-third", "thirty-fourth", "thirty-fifth", "thirty-sixth", "thirty-seventh", "thirty-eighth", "thirty-ninth", "fortieth",
  "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th", "11th", "12th", "13th",
  "14th", "15th", "16th", "17th", "18th", "19th", "20th", "21st", "22nd", "23rd", "24th", "25th", "26th", "27th", "28th", "29th", "30th", "31st", "32nd", "33rd", "34th", "35th", "36th", "37th", "38th", "39th", "40th", "between", "range", "spread",
  "ranked", "ranking",
  // Workload / ratio asks ("how many clients does each manager
  // handle?", "manager workload", "devices per user ratio",
  // "highest devices per user"): without these the ask fell out
  // of the vocabulary into token noise, or the ratio ask got a
  // per-client average with the wrong denominator.
  "handle", "handles", "handling", "workload", "workloads",
  "ratio", "ratios", "highest", "lowest",
  // Stack-distribution asks ("how many clients use each stack
  // pattern?", "clients per pattern", "which pattern is used by
  // the most clients?"): without pattern/use/used the ask fell
  // out of the vocabulary into a single decision-record card.
  "pattern", "patterns", "use", "uses", "using", "used", "run", "runs",
  // Combined-footprint asks ("largest total footprint users plus
  // devices", "biggest footprint", "most devices under them"):
  // without these the ask fell out of the vocabulary into a
  // decision-record card or token noise.
  "footprint", "plus", "them",
  // Distinct-count / sorted-roster / distribution asks ("how many
  // unique cities", "list clients alphabetically", "sort clients
  // by users descending", "distribution of clients by industry"):
  // without these the ask fell out of the vocabulary into a stray
  // decision-record card or a no-match.
  "unique", "distinct", "alphabetically", "alphabetical", "sort",
  "sorted", "ascending", "descending", "distribution", "distributed",
  "breakdown", "represented", "represent", "represents", "name",
  "names", "order", "ordered",
  // Benchmark / difference / per-group-total asks ("clients above
  // average in users", "difference between the largest and
  // smallest client", "how many users does each city account
  // for?"): without these the ask fell out of the vocabulary
  // into a decision-record card or an accounting topic.
  "difference", "gap", "account", "accounts",
  // Exact-match / largest-share asks ("clients with exactly 2
  // users", "what share of devices does the largest client
  // hold?"): without these the ask fell out of the vocabulary
  // into a decision-record card.
  "exactly", "hold", "holds",
  // Factor-compare / closest-to-benchmark asks ("more than twice
  // as many devices as users", "devices closest to the average"):
  // without these the ask fell out of the vocabulary into a place
  // node card or a generic match list.
  "twice", "double", "closest", "nearest", "as",
  // Province/state distribution, top-N belong-share and
  // last-verified asks ("how many clients in each province?",
  // "what percentage of users belong to the top 3 clients?",
  // "which client was verified longest ago?"): without these the
  // asks fell out of the vocabulary into a real-estate topic card
  // or a generic matched-record list.
  "province", "provinces", "state", "states", "belong", "belongs",
  "were", "ago", "longest",
  // Pair / documentation / verified-window / region-compare asks
  // ("manager and tech lead pair", "what is missing in the
  // documentation?", "verified before November 2026", "average
  // users in BC vs Alberta", "which person appears in most
  // relations?"): without these the asks fell out of the
  // vocabulary into node cards or generic matched lists.
  "two", "pair", "pairs", "documentation", "appears", "appear",
  "before", "after", "since", "vs", "versus", "compare", "comparing",
  "compared",
  "canada", "canadian", "usa", "america", "american", "bc", "alberta",
  "january", "february", "march", "april", "may", "june", "july",
  "august", "september", "october", "november", "december",
  // Range / mode / coverage / half-quadrant asks ("range of
  // users, max minus min", "most common city among clients",
  // "no tech lead assigned", "top half by users but bottom
  // half by devices"): without these the asks fell out of the
  // vocabulary into node cards or generic matched lists.
  "max", "min", "minus", "among", "half", "assigned",
  "unassigned", "mode", "upper", "lower",
  // Distribution-statistics asks ("standard deviation of users",
  // "90th percentile of users", "interquartile range of
  // devices", "variance of users"): without these the asks fell
  // out of the vocabulary into a decision-record card (the word
  // "standard" alone matched a stack record) or a generic
  // matched-record list that never stated the statistic.
  "deviation", "variance", "percentile", "percentiles",
  "quartile", "quartiles", "interquartile", "iqr",
  // Seat-count synonym + named provinces/states with no demo
  // clients ("average seats per client", "clients in Ontario"):
  // without these the asks fell out of the vocabulary into token
  // noise or a no-match instead of the users metric / an honest
  // zero-client region answer.
  "seat", "seats", "ontario", "manitoba", "saskatchewan",
  "quebec", "california", "texas", "new", "york",
  // Natural follow-up asks ("which clients have not been
  // verified in the last 30 days?", "who should I call first
  // about stale documentation?", "list clients by last
  // verified date oldest first"): without been/call/date the
  // asks fell out of the vocabulary into node cards that never
  // named the queue the user asked about.
  "been", "call", "date", "dates", "contact",
  // Call-queue tail asks ("call queue mein sabse aakhir mein
  // kaun hai?", "who is last in the call queue?"): without
  // queue the ask fell out of the vocabulary into a no-match.
  // Queue-position-by-client asks ("what position is CL-007 in
  // the call queue?") also need position; the CL-id token itself
  // is admitted only beside queue (see buildAggregateAnswer).
  "queue", "position", "front", "back", "end", "tail", "head",
  // Group-share asks phrased as sitting under a group ("what
  // share of stale users sit under each compliance framework?"):
  // without sit/sits the ask fell out of the vocabulary into a
  // decision-record card while the Hinglish form answered.
  "sit", "sits",
  // Verification-window call asks ("which client verified
  // within 30 days should I call first?"): without within the
  // ask fell out of the vocabulary into a compliance card.
  "within",
  // Window-phrase ranking asks ("top managers by devices in
  // the last 2 weeks", "in the past 7 days"): day/days were in
  // the vocabulary but week/month/year/past were not, so those
  // rankings fell out into a stray node card while the days
  // form answered direct.
  "week", "weeks", "month", "months", "year", "years", "past",
  // Polite filler ("show me the bottom managers by devices
  // please", "could you show the top managers...?", "kindly
  // list stale clients"): can/you/thanks were in the vocabulary
  // but please/kindly/could/would were not, so the polite form
  // of a ranking fell out into a generic matched list or a
  // stray node card while the bare form answered direct.
  "please", "kindly", "could", "would",
  // Softener filler ("just show top managers by devices",
  // "only top managers by devices", "once show ..."): same
  // fall-out as polite filler, generic matched list / stray
  // decision-record card while the bare ranking answered direct.
  "just", "only", "once",
  // Simple-question asks ("aaj ki date kya hai", "what is the
  // date today", "tum kaun ho", "kaun sa client sabse zyada
  // risk mein hai"): today/tum/aap/ho/risk fell out of the
  // vocabulary, so the date ask got fleet totals only, the
  // identity ask a no-match, and the risk ask a matched list
  // instead of the at-risk roster.
  "today", "tareekh", "tarikh", "tum", "aap", "ho", "your",
  "risk", "risky", "khatra", "khatre"
]);
const AGGREGATE_DOMAINS = ["people", "places", "topics", "projects", "patterns", "library", "systems"];

// Vibhu asks in Hindi/Hinglish ("kitne clients hain?", "sab clients
// dikhao", "kaun sa record sabse purana hai?"); those answered no-match
// while the English equivalents answer direct. Map Hinglish question
// words onto the English aggregate vocabulary before intent matching.
// Filler words (hai/hain/ke/ka/par/karo...) map to null and drop out,
// the same role ASK_STOPWORDS plays for English. Named entities are
// untouched, so "Lucia ke clients dikhao" still resolves the person.
const HINGLISH_TOKENS = new Map([
  ["kitne", "many"], ["kitna", "many"], ["kitni", "many"],
  // Roman Punjabi equivalents ("kul kinne client han",
  // "purane client dasso", "kehde client purane han"):
  // same fall-out as Hinglish before its map existed.
  ["kinne", "many"], ["kinna", "many"], ["kinni", "many"],
  ["dasso", "give"], ["dass", "give"],
  ["kehde", "which"], ["kehda", "which"], ["kehdi", "which"],
  ["pehlan", "first"], ["karan", "call"],
  ["sab", "all"], ["saare", "all"], ["sabhi", "all"],
  ["saari", "all"], ["saara", "all"],
  ["dikhao", "list"], ["dikha", "list"], ["batao", "give"], ["bata", "give"],
  ["kaun", "which"], ["kis", "which"], ["kiske", "which"], ["kin", "which"],
  ["kya", "what"], ["kab", "when"], ["kahan", "where"],
  ["kitthe", "where"], ["kithe", "where"],
  ["kyun", "why"], ["kaise", "how"],
  ["sabse", "most"], ["zyada", "most"], ["jyada", "most"], ["kam", "fewest"],
  // Ahead/behind superlatives ("stale share mein sabse aage
  // manager", "sabse peeche manager"): aage is the top of a
  // ranking, peeche the bottom; without these both fell out
  // of the vocabulary into a generic matched list.
  ["aage", "most"], ["peeche", "fewest"], ["pichhe", "fewest"],
  // Up/down superlatives ("queue mein sabse upar/neeche kaun
  // hai?"): upar is the head of the queue, neeche the tail;
  // without these both fell out of the vocabulary (no-match)
  // even though sabse already mapped.
  ["upar", "most"], ["neeche", "fewest"], ["niche", "fewest"],
  ["purana", "oldest"], ["purane", "oldest"], ["purani", "oldest"],
  ["naya", "newest"], ["naye", "newest"], ["nayi", "newest"],
  ["dhyaan", "attention"], ["dhyan", "attention"],
  ["kaam", "work"], ["karte", "work"], ["karta", "work"],
  ["karti", "work"],
  ["madad", "help"], ["chahiye", "needs"], ["karna", "action"],
  ["zaroori", "urgent"], ["jaroori", "urgent"],
  ["jaankari", "information"], ["jankari", "information"],
  ["adhura", "incomplete"], ["adhure", "incomplete"],
  ["adhoori", "incomplete"], ["adhoora", "incomplete"],
  ["adhoore", "incomplete"],
  ["pura", "complete"], ["poora", "complete"],
  ["sawaal", "questions"], ["sawal", "questions"], ["khule", "open"],
  ["badlaav", "changes"], ["badlav", "changes"],
  ["badla", "changed"], ["badle", "changed"], ["badli", "changed"],
  ["badal", "changed"], ["baaki", "remaining"], ["baki", "remaining"],
  ["haal", "status"], ["agla", "next"], ["pehle", "first"],
  ["log", "people"], ["bande", "person"], ["banda", "person"],
  ["jagah", "places"], ["sheher", "locations"],
  ["sheheron", "locations"], ["shehron", "locations"],
  ["prant", "province"], ["rajya", "province"],
  ["unke", "their"], ["unki", "their"], ["uske", "their"],
  ["juda", "connected"], ["jude", "connected"], ["sambandh", "connections"],
  ["bada", "biggest"], ["badi", "biggest"], ["bade", "biggest"],
  ["chhota", "smallest"], ["chhoti", "smallest"], ["chhote", "smallest"],
  ["beech", "between"], ["dusra", "second"], ["dusre", "second"],
  ["dusri", "second"], ["teesra", "third"], ["teesri", "third"],
  // Common Roman-Hindi spelling variants of the same ordinals
  // ("doosra sabse bada client", "panchwa client"): without these
  // the ask fell out of the vocabulary into a generic match,
  // while the dusra/teesra spellings answered direct.
  ["pahla", "first"], ["doosra", "second"], ["doosre", "second"],
  ["doosri", "second"], ["tisra", "third"], ["tisri", "third"],
  ["choutha", "fourth"], ["panchwa", "fifth"], ["chhata", "sixth"],
  ["satwa", "seventh"], ["athwa", "eighth"], ["nauwa", "ninth"],
  ["daswa", "tenth"], ["gyarwa", "eleventh"],
  // Hinglish ordinals past third ("chhatha city", "dasva
  // client"): without these the ask fell out of the vocabulary
  // into a generic match, same as English sixth..tenth did.
  ["chautha", "fourth"], ["chauthi", "fourth"],
  ["paanchva", "fifth"], ["paanchvi", "fifth"],
  ["panchva", "fifth"], ["chhatha", "sixth"],
  ["chhathi", "sixth"], ["saatva", "seventh"],
  ["saatvi", "seventh"], ["satva", "seventh"],
  ["aathva", "eighth"], ["aathvi", "eighth"],
  ["nauva", "ninth"], ["nauvi", "ninth"],
  ["dasva", "tenth"], ["dasvi", "tenth"],
  ["gyarahva", "eleventh"], ["gyarahvi", "eleventh"],
  ["barahva", "twelfth"], ["barahvi", "twelfth"],
  ["terahva", "thirteenth"], ["terahvi", "thirteenth"],
  ["chaudahva", "fourteenth"], ["chaudahvi", "fourteenth"],
  ["pandrahva", "fifteenth"], ["pandrahvi", "fifteenth"],
  ["solahva", "sixteenth"], ["solahvi", "sixteenth"],
  ["satrahva", "seventeenth"], ["satrahvi", "seventeenth"],
  ["atharahva", "eighteenth"], ["atharahvi", "eighteenth"],
  ["unneesva", "nineteenth"], ["unneesvi", "nineteenth"],
  ["beesva", "twentieth"], ["beesvi", "twentieth"],
  ["ikkisva", "twenty-first"], ["ikkisvi", "twenty-first"],
  ["baaisva", "twenty-second"], ["baaisvi", "twenty-second"],
  ["teisva", "twenty-third"], ["teisvi", "twenty-third"],
  ["chaubeesva", "twenty-fourth"], ["chaubeesvi", "twenty-fourth"],
  ["pachcheesva", "twenty-fifth"], ["pachcheesvi", "twenty-fifth"],
  ["chhabbeesva", "twenty-sixth"], ["chhabbeesvi", "twenty-sixth"],
  ["sattaisva", "twenty-seventh"], ["sattaisvi", "twenty-seventh"],
  ["atthaisva", "twenty-eighth"], ["atthaisvi", "twenty-eighth"],
  ["unteesva", "twenty-ninth"], ["unteesvi", "twenty-ninth"],
  ["teesva", "thirtieth"], ["teesvi", "thirtieth"],
  // Hinglish ordinals 31..40 map onto digit tokens; the generic
  // ordinal helpers resolve them like English thirty-first+.
  ["iktisva", "31st"], ["iktisvi", "31st"],
  ["battisva", "32nd"], ["battisvi", "32nd"],
  ["taintisva", "33rd"], ["taintisvi", "33rd"],
  ["chauntisva", "34th"], ["chauntisvi", "34th"],
  ["paintisva", "35th"], ["paintisvi", "35th"],
  ["chhattisva", "36th"], ["chhattisvi", "36th"],
  ["saintisva", "37th"], ["saintisvi", "37th"],
  ["adhtisva", "38th"], ["adhtisvi", "38th"],
  ["untalisva", "39th"], ["untalisvi", "39th"],
  ["chalisva", "40th"], ["chalisvi", "40th"],
  // Hinglish ordinals 41..60, same digit-token mapping; without
  // these "iktalisva city" fell into a generic match while the
  // English forty-first answered honest-none.
  ["iktalisva", "41st"], ["iktalisvi", "41st"],
  ["bayalisva", "42nd"], ["bayalisvi", "42nd"],
  ["taintalisva", "43rd"], ["taintalisvi", "43rd"],
  ["chavalisva", "44th"], ["chavalisvi", "44th"],
  ["paintalisva", "45th"], ["paintalisvi", "45th"],
  ["chhiyalisva", "46th"], ["chhiyalisvi", "46th"],
  ["saintalisva", "47th"], ["saintalisvi", "47th"],
  ["adtalisva", "48th"], ["adtalisvi", "48th"],
  ["unchasva", "49th"], ["unchasvi", "49th"],
  ["pachasva", "50th"], ["pachasvi", "50th"],
  ["ikyavanva", "51st"], ["ikyavanvi", "51st"],
  ["bavanva", "52nd"], ["bavanvi", "52nd"],
  ["tirpanva", "53rd"], ["tirpanvi", "53rd"],
  ["chauvanva", "54th"], ["chauvanvi", "54th"],
  ["pachpanva", "55th"], ["pachpanvi", "55th"],
  ["chhappanva", "56th"], ["chhappanvi", "56th"],
  ["sattavanva", "57th"], ["sattavanvi", "57th"],
  ["athavanva", "58th"], ["athavanvi", "58th"],
  ["unsathva", "59th"], ["unsathvi", "59th"],
  ["sathva", "60th"], ["sathvi", "60th"],
  // Hinglish ordinals 61..80, same digit-token mapping; without
  // these "iksathva city" fell into a generic match while the
  // English sixty-first answered honest-none.
  ["iksathva", "61st"], ["iksathvi", "61st"],
  ["basathva", "62nd"], ["basathvi", "62nd"],
  ["tirsathva", "63rd"], ["tirsathvi", "63rd"],
  ["chausathva", "64th"], ["chausathvi", "64th"],
  ["painsathva", "65th"], ["painsathvi", "65th"],
  ["chhiyasathva", "66th"], ["chhiyasathvi", "66th"],
  ["sarsathva", "67th"], ["sarsathvi", "67th"],
  ["arsathva", "68th"], ["arsathvi", "68th"],
  ["unhattarva", "69th"], ["unhattarvi", "69th"],
  ["sattarva", "70th"], ["sattarvi", "70th"],
  ["ikhattarva", "71st"], ["ikhattarvi", "71st"],
  ["bahattarva", "72nd"], ["bahattarvi", "72nd"],
  ["tihattarva", "73rd"], ["tihattarvi", "73rd"],
  ["chauhattarva", "74th"], ["chauhattarvi", "74th"],
  ["pachhattarva", "75th"], ["pachhattarvi", "75th"],
  ["chhihattarva", "76th"], ["chhihattarvi", "76th"],
  ["satattarva", "77th"], ["satattarvi", "77th"],
  ["athhattarva", "78th"], ["athhattarvi", "78th"],
  ["unyasiva", "79th"], ["unyasivi", "79th"],
  ["assiva", "80th"], ["assivi", "80th"],
  // Hinglish ordinals 81..100, same digit-token mapping; without
  // these "ikyasiva city" fell into a generic match while the
  // English eighty-first answered honest-none.
  ["ikyasiva", "81st"], ["ikyasivi", "81st"],
  ["bayasiva", "82nd"], ["bayasivi", "82nd"],
  ["tirasiva", "83rd"], ["tirasivi", "83rd"],
  ["chaurasiva", "84th"], ["chaurasivi", "84th"],
  ["pachasiva", "85th"], ["pachasivi", "85th"],
  ["chhiyasiva", "86th"], ["chhiyasivi", "86th"],
  ["satasiva", "87th"], ["satasivi", "87th"],
  ["athasiva", "88th"], ["athasivi", "88th"],
  ["nawasiva", "89th"], ["nawasivi", "89th"],
  ["navveva", "90th"], ["navvevi", "90th"],
  ["nabbeva", "90th"], ["nabbevi", "90th"],
  ["ikyanveva", "91st"], ["ikyanvevi", "91st"],
  ["banveva", "92nd"], ["banvevi", "92nd"],
  ["tiranveva", "93rd"], ["tiranvevi", "93rd"],
  ["chauranveva", "94th"], ["chauranvevi", "94th"],
  ["pachanveva", "95th"], ["pachanvevi", "95th"],
  ["chhiyanveva", "96th"], ["chhiyanvevi", "96th"],
  ["satanveva", "97th"], ["satanvevi", "97th"],
  ["athanveva", "98th"], ["athanvevi", "98th"],
  ["ninyanveva", "99th"], ["ninyanvevi", "99th"],
  ["sauva", "100th"], ["sauvi", "100th"],
  // Call-queue Hinglish ("dusre number par kisko call karun?",
  // "aakhri number par kisko call karun?", "pehle number par
  // kisko call karun?"): kisko/karun/aakhri fell out of the
  // vocabulary into a no-match while the English ordinal forms
  // answer direct. aakhir/aakhri = last in queue here.
  ["kisko", "which"], ["kise", "which"],
  ["karun", "call"], ["karoon", "call"], ["karu", "call"],
  // Verification-window Hinglish ("30 din se verified nahi
  // hai, pehle kise call karun?"): din/kise fell out of the
  // vocabulary into a decision-record card.
  ["din", "days"], ["dino", "days"], ["dinon", "days"],
  // Window-phrase Hinglish ("pichle 7 din mein sabse zyada
  // devices wale manager dikhao", "pichle 2 hafte"): pichle
  // fell out of the vocabulary into a node card while the
  // English "in the last 7 days" answered direct.
  ["pichle", "last"], ["pichhle", "last"],
  ["pichla", "last"], ["pichhli", "last"],
  ["hafta", "weeks"], ["hafte", "weeks"], ["hafto", "weeks"],
  ["mahina", "months"], ["mahine", "months"], ["mahino", "months"],
  ["saal", "years"], ["saalo", "years"], ["saalon", "years"],
  ["aakhri", "last"], ["aakhiri", "last"], ["aakhir", "last"],
  ["pehla", "first"], ["pehli", "first"],
  // "ke hisaab se" is the Hinglish by-grouping phrase
  // ("compliance ke hisaab se clients"); dropping hisaab left
  // no grouping cue, so only the flat list answered.
  ["hisaab", "by"], ["hisab", "by"],
  ["har", "each"], ["kul", "total"], ["ausat", "average"],
  ["ausatan", "average"], ["milakar", "combined"], ["umar", "age"],
  // Hinglish total/count words ("kul jod", "sab mila ke kitne
  // clients", "clients ki sankhya", "ginati batao"): jod/mila/
  // sankhya/ginati fell out of the vocabulary into no-match or
  // a stray node card while kul/milakar already mapped. jod is
  // the sum/total, mila (ke) is combined like milakar, sankhya
  // is number, ginati/ginti is count.
  ["jod", "total"], ["mila", "combined"], ["milake", "combined"],
  ["sankhya", "number"], ["ginati", "count"], ["ginti", "count"],
  ["farak", "difference"], ["antar", "difference"],
  ["pratishat", "percentage"], ["hissa", "share"],
  ["bilkul", "exactly"], ["dugne", "twice"], ["dugna", "twice"],
  ["kareeb", "closest"], ["qareeb", "closest"],
  ["alawa", "besides"], ["chhod", "except"], ["chhodkar", "except"],
  ["bina", "without"], ["aam", "common"],
  ["hue", "verified"], ["hua", "verified"], ["hui", "verified"],
  ["aadha", "half"], ["aadhe", "half"], ["dono", "both"],
  ["namaste", "hello"], ["shukriya", "thanks"],
  ["dhanyavaad", "thanks"], ["dhanyawad", "thanks"],
  // Hinglish polite filler ("kripya bottom managers by devices
  // dikhao", "meharbani karke..."): please/kindly joined the
  // vocabulary in the polite-filler fix, but their Hinglish
  // forms still fell out into a generic matched list / stray
  // node card while the bare ranking answered direct. Map
  // them onto please (already in AGGREGATE_VOCAB + SMALLTALK,
  // so pure "kripya" gets the help list like pure "please");
  // karke is the filler tail of "kripya karke", drops out
  // like karo/kar.
  ["kripya", "please"], ["kripa", "please"],
  ["meharbani", "please"], ["daya", "please"],
  ["karke", null],
  // Indian-English group breakdown ("manager wise devices
  // batao", "sheher wise client kitne hain", "industry wise
  // devices"): wise is the by-grouping word, same role "by"
  // plays in "devices by manager"; without it the ask fell
  // out of the aggregate vocabulary into a matched list /
  // stray node card while the by-form answered direct.
  ["wise", "by"],
  // Hinglish softeners ("zara top managers by devices dikhao",
  // "thoda ... dikhao", "bas/sirf top managers dikhao"): same
  // fall-out as the polite forms above, generic matched list
  // while the bare ranking answered direct. zara/thoda soften
  // like please (pure "zara" gets the help list); bas/sirf
  // limit like only.
  ["zara", "please"], ["thoda", "please"],
  ["bas", "only"], ["sirf", "only"],
  ["alvida", "bye"], ["theek", "ok"], ["nahi", "no"], ["nahin", "no"],
  ["hai", null], ["hain", null], ["tha", null], ["thi", null],
  ["han", null], ["vich", null], ["nu", null], ["da", null],
  ["di", null], ["ate", null], ["ton", null],
  ["the", null], ["sa", null], ["si", null], ["se", null], ["par", null],
  ["ke", null], ["ka", null], ["ki", null], ["ko", null],
  ["mein", null], ["aur", null], ["ya", "or"], ["bhi", null],
  ["jo", null], ["lekin", "but"], ["magar", "but"],
  ["toh", null], ["karo", null], ["kar", null], ["dena", null],
  ["de", null], ["wala", null], ["wale", null], ["wali", null],
  ["paas", null], ["aaj", null], ["abhi", null],
  // "workload balance kaisa hai" / "workload kaisa hai":
  // kaisa is filler ("how is it"), unmapped it fell out of
  // the vocabulary into a no-match.
  ["kaisa", null], ["kaisi", null], ["kaise", null],
  // "roster" is the list ask ("tech lead roster", "manager
  // roster", "clients roster"): unmapped, it matched the
  // "master roster" words inside a node fact and that card
  // hijacked the answer.
  ["roster", "list"], ["rosters", "list"]
]);

// Generic ordinal vocabulary: English ordinal words, digit forms
// ("31st") and Hinglish forms past thirtieth used to fall out of
// the vocabulary into a generic match list, and each fix only
// extended the word tables by ten. These helpers parse/generate
// any ordinal up to 999 so the tables never need extending again.
const ORDINAL_ONES = ["", "first", "second", "third", "fourth",
  "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth",
  "sixteenth", "seventeenth", "eighteenth", "nineteenth"];
const ORDINAL_TENS = ["", "", "twenty", "thirty", "forty", "fifty",
  "sixty", "seventy", "eighty", "ninety"];
const ORDINAL_TENS_WORD = ["", "", "twentieth", "thirtieth",
  "fortieth", "fiftieth", "sixtieth", "seventieth", "eightieth",
  "ninetieth"];
const CARDINAL_ONES = ["", "one", "two", "three", "four", "five",
  "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
  "eighteen", "nineteen"];
function cardinalWordFor(n) {
  if (n < 20) return CARDINAL_ONES[n];
  if (n < 100) {
    const tens = Math.floor(n / 10), ones = n % 10;
    return ones === 0 ? ORDINAL_TENS[tens]
      : `${ORDINAL_TENS[tens]}-${CARDINAL_ONES[ones]}`;
  }
  const hundreds = Math.floor(n / 100), rest = n % 100;
  const head = `${CARDINAL_ONES[hundreds]}-hundred`;
  return rest === 0 ? head : `${head}-${cardinalWordFor(rest)}`;
}
const ORDINAL_SCALES = [
  [1000000000, "billion"], [1000000, "million"], [1000, "thousand"]
];
function ordinalWordFor(n) {
  if (!Number.isInteger(n) || n < 1 || n > 999999999999) {
    return String(n);
  }
  if (n === 100) return "hundredth";
  if (n < 20) return ORDINAL_ONES[n];
  if (n < 100) {
    const tens = Math.floor(n / 10), ones = n % 10;
    return ones === 0 ? ORDINAL_TENS_WORD[tens]
      : `${ORDINAL_TENS[tens]}-${ORDINAL_ONES[ones]}`;
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100), rest = n % 100;
    const head = `${CARDINAL_ONES[hundreds]}-hundred`;
    return rest === 0 ? `${head}th` : `${head}-${ordinalWordFor(rest)}`;
  }
  // Scale ordinals ("thousandth", "two-millionth",
  // "one-thousand-first"): bare scale for exactly one scale
  // unit, cardinal head otherwise, ordinal rest after it.
  for (const [scale, name] of ORDINAL_SCALES) {
    if (n < scale) continue;
    const head = Math.floor(n / scale), rest = n % scale;
    if (rest === 0) {
      return head === 1 ? `${name}th`
        : `${cardinalWordFor(head)}-${name}th`;
    }
    return `${cardinalWordFor(head)}-${name}-${ordinalWordFor(rest)}`;
  }
  return String(n);
}
function ordinalValueOf(token) {
  if (typeof token !== "string") return undefined;
  const digit = token.match(/^(\d+)(?:st|nd|rd|th)$/);
  if (digit) {
    const n = parseInt(digit[1], 10);
    return n >= 1 && n <= 999999999999 ? n : undefined;
  }
  // Exact scale ordinals, with or without a cardinal head
  // ("thousandth", "one-thousandth", "two-millionth").
  for (const [scale, name] of ORDINAL_SCALES) {
    if (token === `${name}th`) return scale;
    const headed = token.match(new RegExp(`^(.+)-${name}th$`));
    if (headed) {
      for (let head = 1; head < 1000; head++) {
        if (cardinalWordFor(head) === headed[1]) return head * scale;
      }
      return undefined;
    }
    // Bare-scale composite ("thousand-first" = 1001, like
    // "one-thousand-first" without the head): the scale alone
    // is one unit, the ordinal rest adds on top.
    const bareComposite = token.match(new RegExp(`^${name}-(.+)$`));
    if (bareComposite) {
      const rest = ordinalValueOf(bareComposite[1]);
      if (rest !== undefined && rest < scale) return scale + rest;
    }
    const composite = token.match(new RegExp(`^(.+)-${name}-(.+)$`));
    if (composite) {
      const rest = ordinalValueOf(composite[2]);
      if (rest === undefined || rest >= scale) return undefined;
      for (let head = 1; head < 1000; head++) {
        if (cardinalWordFor(head) === composite[1]) {
          return head * scale + rest;
        }
      }
      return undefined;
    }
  }
  if (!/(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|teenth|tieth|hundredth)$/.test(token)) {
    return undefined;
  }
  for (let n = 1; n <= 999; n++) {
    if (ordinalWordFor(n) === token) return n;
  }
  return undefined;
}
// Drop-in replacement for the per-branch ordinal word tables:
// any ordinal token resolves, extras carry branch synonyms
// (call-first "next"/"priority").
function ordinalLookup(extras = {}) {
  return new Proxy(extras, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return ordinalValueOf(prop);
    }
  });
}
function ordinalSuffix(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  return { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th";
}

function normalizeAskTokens(cleanQ) {
  // "up to date" is the plain-English word for fresh ("which
  // clients are up to date?"); collapse the phrase before token
  // splitting so it lands on the fresh state instead of falling
  // out of the aggregate vocabulary into a stray node card.
  const phraseFixed = cleanQ.toLowerCase()
    // Once-filler ("ek baar top managers by devices dikhao",
    // "ek dafa queue dikhao") is the Hinglish "just once, show
    // me": ek and baar each fell out of the vocabulary into a
    // generic matched list while the bare ranking answered
    // direct. Collapse the phrase onto please before splitting;
    // slice-position ek ("wale ek manager") is untouched.
    .replace(/\bek\s+(?:baar|bar|dafa)\b/g, "please")
    // "team size" is the users metric in plain words ("team
    // size Ahmed ka kitna hai"); collapse onto users before
    // splitting, like seats. "compliance labels" is the same
    // list as "compliance frameworks" ("compliance labels
    // kaun se hain" fell to matched-record noise).
    .replace(/\bteam\s+size\b/g, "users")
    // Assignment asks ("who should get the next client",
    // "who can take another client", "naya client kisko
    // dein") ask who has spare capacity; they fell to a
    // decision-record card or matched-record noise. Land
    // them on the fewest-clients manager ranking, whose
    // workload totals show the count-vs-users trade-off
    // instead of naming one winner the data does not have.
    .replace(/\bwho (?:should get|should take|can take|gets) (?:the )?(?:next|another|new) client\b/g,
      "fewest busy manager")
    .replace(/\bnaya client kisko (?:dein|dena|de)\b/g,
      "fewest busy manager")
    .replace(/\bcompliance\s+labels?\b/g, "compliance frameworks")
    .replace(/\bup[-\s]to[-\s]date\b/g, "fresh")
    // Compound ordinals ("twenty first city") collapse onto the
    // hyphenated token so they rank like "twenty-first" instead
    // of the bare "first" hijacking the ask into call-first.
    .replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s](first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b/g,
      "$1-$2")
    // Spaced scale ordinals ("one thousand first manager",
    // "thousand first city") collapse onto the hyphenated
    // token the same way, instead of the bare "first"
    // hijacking the ask or a stray node card answering.
    .replace(/\b((?:one|two|three|four|five|six|seven|eight|nine)[-\s])?(thousand|million|billion)[-\s](?:and[-\s])?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|fortieth|fiftieth|sixtieth|seventieth|eightieth|ninetieth|hundredth)\b/g,
      (m, head, scale, rest) => `${head ? head.replace(/[-\s]+$/, "") + "-" : ""}${scale}-${rest}`);
  // "people"/"log" beside a client is the users metric in
  // plain words ("how many people work at Ahmed", "Ahmed mein
  // kitne log hain", "sabse zyada log kis client ke paas",
  // "average log per client"): before, the people-domain list
  // (9 named people) or a matched-record card answered and the
  // user count never stated. Bare people asks keep the domain
  // reading ("show me people", "kitne log hain", "total people
  // kitne hain" still list the 9 people). Client/average/region
  // words, or a count word beside a named extra token (Ahmed),
  // mark the metric reading.
  const rawAskTokens = phraseFixed.split(/[^a-z0-9-]+/).filter(Boolean);
  const peopleCountWord = rawAskTokens.some((t) =>
    ["many", "much", "kitne", "kitna", "kitni", "kinne", "kinna",
      "kinni"].includes(t));
  const peopleNamedExtra = rawAskTokens.some((t) =>
    !["people", "log", "staff", "employees", "employee",
      "headcount", "workforce"].includes(t) &&
    !AGGREGATE_VOCAB.has(t) && !HINGLISH_TOKENS.has(t) &&
    !ASK_STOPWORDS.has(t) && !/^\d+$/.test(t));
  const peopleAsUsers = rawAskTokens.some((t) =>
      ["client", "clients", "average", "mean", "median", "avg",
        "bc", "alberta", "ontario", "calgary", "vancouver"].includes(t))
    || (peopleCountWord && peopleNamedExtra)
    || (peopleCountWord && rawAskTokens.some((t) =>
      ["work", "works", "working", "kaam"].includes(t)));
  const expanded = rawAskTokens
    // "devices-to-users ratio" is one hyphenated token; expand it
    // so the ratio intent sees both metrics like "devices per user".
    .flatMap((t) => {
      const m = t.match(/^(devices?|users?)-to-(devices?|users?)$/);
      if (m) return [m[1], "per", m[2]];
      // "missing-info clients" is one hyphenated token; expand it
      // so the state qualifier sees "missing" like the spaced
      // "missing information" form instead of falling out of the
      // aggregate vocabulary into token noise.
      if (t === "missing-info") return ["missing", "info"];
      // Hyphenated group breakdown ("manager-wise devices",
      // "city-wise clients") is one token; expand it onto
      // group + by so it ranks like the spaced "manager wise
      // devices" / "devices by manager" forms instead of
      // falling out of the aggregate vocabulary.
      const wiseGroup = t.match(
        /^(manager|managers|city|cities|location|locations|sheher|industry|industries|client|clients|tech|stack|stacks|compliance|framework|frameworks|standard|standards|region|regions|province|provinces)-wise$/);
      if (wiseGroup) return [wiseGroup[1], "by"];
      // Hyphenated negated states ("not-complete clients",
      // "not-fresh queue", "non-complete") are one token; expand
      // so adjacency negation sees them like the spaced "not
      // complete" form instead of falling out of the aggregate
      // vocabulary into token noise.
      if (t === "not-missing-info" || t === "non-missing-info") {
        return ["not", "missing", "info"];
      }
      const negState = t.match(
        /^(?:not|non)-(complete|incomplete|fresh|stale|unverified)$/);
      if (negState) return ["not", negState[1]];
      // "seats" is how MSPs count licensed users ("average seats
      // per client", "largest seat count"); the footprint facts
      // record users, so map the synonym onto that metric.
      // Reverse ordinals ("second-last city", "penultimate
      // client") are one token / unknown word; expand onto the
      // ordinal + "last" pair so the ranking branches can read
      // them from the bottom instead of "second" alone ranking
      // from the top (second-largest) or a generic match list.
      // Ordinal words past thirtieth ("thirty-first",
      // "hundredth") become digit tokens so the vocabulary gate
      // and trigger lists admit them like "31st".
      const ordVal = ordinalValueOf(t);
      if (ordVal && ordVal > 30) {
        return [`${ordVal}${ordinalSuffix(ordVal)}`];
      }
      if (t === "penultimate") return ["second", "last"];
      const revOrdinal = t.match(/^(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|thirtieth|fortieth|fiftieth|sixtieth|seventieth|eightieth|ninetieth|hundredth|thousandth|millionth|billionth|\d+(?:st|nd|rd|th))-last$/);
      if (revOrdinal) return [revOrdinal[1], "last"];
      if (t === "seat" || t === "seats") return ["users"];
      // Staff words are the users metric outright ("how many
      // staff does Rossi Fabrication have", "kitne employees
      // hain Ahmed ke paas", "headcount of Ahmed"): the
      // footprint facts record users, and no staff roster
      // exists to list. People/log map only in the client
      // context computed above.
      if (["staff", "employees", "employee", "headcount",
        "workforce"].includes(t)) return ["users"];
      if ((t === "people" || t === "log") && peopleAsUsers) {
        return ["users"];
      }
      // "outdated" is the plain-English word for stale ("how many
      // clients are outdated?", "which clients are not outdated?");
      // map it onto that state so negation and counts stay honest
      // instead of a no-match / stray node card.
      if (t === "outdated") return ["stale"];
      return [t];
    });
  // Word-number slices ("top two managers by devices", "bottom
  // three cities", Hinglish "sabse zyada devices wale do
  // manager") carry the N as a word; every slice parser reads a
  // digit, and the word fell out of the aggregate vocabulary
  // into a generic match. Convert only in slice position: right
  // after top/bottom/last, or right after wale/wali/wala (which
  // the Hinglish map drops, so this pass runs before it). Bare
  // number words elsewhere ("do managers share a client?")
  // stay untouched.
  const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
    eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19,
    ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
    chhe: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10,
    gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15,
    solah: 16, satrah: 17, atharah: 18, unnees: 19, bees: 20,
    ikkees: 21, bais: 22, teis: 23, chaubees: 24, pachchees: 25,
    chhabbees: 26, sattais: 27, atthais: 28, untees: 29, tees: 30,
    iktis: 31, battis: 32, taintis: 33, chauntis: 34, paintis: 35,
    chhattis: 36, saintis: 37, adtis: 38, untaalis: 39, chaalis: 40,
    iktaalis: 41, bayalis: 42, taintalis: 43, chavalis: 44,
    paintalis: 45, chhiyalis: 46, saintalis: 47, adtalis: 48,
    unchaas: 49, pachaas: 50, ikyavan: 51, baavan: 52, tirpan: 53,
    chauvan: 54, pachpan: 55, chhappan: 56, sattavan: 57,
    athavan: 58, unsath: 59, saath: 60, iksath: 61, basath: 62,
    tirsath: 63, chaunsath: 64, painsath: 65, chhiyasath: 66,
    sadsath: 67, adsath: 68, unhattar: 69, sattar: 70,
    ikhattar: 71, bahattar: 72, tihattar: 73, chauhattar: 74,
    pachhattar: 75, chhihattar: 76, sathattar: 77, athhattar: 78,
    unasi: 79, assi: 80, ikyasi: 81, bayasi: 82, tirasi: 83,
    chaurasi: 84, pachasi: 85, chhiyasi: 86, satasi: 87,
    athasi: 88, nawasi: 89, nabbe: 90, navve: 90, ikyanve: 91,
    banve: 92, tiranve: 93, chauranve: 94, pachanve: 95,
    chhiyanve: 96, satanve: 97, athanve: 98, ninyanve: 99,
    sau: 100, hazaar: 1000, hazar: 1000
  };
  // Tens words compose with a following ones word ("top twenty
  // five clients", hyphenated "top twenty-five clients"); the
  // bare tens word alone is the round number ("top twenty").
  const TENS_WORDS = {
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
    seventy: 70, eighty: 80, ninety: 90
  };
  // Parse a number phrase at expanded[i]: digit, ones/teens,
  // tens (+ones, spaced or hyphenated), Hinglish words, hundred
  // forms ("hundred", "one hundred", "a hundred", "one-hundred",
  // "one hundred and twenty five", "paanch sau") and thousand
  // forms ("thousand", "one thousand", "two thousand five
  // hundred", "do hazaar"). Returns { value, next } or null.
  const parseBelowThousand = (i) => {
    const t = expanded[i];
    if (t === undefined) return null;
    if (/^\d+$/.test(t)) return { value: Number(t), next: i + 1 };
    const hyphenHundred = t.match(
      /^(one|two|three|four|five|six|seven|eight|nine)-hundred$/);
    const hundreds = hyphenHundred ? NUMBER_WORDS[hyphenHundred[1]]
      : t === "hundred" ? 1
      : (NUMBER_WORDS[t] && NUMBER_WORDS[t] < 10 || t === "a") &&
          expanded[i + 1] === "hundred"
        ? (t === "a" ? 1 : NUMBER_WORDS[t])
        : null;
    if (hundreds !== null) {
      let next = hyphenHundred || t === "hundred" ? i + 1 : i + 2;
      if (expanded[next] === "and") next++;
      const rest = parseBelowThousand(next);
      if (rest && rest.value < 100) {
        return { value: hundreds * 100 + rest.value, next: rest.next };
      }
      return { value: hundreds * 100, next: hyphenHundred || t === "hundred" ? i + 1 : i + 2 };
    }
    // Hinglish hundred multiplier ("paanch sau" = 500): a small
    // cardinal directly before sau multiplies, like "five hundred".
    if (NUMBER_WORDS[t] && NUMBER_WORDS[t] < 100 &&
        expanded[i + 1] === "sau") {
      return { value: NUMBER_WORDS[t] * 100, next: i + 2 };
    }
    if (TENS_WORDS[t]) {
      const ones = NUMBER_WORDS[expanded[i + 1]];
      return ones && ones < 10
        ? { value: TENS_WORDS[t] + ones, next: i + 2 }
        : { value: TENS_WORDS[t], next: i + 1 };
    }
    const compound = t.match(
      /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(one|two|three|four|five|six|seven|eight|nine)$/);
    if (compound) {
      return {
        value: TENS_WORDS[compound[1]] + NUMBER_WORDS[compound[2]],
        next: i + 1
      };
    }
    if (NUMBER_WORDS[t]) return { value: NUMBER_WORDS[t], next: i + 1 };
    return null;
  };
  // Thousand level: bare "thousand"/"hazaar" is 1000, a head
  // phrase before it multiplies ("two thousand five hundred",
  // "do hazaar", "a thousand"), and a below-thousand rest may
  // follow, with or without "and".
  const parseThousandLevel = (i) => {
    const t = expanded[i];
    if (t === undefined) return null;
    if (/^\d+$/.test(t)) return { value: Number(t), next: i + 1 };
    const hyphenThousand = t.match(
      /^(one|two|three|four|five|six|seven|eight|nine)-thousand$/);
    if (hyphenThousand) {
      return { value: NUMBER_WORDS[hyphenThousand[1]] * 1000, next: i + 1 };
    }
    if (t === "thousand" || t === "hazaar" || t === "hazar") {
      return { value: 1000, next: i + 1 };
    }
    const head = t === "a" && expanded[i + 1] === "thousand"
      ? { value: 1, next: i + 1 }
      : parseBelowThousand(i);
    if (head && ["thousand", "hazaar", "hazar"].includes(expanded[head.next])) {
      let next = head.next + 1;
      if (expanded[next] === "and") next++;
      const rest = parseBelowThousand(next);
      if (rest && rest.value < 1000) {
        return { value: head.value * 1000 + rest.value, next: rest.next };
      }
      return { value: head.value * 1000, next: head.next + 1 };
    }
    return head;
  };
  // Scale level above thousand: million/billion and the
  // Hinglish lakh (100000) / crore (10000000) multiply a head
  // phrase ("one million", "ek lakh", "do crore", bare
  // "million"), with a below-scale rest allowed after it
  // ("two million five hundred thousand").
  const SLICE_SCALES = {
    lakh: 100000, lakhs: 100000, million: 1000000,
    millions: 1000000, crore: 10000000, crores: 10000000,
    billion: 1000000000, billions: 1000000000
  };
  const parseNumberPhrase = (i) => {
    const t = expanded[i];
    if (t === undefined) return null;
    if (SLICE_SCALES[t]) return { value: SLICE_SCALES[t], next: i + 1 };
    const hyphenScale = t.match(
      /^(one|two|three|four|five|six|seven|eight|nine)-(lakh|million|crore|billion)$/);
    if (hyphenScale) {
      return {
        value: NUMBER_WORDS[hyphenScale[1]] * SLICE_SCALES[hyphenScale[2]],
        next: i + 1
      };
    }
    const head = t === "a" && SLICE_SCALES[expanded[i + 1]]
      ? { value: 1, next: i + 1 }
      : parseThousandLevel(i);
    const scale = head && SLICE_SCALES[expanded[head.next]];
    if (head && scale) {
      let next = head.next + 1;
      if (expanded[next] === "and") next++;
      const rest = parseThousandLevel(next);
      if (rest && rest.value < scale) {
        return { value: head.value * scale + rest.value, next: rest.next };
      }
      return { value: head.value * scale, next: head.next + 1 };
    }
    return head;
  };
  const sliced = [];
  for (let i = 0; i < expanded.length; i++) {
    const t = expanded[i];
    // "first fifteen managers by devices" is a top-N slice, not
    // the first distinct level; queue asks ("first 2 clients to
    // call") keep their call-first meaning.
    const isFirstSlice = t === "first" &&
      !expanded.some((x) => ["call", "queue"].includes(x));
    // Hinglish slice heads carry the N as a word too ("queue ke
    // pehle teen client", "aakhri teen ko call karu", "pehle do
    // client"): pehle/aakhri only map to first/last in the
    // Hinglish pass AFTER this slice pass, so the word number
    // never converted and the ask fell to a stray card or a
    // generic matched list, while the digit forms sliced fine.
    // English "first three clients to call" is the same slice
    // beside a call/queue token, so it converts to first+digit
    // here instead of falling out of the vocabulary.
    // Beside a group ranking ("pehle teen manager by
    // devices") pehle-N is a top-N slice like English
    // "first three managers"; only beside call/queue does
    // it keep the queue-head first meaning. Before, pehle
    // always became first and the distinct-level ordinal
    // answered instead of the Top 3 list.
    const pehleIsTopSlice = t === "pehle" &&
      !expanded.some((x) => ["call", "queue", "karu", "karun",
        "karo", "karna"].includes(x));
    const sliceHead = t === "pehle"
        ? (pehleIsTopSlice ? "top" : "first")
      : ["aakhri", "aakhiri", "aakhir"].includes(t) ? "last"
      : t === "first" && !isFirstSlice ? "first"
      : null;
    // Digit form of the same ranking slice ("pehle 3
    // manager by devices"): the word-number pass above
    // never sees a digit, so pehle fell through to the
    // Hinglish first mapping and the ordinal answered.
    if (pehleIsTopSlice && /^\d+$/.test(expanded[i + 1] || "")) {
      sliced.push("top");
      continue;
    }
    if (["top", "bottom", "last", "wale", "wali", "wala"].includes(t) ||
        isFirstSlice || sliceHead) {
      const parsed = parseNumberPhrase(i + 1);
      if (parsed) {
        sliced.push(isFirstSlice ? "top" : sliceHead || t,
          String(parsed.value));
        i = parsed.next - 1;
        continue;
      }
    }
    // Number beside a size superlative ("teen sabse chhote
    // client by devices", "three smallest clients", "3 sabse
    // bade client", "sabse bade teen client") is the same
    // slice smallest-3/bottom-3 already answer; before, the
    // word number fell out of the aggregate vocabulary into
    // a matched list / decision record, and the digit form
    // answered only the Most/Fewest headline + full roster
    // because the slice parser needs the digit beside the
    // superlative. Reorder to superlative+digit here, where
    // sabse/bade/chhote are still raw. Ordinals ("dusra sabse
    // bada") are not number phrases and keep their rank path.
    const SIZE_SUPERLATIVES = ["smallest", "biggest", "largest",
      "fewest", "chhota", "chhoti", "chhote", "bada", "badi", "bade"];
    if (SIZE_SUPERLATIVES.includes(t)) {
      const parsed = parseNumberPhrase(i + 1);
      if (parsed && !/^\d+$/.test(expanded[i + 1] || "")) {
        sliced.push(t, String(parsed.value));
        i = parsed.next - 1;
        continue;
      }
    }
    const numberHead = parseNumberPhrase(i);
    if (numberHead) {
      const after = expanded[numberHead.next];
      const superAt = SIZE_SUPERLATIVES.includes(after)
        ? numberHead.next
        : after === "sabse" &&
            SIZE_SUPERLATIVES.includes(expanded[numberHead.next + 1])
          ? numberHead.next + 1 : -1;
      if (superAt >= 0) {
        sliced.push(expanded[superAt], String(numberHead.value));
        i = superAt;
        continue;
      }
    }
    // Busy/light/heavy superlatives ("busiest person",
    // "least busy manager", "sabse busy banda", "lightest
    // workload", "sabse free tech lead") are workload
    // direction in plain words; busy/lightest/heaviest/free
    // were outside the aggregate vocabulary, so these fell
    // to matched-record noise or totals only while "most
    // clients" answered direct. Normalize onto most/fewest
    // plus a busy marker the holder rankings can read.
    if (t === "busiest" || t === "heaviest") {
      sliced.push("most", "busy");
      continue;
    }
    if (t === "lightest") {
      sliced.push("fewest", "busy");
      continue;
    }
    if (t === "busy") {
      const prev = sliced[sliced.length - 1];
      if (prev === "least") sliced[sliced.length - 1] = "fewest";
      else if (prev === "kam") {
        // "sabse kam busy": kam carries the direction.
        sliced.pop();
        if (sliced[sliced.length - 1] === "sabse") sliced.pop();
        sliced.push("fewest");
      } else if (prev !== "most" && prev !== "sabse" &&
          prev !== "fewest") {
        sliced.push("most");
      }
      sliced.push("busy");
      continue;
    }
    if (t === "free" &&
        ["sabse", "most"].includes(sliced[sliced.length - 1])) {
      // "sabse free tech lead" is the lightest workload.
      sliced[sliced.length - 1] = "fewest";
      sliced.push("busy");
      continue;
    }
    // Capacity words are the same workload direction in
    // plain words: overloaded/overworked is the most-busy
    // end, underutilized and spare capacity the fewest
    // end, "sabse zyada free" / "most free time" / bare
    // "who is free" the lightest load, most/least work
    // (sabse zyada/kam kaam) and load (sabse zyada load
    // kiske upar) rank holders, and balance/barabar asks
    // want the workload roster. All fell to matched-record
    // noise or a no-match while "busiest person" answered
    // direct. Normalize onto most/fewest + busy (or the
    // workload roster) like the busy forms above.
    if (t === "overloaded" || t === "overworked") {
      sliced.push("most", "busy");
      continue;
    }
    if (t === "underutilized" || t === "underworked" ||
        t === "capacity") {
      sliced.push("fewest", "busy");
      continue;
    }
    if (t === "spare") continue;
    if (t === "free" &&
        ["zyada", "jyada"].includes(sliced[sliced.length - 1])) {
      sliced.pop();
      if (sliced[sliced.length - 1] === "sabse") sliced.pop();
      sliced.push("fewest", "busy");
      continue;
    }
    if (t === "free" && expanded.some((x) =>
        ["who", "kaun", "manager", "managers", "tech"].includes(x))) {
      sliced.push("fewest", "busy");
      continue;
    }
    if (t === "time" && expanded[i - 1] === "free") continue;
    if ((t === "work" || t === "kaam") &&
        expanded[i + 1] === "barabar") {
      continue;
    }
    if (t === "work" || t === "kaam") {
      const prev = sliced[sliced.length - 1];
      if (prev === "least") {
        sliced[sliced.length - 1] = "fewest";
        sliced.push("busy");
        continue;
      }
      if (prev === "kam") {
        sliced.pop();
        if (sliced[sliced.length - 1] === "sabse") sliced.pop();
        sliced.push("fewest", "busy");
        continue;
      }
      if (["most", "sabse", "zyada", "jyada", "fewest"]
          .includes(prev)) {
        sliced.push("busy");
        continue;
      }
    }
    if (t === "load") {
      // "lightest/heaviest load" already carries its direction
      // in the busy marker; pushing a second most-busy here
      // cancelled the lightest reading into a no-match.
      if (sliced.includes("busy")) continue;
      const light = expanded.some((x) =>
        ["kam", "least", "fewest"].includes(x));
      sliced.push(light ? "fewest" : "most", "busy");
      continue;
    }
    // "most/least loaded", "sabse zyada/kam loaded" is the
    // same workload direction; loaded was outside the
    // vocabulary, so these fell to matched-record noise or
    // a no-match while "overloaded" answered direct.
    if (t === "loaded") {
      const prev = sliced[sliced.length - 1];
      if (prev === "least") {
        sliced[sliced.length - 1] = "fewest";
      } else if (prev === "kam") {
        sliced.pop();
        if (sliced[sliced.length - 1] === "sabse") sliced.pop();
        sliced.push("fewest");
      } else if (prev === "zyada" || prev === "jyada") {
        sliced.pop();
        if (sliced[sliced.length - 1] === "sabse") sliced.pop();
        sliced.push("most");
      } else if (!["most", "sabse", "fewest"].includes(prev)) {
        sliced.push("most");
      }
      sliced.push("busy");
      continue;
    }
    // "how big is the gap" / "who carries the lightest load":
    // big/carries are filler beside the spread/load words and
    // fell out of the vocabulary into noise / no-match.
    if (t === "big" && expanded.some((x) =>
        ["gap", "difference", "range", "spread"].includes(x))) {
      continue;
    }
    if ((t === "carries" || t === "carry") && expanded.some((x) =>
        ["lightest", "heaviest", "load", "loaded", "busy",
          "workload"].includes(x))) {
      continue;
    }
    if (t === "balance" || t === "balanced" || t === "barabar") {
      sliced.push("workload");
      continue;
    }
    if (t === "banta" || t === "banti") continue;
    // "team mein sabse busy kaun hai" ranks the people;
    // "manageron mein sabse busy" is the managers plural.
    // Both words fell out of the vocabulary into no-match.
    if (t === "team") {
      sliced.push("person");
      continue;
    }
    if (t === "manageron") {
      sliced.push("managers");
      continue;
    }
    // Bare "bottom" with no slice N ("bottom managers by
    // devices", "bottom cities by stale clients") is the
    // fewest direction, mirroring bare "top" answering Most;
    // before, it fell through and the Most headline answered a
    // bottom ask. "bottom half" (median quadrant, read from the
    // raw question) and "from the bottom" keep the word.
    if (t === "bottom" && expanded[i + 1] !== "half" &&
        expanded[i - 1] !== "from") {
      sliced.push("fewest");
      continue;
    }
    sliced.push(t);
  }
  // "who has the most work" / "who has spare capacity"
  // normalize to who+has+most/fewest+busy, and the has
  // kept the holder ranking from firing (matched-record
  // noise answered) while "most work" and "who is
  // overloaded" answered direct. Has is filler beside the
  // busy marker; drop it there only.
  const cleaned = sliced.includes("busy")
    ? sliced.filter((t) => t !== "has" && t !== "have")
    : sliced;
  return cleaned
    .map((t) => (HINGLISH_TOKENS.has(t) ? HINGLISH_TOKENS.get(t) : t))
    .filter(Boolean);
}

function buildAggregateAnswer(graph, summary, cleanQ, evaluatedRecords = [], asOf = todayUtcDate()) {
  const tokens = normalizeAskTokens(cleanQ);
  const meaningful = tokens.filter((t) => !ASK_STOPWORDS.has(t));
  // Explicit search for a fragment that normalization drops as
  // Hinglish filler ("search Jo" -> meaningful ["search"] only)
  // is a name search, not an overview ask: the totals text was
  // overriding the one matched record. Stand aside so the
  // matched-record line answers.
  const rawSearchTokens = cleanQ.toLowerCase()
    .split(/[^a-z0-9-]+/).filter(Boolean);
  if (rawSearchTokens.length === 2
    && rawSearchTokens.includes("search")
    && meaningful.length === 1 && meaningful[0] === "search") {
    return null;
  }
  // Reverse ordinal ("second last city by devices", "last
  // client by users", Hinglish "dusra aakhri sheher") counts
  // distinct levels up from the bottom of a descending ranking;
  // before, the bare ordinal ranked from the top ("second last
  // city" answered Calgary, the second LARGEST) and a bare
  // "last" named nobody. Adjacency guards keep "last verified"
  // and "call last" out: "last" must follow an ordinal or sit
  // directly before the ranked noun.
  const REVERSE_ORDINALS = ordinalLookup();
  const reverseOrdinal = (nouns) => {
    const i = meaningful.indexOf("last");
    if (i < 0) return null;
    const prev = meaningful[i - 1];
    if (prev && REVERSE_ORDINALS[prev]) return REVERSE_ORDINALS[prev];
    return nouns.includes(meaningful[i + 1]) ? 1 : null;
  };
  const reverseOrdinalLabel = (n) => n === 1 ? "Last"
    : `${ordinalWordFor(n)[0].toUpperCase() + ordinalWordFor(n).slice(1)} last`;
  // A named client ID normally keeps the ask off the aggregate
  // path (record card answers), but queue-position asks name the
  // client whose place in the flagged queue is wanted ("CL-007
  // queue mein kis number par hai?"), so that one token is
  // admitted when queue is present and nothing else changes.
  const queueClientToken = meaningful.find((t) => /^cl-\d+$/.test(t));
  // Queue position by client NAME ("Rossi Fabrication queue mein
  // kis number par hai?", "what position is Rossi Fabrication in
  // the call queue?") names the client in words instead of its
  // CL-id; before, the name tokens fell out of the aggregate
  // vocabulary into a person card / matched list. Admit the name
  // tokens of the longest full-name match only beside queue, the
  // same narrow admission as the CL-id token. A partial name
  // matching several clients ("Rossi") admits none of them: the
  // full name is what disambiguates Fabrication from Foundation.
  const queueNameMatches = meaningful.includes("queue")
    ? evaluatedRecords
      .map((r) => {
        const namePart = String(r.label || "").split("·").pop() || "";
        const nameTokens = namePart.toLowerCase()
          .split(/[^a-z0-9-]+/).filter(Boolean);
        return { record: r, nameTokens };
      })
      .filter(({ nameTokens }) => nameTokens.length > 1 &&
        nameTokens.every((t) => meaningful.includes(t)))
    : [];
  const queueNameTokens = new Set(queueNameMatches
    .flatMap(({ nameTokens }) => nameTokens));
  // Partial name beside queue ("Ahmed queue mein kis number par
  // hai?", "Rossi queue mein kis number par hai?"): a name word
  // that matches exactly one client names that client; a word
  // shared by several ("Rossi" = Fabrication + Foundation) is
  // ambiguous and must say so with each position, never pick
  // one silently. Before, both fell out of the vocabulary into
  // a person card / matched list. Admission stays narrow: only
  // beside queue, only words that are part of a client name.
  const queuePartialTokens = meaningful.includes("queue") &&
      !queueClientToken && queueNameMatches.length === 0
    ? meaningful.filter((t) => !AGGREGATE_VOCAB.has(t) &&
        !/^\d+(st|nd|rd|th)?$/.test(t) &&
        evaluatedRecords.some((r) => String(r.label || "")
          .split("·").pop().toLowerCase()
          .split(/[^a-z0-9-]+/).filter(Boolean).includes(t)))
    : [];
  const queuePartialMatches = queuePartialTokens.length
    ? evaluatedRecords.filter((r) => {
        const nameTokens = String(r.label || "").split("·").pop()
          .toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
        return queuePartialTokens.every((t) => nameTokens.includes(t));
      })
    : [];
  // Named-client metric ask ("Rossi ke devices kitne hain",
  // "रोसी फैब्रिकेशन के यूज़र", "Alder devices"): the name tokens
  // fell out of the vocabulary, so Roman answered a people-card
  // matched list and script answered totals + per-client list.
  // Pure shape only: a users/devices metric, name words that
  // are part of a client name, and nothing but count filler;
  // ranking/group/state words keep their own paths. A partial
  // name matching several clients ("Rossi") lists each one,
  // never picks silently, same rule as the queue partial.
  const clientNameTokensOf = (r) => String(r.label || "")
    .split("·").pop().toLowerCase()
    .split(/[^a-z0-9-]+/).filter(Boolean);
  // Share/ratio beside a client name ("Rossi ka share kitna
  // hai", "Alder devices share", "रोसी का हिस्सा") is the same
  // named-client ask: before, share fell to a stray people
  // card + matched list because no users/devices word fired
  // the metric trigger.
  // Average/median beside a client name ("Rossi average
  // devices", "रोसी औसत डिवाइस") is the same named-client ask
  // across every client the name matches: before, "average"
  // fell out of the pure shape into a matched list.
  const CLIENT_METRIC_ALLOWED = ["users", "user", "devices",
    "device", "many", "total", "count", "give", "has", "have",
    "client", "clients", "which", "number", "footprint",
    "both", "and", "plus", "combined", "share", "percentage",
    "percent", "proportion", "ratio", "ratios", "per",
    "average", "mean", "median", "avg",
    // "how many people work at Ahmed" / "Alder mein kitne log
    // kaam karte hain": work is filler beside the users metric
    // once people/log mapped onto it.
    "work", "works", "working"];
  // Partial name beside metric ("Mac devices kitne",
  // "Johans devices"): a 3+ letter fragment that starts a
  // client name word names every client it starts (Mac ->
  // MacLeod + Machining, listed both, never picked silently),
  // same rule as partial-name search. Exact name words keep
  // the exact path; a complete label word elsewhere ("alder")
  // never prefix-matches a longer word.
  // Two-letter fragments beside a metric ("Ro devices kitne",
  // "Jo devices") are the same ask search already allows
  // ("search Ro"): before, Ro fell into the matched list and
  // Jo normalized away as Hinglish filler, so totals answered
  // instead of Johansson's numbers. The pure metric shape is
  // the guard: every other word must be metric/count filler,
  // so ordinary Hinglish ("jo client sabse bada hai") never
  // fires this. Jo is recovered from the raw tokens only in
  // that pure shape, mirroring the "search Jo" stand-aside.
  const clientMetricTrigger = meaningful.some((t) =>
    ["users", "user", "devices", "device", "footprint",
      "share", "percentage", "percent", "proportion", "ratio",
      "ratios", "average", "mean", "median", "avg"].includes(t));
  const rawMetricFragments = clientMetricTrigger &&
      meaningful.every((t) => CLIENT_METRIC_ALLOWED.includes(t))
    ? rawSearchTokens.filter((t) => t.length === 2 &&
        !meaningful.includes(t) &&
        evaluatedRecords.some((r) => clientNameTokensOf(r)
          .some((w) => w.length > t.length && w.startsWith(t))))
    : [];
  const clientMetricNameTokens = [...meaningful.filter((t) =>
    !AGGREGATE_VOCAB.has(t) &&
    evaluatedRecords.some((r) => clientNameTokensOf(r).includes(t)
      || (t.length >= 2
        && clientNameTokensOf(r).some((w) =>
          w.length > t.length && w.startsWith(t))))),
    ...rawMetricFragments];
  const clientMetricTokenMatches = (r, t) => {
    const nameTokens = clientNameTokensOf(r);
    if (nameTokens.includes(t)) return true;
    return t.length >= 2 && !nameTokens.includes(t)
      && nameTokens.some((w) => w.length > t.length && w.startsWith(t))
      && !evaluatedRecords.some((other) =>
        clientNameTokensOf(other).includes(t));
  };
  const clientMetricMatches = clientMetricNameTokens.length &&
      meaningful.some((t) => ["users", "user", "devices",
        "device", "footprint", "share", "percentage",
        "percent", "proportion", "ratio", "ratios",
        "average", "mean", "median", "avg"].includes(t)) &&
      meaningful.every((t) => CLIENT_METRIC_ALLOWED.includes(t) ||
        clientMetricNameTokens.includes(t))
    ? evaluatedRecords.filter((r) => clientMetricNameTokens
        .every((t) => clientMetricTokenMatches(r, t)))
    : [];
  const clientMetricAsk = clientMetricMatches.length
    ? { matches: clientMetricMatches,
        nameTokens: clientMetricNameTokens }
    : null;
  // Control how-to ("search kaise karu", "settings kahan hain",
  // "खोज कैसे करूँ", "ਸੈਟਿੰਗ ਕਿੱਥੇ ਹੈ") joins sync/dump: pure
  // shape only, so "search clients" stays a token search.
  const helpControlAsk = meaningful.some((t) =>
      ["sync", "dump", "search", "settings", "setting"].includes(t)) &&
    meaningful.every((t) => ["sync", "dump", "search", "settings",
      "setting", "call", "how", "karu", "karna", "use",
      "where"].includes(t));
  if (!meaningful.length
    || !meaningful.every((t) => AGGREGATE_VOCAB.has(t)
      || /^\d+(st|nd|rd|th)?$/.test(t)
      || (t === queueClientToken && meaningful.includes("queue"))
      || queueNameTokens.has(t)
      || queuePartialTokens.includes(t)
      || (clientMetricAsk && clientMetricNameTokens.includes(t))
      // Sync/Dump/Search/Settings how-to: admit its words only
      // in the pure helpControlAsk shape so wantsHelp can
      // answer, without widening the vocabulary for every
      // how/karu ask.
      || (helpControlAsk && ["sync", "dump", "search", "settings",
        "setting", "how", "karu", "karna", "use",
        "where"].includes(t)))) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const factCount = nodes.reduce((sum, n) => sum + (Array.isArray(n?.facts) ? n.facts.length : 0), 0);
  const domainCounts = new Map();
  for (const n of nodes) {
    const d = String(n?.domain || "unknown");
    domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
  }
  const domainPart = [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([d, c]) => `${d} ${c}`).join(", ");
  const parts = [
    `Synthetic MSP demo totals: ${summary.totalRecords} client records (${summary.fresh} fresh, ${summary.stale} stale, ${summary.missingInfo} missing-info, ${summary.openQuestions} open questions), ${nodes.length} things, ${factCount} facts, ${edges.length} relations.`,
    `Domains: ${domainPart}.`
  ];
  // Simple questions get direct answers first ("aaj ki date
  // kya hai", "what is the date today", "tum kaun ho", "who
  // are you"): before, the date ask answered fleet totals
  // only and the identity ask fell out to a no-match. Pure
  // shapes only, so "last verified date" and named-person
  // asks keep their own paths.
  const rawLowerQ = cleanQ.toLowerCase();
  if (/\b(aaj|today)\b/.test(rawLowerQ)
    && /\b(date|tareekh|tarikh|din)\b/.test(rawLowerQ)
    && !meaningful.some((t) => ["verified", "client", "clients",
      "contract", "contracts", "stale", "fresh"].includes(t))) {
    parts.unshift(`Today is ${asOf}.`);
  } else if (/\b(tum|aap)\s+kaun\s+(ho|hain|hai)\b/.test(rawLowerQ)
    || /\bwho are you\b/.test(rawLowerQ)
    || /\b(tumhara|aapka|your)\s+(naam|name)\b/.test(rawLowerQ)) {
    parts.unshift("I am Second Brain, the living documentation brain for this synthetic MSP demo. Ask me about clients, contracts, stale records, or what needs attention.");
  }
  for (const domain of AGGREGATE_DOMAINS) {
    if (!meaningful.includes(domain)) continue;
    const labels = nodes.filter((n) => n?.domain === domain).map((n) => String(n.label || n.id));
    if (labels.length) parts.push(`${domain[0].toUpperCase()}${domain.slice(1)} (${labels.length}): ${labels.slice(0, 15).join(", ")}.`);
  }
  // Attention / oldest / open-question asks are about the flagged queue,
  // oldest first (unverified first). Exclusive: the token search matches
  // for words like "attention" are noise, not records the user named.
  // "which records need verification?" / "what needs verification?" want
  // the re-verification queue itself (stale or never verified, oldest
  // first); token search answered no-match. Exclusive, and it replaces
  // the generic attention list "needs" would otherwise also print.
  // Two state qualifiers combine ("stale but not missing info",
  // "fresh or stale"): qualifierState joins them with & (AND/but)
  // or | (OR). A same-dimension positive pair joined by AND
  // ("fresh and stale", "complete and incomplete") keeps the
  // per-state lists below instead of an empty intersection.
  const aggregateStates = qualifierState(meaningful);
  const aggregateStateParts = aggregateStates
    ? aggregateStates.split(/[&|]/) : [];
  const combinedStates = aggregateStateParts.length > 1
    && !(aggregateStates.includes("&")
      && aggregateStateParts.every((s) => ["fresh", "stale"].includes(s)
        || ["missing-info", "complete"].includes(s))
      && new Set(aggregateStateParts.map((s) =>
        ["fresh", "stale"].includes(s) ? "freshness" : "completeness")).size === 1);
  // Difference asks ("how many more stale than fresh clients?",
  // "how many fewer complete than missing info?", Hinglish "stale
  // clients fresh se kitne zyada hain?" where zyada maps to most)
  // want the count gap between two states, not the combined list
  // the & join would otherwise print.
  const wantsStateDifference = aggregateStateParts.length === 2
    && ((meaningful.some((t) => ["more", "fewer", "less"].includes(t))
      && meaningful.includes("than"))
      || (meaningful.includes("most") && meaningful.includes("many")));
  const wantsVerification = !combinedStates
    && meaningful.some((t) => ["verification", "verify"].includes(t));
  const wantsAttention = !wantsVerification && meaningful.some((t) =>
    ["attention", "overdue", "urgent", "priority", "pending", "unanswered",
     "waiting", "flagged", "action", "actions", "next"].includes(t));
  const wantsQuestions = meaningful.includes("questions") || meaningful.includes("question");
  // "Who should I call first about stale documentation?" wants
  // the head of the flagged queue, not a taxonomy card. The
  // ordinal forms ("call second", "which client should I
  // contact first?") name that queue position directly; before,
  // second fell to the stale list and contact fell out of the
  // vocabulary into topic cards.
  const CALL_ORDINALS = ordinalLookup({ first: 1, next: 1, priority: 1 });
  const callOrdinalWord = meaningful.find((t) => CALL_ORDINALS[t]);
  // Tail form ("who should I call last?", "which client should
  // I contact last?", Hinglish "aakhri number par kisko call
  // karun?") names the end of the same flagged queue; before,
  // call-last answered the stale list and contact-last topic
  // cards. A verified scope keeps the tail ("which verified
  // client should I call last?" picks CL-010, not the
  // last-verified date roster); only the bare "last verified"
  // date phrase without a call/contact word keeps its own
  // path, and "last 30 days" is a window, never the tail.
  const lastIsTail = meaningful.some((t, i) => t === "last" &&
    !/^\d+$/.test(meaningful[i + 1] || "") &&
    meaningful[i + 1] !== "days");
  const lastVerifiedPhrase = meaningful.some((t, i) =>
    t === "last" && meaningful[i + 1] === "verified");
  // Queue front/back forms ("queue mein sabse aage kaun
  // hai?", "who is at the front of the queue?", "queue mein
  // peeche kaun hai?") name the head/tail of the flagged
  // queue without a call token or ordinal; before, aage
  // (most) / peeche (fewest) beside queue answered totals
  // only or a generic matched list, and front fell out of
  // the vocabulary. Group/share/metric words keep their own
  // ranking paths; peeche (fewest) wins over sabse (most)
  // when both appear, as in "sabse peeche".
  const queueEdgeGuard = meaningful.includes("queue") &&
    !queueClientToken && queueNameMatches.length === 0 &&
    queuePartialMatches.length === 0 &&
    !meaningful.some((t) => ["manager", "managers", "city",
      "cities", "stack", "stacks", "industry", "industries",
      "compliance", "framework", "frameworks", "tech", "lead",
      "leads", "share", "percentage", "percent", "proportion",
      "users", "user", "devices", "device", "questions",
      "question", "count", "counts", "many"].includes(t));
  // English/Hinglish tail words beside queue ("back of the
  // queue", "who is at the end of the queue?", "queue tail
  // kaun hai?", "last in the queue", "queue ka last client")
  // name the same tail; before, back/end/tail fell out of the
  // vocabulary (no-match or stray node cards) and bare last
  // beside queue answered a generic matched list because
  // wantsCallFirst never opened without a call token. The
  // last-verified date phrase and "last N days" windows keep
  // their own paths (lastIsTail already excludes windows).
  const queueBack = queueEdgeGuard &&
    (meaningful.includes("fewest") ||
      meaningful.some((t) => ["back", "end", "tail"].includes(t)) ||
      (lastIsTail && !lastVerifiedPhrase));
  // English head words beside queue ("head of the queue",
  // "who is at the top of the queue?", "queue ka head/top
  // client") name the same head; before, head fell out of
  // the vocabulary (no-match or a stray Kevin card, since
  // "head" matches his facts) and bare top beside queue
  // answered a generic matched list. A number right after
  // top ("top 3 clients in the queue") is a slice, not the
  // head, so it keeps its own path.
  const queueFront = queueEdgeGuard && !queueBack &&
    (meaningful.includes("front") ||
      meaningful.includes("head") ||
      meaningful.some((t, i) => t === "top" &&
        !/^\d+$/.test(meaningful[i + 1] || "")) ||
      meaningful.includes("most"));
  const wantsCallLast = (meaningful.some((t) =>
      ["call", "contact", "queue"].includes(t)) &&
    lastIsTail &&
    !(lastVerifiedPhrase && !meaningful.some((t) =>
      ["call", "contact"].includes(t)))) || queueBack;
  // Queue slice forms ("top 3 clients in the queue", "queue
  // ke top 3 client", "first 3 in the queue", Hinglish
  // "queue ke pehle 3 client", "bottom 3 / last 3 in the
  // queue", "queue ke aakhri 3 client") want that many
  // records from the head/tail of the flagged queue; before,
  // top/bottom/last-N fell to a stray decision-record card or
  // the full client list, and first/pehle-N named only the
  // head. Word numbers already normalize to digits ("top
  // two" -> top 2); a last-N-days window is never a slice.
  // Group/metric words keep their ranking paths via the same
  // queue edge guard. The call form without a queue token
  // ("pehle 3 ko call karu", "aakhri 3 ko call karu", "call
  // the first 3 clients", "first three clients to call") is
  // the same slice: before, pehle-N named only the head and
  // aakhri-N fell to a stray decision-record card. A time unit
  // after the N ("first 3 days") is a window, never a slice.
  const callSliceGuard = meaningful.some((t) =>
      ["call", "contact"].includes(t)) &&
    !queueClientToken && queueNameMatches.length === 0 &&
    queuePartialMatches.length === 0 &&
    !meaningful.some((t) => ["manager", "managers", "city",
      "cities", "stack", "stacks", "industry", "industries",
      "compliance", "framework", "frameworks", "tech", "lead",
      "leads", "share", "percentage", "percent", "proportion",
      "users", "user", "devices", "device", "questions",
      "question", "count", "counts", "many"].includes(t));
  const queueSlice = (() => {
    if (!queueEdgeGuard && !callSliceGuard) return null;
    for (let i = 0; i < meaningful.length - 1; i++) {
      const dir = meaningful[i];
      if (!["top", "first", "bottom", "last"].includes(dir)) continue;
      if (!/^\d+$/.test(meaningful[i + 1])) continue;
      if (["days", "day", "weeks", "week",
        "months", "month", "years", "year"]
        .includes(meaningful[i + 2] || "")) continue;
      const n = Number(meaningful[i + 1]);
      if (n < 1) continue;
      return { fromTail: dir === "bottom" || dir === "last", n };
    }
    return null;
  })();
  // Bare ordinal client ask ("panchwa client kaun hai?",
  // "dusra client kaun hai?", "5th client", "fifth client
  // who is it?") names that place in the same flagged queue
  // the queue-ordinal form answers; before, without a call
  // or queue token it fell to a generic matched list. Pure
  // shape only: one ordinal, a client noun, and nothing but
  // which/name/number filler, so ranking forms ("panchwa
  // sabse bada client", "fifth client by devices") and
  // group ordinals ("second manager") keep their own paths.
  const bareOrdinalClient = Boolean(callOrdinalWord) &&
    meaningful.some((t) =>
      ["client", "clients", "record", "records"].includes(t)) &&
    meaningful.filter((t) => CALL_ORDINALS[t]).length === 1 &&
    meaningful.every((t) => t === callOrdinalWord ||
      ["client", "clients", "record", "records", "which",
        "name", "number"].includes(t));
  const wantsCallFirst = !queueSlice && (queueFront || queueBack ||
    bareOrdinalClient ||
    (meaningful.some((t) =>
        ["call", "contact"].includes(t)) ||
      // Queue-only scoped form ("complete queue mein sabse
      // pehle kaun hai?") names the same pick without a call
      // token; the state word keeps it narrow. The bare
      // queue-ordinal form ("tenth client in the queue?",
      // "queue mein dasva kaun hai?") is the same pick; before,
      // it fell to a generic match list.
      (meaningful.includes("queue") && (meaningful.some((t) =>
        ["fresh", "complete", "incomplete", "missing"].includes(t)) ||
        (Boolean(callOrdinalWord) && !queueClientToken)))) &&
    (Boolean(callOrdinalWord) || wantsCallLast));
  const callQueuePosition = !wantsCallFirst ? null
    : wantsCallLast && !callOrdinalWord
      ? Math.max(summary.openQuestions, 1)
      : CALL_ORDINALS[callOrdinalWord] || 1;
  // Queue position by client ("what position is CL-007 in the
  // call queue?", "CL-007 queue mein kis number par hai?",
  // "where is CL-001 in the call queue?") wants that client's
  // place in the flagged queue; before, position fell out of
  // the vocabulary (users-rank answered), the Hinglish form
  // answered the bare record card, and where-form answered the
  // client's city. Exclusive like the call-ordinal forms.
  const wantsQueuePosition = meaningful.includes("queue") &&
    (Boolean(queueClientToken) || queueNameMatches.length > 0 ||
      queuePartialMatches.length > 0);
  // Bare queue ask ("show the queue", "please queue dikhao",
  // "queue dikhao please", "ek baar queue dikhao") wants the
  // flagged queue itself; before, the aggregate answer was not
  // exclusive here, so the polite forms fell into a generic
  // matched-record list (token search matches "please"/"baar"
  // in facts) and the bare forms answered totals with no queue
  // at all. The token-set guard keeps ordinal, call-first,
  // position and state-scoped queue asks on their own paths.
  const wantsQueueList = meaningful.includes("queue") &&
    !queueClientToken && queueNameMatches.length === 0 &&
    queuePartialMatches.length === 0 &&
    meaningful.every((t) => ["queue", "call", "list", "give",
      "please", "kindly", "could", "would", "can", "you",
      "once", "just", "only"].includes(t));
  // "List clients by last verified date, oldest first" wants
  // the roster in verified-date order, not the generic client
  // list plus a separate oldest headline.
  const wantsVerifiedRoster = meaningful.includes("verified") &&
    meaningful.some((t) => ["list", "sort", "sorted", "order",
      "ordered", "date", "dates"].includes(t)) &&
    meaningful.some((t) => ["oldest", "newest", "first", "last"].includes(t));
  // "Which client has the most open questions?" ranks clients
  // by their own open-question count; before, the who-has-most
  // -clients manager ranking answered a different question.
  const wantsMostOpenQuestions = wantsQuestions &&
    meaningful.some((t) => ["most", "fewest", "least"].includes(t)) &&
    meaningful.some((t) => ["client", "clients", "record",
      "records"].includes(t));
  const wantsOldest = meaningful.includes("oldest") && !wantsVerifiedRoster;
  // "list all clients" wants the roster itself, not token matches on "all".
  const wantsClientList = !wantsVerifiedRoster && !queueSlice &&
    meaningful.some((t) => ["list", "all", "summary", "sort", "sorted",
      "alphabetically", "alphabetical"].includes(t)) &&
    meaningful.some((t) => ["clients", "client", "records", "record"].includes(t)) &&
    !meaningful.some((t) => ["questions", "question", "manages", "managed", "manager", "managers", "missing", "fresh", "stale", "without", "tech", "lead", "complete", "incomplete", "information", "unverified", "locations", "location", "industries", "industry", "stacks", "stack", "standards", "standard", "compliance", "users", "devices", "biggest", "largest", "smallest"].includes(t));
  // "what changed recently?" / "show me the changelog" is about the
  // changelog, not the newest record.
  const wantsChanges = meaningful.some((t) => ["changed", "changes", "change", "update", "updates", "changelog"].includes(t));
  // Greeting / help asks ("hello", "help", "what can you do?") want the
  // capability list, not a stray node whose facts contain "can".
  const SMALLTALK = ["hello", "hi", "hey", "help", "capabilities", "can", "you",
    "thank", "thanks", "bye", "goodbye", "ok", "okay", "yes", "no",
    "great", "nice", "cool", "please", "kindly", "could", "would", "once"];
  const wantsHelp = !wantsQueueList && (
    meaningful.some((t) => ["hello", "hi", "hey", "help", "capabilities"].includes(t)) ||
    // Sync/Dump/Search/Settings how-to ("sync kaise karu",
    // "सिंक कैसे करूँ", "search kaise karu", "ਸੈਟਿੰਗ ਕਿੱਥੇ ਹੈ")
    // wants the capability line that explains the controls,
    // not a no-match / totals-only answer. Pure shape only
    // (helpControlAsk above); any other token keeps it off
    // this path.
    helpControlAsk ||
    (meaningful.includes("can") && meaningful.includes("you")) ||
    // Pure smalltalk ("thank you", "ok", "bye") gets the capability list,
    // not a stray node/record whose text contains the word. The all-tokens
    // guard keeps "no open questions" on the questions path.
    meaningful.every((t) => SMALLTALK.includes(t)));
  // "which clients are fresh?" / "show stale records" want the records in
  // that state itself; token search matched every record for "fresh" even
  // though none are fresh. Exclusive for the same reason as attention.
  // Percentage asks ("what percentage of records are stale?",
  // "kitne pratishat records stale hain?") want the share itself;
  // token search answered with a matched-record list and no number.
  // Bare state share ("stale share kitna hai", "flagged share",
  // "verified share kitna hai", "attention share") is the same
  // percentage ask with the share word instead of percentage:
  // before, stale/flagged/attention answered the whole queue
  // list and verified a matched-record list, neither stating
  // the share. Pure shape only -- a state word, the share
  // word, and count/client filler -- so group share ("managers
  // by stale share"), metric share and named-client share keep
  // their own paths.
  const bareStateShare = meaningful.includes("share")
    // Exactly one state: two states name a pool share ("what
    // share of unverified clients are complete?") whose
    // denominator is the first state, not the fleet.
    && meaningful.filter((t) => ["stale", "fresh", "missing",
      "incomplete", "complete", "unverified", "verified",
      "flagged", "attention"].includes(t)).length === 1
    // Window words beside a freshness state ("stale last 30
    // days share", "fresh last 30 days share") keep the same
    // share; before, they fell out of the pure shape and the
    // status list answered with no percentage. A verified
    // window is excluded: its share is the inside-window
    // count, stated by the verified-window answer itself,
    // never the dated pool.
    && !(meaningful.includes("verified")
      && meaningful.includes("last")
      && meaningful.some((t) => ["days", "day"].includes(t)))
    // "recently stale/flagged/attention share" is the same
    // state share with a recency word; before, recent fell
    // out of the pure shape and totals + newest-record noise
    // answered with no percentage. Verified + recent stays
    // excluded: its share is the inside-window count, stated
    // by the recently-verified answer, never the dated pool.
    && !(meaningful.includes("verified")
      && meaningful.some((t) => ["recent", "recently"].includes(t)))
    && meaningful.every((t) => ["stale", "fresh", "missing",
      "incomplete", "complete", "unverified", "verified",
      "flagged", "attention", "info", "information", "share",
      "clients", "client", "records", "record", "not", "no",
      "many", "much", "total", "count", "number",
      "last", "days", "day", "within", "recent",
      "recently"].includes(t)
      || /^\d+$/.test(t));
  const wantsPercentage = bareStateShare
    || meaningful.some((t) => ["percentage", "percent", "proportion"].includes(t));
  // State-scoped group ranking ("which manager has the most stale
  // clients?", "which tech lead / stack / city has the most
  // clients with missing information?", "which industry has the
  // highest percentage of stale clients?", Hinglish "kis stack
  // mein sabse zyada missing-info clients hain?") ranks the
  // groups by clients IN that state; before, the manager ranking
  // counted every client, the tech-lead/stack/city forms answered
  // the state list with no ranking, and the industry percentage
  // gave only the overall share. Exactly one grouping and one
  // state qualifier, a client word and a ranking word required;
  // footprint metrics keep their own paths below.
  const STATE_GROUP_KINDS = [
    { words: ["manager", "managers", "manages", "managed"], type: "MANAGED_BY", noun: "manager", plural: "managers" },
    { words: ["tech"], type: "TECH_LEAD", noun: "tech lead", plural: "tech leads",
      also: ["lead", "leads"] },
    { words: ["locations", "location", "cities", "city", "regions", "region"], type: "LOCATED_IN", noun: "city", plural: "cities" },
    { words: ["province", "provinces"], type: "LOCATED_IN", noun: "province/state", plural: "provinces/states",
      transform: (label) => (label.includes(",") ? label.split(",").pop().trim() : label) },
    { words: ["industries", "industry"], type: "IN_INDUSTRY", noun: "industry", plural: "industries" },
    { words: ["stacks", "stack", "archetypes", "archetype", "pattern", "patterns"], type: "RUNS_STACK", noun: "stack", plural: "stacks" },
    { words: ["compliance", "frameworks", "framework"], type: "SUBJECT_TO", noun: "compliance framework", plural: "compliance frameworks" }
  ];
  const stateGroupKinds = STATE_GROUP_KINDS.filter((g) =>
    g.words.some((w) => meaningful.includes(w)) &&
    (!g.also || g.also.some((w) => meaningful.includes(w))));
  // Combined-state, pool-share and ordinal count forms join the
  // same path: "which manager has the most stale and missing-info
  // clients?" / "which tech lead has the most stale or
  // missing-info clients?" scope the count to the composite set
  // (before, the overall manager ranking or the combined record
  // list answered), "what share of fresh clients does each
  // manager hold?" wants each group's slice of the state pool
  // (before, the overall most-clients ranking answered), and
  // "second manager by stale and missing-info clients?" wants
  // that rank, the ordinal alone being the trigger. The ordinal
  // form also stands without a clients token ("stale mein
  // chhatha city kaun hai?", "missing info mein teesra city"):
  // state + group + ordinal is unambiguous, and before, those
  // answered the bare stale/missing record list.
  // Attention/flagged joins as a state only for this group
  // path ("managers by attention share", "top manager by
  // flagged share", "attention share mein sabse aage
  // manager"): the pool is the flagged queue the attention
  // list itself prints. Before, attention was excluded here,
  // so every such form answered the flagged list with no
  // group share at all. A real state word beside attention
  // keeps the old exclusion below.
  const flaggedGroupState = !aggregateStates &&
    meaningful.some((t) => ["attention", "flagged"].includes(t))
    ? "flagged" : null;
  // Verified joins the footprint path the same way ("verified
  // managers by users", bare "verified managers users"): the
  // pool is every client with a verified date, the same set
  // the queue slice calls verified. Before, verified was not
  // a state candidate, so the unscoped manager ranking
  // answered with no verified scope in the wording. The
  // last-verified date phrase and window forms ("verified in
  // the last 30 days") keep their own paths.
  const verifiedGroupState = !aggregateStates &&
    !flaggedGroupState && meaningful.includes("verified") &&
    !meaningful.some((t, i) => t === "last" &&
      meaningful[i + 1] === "verified") &&
    !meaningful.some((t) => /^\d+$/.test(t) ||
      ["days", "day", "weeks", "week", "months", "month",
        "before", "after", "since", "recently", "recent",
        "longest", "ago", "window"].includes(t))
    ? "verified" : null;
  // Verified joins the count path the same way ("verified
  // managers by clients", "verified cities by clients"): before,
  // only the footprint path scoped to verified, so the count
  // form answered the unscoped most-clients ranking or the
  // plain locations list with no verified scope in the wording.
  // The bare state+group+clients form without by/ranking words
  // ("managers verified clients", "managers stale clients")
  // joins too: every meaningful token is a group, state or
  // client word, so the ranking is unambiguous; before, those
  // answered the generic matched record list.
  const bareStateGroupCount = meaningful.length >= 3 &&
    meaningful.some((t) => ["clients", "client", "records",
      "record"].includes(t)) &&
    meaningful.every((t) => [
      "manager", "managers", "manages", "managed", "account",
      "tech", "lead", "leads", "locations", "location",
      "cities", "city", "regions", "region", "industries",
      "industry", "stacks", "stack", "archetypes",
      "archetype", "pattern", "patterns", "compliance",
      "frameworks", "framework", "province", "provinces",
      "stale", "fresh", "missing", "incomplete", "complete",
      "unverified", "verified", "attention", "flagged",
      "info", "clients", "client", "records", "record"
    ].includes(t));
  const stateGroupState = aggregateStates || flaggedGroupState ||
    verifiedGroupState;
  const stateGroupAsk = stateGroupKinds.length === 1 &&
    (aggregateStateParts.length === 1 ||
      (aggregateStateParts.length === 2 && combinedStates) ||
      flaggedGroupState || verifiedGroupState) &&
    (meaningful.some((t) => ["clients", "client", "records", "record"].includes(t)) ||
      // Bare reverse form without a clients token ("aakhri
      // manager stale mein kaun hai?", "last manager in
      // stale?"): last directly before the group noun, or an
      // ordinal before last, is unambiguous like the ordinal
      // form; before, those answered the generic matched list.
      reverseOrdinal(stateGroupKinds[0].words) !== null ||
      // Hinglish top/bottom-N state slice without a clients
      // token ("sabse zyada stale wale 2 manager dikhao",
      // "sabse kam missing info wale 2 manager"): most/fewest
      // plus the digit directly before the group noun is
      // unambiguous; before, those fell to the client-count
      // ranking and named the wrong headline (and, for
      // missing-info, the wrong order).
      (meaningful.some((t) => ["most", "fewest", "least",
          "lowest"].includes(t)) &&
        meaningful.some((t, j) => /^\d+$/.test(t) &&
          stateGroupKinds[0].words.includes(meaningful[j + 1]))) ||
      // English top/bottom-N state slice without a clients
      // token ("top 2 managers by stale", "bas bottom 2
      // managers by stale dikhao", "top managers by stale"):
      // top/bottom + N + group noun, or bare top/fewest
      // directly before the group noun, is unambiguous like
      // the Hinglish form; before, top-N answered the
      // client-count ranking and bottom-N a decision record.
      meaningful.some((t, j) =>
        (["top", "bottom"].includes(t) &&
          /^\d+$/.test(meaningful[j + 1] || "") &&
          stateGroupKinds[0].words.includes(meaningful[j + 2])) ||
        (["top", "fewest"].includes(t) &&
          stateGroupKinds[0].words.includes(meaningful[j + 1]))) ||
      // Bare plural by-share state form without a clients
      // token ("managers by stale share", "cities by stale
      // share", "tech leads by missing share"): state + group
      // + by + share is unambiguous; before, the manager/tech
      // forms answered the clients-sharing-a-holder list and
      // the city form the bare stale record list, neither with
      // any share. Hinglish superlative state share ("sabse
      // zyada stale share wala manager", "sabse kam stale
      // share wala manager") is the same ask with a direction
      // word instead of "by"; before, those answered the
      // client-count headline with no percentage.
      // Bare by-state group form without share or a clients
      // token ("managers by attention", "cities by flagged",
      // "managers by stale"): group + by + state is the same
      // ranking the by-share form answers; before, attention
      // answered the flagged list ignoring the group, flagged
      // the plain managers list, and stale a generic matched
      // list.
      tokens.includes("by") ||
      (meaningful.includes("share") && tokens.includes("by")) ||
      (meaningful.includes("share") &&
        meaningful.some((t) => ["most", "fewest", "least",
          "lowest", "highest"].includes(t))) ||
      // Bare superlative state form without share or a
      // clients token ("stale mein sabse aage manager",
      // "sabse zyada attention wale manager", "attention
      // mein sabse aage manager"): state + group + direction
      // is unambiguous; before, those fell to a generic
      // matched list or the all-client count headline.
      meaningful.some((t) => ["most", "fewest", "least",
        "lowest", "highest"].includes(t)) ||
      meaningful.some((t) => ["second", "third", "fourth", "fifth",
        "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh",
        "twelfth", "thirteenth", "fourteenth", "fifteenth",
        "sixteenth", "seventeenth", "eighteenth", "nineteenth",
        "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first", "thirty-second", "thirty-third", "thirty-fourth", "thirty-fifth", "thirty-sixth", "thirty-seventh", "thirty-eighth", "thirty-ninth", "fortieth", "2nd", "3rd", "4th", "5th", "6th", "7th",
        "8th", "9th", "10th", "11th", "12th", "13th", "14th",
        "15th", "16th", "17th", "18th", "19th", "20th", "21st", "22nd", "23rd", "24th", "25th", "26th", "27th", "28th", "29th", "30th", "31st", "32nd", "33rd", "34th", "35th", "36th", "37th", "38th", "39th", "40th"].includes(t))) &&
    // "by" is an ASK_STOPWORD, so the by-form ("managers by
    // stale clients") never reaches meaningful; read it from
    // the pre-stopword tokens, like the open-questions path.
    // The bare form above stands without a ranking word.
    (tokens.includes("by") || bareStateGroupCount ||
    meaningful.some((t) => ["most", "fewest", "least", "each", "per",
      "many", "highest", "lowest", "percentage", "percent",
      "proportion", "by", "grouped", "top", "bottom", "last",
      "share",
      "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
      "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth",
      "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first", "thirty-second", "thirty-third", "thirty-fourth", "thirty-fifth", "thirty-sixth", "thirty-seventh", "thirty-eighth", "thirty-ninth", "fortieth",
      "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th", "11th", "12th",
      "13th", "14th", "15th", "16th", "17th", "18th", "19th", "20th", "21st", "22nd", "23rd", "24th", "25th", "26th", "27th", "28th", "29th", "30th", "31st", "32nd", "33rd", "34th", "35th", "36th", "37th", "38th", "39th", "40th"].includes(t))) &&
    !meaningful.some((t) => ["users", "user", "devices", "device",
      "questions", "question", "oldest", "newest",
      "changed", "changes", "change", "update", "updates",
      "pair", "pairs", "together", "shared",
      "sharing", "same"].includes(t)) &&
    // Attention beside a real state word stays excluded; on
    // its own it IS the flagged state above.
    !(aggregateStates && meaningful.includes("attention"))
    ? stateGroupKinds[0] : null;
  // Open-questions-by-group asks ("open questions per manager?",
  // "which manager / tech lead / city / stack has the most open
  // questions?") count flagged clients per group; before, the
  // manager form answered the most-clients ranking (same numbers
  // by accident, wrong label, no question count) and the other
  // groupings never stated a count at all.
  // Share / ordinal / largest forms join the same path: "what
  // share of open questions does each manager hold?", "which
  // stack holds the largest share of open questions?" and
  // "which manager has the second most open questions?" want
  // each group's slice of the question pool / that rank level;
  // before, only the raw per-group counts answered (or, for
  // largest-share, no group count at all).
  // The bare by-form ("managers by open questions", "open
  // questions by manager") joins too: "by" is an ASK_STOPWORD,
  // so it never reaches meaningful and the "by" trigger below
  // was dead; read it from the pre-stopword tokens instead.
  // Before, those answered the bare question list with no
  // per-group counts at all.
  const wantsOpenQuestionsGroup = wantsQuestions &&
    stateGroupKinds.length === 1 &&
    (tokens.includes("by") ||
    meaningful.some((t) => ["per", "each", "most", "fewest",
      "least", "by", "grouped", "share", "percentage", "percent",
      "top", "bottom", "last",
      "proportion", "largest", "highest", "lowest", "second",
      "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
      "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth",
      "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first", "thirty-second", "thirty-third", "thirty-fourth", "thirty-fifth", "thirty-sixth", "thirty-seventh", "thirty-eighth", "thirty-ninth", "fortieth", "2nd", "3rd", "4th", "5th",
      "6th", "7th", "8th", "9th", "10th", "11th", "12th", "13th", "14th", "15th", "16th",
      "17th", "18th", "19th", "20th", "21st", "22nd", "23rd", "24th", "25th", "26th", "27th", "28th", "29th", "30th", "31st", "32nd", "33rd", "34th", "35th", "36th", "37th", "38th", "39th", "40th"].includes(t)))
    ? stateGroupKinds[0] : null;
  if (stateGroupAsk && evaluatedRecords.length) {
    const state = stateGroupState;
    const stateLabel = stateGroupLabel(state);
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const recordById = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    const byGroup = new Map();
    for (const e of edges) {
      if (e?.type !== stateGroupAsk.type) continue;
      const rawTarget = labelById.get(e.target) || String(e.target);
      const target = stateGroupAsk.transform
        ? stateGroupAsk.transform(rawTarget) : rawTarget;
      if (!byGroup.has(target)) byGroup.set(target, []);
      byGroup.get(target).push(e.source);
    }
    const rows = [...byGroup.entries()].map(([name, ids]) => {
      const inState = ids.filter((id) =>
        clientInStateGroup(state, recordById.get(id)));
      return { name, total: ids.length, count: inState.length,
        share: ids.length ? inState.length / ids.length : 0,
        ids: inState,
        clients: inState.map((id) => labelById.get(id) || id).sort() };
    });
    const byShare = wantsPercentage;
    const wantsFewest = meaningful.some((t) =>
      ["fewest", "least", "lowest"].includes(t));
    rows.sort((a, b) => byShare
      ? (b.share - a.share) || (b.total - a.total) || a.name.localeCompare(b.name)
      : (b.count - a.count) || (b.total - a.total) || a.name.localeCompare(b.name));
    if (rows.length) {
      const edge = wantsFewest ? rows[rows.length - 1] : rows[0];
      const leaders = rows.filter((r) => byShare
        ? r.share === edge.share : r.count === edge.count);
      const pct = (r) => `${Math.round(r.share * 1000) / 10}%`;
      const leaderText = leaders.map((r) => r.name).join(" and ");
      // Pool-share form ("what share of fresh clients does each
      // manager hold?"): each group's slice of the whole state
      // pool, distinct from the within-group rate the percentage
      // form ranks by. An empty pool has no shares to slice: say
      // undefined, never a fabricated 0% share.
      const poolTotal = evaluatedRecords.filter((r) =>
        clientInStateGroup(state, r)).length;
      const wantsPoolShare = meaningful.includes("share");
      const poolShareOf = (r) => poolTotal > 0
        ? `${(Math.round((r.count / poolTotal) * 1000) / 10).toFixed(1)}%`
        : "undefined";
      // Multi-assignment kinds (compliance) leave pool clients
      // with no group, or under two groups, so the slices need
      // not sum to 100%; say so, like the footprint and
      // open-questions share headlines already do. Before, the
      // missing-info compliance share summed to 28.6% with no
      // explanation (6 of 7 clients have no framework, 1 sits
      // under 2).
      const poolAssignedIds = new Set(rows.flatMap((r) => r.ids));
      const poolAssignments = rows.reduce((sum, r) => sum + r.count, 0);
      const poolUnassigned = poolTotal - poolAssignedIds.size;
      const poolShareNote = poolTotal > 0 &&
          (poolUnassigned > 0 ||
            poolAssignments !== poolAssignedIds.size)
        ? ` (${poolUnassigned} of ${poolTotal} ${stateLabel} clients have no ${stateGroupAsk.noun} recorded${poolAssignments !== poolAssignedIds.size ? `, and ${poolAssignedIds.size} client${poolAssignedIds.size === 1 ? "" : "s"} sit${poolAssignedIds.size === 1 ? "s" : ""} under ${poolAssignments} ${stateGroupAsk.plural} between them` : ""}, so shares are of all ${poolTotal} ${stateLabel} clients and need not sum to 100%)`
        : "";
      // Empty pool (fresh compliance share): the undefined-share
      // headline still owes the assignment picture, or the five
      // framework rows read as covering every client when 6 of
      // 10 have none and 4 sit under 8 between them.
      const allAssignedIds = new Set(
        [...byGroup.values()].flat());
      const allAssignments = rows.reduce((sum, r) => sum + r.total, 0);
      const allUnassigned = evaluatedRecords.length -
        allAssignedIds.size;
      const emptyPoolNote = allUnassigned > 0 ||
          allAssignments !== allAssignedIds.size
        ? ` (${allUnassigned} of ${evaluatedRecords.length} clients have no ${stateGroupAsk.noun} recorded${allAssignments !== allAssignedIds.size ? `, and ${allAssignedIds.size} clients sit under ${allAssignments} ${stateGroupAsk.plural} between them` : ""})`
        : "";
      // Directional pool-share ask ("sabse aage/peeche stale
      // share manager", "lowest stale share manager", "top
      // manager by attention share") names its edge first;
      // before, only the descending list answered, so the
      // fewest form read as if the top of the list won.
      const shareDirection = meaningful.some((t) =>
        ["most", "fewest", "least", "lowest", "highest",
          "top", "bottom"].includes(t));
      const shareWantsFewest = wantsFewest ||
        meaningful.includes("bottom");
      const shareEdge = shareWantsFewest
        ? rows[rows.length - 1] : rows[0];
      const shareLeaders = rows.filter((r) =>
        r.count === shareEdge.count);
      const shareEdgeHeadline = wantsPoolShare && shareDirection &&
          poolTotal > 0
        ? `${shareWantsFewest ? "Lowest" : "Highest"} share of ${stateLabel} clients by ${stateGroupAsk.noun}: ${shareLeaders.map((r) => r.name).join(" and ")} (${poolShareOf(shareEdge)}, ${shareEdge.count} of ${poolTotal}${shareLeaders.length > 1 ? " each" : ""}). `
        : "";
      const poolShareHeadline = wantsPoolShare
        ? poolTotal > 0
          ? `${shareEdgeHeadline}Share of ${stateLabel} clients by ${stateGroupAsk.noun}: ${rows.map((r) => `${r.name} ${poolShareOf(r)} (${r.count} of ${poolTotal})`).join("; ")}${poolShareNote}.`
          : `Share of ${stateLabel} clients by ${stateGroupAsk.noun}: no ${stateLabel} clients (0 of ${evaluatedRecords.length}), so the share is undefined for every ${stateGroupAsk.noun}${emptyPoolNote}.`
        : null;
      // Ordinal form: that DISTINCT count level, ties at the
      // picked level named together, like the window-share
      // ordinal. Before, the ordinal picked a list position, so
      // "second manager by stale clients" named the tied top
      // level (Harpreet/Lucia, 4 each) as second.
      const COUNT_ORDINALS = ordinalLookup();
      const ordinalWord = meaningful.find((t) => COUNT_ORDINALS[t]);
      const ordinal = ordinalWord ? COUNT_ORDINALS[ordinalWord] : null;
      const levels = [...new Set(rows.map((r) => r.count))]
        .sort((a, b) => wantsFewest ? a - b : b - a);
      // Reverse state-group ordinal ("second last manager by
      // share of stale clients", bare "last manager by
      // missing-info clients", Hinglish "dusra aakhri manager
      // stale clients ke share mein") counts distinct count
      // levels up from the bottom; before, the bare ordinal
      // ranked from the top, so second-last named the bottom
      // level itself and a bare "last" named nobody.
      const stateReverse = reverseOrdinal(stateGroupAsk.words);
      const reverseHeadline = stateReverse
        ? (() => {
            const label = reverseOrdinalLabel(stateReverse);
            const ascLevels = [...new Set(rows.map((r) => r.count))]
              .sort((a, b) => a - b);
            const byShareLabel = wantsPoolShare
              ? `share of ${stateLabel} clients` : `${stateLabel} clients`;
            if (stateReverse > ascLevels.length) {
              return `${label} ${stateGroupAsk.noun} by ${byShareLabel}: none, there are only ${ascLevels.length} distinct levels (${ascLevels.join(", ")}).`;
            }
            const level = ascLevels[stateReverse - 1];
            const names = rows.filter((r) => r.count === level)
              .map((r) => r.name).join(" and ");
            const bottomNames = rows
              .filter((r) => r.count === ascLevels[0])
              .map((r) => r.name).join(" and ");
            const sharePart = wantsPoolShare && poolTotal > 0
              ? `, ${poolShareOf({ count: level })} of ${stateLabel} clients`
              : "";
            return `${label} ${stateGroupAsk.noun} by ${byShareLabel}: ${names} (${level} each${sharePart}; bottom level ${ascLevels[0]} held by ${bottomNames}).`;
          })()
        : null;
      const ordinalHeadline = reverseHeadline || (ordinal
        ? (() => {
            const word = ordinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)));
            const cap = `${word[0].toUpperCase()}${word.slice(1)}`;
            if (ordinal > levels.length) {
              return `${cap} distinct level by ${stateLabel} clients per ${stateGroupAsk.noun}: none, there ${levels.length === 1 ? "is only 1 distinct level" : `are only ${levels.length} distinct levels`} (${levels.join(", ")}).`;
            }
            const level = levels[ordinal - 1];
            const names = rows.filter((r) => r.count === level)
              .map((r) => r.name).join(" and ");
            const topNames = rows.filter((r) => r.count === levels[0])
              .map((r) => r.name).join(" and ");
            const sharePart = wantsPoolShare && poolTotal > 0
              ? `, ${poolShareOf({ count: level })} of ${stateLabel} clients`
              : "";
            return `${cap} distinct level by ${stateLabel} clients per ${stateGroupAsk.noun}: ${names} (${level} each${sharePart}; ${wantsFewest ? "lowest" : "top"} level ${levels[0]} held by ${topNames}).`;
          })()
        : null);
      // Top/bottom-N state slice ("bottom 2 managers by stale
      // clients", "top 2 cities by missing-info clients") wants
      // that slice of the count ranking, ties at the cutoff
      // shown; before, bottom-N fell out of this path entirely
      // (a decision record answered) and top-N got only the
      // most headline. Parsed locally: the shared topN/bottomN
      // are defined further down. The percentage-rate form
      // keeps its own headline below.
      const sliceAt = meaningful.findIndex((t, i) =>
        ["top", "bottom", "last"].includes(t) &&
        /^\d+$/.test(meaningful[i + 1] || "") &&
        // "in the last 30 days" is a window, never a bottom-30
        // slice; an explicit top/bottom beside it still slices.
        !(t === "last" && ["day", "days", "week", "weeks",
          "month", "months", "year", "years"]
          .includes(meaningful[i + 2])));
      // Hinglish slice ("sabse zyada stale wale 2 manager",
      // "sabse kam stale wale 2 manager"): digit before the
      // group noun; sabse normalizes to most in both forms,
      // so a fewest/least/lowest word decides bottom.
      const hinglishSliceAt = sliceAt >= 0 ? -1
        : meaningful.findIndex((t, j) => /^\d+$/.test(t) &&
            stateGroupAsk.words.includes(meaningful[j + 1]));
      const sliceHeadline = (sliceAt >= 0 || hinglishSliceAt >= 0) &&
          !byShare && !ordinalHeadline
        ? (() => {
            const n = sliceAt >= 0
              ? Number(meaningful[sliceAt + 1])
              : Number(meaningful[hinglishSliceAt]);
            const isBottom = sliceAt >= 0
              ? meaningful[sliceAt] !== "top"
              : wantsFewest;
            const ranked = isBottom
              ? [...rows].sort((a, b) => (a.count - b.count) ||
                a.name.localeCompare(b.name))
              : rows;
            const shown = ranked.length <= n ? ranked
              : ranked.filter((r, i) =>
                i < n || r.count === ranked[n - 1].count);
            const tieNote = shown.length > n
              ? ` (${shown.length} shown: tie at the cutoff)` : "";
            return `${isBottom ? "Bottom" : "Top"} ${n} ${stateGroupAsk.plural} by ${stateLabel} clients${tieNote}: ${shown.map((r) => `${r.name} ${r.count}${wantsPoolShare && poolTotal > 0 ? ` (${poolShareOf(r)} of ${stateLabel} clients)` : ""}`).join("; ")}.`;
          })()
        : null;
      const headline = ordinalHeadline || sliceHeadline ||
        poolShareHeadline || (byShare
        ? leaders.length > 1
          ? `${wantsFewest ? "Lowest" : "Highest"} ${stateLabel} share by ${stateGroupAsk.noun}: tie between ${leaderText} (${pct(edge)} each).`
          : `${wantsFewest ? "Lowest" : "Highest"} ${stateLabel} share by ${stateGroupAsk.noun}: ${leaderText} (${pct(edge)}, ${edge.count} of ${edge.total}).`
        : wantsFewest
          ? `Fewest ${stateLabel} clients by ${stateGroupAsk.noun}: ${leaderText} (${edge.count} each).`
          : leaders.length > 1
            ? `Most ${stateLabel} clients by ${stateGroupAsk.noun}: tie between ${leaderText} (${edge.count} each).`
            : `Most ${stateLabel} clients by ${stateGroupAsk.noun}: ${leaderText} (${edge.count} of ${edge.total}).`);
      parts.push(`${headline} ${stateLabel[0].toUpperCase()}${stateLabel.slice(1)} clients per ${stateGroupAsk.noun}: ${rows.map((r) => `${r.name} ${r.count} of ${r.total} (${pct(r)}${r.clients.length ? `: ${r.clients.join(", ")}` : ""})`).join("; ")}.`);
    }
  }
  // Footprint metric named in the ask, shared by the group and
  // state footprint paths below: both metrics (or the word
  // footprint) mean the combined users+devices sum.
  const footprintMetricAsk = meaningful.includes("footprint") ||
      (meaningful.some((t) => ["users", "user"].includes(t)) &&
        meaningful.some((t) => ["devices", "device"].includes(t)))
    ? "users+devices"
    : meaningful.some((t) => ["devices", "device"].includes(t))
      ? "devices"
      : meaningful.some((t) => ["users", "user"].includes(t)) ? "users" : null;
  // Bare by-share ranking ("top managers by share", "bottom
  // tech leads by share", "top cities by share", Hinglish
  // "sabse zyada share wale manager") names no metric: share
  // of the footprint total is the reading, devices by default
  // like the bare by-ratio form. Before, manager/tech-lead
  // forms answered the client-count ranking with no share at
  // all and the city form a location count. Guards keep the
  // sharing-a-holder form ("clients share the same manager"),
  // client-share ("by share of clients") and state/open-
  // question shares on their own paths.
  // Client-subject bare share ("top client by share", "second
  // client by share", Hinglish "sabse zyada share wala
  // client") ranks clients by share of total devices too;
  // before, the client token excluded it and a generic matched
  // list / node card answered. Client and group subjects stay
  // mutually exclusive so "top managers by share of clients"
  // keeps the client-count reading.
  const bareShareGroupSubject = meaningful.some((t) =>
    ["manager", "managers", "manages", "managed", "tech",
      "cities", "city", "locations", "location", "regions",
      "region", "industries", "industry", "stacks", "stack",
      "compliance", "frameworks", "framework", "province",
      "provinces"].includes(t));
  const bareShareClientSubject = meaningful.some((t) =>
    ["clients", "client"].includes(t));
  const wantsBareShareRanking = footprintMetricAsk === null &&
    meaningful.includes("share") &&
    !meaningful.some((t) => ["same", "shared", "sharing",
      "records", "record", "fresh", "stale", "missing",
      "questions", "question", "open", "ratio", "ratios"]
      .includes(t)) &&
    (bareShareGroupSubject !== bareShareClientSubject);
  // State-scoped group footprint ("total users of stale clients
  // per account manager?", "which city has the most users in
  // clients with missing information?", "average devices of
  // stale clients per stack?", Hinglish "stale clients ke total
  // users kis manager ke paas sabse zyada hain?") ranks groups
  // by the summed footprint of their clients IN that state;
  // before, the manager form answered generic node cards, the
  // tech-lead form a coverage line, the city form the missing
  // list and the stack form the overall state total. Exactly
  // one grouping, one state and one footprint metric required;
  // the count ranking above keeps metric-free asks.
  // Share, ordinal and combined-state forms join the same path:
  // "what share of stale users does each manager hold?" wants
  // each group's slice of the state total, "second manager by
  // stale users?" / "third city by missing-info users?" want
  // that rank (the ordinal alone is the trigger, "by" is a
  // stopword), and "total users of stale and missing-info
  // clients per manager?" / "stale or missing-info devices per
  // stack" scope to the composite state set. Before, the share
  // form answered a shared-manager list, the ordinal forms a
  // generic matched list, and the combined forms the combined
  // record list with no footprint ranking.
  // The bare by/wise form joins too ("stale manager wise
  // devices", "managers by stale devices", "missing-info
  // managers by users"): "by" is an ASK_STOPWORD and wise maps
  // onto it, so neither reaches meaningful and the "by" trigger
  // below was dead, like the state-group path above; read it
  // from the pre-stopword tokens. Before, those answered the
  // matched/flagged record list with no group ranking at all,
  // while "which manager has most stale devices" answered
  // direct.
  // Attention/flagged and verified join as footprint states
  // too ("attention manager wise devices", "flagged managers
  // by devices", "verified managers by users"): before,
  // attention answered the flagged list ignoring the group
  // and flagged/verified answered the unscoped ranking with
  // no state in the wording. The bare state+group+metric
  // form without by/wise joins as well ("managers stale
  // devices", "tech leads stale devices", "industries stale
  // devices"): every meaningful token is a group, state,
  // metric or client word, so the ranking is unambiguous;
  // before, those answered the matched/stale record list.
  const bareStateGroupFootprint = meaningful.length >= 3 &&
    meaningful.every((t) => [
      "manager", "managers", "manages", "managed", "account",
      "tech", "lead", "leads", "locations", "location",
      "cities", "city", "regions", "region", "industries",
      "industry", "stacks", "stack", "archetypes",
      "archetype", "pattern", "patterns", "compliance",
      "frameworks", "framework", "province", "provinces",
      "stale", "fresh", "missing", "incomplete", "complete",
      "unverified", "verified", "attention", "flagged",
      "info", "users", "user", "devices", "device",
      "footprint", "clients", "client", "records", "record"
    ].includes(t));
  const stateGroupFootprintAsk = stateGroupKinds.length === 1 &&
    (aggregateStateParts.length === 1 ||
      (aggregateStateParts.length === 2 && combinedStates) ||
      flaggedGroupState || verifiedGroupState) &&
    footprintMetricAsk !== null &&
    !wantsStateDifference &&
    (tokens.includes("by") || bareStateGroupFootprint ||
    meaningful.some((t) => ["total", "most", "fewest", "least",
      "highest", "lowest", "each", "per", "average", "avg",
      "many", "by", "grouped", "top", "combined", "sum",
      "share", "percentage", "percent", "proportion", "fraction",
      "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
      "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth",
      "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first", "thirty-second", "thirty-third", "thirty-fourth", "thirty-fifth", "thirty-sixth", "thirty-seventh", "thirty-eighth", "thirty-ninth", "fortieth",
      "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th", "11th", "12th",
      "13th", "14th", "15th", "16th", "17th", "18th", "19th", "20th", "21st", "22nd", "23rd", "24th", "25th", "26th", "27th", "28th", "29th", "30th", "31st", "32nd", "33rd", "34th", "35th", "36th", "37th", "38th", "39th", "40th"]
      .includes(t))) &&
    !meaningful.some((t) => ["questions", "question", "oldest",
      "newest", "changed", "changes", "change",
      "update", "updates", "pair", "pairs", "together",
      "shared", "sharing", "same", "ratio", "ratios"]
      .includes(t)) &&
    // Attention beside a real state word stays excluded, like
    // the count path; on its own it IS the flagged state.
    !(aggregateStates && meaningful.includes("attention"))
    ? stateGroupKinds[0] : null;
  // State footprint total ("total users of stale clients", "how
  // many devices do fresh clients have?") wants the summed
  // footprint of that state set; before, the stale list answered
  // and the number asked for never appeared. Attention/flagged
  // and verified join as total states too ("attention devices
  // total", "verified users total"): before, attention/flagged
  // answered the flagged queue and verified the generic matched
  // list, neither with the summed footprint asked for.
  const stateFootprintTotalState = aggregateStates ||
    flaggedGroupState || verifiedGroupState;
  // Share beside a bare state metric ("stale devices share",
  // "fresh users percentage") wants that state pool's slice of
  // the whole fleet metric, mirroring sites share; before, the
  // share word never triggered this total and the stale/flagged
  // queue list answered with no device/user figure at all.
  // Average/median beside a bare state metric ("stale average
  // devices", "flagged median users", "average devices per
  // client stale") joins the same total, mirroring the
  // person/target/region average forms; before, those fell to
  // the state queue list and the figure asked for never
  // appeared. Group and manager forms keep their own paths
  // above.
  const wantsStateFootprintTotal = !stateGroupFootprintAsk &&
    Boolean(stateFootprintTotalState) &&
    footprintMetricAsk !== null &&
    !wantsStateDifference &&
    meaningful.some((t) => ["total", "combined", "altogether", "sum",
      "many", "share", "percentage", "percent", "proportion",
      "average", "mean", "median", "avg"].includes(t)) &&
    !meaningful.some((t) => ["manages", "managed", "manager", "managers",
      "tech", "lead", "leads"].includes(t));
  const wantsStatusList = !wantsCallFirst && !queueSlice &&
    !stateGroupAsk && !stateGroupFootprintAsk && !wantsPercentage && !combinedStates && !wantsStateDifference &&
    !wantsStateFootprintTotal &&
    meaningful.some((t) => ["fresh", "stale"].includes(t)) &&
    !meaningful.some((t) => ["manages", "managed", "manager", "managers",
      "missing", "questions", "question", "oldest", "newest", "attention",
      "changed", "changes", "change", "update", "updates"].includes(t));
  // "list projects" / "show topics" want that domain's labels (already in
  // parts above) without client-record token matches trailing behind.
  const wantsDomainList =
    // "domains kinne han" / "डोमेन की सूची बताओ" name the
    // domain set itself, not one domain: without domains/
    // domain here the totals trailed a matched list / people
    // cards. Client/manager guards below keep scoped asks out.
    meaningful.some((t) => AGGREGATE_DOMAINS.includes(t) ||
      ["domains", "domain"].includes(t)) &&
    !meaningful.some((t) => ["clients", "client", "records", "record",
      "fresh", "stale", "missing", "questions", "question", "manages",
      "managed", "manager", "managers", "attention", "oldest", "newest",
      "changed", "changes", "change", "update", "updates"].includes(t));
  // "which clients are missing information?" wants the missing-info queue
  // itself; token search matched stale-noise records instead.
  const wantsMissingList =
    !stateGroupAsk && !stateGroupFootprintAsk && !wantsPercentage && !combinedStates && !wantsStateDifference &&
    !wantsStateFootprintTotal &&
    meaningful.includes("missing") &&
    !meaningful.some((t) => ["questions", "question"].includes(t));
  // Last-verified asks ("when was each client last verified?",
  // "which clients were verified most recently?", "which client
  // was verified longest ago?") want the verified dates
  // themselves; token search answered a generic matched list and
  // "recently" alone named a single newest record even when
  // every record shares one date. Exclusive, and it replaces
  // the newest-record headline for the verified phrasing.
  // Verified-window asks ("how many clients were verified in the
  // last 30 days?", "clients verified before November 2026") want
  // the count inside that window; the last-verified roster alone
  // never stated it. Month names parse from the raw question.
  const MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5,
    june: 6, july: 7, august: 8, september: 9, october: 10,
    november: 11, december: 12 };
  const rawAsk = cleanQ.toLowerCase();
  const verifiedWindowMatch = rawAsk.match(
    /\bverified\b[^?]*\blast\s+(\d+)\s+days?\b/)
    || rawAsk.match(/\blast\s+(\d+)\s+days?\b[^?]*\bverified\b/)
    // Window forms without "last" ("verified within 30 days",
    // "not verified in 30 days", "verified more than 30 days
    // ago", Hinglish "30 din se verified nahi hai") name the
    // same window; before, within fell out of the vocabulary,
    // the not-verified form answered the empty unverified
    // pool, and more-than-ago answered the date roster.
    || rawAsk.match(/\bverified\b[^?]*\b(?:within|in)\s+(?:the\s+)?(\d+)\s+days?\b/)
    || rawAsk.match(/\bverified\b[^?]*\bmore\s+than\s+(\d+)\s+days?\s+ago\b/)
    || rawAsk.match(/\b(\d+)\s+din\b[^?]*\bverified\b/);
  // Outside-window direction: not verified inside it, verified
  // longer ago than it, or Hinglish verified-nahi. The inside
  // pool is ageDays <= days; outside is everyone else.
  const verifiedWindowOutside = Boolean(verifiedWindowMatch) && (
    /\bnot\s+(?:been\s+)?verified\b/.test(rawAsk) ||
    /\bverified\b[^?]*\bmore\s+than\s+\d+\s+days?\s+ago\b/.test(rawAsk) ||
    /\bverified\b[^?]*\bnahi(?:n)?\b/.test(rawAsk));
  const verifiedMonthMatch = cleanQ.toLowerCase().match(
    /\bverified\b[^?]*\b(before|after|since|in)\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/)
    // Hinglish month-first form ("December 2026 mein kitne
    // clients verify hue?"): month leads, verify/hue trails.
    || (() => {
      const m = cleanQ.toLowerCase().match(
        /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b[^?]*\b(?:verify|verified|hue|hua|hui)\b/);
      return m ? [m[0], "in", m[1], m[2]] : null;
    })();
  // Recently-verified share ("recently verified share",
  // "verified recently share kitna hai") names no day count:
  // it is the inside-freshness-window share, the same pool
  // "verified in the last 30 days share" states. Before, it
  // answered the totals + last-verified roster with no share.
  const recentVerifiedShare = meaningful.includes("verified")
    && meaningful.some((t) => ["recent", "recently"].includes(t))
    && (meaningful.includes("share") || wantsPercentageAsk(meaningful))
    && !verifiedWindowMatch && !verifiedMonthMatch;
  const wantsVerifiedWindow = meaningful.some((t) =>
    ["verified", "verify"].includes(t))
    && (verifiedWindowMatch !== null || verifiedMonthMatch !== null
      || recentVerifiedShare);
  // Verified-scope completeness intersection ("how many verified
  // clients are complete?", "what percentage of clients not
  // verified in 30 days are missing info?", Hinglish "kitne
  // verified clients complete hain?"): verified is not a state
  // candidate, so before, only the bare complete list or the
  // all-records percentage answered and the scoped denominator
  // was never stated -- worst inside the window, where the pool
  // is empty and the 3 complete records read as the answer.
  // The pool is ever-verified, inside/outside the named window,
  // or never-verified when verified itself is negated with no
  // window; an empty pool's share is undefined, never 0%.
  const completenessTarget = meaningful.includes("complete")
    ? (stateWordNegated(meaningful, ["complete"])
      ? "missing-info" : "complete")
    : meaningful.includes("incomplete")
      ? (stateWordNegated(meaningful, ["incomplete"])
        ? "complete" : "missing-info")
      : meaningful.includes("missing")
        ? (stateWordNegated(meaningful, ["missing"])
          ? "complete" : "missing-info")
        : null;
  const verifiedScope = verifiedMonthMatch ? null
    : verifiedWindowMatch
      ? (verifiedWindowOutside ? "outside-window" : "inside-window")
      : meaningful.includes("verified")
        ? (stateWordNegated(meaningful, ["verified"])
          ? "never" : "ever")
        : null;
  const verifiedCompletenessAsk = Boolean(completenessTarget
    && verifiedScope && !combinedStates && !stateGroupAsk
    && !stateGroupFootprintAsk && !wantsCallFirst
    && !wantsQueuePosition
    && meaningful.some((t) => ["many", "percentage", "percent",
      "proportion", "share", "count", "counts"].includes(t)));
  // Window-scoped group share ("what share of clients not
  // verified in 30 days by account manager / tech lead?",
  // Hinglish "30 din se verified nahi wale clients ka share
  // account manager ke hisaab se?"): each group's slice of
  // the window pool. Before, the shared-manager list answered
  // unscoped with no percentages and singletons dropped, and
  // the verified-in-window form (empty pool) still listed the
  // unscoped sharing groups as if they were the share. An
  // empty pool's share is undefined, never 0%.
  // Hinglish window-share slice ("30 din se verified nahi
  // wale sabse zyada share wale 2 manager", "sabse kam share
  // wale 2 manager dikhao 30 din se verified nahi"): most/
  // fewest plus the digit directly before the group noun is
  // unambiguous even without a share/clients token; before,
  // those fell to the client-count ranking with no share and
  // no window scope stated.
  const windowHinglishSlice = stateGroupKinds.length === 1 &&
    meaningful.some((t) => ["most", "fewest", "least",
      "lowest"].includes(t)) &&
    meaningful.some((t, j) => /^\d+$/.test(t) &&
      stateGroupKinds[0].words.includes(meaningful[j + 1]));
  const windowGroupShareAsk = verifiedWindowMatch &&
    !stateGroupAsk && !stateGroupFootprintAsk &&
    stateGroupKinds.length === 1 &&
    ((meaningful.some((t) => ["share", "percentage", "percent",
      "proportion"].includes(t)) &&
    meaningful.some((t) => ["clients", "client", "records",
      "record"].includes(t))) || windowHinglishSlice) &&
    !meaningful.some((t) => ["users", "user", "devices",
      "device", "questions", "question"].includes(t))
    ? stateGroupKinds[0] : null;
  if (windowGroupShareAsk && evaluatedRecords.length) {
    const days = Number(verifiedWindowMatch[1]);
    const insideWindow = (r) =>
      r.ageDays !== null && r.ageDays <= days;
    const pool = evaluatedRecords.filter((r) =>
      verifiedWindowOutside ? !insideWindow(r) : insideWindow(r));
    const poolLabel = verifiedWindowOutside
      ? `not verified in the last ${days} days`
      : `verified in the last ${days} days`;
    const labelById = new Map(nodes.map((n) =>
      [n.id, String(n.label || n.id)]));
    const poolIds = new Set(pool.map((r) => r.clientId));
    const byGroup = new Map();
    for (const e of edges) {
      if (e?.type !== windowGroupShareAsk.type) continue;
      if (!poolIds.has(e.source)) continue;
      const rawTarget = labelById.get(e.target) || String(e.target);
      const target = windowGroupShareAsk.transform
        ? windowGroupShareAsk.transform(rawTarget) : rawTarget;
      if (!byGroup.has(target)) byGroup.set(target, []);
      byGroup.get(target).push(labelById.get(e.source) || e.source);
    }
    const rows = [...byGroup.entries()]
      .map(([name, clients]) => ({ name, clients: clients.sort() }))
      .sort((a, b) => (b.clients.length - a.clients.length) ||
        a.name.localeCompare(b.name));
    const assigned = new Set(rows.flatMap((r) => r.clients)).size;
    const unassigned = pool.length - assigned;
    const shareNote = pool.length > 0 && unassigned > 0
      ? ` (${unassigned} of ${pool.length} ${poolLabel} clients have no ${windowGroupShareAsk.noun} recorded, so shares are of all ${pool.length} ${poolLabel} clients and need not sum to 100%)`
      : "";
    // Ordinal form ("second manager by share of clients not
    // verified in 30 days?"): the ordinal names a distinct
    // share level, ties at that level named together, like
    // the ordinal most-common form. Before, the ordinal was
    // ignored and only the full share list answered, so the
    // tied top level read as the answer to "second".
    const WINDOW_SHARE_ORDINALS = ordinalLookup();
    const ordinalWord = meaningful.find((t) =>
      WINDOW_SHARE_ORDINALS[t]);
    const ordinal = ordinalWord
      ? WINDOW_SHARE_ORDINALS[ordinalWord] : null;
    const sharePct = (n) =>
      `${(Math.round((n / pool.length) * 1000) / 10).toFixed(1)}%`;
    let ordinalHeadline = "";
    // Reverse window-share ordinal ("second last manager by
    // share of clients not verified in 30 days", bare "last
    // manager by share ...") counts distinct share levels up
    // from the bottom; before, the bare ordinal ranked from
    // the top. The first "last" is the reverse marker; the
    // window's own "last 30 days" sits later in the ask.
    const windowReverse = reverseOrdinal(windowGroupShareAsk.words);
    if (windowReverse && pool.length > 0 && rows.length) {
      const levels = [...new Set(rows.map((r) =>
        r.clients.length))].sort((a, b) => a - b);
      const label = reverseOrdinalLabel(windowReverse);
      if (windowReverse <= levels.length) {
        const level = levels[windowReverse - 1];
        const atLevel = rows.filter((r) =>
          r.clients.length === level);
        const bottom = rows.filter((r) =>
          r.clients.length === levels[0]);
        ordinalHeadline = `${label} ${windowGroupShareAsk.noun} by ` +
          `share of ${poolLabel} clients: ` +
          `${atLevel.map((r) => r.name).join(" and ")} ` +
          `(${sharePct(level)} each, ${level} of ${pool.length}; ` +
          `bottom level ${sharePct(levels[0])} held by ` +
          `${bottom.map((r) => r.name).join(" and ")}). `;
      } else {
        ordinalHeadline = `${label} ${windowGroupShareAsk.noun} by ` +
          `share of ${poolLabel} clients: none, there are only ` +
          `${levels.length} distinct share levels ` +
          `(${levels.map((n) => sharePct(n)).join(", ")}). `;
      }
    } else if (ordinal && pool.length > 0 && rows.length) {
      const levels = [...new Set(rows.map((r) =>
        r.clients.length))];
      const word = ordinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
        ordinalWordFor(parseInt(d, 10)));
      const cap = `${word[0].toUpperCase()}${word.slice(1)}`;
      if (ordinal <= levels.length) {
        const level = levels[ordinal - 1];
        const atLevel = rows.filter((r) =>
          r.clients.length === level);
        const top = rows.filter((r) =>
          r.clients.length === levels[0]);
        ordinalHeadline = `${cap} distinct share level by ` +
          `${windowGroupShareAsk.noun} among ${poolLabel} ` +
          `clients: ${atLevel.map((r) => r.name).join(" and ")} ` +
          `(${sharePct(level)} each, ${level} of ${pool.length}; ` +
          `top level ${sharePct(levels[0])} held by ` +
          `${top.map((r) => r.name).join(" and ")}). `;
      } else {
        ordinalHeadline = `${cap} distinct share level by ` +
          `${windowGroupShareAsk.noun} among ${poolLabel} ` +
          `clients: none, there ${levels.length === 1
            ? "is only 1 distinct share level"
            : `are only ${levels.length} distinct share levels`} ` +
          `(${levels.map((n) => sharePct(n)).join(", ")}). `;
      }
    }
    // Top/bottom-N window-share slice ("top 2 managers by
    // share of clients not verified in 30 days", "bottom 2
    // ...") wants that slice of the share ranking, ties at
    // the cutoff shown; before, the N was ignored and only
    // the full share list answered. Only top/bottom carry
    // the N here: "last" belongs to the window phrase
    // itself ("last 30 days") and must never slice.
    const windowSliceAt = meaningful.findIndex((t, i) =>
      ["top", "bottom"].includes(t) &&
      /^\d+$/.test(meaningful[i + 1] || ""));
    // Hinglish slice carries the digit before the group noun;
    // sabse normalizes to most in both forms, so a fewest
    // word decides bottom.
    const windowHinglishAt = windowSliceAt >= 0 ||
        !meaningful.some((t) => ["most", "fewest", "least",
          "lowest"].includes(t)) ? -1
      : meaningful.findIndex((t, j) => /^\d+$/.test(t) &&
          windowGroupShareAsk.words.includes(meaningful[j + 1]));
    let sliceHeadline = "";
    if ((windowSliceAt >= 0 || windowHinglishAt >= 0) &&
        !ordinalHeadline && pool.length > 0 && rows.length) {
      const n = windowSliceAt >= 0
        ? Number(meaningful[windowSliceAt + 1])
        : Number(meaningful[windowHinglishAt]);
      const isBottom = windowSliceAt >= 0
        ? meaningful[windowSliceAt] === "bottom"
        : meaningful.some((t) => ["fewest", "least",
            "lowest"].includes(t));
      const ranked = isBottom
        ? [...rows].sort((a, b) =>
            (a.clients.length - b.clients.length) ||
            a.name.localeCompare(b.name))
        : rows;
      const shown = ranked.length <= n ? ranked
        : ranked.filter((r, i) => i < n ||
            r.clients.length === ranked[n - 1].clients.length);
      const tieNote = shown.length > n
        ? ` (${shown.length} shown: tie at the cutoff)` : "";
      sliceHeadline = `${isBottom ? "Bottom" : "Top"} ${n} ` +
        `${windowGroupShareAsk.plural} by share of ${poolLabel} ` +
        `clients${tieNote}: ${shown.map((r) =>
          `${r.name} ${sharePct(r.clients.length)} ` +
          `(${r.clients.length} of ${pool.length})`).join("; ")}. `;
    }
    parts.push(pool.length > 0
      ? `${ordinalHeadline}${sliceHeadline}Share of ${poolLabel} clients by ${windowGroupShareAsk.noun}: ${rows.map((r) => `${r.name} ${(Math.round((r.clients.length / pool.length) * 1000) / 10).toFixed(1)}% (${r.clients.length} of ${pool.length}: ${r.clients.join(", ")})`).join("; ")}${shareNote}.`
      : `Share of ${poolLabel} clients by ${windowGroupShareAsk.noun}: no ${poolLabel} clients (0 of ${evaluatedRecords.length}), so the share is undefined for every ${windowGroupShareAsk.noun}.`);
  }
  // Region-compare asks ("average users in BC vs Alberta",
  // "compare total devices in Canada and USA") want the two
  // regions side by side; the target filter listed their union
  // and the footprint average used every client.
  const REGION_WORDS = ["bc", "alberta", "canada", "canadian", "usa",
    "america", "american"];
  const wantsRegionCompare =
    meaningful.filter((t) => REGION_WORDS.includes(t)).length >= 2
    && meaningful.some((t) => ["vs", "versus", "compare", "comparing",
      "average", "total"].includes(t))
    && meaningful.some((t) => ["users", "user", "devices", "device",
      "clients", "client"].includes(t));
  const wantsLastVerified = !wantsVerifiedWindow && !wantsVerifiedRoster &&
    !wantsCallFirst && !queueSlice &&
    meaningful.includes("verified") &&
    meaningful.some((t) => ["last", "recent", "recently", "longest",
      "ago", "each"].includes(t)) &&
    !meaningful.some((t) => ["unverified", "questions", "question",
      "missing", "attention"].includes(t));
  const wantsNewest = !wantsChanges && !wantsLastVerified && !recentVerifiedShare
    && !bareStateShare &&
    (meaningful.includes("newest") || meaningful.includes("recent") || meaningful.includes("recently"));
  // Manager-ranking asks ("who manages the most clients?", "clients per
  // manager") rank people by MANAGED_BY edges. Token search cannot answer
  // these: it matched stray fact words and named two random clients.
  // "who has the most clients?" names no role: rank both role holders
  // (managers and tech leads) instead of trailing token matches. A
  // metric word (connections/facts/users...) keeps its own path.
  // "which person works on the most clients overall?" names no
  // has/role either: rank distinct clients across both roles.
  const wantsOverallPersonClients = ((
    meaningful.some((t) => ["person", "people", "overall", "works", "work"].includes(t)) &&
    meaningful.some((t) => ["most", "fewest", "least"].includes(t)) &&
    meaningful.some((t) => ["clients", "client", "records", "record"].includes(t))) ||
    // Busy form ("busiest person", "least busy banda",
    // "who is the busiest", bare "busiest") names no client
    // noun; it ranks every holder across both roles, since
    // a manager-only headline would drop a tied tech lead.
    (meaningful.includes("busy") &&
    meaningful.some((t) => ["most", "fewest"].includes(t)) &&
    (meaningful.some((t) => ["person", "people", "who"].includes(t)) ||
      meaningful.every((t) => ["most", "fewest", "busy", "top",
        "which"].includes(t) || ordinalLookup()[t] !== undefined)))) &&
    !meaningful.some((t) => ["manager", "managers", "manages", "managed",
      "tech", "lead", "leads", "facts", "fact", "relations", "relation",
      "connections", "connection", "connected", "users", "user",
      "devices", "device", "sites", "site", "biggest", "largest", "smallest",
      "locations", "location", "cities", "city", "regions", "region",
      "industries", "industry", "stacks", "stack", "archetypes",
      "archetype", "standards", "standard", "compliance", "frameworks",
      "framework", "percentage", "percent", "proportion"].includes(t));
  // The Hinglish holder form ("sabse zyada clients kis ke paas
  // hain", "clients sabse zyada kiske paas hain") normalizes to
  // most+clients+which with no "has" (paas drops as filler), and
  // "who handles the most clients" carries handles instead; both
  // fell to matched-record noise while "who has..." answered.
  // which/handles are the same holder question, so they trigger
  // it too; grouping/state words below keep their own rankings.
  const wantsWhoHasMostClients = wantsOverallPersonClients || (
    meaningful.some((t) => ["has", "handles", "handle", "handling",
      "which"].includes(t)) &&
    meaningful.some((t) => ["most", "fewest", "least"].includes(t)) &&
    meaningful.some((t) => ["clients", "client", "records", "record"].includes(t)) &&
    !meaningful.some((t) => ["manager", "managers", "manages", "managed",
      "tech", "lead", "leads", "facts", "fact", "relations", "relation",
      "connections", "connection", "connected", "users", "user",
      "devices", "device", "sites", "site", "biggest", "largest", "smallest",
      // A named grouping owns the ranking: "which city/industry/stack
      // has the most clients?" is the edge-group answer, not managers.
      // "which client has the most open questions?" ranks clients
      // by question count, not holders by client count. Tier/
      // maturity/status groupings and stale/missing state asks
      // ("which clients are most stale?") likewise keep theirs.
      "questions", "question", "open", "tier", "tiers", "maturity",
      "status", "stale", "fresh", "missing", "attention", "verified",
      "unverified", "complete", "incomplete", "risk", "risky",
      "locations", "location", "cities", "city", "regions", "region",
      "industries", "industry", "stacks", "stack", "archetypes",
      "archetype", "standards", "standard", "compliance", "frameworks",
      "framework", "percentage", "percent", "proportion"].includes(t)));
  // Top-N ranking ("top 3 managers by client count", "top 2 tech
  // leads") wants the first N of the ranking, ties at the cutoff
  // shown rather than silently picking one tied holder.
  const topAt = meaningful.indexOf("top");
  // Hinglish mirror of the bottom form below: "sabse zyada
  // devices wale 2 manager" normalizes sabse/zyada to most and
  // carries the digit directly before the ranked noun. A size
  // superlative beside the digit is the same direction:
  // "teen sabse bade manager" / "three biggest managers" /
  // "largest 3 managers" normalize to biggest+digit+noun with
  // no most token (the number-first reorder drops sabse), so
  // biggest/largest count here too, and the ranked noun may
  // be any group noun, not only manager/city/client.
  const SLICE_NOUNS = ["manager", "managers", "city", "cities",
    "tech", "location", "locations", "client", "clients",
    "industry", "industries", "stack", "stacks", "standard",
    "standards", "framework", "frameworks", "compliance",
    "region", "regions", "province", "provinces"];
  const topN = topAt >= 0 && /^\d+$/.test(meaningful[topAt + 1] || "")
    ? Number(meaningful[topAt + 1])
    : meaningful.some((t) => ["most", "biggest", "largest"].includes(t))
      ? (() => {
          const i = meaningful.findIndex((t, j) => /^\d+$/.test(t) &&
            // A decimal threshold ("at least 1.5 clients")
            // tokenizes as "1 5 clients"; the fractional part
            // is never a slice size.
            !/^\d+$/.test(meaningful[j - 1] || "") &&
            SLICE_NOUNS.includes(meaningful[j + 1]));
          return i >= 0 ? Number(meaningful[i]) : null;
        })()
      : null;
  const topSlice = (ranking) => {
    if (!topN || ranking.length <= topN) return ranking;
    const cutoff = ranking[topN - 1].count;
    return ranking.filter((r, i) => i < topN || r.count === cutoff);
  };
  // Bottom-N ranking ("bottom 2 managers by devices", "last 2
  // managers by workload", Hinglish "sabse kam devices wale 2
  // manager") wants the first N of the ASCENDING ranking, ties
  // at the cutoff shown; before, the N was ignored and the
  // most/top headline answered a bottom ask. The Hinglish form
  // carries the digit directly before the ranked noun beside a
  // fewest/least/lowest word.
  const bottomAt = meaningful.findIndex((t, i) =>
    (t === "bottom" || t === "last") &&
    /^\d+$/.test(meaningful[i + 1] || "") &&
    // "in the last 30 days" is a window, never a bottom-30
    // slice (it flipped "top managers ... in the last 30
    // days" into a Bottom 30 headline).
    !(t === "last" && ["day", "days", "week", "weeks",
      "month", "months", "year", "years"]
      .includes(meaningful[i + 2])));
  const bottomN = bottomAt >= 0
    ? Number(meaningful[bottomAt + 1])
    // "teen sabse chhote manager" / "smallest 3 managers"
    // normalize to smallest+digit+noun with no fewest token,
    // mirroring biggest/largest in topN above.
    : meaningful.some((t) => ["fewest", "least", "lowest", "smallest"].includes(t))
      ? (() => {
          const i = meaningful.findIndex((t, j) => /^\d+$/.test(t) &&
            // A decimal threshold ("at least 1.5 clients")
            // tokenizes as "1 5 clients"; the fractional part
            // is never a slice size.
            !/^\d+$/.test(meaningful[j - 1] || "") &&
            SLICE_NOUNS.includes(meaningful[j + 1]));
          return i >= 0 ? Number(meaningful[i]) : null;
        })()
      : null;
  const bottomSlice = (ascending, valueOf) => {
    if (!bottomN || ascending.length <= bottomN) return ascending;
    const cutoff = valueOf(ascending[bottomN - 1]);
    return ascending.filter((r, i) =>
      i < bottomN || valueOf(r) === cutoff);
  };
  // Role footprint ranking ("which manager's clients have the most
  // users in total?", "tech lead with the most devices across their
  // clients") ranks holders by summed footprint, not client count;
  // the client-count rankings below must not also answer it.
  const roleFootprintMetric = meaningful.some((t) => ["devices", "device"].includes(t))
    ? "devices"
    : meaningful.some((t) => ["users", "user", "biggest", "largest", "smallest"].includes(t)) ? "users"
    // Bare "by ratio" holder asks rank by summed ratio below,
    // not by workload/client count. Bare by-share holder asks
    // rank by share of total devices the same way.
    : meaningful.some((t) => ["ratio", "ratios"].includes(t)) ||
        wantsBareShareRanking ? "devices" : null;
  const wantsRoleFootprintRanking = !stateGroupFootprintAsk &&
    roleFootprintMetric !== null &&
    (meaningful.some((t) => ["manager", "managers", "manages", "managed"].includes(t)) ||
      (meaningful.includes("tech") &&
        meaningful.some((t) => ["lead", "leads"].includes(t))));
  // Both-roles asks ("which person is both a manager and a tech
  // lead?") want the role-set intersection; before, the manager
  // list answered and the intersection was never stated.
  const wantsBothRoles = meaningful.includes("both") &&
    meaningful.some((t) => ["manager", "managers"].includes(t)) &&
    meaningful.includes("tech") &&
    meaningful.some((t) => ["lead", "leads"].includes(t));
  // Role-count asks ("how many managers are there?") want the
  // distinct-holder count, not the most-clients headline "many"
  // used to trigger.
  // Manager + tech-lead pair asks ("which manager and tech lead
  // pair work together most?") rank the pairings themselves;
  // before, a person card and token noise answered.
  const wantsRolePair =
    meaningful.some((t) => ["pair", "pairs", "together"].includes(t)) &&
    meaningful.some((t) => ["manager", "managers"].includes(t)) &&
    meaningful.includes("tech") &&
    meaningful.some((t) => ["lead", "leads"].includes(t));
  const wantsManagerCount = meaningful.includes("many") &&
    meaningful.some((t) => ["manager", "managers"].includes(t)) &&
    !meaningful.some((t) => ["most", "fewest", "least", "per", "each",
      "top", "workload", "workloads"].includes(t));
  // Bare holder roster ("clients kis ke paas kitne hain",
  // "clients kis kis ke paas hain", "who manages which
  // clients", "kaun kis client ko manage karta hai",
  // "clients per person", "har bande ke paas kitne
  // clients") names no role and no superlative, so it fell
  // to matched-record noise while "har manager ke kitne
  // clients" answered the roster. It is the same roster
  // ask with the holder left implicit (manager is the
  // default holder); metric/state/group words keep their
  // own paths ("which clients have many users" is a
  // footprint ask, not a roster).
  const wantsBareHolderRoster =
    meaningful.some((t) => ["clients", "client"].includes(t)) &&
    !meaningful.some((t) => ["tech", "lead", "leads", "users",
      "user", "devices", "device", "sites", "site", "facts",
      "fact", "relations", "relation", "questions", "question",
      "open", "tier", "tiers", "maturity", "status", "stale",
      "fresh", "missing", "attention", "verified", "unverified",
      "complete", "incomplete", "risk", "risky", "locations",
      "location", "cities", "city", "regions", "region",
      "industries", "industry", "stacks", "stack", "archetypes",
      "archetype", "standards", "standard", "compliance",
      "frameworks", "framework", "percentage", "percent",
      "proportion", "biggest", "largest", "smallest"].includes(t)) &&
    ((meaningful.includes("which") && meaningful.includes("many")) ||
      meaningful.filter((t) => t === "which").length >= 2 ||
      // Single-which form ("clients kis ke paas hain",
      // "kis ke paas clients hain", mixed-script "clients
      // किसके पास हैं") names no count word, so it fell to
      // matched-record noise; token-set guard keeps named
      // ("Lucia ke clients") and metric/state asks out.
      (meaningful.includes("which") &&
        meaningful.every((t) => ["clients", "client", "which",
          "who", "list", "all", "show", "give"].includes(t))) ||
      (meaningful.some((t) => ["per", "each"].includes(t)) &&
        meaningful.some((t) => ["person", "people"].includes(t))) ||
      (meaningful.some((t) => ["manages", "manage"].includes(t)) &&
        meaningful.includes("which")));
  // Workload without a role word ("workload kis kis ka
  // kitna hai", "har bande ka workload", "who has what
  // workload", "sabse zyada workload kis ka hai", bare
  // "workload") names no holder, so it answered totals
  // only or matched-record noise while "manager workload"
  // answered the roster. Manager is the default holder,
  // same as the bare roster; token-set guard keeps named
  // ("Lucia ka workload") and tech-lead forms out.
  const wantsWorkloadRoster =
    meaningful.some((t) => ["workload", "workloads"].includes(t)) &&
    meaningful.every((t) => ["workload", "workloads", "which",
      "many", "all", "person", "people", "who", "has", "what",
      "per", "each", "most", "fewest", "least", "list", "show",
      "give", "manager", "managers", "average", "median",
      "mean", "top", "bottom", "busy"].includes(t) ||
      ordinalLookup()[t] !== undefined);
  const wantsManagerRanking = !stateGroupAsk && !stateGroupFootprintAsk && !windowGroupShareAsk && !wantsOpenQuestionsGroup && !wantsBothRoles && !wantsRolePair && !wantsManagerCount && !wantsRoleFootprintRanking && (wantsWhoHasMostClients || wantsBareHolderRoster || wantsWorkloadRoster ||
    (meaningful.some((t) => ["manages", "managed", "manager", "managers"].includes(t)) &&
    // "managers by clients" / "clients by manager" (and the
    // wise form that normalizes onto it) is the same client-
    // count ranking "clients per manager" answers; by alone
    // never triggered it, so a stray matched record answered.
    // Footprint asks ("manager by devices") stay excluded by
    // wantsRoleFootprintRanking above.
    (meaningful.some((t) => ["most", "fewest", "least", "busiest", "many", "per", "each", "count", "counts", "top",
      "handle", "handles", "handling", "workload", "workloads"].includes(t)) ||
    // "by" is a stopword, so it never reaches meaningful;
    // read it off the raw tokens beside a clients subject.
    (tokens.includes("by") &&
      meaningful.some((t) => ["clients", "client"].includes(t))))));
  // Shared-role asks ("which clients share the same manager?", "clients
  // grouped by tech lead") want holders with 2+ clients grouped; token
  // search matched one stray record whose facts contain "same".
  const wantsSharedRole =
    meaningful.some((t) => ["share", "shared", "sharing", "same",
      "grouped", "group", "groups", "together"].includes(t));
  // Sharing BOTH roles ("clients that share the same manager and
  // the same tech lead") wants pair groups of 2+, not the manager
  // list alone that used to answer and drop the tech-lead half.
  const wantsSharedPair = !stateGroupAsk && !stateGroupFootprintAsk && !wantsRolePair && wantsSharedRole &&
    meaningful.some((t) => ["manager", "managers"].includes(t)) &&
    meaningful.includes("tech") &&
    meaningful.some((t) => ["lead", "leads"].includes(t));
  // "share of total devices" is a footprint share, not clients
  // sharing a holder; without this the shared-manager list
  // prefixed the share ranking answer.
  const wantsFootprintShare = wantsBareShareRanking ||
    (meaningful.includes("share") &&
    meaningful.some((t) => ["total", "devices", "device", "users",
      "user", "percentage", "percent", "proportion"].includes(t)));
  const wantsSharedManager = !stateGroupAsk && !stateGroupFootprintAsk && !windowGroupShareAsk && !wantsRolePair && !wantsSharedPair && !wantsFootprintShare && wantsSharedRole &&
    meaningful.some((t) => ["manager", "managers"].includes(t));
  const wantsSharedTechLead = !stateGroupAsk && !stateGroupFootprintAsk && !windowGroupShareAsk && !wantsRolePair && !wantsSharedPair && !wantsFootprintShare && wantsSharedRole &&
    meaningful.includes("tech") &&
    meaningful.some((t) => ["lead", "leads"].includes(t));
  // Record-age asks ("average age of records?", "median record age")
  // want ageDays statistics; token search led with an industry node.
  const wantsRecordAgeStats =
    meaningful.some((t) => ["age", "aged"].includes(t)) &&
    meaningful.some((t) => ["average", "mean", "median", "records",
      "record", "clients", "client"].includes(t)) &&
    !meaningful.some((t) => ["users", "user", "devices", "device"].includes(t));
  // "list managers" / "show managers" want the managers themselves with
  // their clients; token search trailed a stray record match instead.
  // Bare "managers clients" wants the same manager roster with
  // their clients; the clients token alone used to exclude it
  // and token search named one stray record. Token-set guard
  // keeps ranking/state/group forms on their own paths.
  const bareManagersClients =
    meaningful.some((t) => ["manager", "managers"].includes(t)) &&
    meaningful.some((t) => ["clients", "client", "records", "record"].includes(t)) &&
    meaningful.every((t) => ["manager", "managers", "clients", "client",
      "records", "record", "list", "total", "count", "counts", "many"].includes(t));
  const wantsManagerList =
    !wantsBothRoles && !wantsRolePair && !wantsManagerRanking && !wantsRoleFootprintRanking &&
    meaningful.some((t) => ["manager", "managers"].includes(t)) &&
    (bareManagersClients || wantsManagerCount || !meaningful.some((t) => ["clients", "client", "records", "record",
      "fresh", "stale", "missing", "questions", "question", "attention",
      "flagged", "verified", "unverified", "complete", "incomplete",
      "oldest", "newest", "changed", "changes", "change", "update",
      "updates"].includes(t)));
  // "list relations" / "what relation types exist?" want the relation
  // types with counts; the totals line alone never named them.
  const wantsRelationTypes =
    meaningful.some((t) => ["relations", "relation"].includes(t)) &&
    meaningful.some((t) => ["list", "all", "exist", "exists", "types",
      "type", "kinds", "kind", "many", "count", "counts"].includes(t));
  // "show me the graph" / "graph overview" / "status summary" want the
  // totals + domain breakdown already in parts, not a no-match.
  const wantsOverview =
    meaningful.some((t) => ["graph", "overview", "summary", "status",
      "everything", "know"].includes(t)) &&
    !meaningful.some((t) => ["manages", "managed", "manager", "managers",
      "missing", "questions", "question", "attention", "oldest", "newest",
      "changed", "changes", "change", "changelog"].includes(t));
  // "how old is the data?" / "when was this last updated?" want the
  // freshness span itself; token search matched every record or none.
  const wantsDataAge =
    (meaningful.includes("old") && meaningful.includes("data")) ||
    (meaningful.includes("last") && meaningful.some((t) => ["updated", "update"].includes(t))) ||
    meaningful.includes("freshness");
  // Negated / coverage asks ("which clients have no manager?", "do all
  // clients have a manager?", "who is not a manager?") are about edge
  // coverage, not token matches: token search named a random client or
  // the whole systems node. Client coverage needs a have/has or a
  // client word before the role word; "which manager has no clients"
  // (role word first) and "who is not a manager" ask the inverse.
  const negated = meaningful.some((t) => ["no", "not", "without"].includes(t));
  const coverageAsk = negated || meaningful.includes("missing") ||
    (meaningful.some((t) => ["all", "every"].includes(t)) && meaningful.includes("have"));
  const roleCoverage = [
    { type: "MANAGED_BY", noun: "manager", at: meaningful.findIndex((t) => ["manager", "managers"].includes(t)) },
    { type: "TECH_LEAD", noun: "tech lead", at: meaningful.includes("tech") && meaningful.some((t) => ["lead", "leads"].includes(t)) ? meaningful.indexOf("tech") : -1 }
  ].filter((r) => r.at >= 0 && coverageAsk);
  const clientAt = meaningful.findIndex((t) => ["clients", "client", "records", "record"].includes(t));
  const wantsClientCoverage = roleCoverage.filter((r) =>
    meaningful.some((t) => ["have", "has"].includes(t)) && (clientAt === -1 || clientAt < r.at) ||
    (clientAt >= 0 && clientAt < r.at));
  const wantsPeopleWithoutClients = !stateGroupAsk && roleCoverage.length > 0 && wantsClientCoverage.length === 0;
  // "which records are complete / incomplete?" wants records split by
  // missing-info reasons; "which clients are unverified?" wants the
  // never-verified queue. Token search matched fact words or nothing.
  // A state group footprint / total already answered above
  // ("complete managers by devices", "unverified devices
  // total"); the plain complete/unverified record list under
  // it, like the unscoped manager/tech-lead lists and the
  // per-client footprint ranking, buries the scoped answer.
  const wantsCompleteList = !stateGroupAsk && !stateGroupFootprintAsk && !wantsStateFootprintTotal && !wantsPercentage && !combinedStates && !wantsStateDifference && !verifiedCompletenessAsk && !(wantsLastVerified && completenessTarget) && meaningful.some((t) => ["complete", "incomplete"].includes(t));
  const wantsUnverifiedList = !stateGroupAsk && !stateGroupFootprintAsk && !wantsStateFootprintTotal && !wantsPercentage && !combinedStates && !wantsStateDifference && meaningful.includes("unverified");
  // Bare verified ask ("verified clients", "verified clients
  // total", "how many verified clients", Hinglish "kitne
  // verified clients hain") wants the verified roster/count
  // itself, mirroring the unverified list; before, token search
  // answered a generic matched list with no verified count.
  // Token-set guard keeps last-verified, window, group,
  // footprint and completeness forms on their own paths.
  const wantsVerifiedList = meaningful.includes("verified") &&
    meaningful.every((t) => ["verified", "clients", "client", "records",
      "record", "total", "count", "counts", "many", "number", "list",
      "give", "please", "kindly", "once", "just", "only"].includes(t));
  // Bare count ask ("clients count", "nodes count", "facts
  // count", "domains count", plain "count") wants the counts
  // themselves; before, the aggregate totals printed but the
  // answer was not exclusive, so token search trailed a generic
  // matched list and a stray industry card. Token-set guard
  // keeps state/group/ranking count forms on their own paths.
  // Grand-total forms ("grand total", "totals", "total count",
  // "overall count", "sum total") are the same bare count ask:
  // grand/totals were missing from the aggregate vocabulary, so
  // they answered no-match, and total/overall/sum beside count
  // trailed the generic matched list.
  // Combined/number forms are the same bare count ask: Hinglish
  // "sab mila ke" / "sab mila ke kitne clients" (all+combined
  // [+many+clients]) trailed a stray place card / client list,
  // "ginati batao" (count+give) trailed an industry card, and
  // "clients number" printed totals with no Counts line. The
  // token-set guard still keeps state/group/metric forms
  // ("total users", "managers total") on their own paths.
  const wantsBareCount =
    meaningful.some((t) => ["count", "counts", "total", "totals",
      "grand", "combined", "number"].includes(t)) &&
    meaningful.every((t) => ["count", "counts", "total", "totals",
      "grand", "overall", "sum", "combined", "together", "all",
      "many", "number", "give", "please", "kindly", "just",
      "only", "once", "clients", "client",
      "records", "record", "nodes", "node", "things", "thing",
      "facts", "fact", "domains", "domain"].includes(t));
  // "list tech leads" / "who are the tech leads?" want the TECH_LEAD
  // holders with their clients, like the manager list; totals alone and
  // a stray systems node never named them. Coverage asks ("no tech
  // lead") stay on the roleCoverage path above.
  const wantsTechLeadList =
    !wantsBothRoles && !wantsRolePair && !wantsRoleFootprintRanking &&
    meaningful.includes("tech") &&
    meaningful.some((t) => ["lead", "leads"].includes(t)) &&
    !roleCoverage.length && !wantsSharedTechLead &&
    !meaningful.some((t) => ["fresh", "stale", "missing", "questions",
      "question", "attention", "flagged", "verified", "unverified",
      "complete", "incomplete", "oldest",
      "newest", "changed", "changes",
      "change", "update", "updates"].includes(t));
  // "which client has the most facts/relations?" and "facts per client"
  // want clients ranked by size; token search trailed stray nodes.
  // "connections" is how the portal labels a node's edges, so "which
  // client has the most connections?" (and the Hinglish "sabse zyada
  // connections kis client ke hain?") ranks by the same edge count as
  // "most relations" instead of falling into token noise.
  const CONNECTION_WORDS = ["connections", "connection", "connected",
    "linked", "links", "related", "relationships", "relationship"];
  const clientSizeMetric = meaningful.some((t) => ["facts", "fact"].includes(t))
    ? "facts"
    : meaningful.some((t) => ["relations", "relation", ...CONNECTION_WORDS].includes(t)) ? "relations" : null;
  const clientSizeLabel = clientSizeMetric === "relations" &&
    meaningful.some((t) => CONNECTION_WORDS.includes(t)) ? "connections" : clientSizeMetric;
  const wantsClientSizeRanking =
    clientSizeMetric !== null &&
    meaningful.some((t) => ["clients", "client", "records", "record"].includes(t)) &&
    meaningful.some((t) => ["most", "fewest", "least", "per", "each"].includes(t)) &&
    !meaningful.some((t) => ["manager", "managers", "manages", "managed",
      "tech", "lead", "leads"].includes(t));
  // "which node / thing / person has the most connections?" ranks graph
  // nodes by degree (edges touching them); token search named people
  // whose facts contain "connections" instead of the hub itself. The
  // bare form ("who has the most connections?", Hinglish "sabse zyada
  // connections kis ke hain?") names no scope word either, so it ranks
  // nodes too; a client/record word keeps the client ranking above.
  const wantsNodeConnectionRanking =
    (meaningful.some((t) => CONNECTION_WORDS.includes(t))
      // "which person appears in most relations?" is the same
      // degree ranking scoped to people.
      || (meaningful.some((t) => ["person", "people"].includes(t))
        && meaningful.some((t) => ["relations", "relation"].includes(t)))) &&
    meaningful.some((t) => ["most", "fewest", "least", "per", "each"].includes(t)) &&
    !meaningful.some((t) => ["clients", "client", "records", "record",
      "manager", "managers", "manages", "managed", "tech", "lead",
      "leads"].includes(t));
  if (wantsRolePair) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const roleOf = (type) => new Map(edges
      .filter((e) => e?.type === type)
      .map((e) => [e.source, labelById.get(e.target) || String(e.target)]));
    const managers = roleOf("MANAGED_BY");
    const leads = roleOf("TECH_LEAD");
    const byPair = new Map();
    for (const [clientId, manager] of managers) {
      const lead = leads.get(clientId);
      if (!lead) continue;
      const key = `${manager} + ${lead}`;
      if (!byPair.has(key)) byPair.set(key, []);
      byPair.get(key).push(labelById.get(clientId) || clientId);
    }
    const pairs = [...byPair.entries()]
      .map(([pair, clients]) => ({ pair, count: clients.length, clients: clients.sort() }))
      .sort((a, b) => (b.count - a.count) || a.pair.localeCompare(b.pair));
    if (pairs.length) {
      const top = pairs.filter((r) => r.count === pairs[0].count);
      const headline = top.length > 1
        ? `Most clients together: tie between ${top.map((r) => r.pair).join(" and ")} (${pairs[0].count} each).`
        : `Most clients together: ${top[0].pair} (${top[0].count}).`;
      parts.push(`${headline} Manager + tech lead pairs (${pairs.length}): ${pairs.map((r) => `${r.pair} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
    } else {
      parts.push("No client has both a manager and a tech lead recorded, so no pairings exist yet.");
    }
  }
  if (wantsSharedPair) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const roleOf = (type) => new Map(edges
      .filter((e) => e?.type === type)
      .map((e) => [e.source, labelById.get(e.target) || String(e.target)]));
    const managers = roleOf("MANAGED_BY");
    const leads = roleOf("TECH_LEAD");
    const byPair = new Map();
    for (const [clientId, manager] of managers) {
      const lead = leads.get(clientId);
      if (!lead) continue;
      const key = `${manager} + ${lead}`;
      if (!byPair.has(key)) byPair.set(key, []);
      byPair.get(key).push(labelById.get(clientId) || clientId);
    }
    const shared = [...byPair.entries()]
      .map(([pair, clients]) => ({ pair, count: clients.length, clients: clients.sort() }))
      .filter((r) => r.count > 1)
      .sort((a, b) => (b.count - a.count) || a.pair.localeCompare(b.pair));
    parts.push(shared.length
      ? `Clients sharing both a manager and a tech lead: ${shared.map((r) => `${r.pair} (${r.count}): ${r.clients.join(", ")}`).join("; ")}.`
      : "No two clients share both the same manager and the same tech lead.");
  }
  let relationTypes = null;
  if (wantsRelationTypes) {
    const byType = new Map();
    for (const e of edges) {
      const type = String(e?.type || "UNTYPED");
      byType.set(type, (byType.get(type) || 0) + 1);
    }
    relationTypes = [...byType.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => (b.count - a.count) || a.type.localeCompare(b.type));
    parts.push(relationTypes.length
      ? `Relation types (${relationTypes.length}): ${relationTypes.map((r) => `${r.type} ${r.count}`).join(", ")}.`
      : "No relations in the graph yet.");
  }
  // Spread asks ("difference/gap/range between the busiest
  // and least busy manager", "busiest vs least busy") want
  // BOTH ends of the holder ranking plus the difference;
  // before, only the fewest headline answered (or matched-
  // record noise when no role noun carried the ranking).
  const wantsHolderSpread =
    (meaningful.some((t) => ["difference", "gap", "range",
      "spread"].includes(t)) ||
      (meaningful.includes("most") &&
        meaningful.some((t) => ["fewest", "least"].includes(t)))) &&
    !meaningful.some((t) => ["average", "mean", "median",
      "users", "user", "devices", "device", "sites", "site"]
      .includes(t));
  const spreadHeadline = (ranking, nameOf, noun) => {
    const topCount = ranking[0].count;
    const bottomCount = ranking[ranking.length - 1].count;
    const joinNames = (names) => names.length > 2
      ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
      : names.join(" and ");
    const top = ranking.filter((r) => r.count === topCount)
      .map(nameOf);
    const bottom = ranking.filter((r) => r.count === bottomCount)
      .map(nameOf);
    return `Workload spread per ${noun}: most ${joinNames(top)} ` +
      `(${topCount}${top.length > 1 ? " each" : ""}), fewest ` +
      `${joinNames(bottom)} (${bottomCount}` +
      `${bottom.length > 1 ? " each" : ""}), difference ` +
      `${topCount - bottomCount} client` +
      `${topCount - bottomCount === 1 ? "" : "s"}.`;
  };
  let managerRanking = null;
  if (wantsManagerRanking || wantsSharedManager || (wantsManagerList && !roleCoverage.length)) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const byManager = new Map();
    for (const e of edges) {
      if (e?.type !== "MANAGED_BY") continue;
      const manager = labelById.get(e.target) || String(e.target);
      if (!byManager.has(manager)) byManager.set(manager, []);
      byManager.get(manager).push({ id: e.source,
        label: labelById.get(e.source) || String(e.source) });
    }
    managerRanking = [...byManager.entries()]
      .map(([manager, entries]) => ({ manager, count: entries.length,
        clients: entries.map((c) => c.label).sort(),
        clientIds: entries.map((c) => c.id) }))
      .sort((a, b) => (b.count - a.count) || a.manager.localeCompare(b.manager));
    if (managerRanking.length && bottomN && wantsManagerRanking) {
      const ascending = [...managerRanking].sort((a, b) => (a.count - b.count) || a.manager.localeCompare(b.manager));
      const shown = bottomSlice(ascending, (r) => r.count);
      const tieNote = shown.length > bottomN
        ? ` (${shown.length} shown: tie at the cutoff)` : "";
      parts.push(`Bottom ${bottomN} managers by client count${tieNote}: ${shown.map((r) => `${r.manager} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
    } else if (managerRanking.length && topN && wantsManagerRanking) {
      const shown = topSlice(managerRanking);
      const tieNote = shown.length > topN
        ? ` (${shown.length} shown: tie at the cutoff)` : "";
      parts.push(`Top ${topN} managers by client count${tieNote}: ${shown.map((r) => `${r.manager} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
    } else if (managerRanking.length && wantsSharedManager && !wantsManagerRanking) {
      const shared = managerRanking.filter((r) => r.count > 1);
      parts.push(shared.length
        ? `Clients sharing a manager: ${shared.map((r) => `${r.manager} (${r.count}): ${r.clients.join(", ")}`).join("; ")}.`
        : "No two clients share a manager: every manager holds exactly one client.");
    } else if (managerRanking.length && wantsManagerList && !roleCoverage.length) {
      parts.push(`Managers (${managerRanking.length}): ${managerRanking.map((r) => `${r.manager} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
    } else if (managerRanking.length) {
      const wantsFewest = meaningful.some((t) => ["fewest", "least"].includes(t));
      const edgeCount = wantsFewest ? managerRanking[managerRanking.length - 1].count : managerRanking[0].count;
      const leaders = managerRanking.filter((r) => r.count === edgeCount).map((r) => r.manager);
      // Average/median workload ("average clients per manager")
      // wants the per-holder statistic, not the most-clients
      // headline "per" used to trigger.
      const roleStats = (ranking, noun, plural) => {
        const counts = ranking.map((r) => r.count).sort((a, b) => a - b);
        const totalClients = counts.reduce((sum, c) => sum + c, 0);
        const avg = Math.round((totalClients / counts.length) * 10) / 10;
        const mid = Math.floor(counts.length / 2);
        const med = counts.length % 2 ? counts[mid]
          : (counts[mid - 1] + counts[mid]) / 2;
        return meaningful.includes("median")
          ? `Median clients per ${noun}: ${med} (${totalClients} clients across ${counts.length} ${plural}, average ${avg}).`
          : `Average clients per ${noun}: ${avg} (${totalClients} clients across ${counts.length} ${plural}, median ${med}).`;
      };
      let headline = meaningful.some((t) => ["average", "mean", "median"].includes(t))
          && !meaningful.some((t) => ["most", "fewest", "least"].includes(t))
        ? roleStats(managerRanking, "manager", "managers")
        : wantsFewest
        ? `Fewest clients: ${leaders.join(" and ")} (${edgeCount} each).`
        : leaders.length > 1
          ? `Most clients: tie between ${leaders.join(" and ")} (${edgeCount} each).`
          : `Most clients: ${leaders[0]} (${edgeCount}).`;
      if (wantsHolderSpread &&
          meaningful.some((t) => ["manager", "managers"].includes(t))) {
        headline = spreadHeadline(managerRanking, (r) => r.manager,
          "manager");
      }
      if (wantsOverallPersonClients) {
        // Distinct clients per person across MANAGED_BY + TECH_LEAD:
        // a manager-only headline would drop a tied tech lead.
        const byPerson = new Map();
        for (const e of edges) {
          if (!["MANAGED_BY", "TECH_LEAD"].includes(e?.type)) continue;
          const holder = labelById.get(e.target) || String(e.target);
          if (!byPerson.has(holder)) byPerson.set(holder, new Set());
          byPerson.get(holder).add(e.source);
        }
        const overall = [...byPerson.entries()]
          .map(([holder, set]) => ({ holder, count: set.size }))
          .sort((a, b) => (b.count - a.count) || a.holder.localeCompare(b.holder));
        const topCount = wantsFewest
          ? overall[overall.length - 1].count : overall[0].count;
        const topHolders = overall.filter((r) => r.count === topCount)
          .map((r) => r.holder);
        const names = topHolders.length > 2
          ? `${topHolders.slice(0, -1).join(", ")} and ${topHolders[topHolders.length - 1]}`
          : topHolders.join(" and ");
        headline = wantsFewest
          ? `Fewest clients overall: ${names} (${topCount} each, managed + tech-led combined).`
          : topHolders.length > 1
            ? `Most clients overall: tie between ${names} (${topCount} each, managed + tech-led combined).`
            : `Most clients overall: ${names} (${topCount}, managed + tech-led combined).`;
        if (wantsHolderSpread) {
          headline = spreadHeadline(overall, (r) => r.holder,
            "person overall")
            .replace(/\.$/, " (managed + tech-led combined).");
        }
        // Ordinal busy asks ("second busiest person") want
        // that distinct level across both roles, not the
        // most-clients tie the bare form answers.
        const overallOrdWord = meaningful.find(
          (t) => ordinalLookup()[t] !== undefined);
        const overallOrd = overallOrdWord
          ? ordinalLookup()[overallOrdWord] : null;
        if (overallOrd && overallOrd > 1) {
          const ordered = wantsFewest ? [...overall].reverse() : overall;
          const levels = [...new Set(ordered.map((r) => r.count))];
          const word = overallOrdWord.replace(
            /^\d+(?:st|nd|rd|th)?/,
            (d) => ordinalWordFor(parseInt(d, 10)));
          const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
          if (overallOrd <= levels.length) {
            const level = levels[overallOrd - 1];
            const picks = ordered.filter((r) => r.count === level);
            const topNames = ordered
              .filter((r) => r.count === levels[0])
              .map((r) => r.holder);
            headline = `${capWord} distinct level by clients overall: ${picks.map((r) => r.holder).join(" and ")} (${level} client${level === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}, managed + tech-led combined; top level ${levels[0]} held by ${topNames.join(" and ")}).`;
          } else {
            headline = `${capWord} distinct level by clients overall: none, there are only ${levels.length} distinct levels (${levels.join(", ")}).`;
          }
        }
      }
      // Ordinal workload asks ("second manager by workload",
      // Hinglish "dusra manager workload mein") want that
      // distinct client-count level; before, the ordinal was
      // ignored and the most-clients tie answered.
      const WORKLOAD_ORDINALS = ordinalLookup();
      const workloadOrdWord = meaningful.find((t) => WORKLOAD_ORDINALS[t]);
      const workloadOrd = workloadOrdWord ? WORKLOAD_ORDINALS[workloadOrdWord] : null;
      // Reverse workload ("second last manager by workload",
      // bare "last manager by workload", Hinglish "dusra aakhri
      // manager workload mein") counts distinct client-count
      // levels up from the bottom; before, the bare ordinal
      // ranked from the top and "last" named the most-clients
      // tie instead of the lightest workload.
      const workloadReverse = reverseOrdinal(["manager", "managers"]);
      if (workloadReverse && !wantsOverallPersonClients) {
        const levels = [...new Set(managerRanking.map((r) => r.count))]
          .sort((a, b) => a - b);
        const label = reverseOrdinalLabel(workloadReverse);
        if (workloadReverse <= levels.length) {
          const level = levels[workloadReverse - 1];
          const picks = managerRanking.filter((r) => r.count === level);
          const bottomNames = managerRanking
            .filter((r) => r.count === levels[0]).map((r) => r.manager);
          headline = `${label} manager by workload: ${picks.map((r) => r.manager).join(" and ")} (${level} client${level === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}; bottom level ${levels[0]} held by ${bottomNames.join(" and ")}).`;
        } else {
          headline = `${label} manager by workload: none, there are only ${levels.length} distinct levels (${levels.join(", ")}).`;
        }
      } else if (workloadOrd && !wantsOverallPersonClients) {
        const ordered = wantsFewest ? [...managerRanking].reverse() : managerRanking;
        const levels = [...new Set(ordered.map((r) => r.count))];
        const word = workloadOrdWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (workloadOrd <= levels.length) {
          const level = levels[workloadOrd - 1];
          const picks = ordered.filter((r) => r.count === level);
          const topNames = ordered.filter((r) => r.count === levels[0])
            .map((r) => r.manager);
          headline = `${capWord} distinct level by clients per manager: ${picks.map((r) => r.manager).join(" and ")} (${level} client${level === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}; top level ${levels[0]} held by ${topNames.join(" and ")}).`;
        } else {
          headline = `${capWord} distinct level by clients per manager: none, there are only ${levels.length} distinct levels (${levels.join(", ")}).`;
        }
      }
      // Workload asks also want the weight behind the count:
      // a 1-client manager can carry more users/devices than
      // a 4-client one (Tom 187 users vs Harpreet 86), so the
      // roster alone reads as the whole workload.
      let workloadTotals = "";
      if (meaningful.some((t) => ["workload", "workloads"].includes(t))) {
        const footprintOf = (clientId) => {
          const node = nodes.find((n) => n?.id === clientId);
          for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
            const m = String(f?.text || "").match(
              /(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices across (\d[\d,]*)\s+site/);
            if (m) return { users: Number(m[1].replace(/,/g, "")),
              devices: Number(m[2].replace(/,/g, "")),
              sites: Number(m[3].replace(/,/g, "")) };
          }
          return { users: 0, devices: 0, sites: 0 };
        };
        workloadTotals = ` Workload totals per manager: ${managerRanking.map((r) => {
          const sum = r.clientIds.reduce((acc, id) => {
            const fp = footprintOf(id);
            return { users: acc.users + fp.users,
              devices: acc.devices + fp.devices,
              sites: acc.sites + fp.sites };
          }, { users: 0, devices: 0, sites: 0 });
          return `${r.manager} ${sum.users} users, ${sum.devices} devices, ${sum.sites} site${sum.sites === 1 ? "" : "s"}`;
        }).join("; ")}.`;
      }
      parts.push(`${headline} Clients per manager: ${managerRanking.map((r) => `${r.manager} ${r.count} (${r.clients.join(", ")})`).join("; ")}.${workloadTotals}`);
    } else {
      parts.push("No MANAGED_BY relations in the graph, so no managers are recorded.");
    }
  }
  let techLeadRanking = null;
  if (wantsTechLeadList || wantsSharedTechLead || wantsWhoHasMostClients) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const byLead = new Map();
    for (const e of edges) {
      if (e?.type !== "TECH_LEAD") continue;
      const lead = labelById.get(e.target) || String(e.target);
      if (!byLead.has(lead)) byLead.set(lead, { clients: [], clientIds: [] });
      byLead.get(lead).clients.push(labelById.get(e.source) || String(e.source));
      byLead.get(lead).clientIds.push(e.source);
    }
    techLeadRanking = [...byLead.entries()]
      .map(([lead, held]) => ({ lead, count: held.clients.length, clients: held.clients.sort(), clientIds: held.clientIds }))
      .sort((a, b) => (b.count - a.count) || a.lead.localeCompare(b.lead));
    if (techLeadRanking.length && bottomN && wantsTechLeadList) {
      const ascending = [...techLeadRanking].sort((a, b) => (a.count - b.count) || a.lead.localeCompare(b.lead));
      const shown = bottomSlice(ascending, (r) => r.count);
      const tieNote = shown.length > bottomN
        ? ` (${shown.length} shown: tie at the cutoff)` : "";
      parts.push(`Bottom ${bottomN} tech leads by client count${tieNote}: ${shown.map((r) => `${r.lead} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
    } else if (techLeadRanking.length && topN && wantsTechLeadList) {
      const shown = topSlice(techLeadRanking);
      const tieNote = shown.length > topN
        ? ` (${shown.length} shown: tie at the cutoff)` : "";
      parts.push(`Top ${topN} tech leads by client count${tieNote}: ${shown.map((r) => `${r.lead} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
    } else if (techLeadRanking.length && wantsSharedTechLead && !wantsTechLeadList) {
      const shared = techLeadRanking.filter((r) => r.count > 1);
      parts.push(shared.length
        ? `Clients sharing a tech lead: ${shared.map((r) => `${r.lead} (${r.count}): ${r.clients.join(", ")}`).join("; ")}.`
        : "No two clients share a tech lead: every tech lead holds exactly one client.");
    } else if (techLeadRanking.length) {
      const wantsFewest = meaningful.some((t) => ["fewest", "least"].includes(t));
      const wantsMost = meaningful.includes("most");
      let headline = "";
      if (meaningful.some((t) => ["average", "mean", "median"].includes(t))
        && !wantsMost && !wantsFewest) {
        const counts = techLeadRanking.map((r) => r.count).sort((a, b) => a - b);
        const totalClients = counts.reduce((sum, c) => sum + c, 0);
        const avg = Math.round((totalClients / counts.length) * 10) / 10;
        const mid = Math.floor(counts.length / 2);
        const med = counts.length % 2 ? counts[mid]
          : (counts[mid - 1] + counts[mid]) / 2;
        headline = meaningful.includes("median")
          ? `Median clients per tech lead: ${med} (${totalClients} clients across ${counts.length} tech leads, average ${avg}). `
          : `Average clients per tech lead: ${avg} (${totalClients} clients across ${counts.length} tech leads, median ${med}). `;
      }
      if ((wantsMost || wantsFewest) && !wantsOverallPersonClients) {
        const edgeCount = wantsFewest
          ? techLeadRanking[techLeadRanking.length - 1].count
          : techLeadRanking[0].count;
        const leaders = techLeadRanking.filter((r) => r.count === edgeCount).map((r) => r.lead);
        headline = wantsFewest
          ? `Fewest clients: ${leaders.join(" and ")} (${edgeCount} each). `
          : leaders.length > 1
            ? `Most clients: tie between ${leaders.join(" and ")} (${edgeCount} each). `
            : `Most clients: ${leaders[0]} (${edgeCount}). `;
      }
      if (wantsHolderSpread && meaningful.includes("tech") &&
          meaningful.some((t) => ["lead", "leads"].includes(t)) &&
          !wantsOverallPersonClients) {
        headline = `${spreadHeadline(techLeadRanking,
          (r) => r.lead, "tech lead")} `;
      }
      // Ordinal tech-lead workload, same distinct-level rule
      // as the manager workload branch above.
      const TL_WORKLOAD_ORDINALS = ordinalLookup();
      const tlOrdWord = meaningful.find((t) => TL_WORKLOAD_ORDINALS[t]);
      const tlOrd = tlOrdWord ? TL_WORKLOAD_ORDINALS[tlOrdWord] : null;
      // Reverse tech-lead workload, same bottom-up rule as the
      // manager workload branch above.
      const tlReverse = reverseOrdinal(["tech"]);
      if (tlReverse && !wantsOverallPersonClients) {
        const levels = [...new Set(techLeadRanking.map((r) => r.count))]
          .sort((a, b) => a - b);
        const label = reverseOrdinalLabel(tlReverse);
        if (tlReverse <= levels.length) {
          const level = levels[tlReverse - 1];
          const picks = techLeadRanking.filter((r) => r.count === level);
          const bottomNames = techLeadRanking
            .filter((r) => r.count === levels[0]).map((r) => r.lead);
          headline = `${label} tech lead by workload: ${picks.map((r) => r.lead).join(" and ")} (${level} client${level === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}; bottom level ${levels[0]} held by ${bottomNames.join(" and ")}). `;
        } else {
          headline = `${label} tech lead by workload: none, there are only ${levels.length} distinct levels (${levels.join(", ")}). `;
        }
      } else if (tlOrd && !wantsOverallPersonClients) {
        const ordered = wantsFewest ? [...techLeadRanking].reverse() : techLeadRanking;
        const levels = [...new Set(ordered.map((r) => r.count))];
        const word = tlOrdWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (tlOrd <= levels.length) {
          const level = levels[tlOrd - 1];
          const picks = ordered.filter((r) => r.count === level);
          const topNames = ordered.filter((r) => r.count === levels[0])
            .map((r) => r.lead);
          headline = `${capWord} distinct level by clients per tech lead: ${picks.map((r) => r.lead).join(" and ")} (${level} client${level === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}; top level ${levels[0]} held by ${topNames.join(" and ")}). `;
        } else {
          headline = `${capWord} distinct level by clients per tech lead: none, there are only ${levels.length} distinct levels (${levels.join(", ")}). `;
        }
      }
      // Workload asks also want the weight behind the count,
      // same as the manager branch above: Emily's 3 clients
      // carry more users than Yuki's 4 (254 vs 227), so the
      // roster alone reads as the whole workload.
      let tlWorkloadTotals = "";
      if (meaningful.some((t) => ["workload", "workloads"].includes(t))) {
        const footprintOf = (clientId) => {
          const node = nodes.find((n) => n?.id === clientId);
          for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
            const m = String(f?.text || "").match(
              /(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices across (\d[\d,]*)\s+site/);
            if (m) return { users: Number(m[1].replace(/,/g, "")),
              devices: Number(m[2].replace(/,/g, "")),
              sites: Number(m[3].replace(/,/g, "")) };
          }
          return { users: 0, devices: 0, sites: 0 };
        };
        tlWorkloadTotals = ` Workload totals per tech lead: ${techLeadRanking.map((r) => {
          const sum = r.clientIds.reduce((acc, id) => {
            const fp = footprintOf(id);
            return { users: acc.users + fp.users,
              devices: acc.devices + fp.devices,
              sites: acc.sites + fp.sites };
          }, { users: 0, devices: 0, sites: 0 });
          return `${r.lead} ${sum.users} users, ${sum.devices} devices, ${sum.sites} site${sum.sites === 1 ? "" : "s"}`;
        }).join("; ")}.`;
      }
      parts.push(`${headline}Tech leads (${techLeadRanking.length}): ${techLeadRanking.map((r) => `${r.lead} ${r.count} (${r.clients.join(", ")})`).join("; ")}.${tlWorkloadTotals}`);
    } else {
      parts.push("No TECH_LEAD relations in the graph, so no tech leads are recorded.");
    }
  }
  if (wantsBothRoles) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const holdersOf = (type) => {
      const byHolder = new Map();
      for (const e of edges) {
        if (e?.type !== type) continue;
        const holder = labelById.get(e.target) || String(e.target);
        if (!byHolder.has(holder)) byHolder.set(holder, []);
        byHolder.get(holder).push(labelById.get(e.source) || String(e.source));
      }
      return [...byHolder.entries()]
        .map(([holder, clients]) => ({ holder, count: clients.length, clients: clients.sort() }))
        .sort((a, b) => (b.count - a.count) || a.holder.localeCompare(b.holder));
    };
    const managers = holdersOf("MANAGED_BY");
    const techLeads = holdersOf("TECH_LEAD");
    const leadNames = new Set(techLeads.map((r) => r.holder));
    const both = managers.filter((r) => leadNames.has(r.holder));
    const peopleTotal = new Set([...managers, ...techLeads].map((r) => r.holder)).size;
    const fmt = (rows) => rows.map((r) => `${r.holder} ${r.count} (${r.clients.join(", ")})`).join("; ");
    parts.push(both.length
      ? `Both manager and tech lead (${both.length} of ${peopleTotal} people): ${both.map((r) => r.holder).join(", ")}. Managers (${managers.length}): ${fmt(managers)}. Tech leads (${techLeads.length}): ${fmt(techLeads)}.`
      : `Both manager and tech lead: nobody (0 of ${peopleTotal} people). No person holds both roles. Managers (${managers.length}): ${fmt(managers)}. Tech leads (${techLeads.length}): ${fmt(techLeads)}.`);
  }
  let clientSizeRanking = null;
  if (wantsClientSizeRanking && evaluatedRecords.length) {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    clientSizeRanking = evaluatedRecords.map((r) => {
      const node = nodeById.get(r.clientId);
      const count = clientSizeMetric === "facts"
        ? (Array.isArray(node?.facts) ? node.facts.length : 0)
        : edges.filter((e) => e?.source === r.clientId || e?.target === r.clientId).length;
      return { clientId: r.clientId, label: r.label, count };
    }).sort((a, b) => (b.count - a.count) || String(a.clientId).localeCompare(String(b.clientId)));
    const wantsFewest = meaningful.some((t) => ["fewest", "least"].includes(t));
    const edgeCount = wantsFewest
      ? clientSizeRanking[clientSizeRanking.length - 1].count
      : clientSizeRanking[0].count;
    const leaders = clientSizeRanking.filter((r) => r.count === edgeCount).map((r) => r.label);
    const sizeCounts = clientSizeRanking.map((r) => r.count).sort((a, b) => a - b);
    const sizeTotal = sizeCounts.reduce((sum, c) => sum + c, 0);
    const sizeAvg = Math.round((sizeTotal / sizeCounts.length) * 10) / 10;
    const sizeMid = Math.floor(sizeCounts.length / 2);
    const sizeMed = sizeCounts.length % 2 ? sizeCounts[sizeMid]
      : (sizeCounts[sizeMid - 1] + sizeCounts[sizeMid]) / 2;
    const headline = meaningful.some((t) => ["average", "mean", "median"].includes(t))
        && !meaningful.some((t) => ["most", "fewest", "least"].includes(t))
      ? meaningful.includes("median")
        ? `Median ${clientSizeLabel} per client: ${sizeMed} (${sizeTotal} ${clientSizeLabel} total across ${sizeCounts.length} clients, average ${sizeAvg}).`
        : `Average ${clientSizeLabel} per client: ${sizeAvg} (${sizeTotal} ${clientSizeLabel} total across ${sizeCounts.length} clients, median ${sizeMed}).`
      : wantsFewest
        ? `Fewest ${clientSizeLabel}: ${leaders.join(" and ")} (${edgeCount} each).`
        : leaders.length > 1
          ? `Most ${clientSizeLabel}: tie between ${leaders.join(" and ")} (${edgeCount} each).`
          : `Most ${clientSizeLabel}: ${leaders[0]} (${edgeCount}).`;
    parts.push(`${headline} ${clientSizeLabel[0].toUpperCase()}${clientSizeLabel.slice(1)} per client: ${clientSizeRanking.map((r) => `${r.label} ${r.count}`).join("; ")}.`);
  }
  let nodeConnectionRanking = null;
  if (wantsNodeConnectionRanking) {
    const degree = new Map();
    for (const e of edges) {
      if (!e?.source || !e?.target) continue;
      degree.set(e.source, (degree.get(e.source) || 0) + 1);
      degree.set(e.target, (degree.get(e.target) || 0) + 1);
    }
    const peopleOnly = meaningful.some((t) => ["person", "people"].includes(t));
    nodeConnectionRanking = nodes
      .filter((n) => n?.id && (!peopleOnly || n.domain === "people"))
      .map((n) => ({
        id: n.id,
        label: String(n.label || n.id),
        domain: n.domain || null,
        count: degree.get(n.id) || 0
      }))
      .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label));
    if (nodeConnectionRanking.length) {
      const wantsFewest = meaningful.some((t) => ["fewest", "least"].includes(t));
      const edgeCount = wantsFewest
        ? nodeConnectionRanking[nodeConnectionRanking.length - 1].count
        : nodeConnectionRanking[0].count;
      const leaders = nodeConnectionRanking
        .filter((r) => r.count === edgeCount).map((r) => r.label);
      const headline = wantsFewest
        ? `Fewest connections: ${leaders.join(" and ")} (${edgeCount} each).`
        : leaders.length > 1
          ? `Most connections: tie between ${leaders.join(" and ")} (${edgeCount} each).`
          : `Most connections: ${leaders[0]} (${edgeCount}).`;
      const noun = peopleOnly ? "person" : "node";
      parts.push(`${headline} Connections per ${noun}: ${nodeConnectionRanking.slice(0, 10).map((r) => `${r.label} ${r.count}`).join("; ")}.`);
    } else {
      parts.push("No nodes in the graph yet, so nothing has connections.");
    }
  }
  // Edge-group asks ("list locations", "which industry has most
  // clients?", "which stack is most common?", "list standards",
  // "compliance frameworks") group clients by that relation's target;
  // token search answered no-match or stray records. Exclusive.
  const EDGE_GROUPS = [
    { words: ["locations", "location", "cities", "city", "regions", "region"], type: "LOCATED_IN", label: "Locations", noun: "location" },
    // Province/state asks ("how many clients in each province?",
    // "clients by state", Hinglish "har prant mein kitne
    // clients?") group the same LOCATED_IN edges by the
    // province/state code after the comma in the place label
    // ("Metro Vancouver, BC" -> BC); before, "state" matched the
    // real-estate topic and "province" matched one stray record.
    { words: ["province", "provinces", "state", "states"], type: "LOCATED_IN", key: "PROVINCE", label: "Provinces/states", noun: "province/state",
      transform: (label) => (label.includes(",") ? label.split(",").pop().trim() : label) },
    { words: ["industries", "industry"], type: "IN_INDUSTRY", label: "Industries", noun: "industry" },
    { words: ["stacks", "stack", "archetypes", "archetype", "standards", "standard", "pattern", "patterns"], type: "RUNS_STACK", label: "Stacks", noun: "stack archetype" },
    { words: ["compliance", "frameworks", "framework"], type: "SUBJECT_TO", label: "Compliance frameworks", noun: "compliance framework" }
  ];
  const wantsEdgeGroups = stateGroupFootprintAsk ? [] : EDGE_GROUPS.filter((g) =>
    g.words.some((w) => meaningful.includes(w)) &&
    // "standard deviation of users" is a statistics ask, not a
    // stack-standard ask: the word "standard" alone must not pull
    // the RUNS_STACK group (and its group-footprint sums) into a
    // deviation question that names no stack word of its own.
    !(meaningful.includes("deviation") && g.type === "RUNS_STACK" &&
      !meaningful.some((t) => ["stack", "stacks", "archetype",
        "archetypes", "pattern", "patterns"].includes(t))) &&
    !meaningful.some((t) => ["manager", "managers", "manages", "managed",
      "tech", "lead", "leads", "fresh", "stale", "missing", "questions",
      "question", "attention", "oldest", "newest", "changed", "changes",
      "change", "update", "updates"].includes(t)));
  // Group footprint asks ("which city has the most users?",
  // "which stack pattern has the most users in total?", "which
  // industry has the most devices?", Hinglish "sabse zyada users
  // kis sheher mein hain?") rank the groups by summed footprint,
  // not client count; before, the client-count headline answered
  // a users/devices question. A bare group list with no metric
  // keeps the client-count answer below.
  const wantsGroupFootprint = wantsEdgeGroups.length > 0 &&
    (footprintMetricAsk !== null || wantsBareShareRanking ||
      meaningful.some((t) => ["ratio", "ratios"].includes(t)));
  const clientFootprintById = new Map();
  if (wantsGroupFootprint || wantsStateFootprintTotal ||
      stateGroupFootprintAsk) {
    for (const n of nodes) {
      if (typeof n?.id !== "string" || !n.id.startsWith("client-")) continue;
      for (const f of Array.isArray(n.facts) ? n.facts : []) {
        const m = String(f?.text || "").match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) {
          const users = Number(m[1].replace(/,/g, ""));
          const devices = Number(m[2].replace(/,/g, ""));
          clientFootprintById.set(n.id, { users, devices,
            "users+devices": users + devices });
          break;
        }
      }
    }
  }
  if (wantsStateFootprintTotal && evaluatedRecords.length) {
    const inState = evaluatedRecords.filter((r) =>
      clientInStateGroup(stateFootprintTotalState, r));
    const label = stateGroupLabel(stateFootprintTotalState);
    const metric = footprintMetricAsk;
    const sum = inState.reduce((acc, r) =>
      acc + (clientFootprintById.get(r.clientId)?.[metric] || 0), 0);
    const breakdown = inState.length
      ? ` (${inState.map((r) => `${r.label} ${clientFootprintById.get(r.clientId)?.[metric] || 0}`).join("; ")})`
      : "";
    const fleetTotal = evaluatedRecords.reduce((acc, r) =>
      acc + (clientFootprintById.get(r.clientId)?.[metric] || 0), 0);
    const sharePart = meaningful.some((t) =>
      ["share", "percentage", "percent", "proportion"].includes(t))
      ? ` That is ${sharePercent(sum, fleetTotal)} of all ${metric} (${sum} of ${fleetTotal} ${metric} across ${evaluatedRecords.length} clients).`
      : "";
    // Average/median beside the state total ("stale average
    // devices share") states the per-client figure over that
    // state pool, mirroring the person/target forms; an empty
    // pool says there is no average to report, never a figure
    // over zero clients.
    const wantsStateAverage = meaningful.some((t) =>
      ["average", "mean", "avg"].includes(t));
    const wantsStateMedian = meaningful.includes("median");
    let statPart = "";
    if (wantsStateAverage || wantsStateMedian) {
      if (!inState.length) {
        statPart = ` No ${wantsStateAverage ? "average" : "median"} ${metric} to report across those 0 clients: none in that set.`;
      } else {
        const values = inState.map((r) =>
          clientFootprintById.get(r.clientId)?.[metric] || 0)
          .sort((a, b) => a - b);
        const average = (Math.round((sum / inState.length) * 10) / 10).toFixed(1);
        const median = inState.length % 2
          ? values[(inState.length - 1) / 2]
          : (values[inState.length / 2 - 1] + values[inState.length / 2]) / 2;
        statPart = wantsStateAverage && wantsStateMedian
          ? ` Average ${metric} across those ${inState.length} clients: ${average} per client, median ${median}.`
          : wantsStateAverage
            ? ` Average ${metric} across those ${inState.length} clients: ${average} per client.`
            : ` Median ${metric} across those ${inState.length} clients: ${median} per client.`;
      }
    }
    parts.push((inState.length
      ? `Total ${metric} across ${label} clients: ${sum} ${metric} total across ${inState.length} client${inState.length === 1 ? "" : "s"}${breakdown}.`
      : `Total ${metric} across ${label} clients: 0 ${metric} (no ${label} clients).`)
      + sharePart + statPart);
  }
  if (stateGroupFootprintAsk && evaluatedRecords.length) {
    const state = aggregateStates || flaggedGroupState ||
      verifiedGroupState;
    const stateLabel = stateGroupLabel(state);
    const metric = footprintMetricAsk;
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const recordById = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    const byGroup = new Map();
    for (const e of edges) {
      if (e?.type !== stateGroupFootprintAsk.type) continue;
      const rawTarget = labelById.get(e.target) || String(e.target);
      const target = stateGroupFootprintAsk.transform
        ? stateGroupFootprintAsk.transform(rawTarget) : rawTarget;
      if (!byGroup.has(target)) byGroup.set(target, []);
      byGroup.get(target).push(e.source);
    }
    const rows = [...byGroup.entries()].map(([name, ids]) => {
      const inState = ids.filter((id) =>
        clientInStateGroup(state, recordById.get(id)));
      const sum = inState.reduce((acc, id) =>
        acc + (clientFootprintById.get(id)?.[metric] || 0), 0);
      return { name, total: ids.length, count: inState.length, sum,
        ids: inState,
        avg: inState.length ? sum / inState.length : 0,
        clients: inState.map((id) => labelById.get(id) || id).sort() };
    });
    const byAverage = meaningful.some((t) =>
      ["average", "avg"].includes(t));
    const wantsFewest = meaningful.some((t) =>
      ["fewest", "least", "lowest"].includes(t));
    const value = (r) => byAverage ? r.avg : r.sum;
    rows.sort((a, b) => (value(b) - value(a)) ||
      (b.count - a.count) || a.name.localeCompare(b.name));
    if (rows.length) {
      const fmtAvg = (v) => `${Math.round(v * 10) / 10}`;
      const edge = wantsFewest ? rows[rows.length - 1] : rows[0];
      const leaders = rows.filter((r) => value(r) === value(edge));
      const leaderText = leaders.map((r) => r.name).join(" and ");
      const clientWord = (n) => `${n} ${stateLabel} client${n === 1 ? "" : "s"}`;
      // Share form: each group's slice of the whole state-set
      // footprint, one decimal like every other share answer.
      // The denominator is the state pool itself, not the sum of
      // group sums: compliance is multi-assignment (4 clients
      // under 2 frameworks each, 6 under none), and dividing by
      // the 618 assignment-users hid the unassigned clients
      // behind shares of a fabricated total, the same trap the
      // open-questions compliance share had. For
      // one-group-per-client kinds the two totals agree.
      const statePool = evaluatedRecords.filter((r) =>
        clientInStateGroup(state, r));
      const stateTotal = statePool.reduce((acc, r) =>
        acc + (clientFootprintById.get(r.clientId)?.[metric] || 0), 0);
      const assignedIds = new Set(rows.flatMap((r) => r.ids));
      const assignments = rows.reduce((sum, r) => sum + r.count, 0);
      const unassigned = statePool.length - assignedIds.size;
      const shareNote = unassigned > 0 ||
          assignments !== assignedIds.size
        ? ` (${unassigned} of ${statePool.length} ${stateLabel} clients have no ${stateGroupFootprintAsk.noun} recorded${assignments !== assignedIds.size ? `, and ${assignedIds.size} clients sit under ${assignments} ${stateGroupFootprintAsk.plural} between them` : ""}, so shares are of all ${stateTotal} ${metric} in ${stateLabel} clients and need not sum to 100%)`
        : "";
      const wantsShare = !byAverage && meaningful.some((t) =>
        ["share", "percentage", "percent", "proportion",
          "fraction"].includes(t));
      const shareOf = (r) => stateTotal > 0
        ? `${(Math.round((r.sum / stateTotal) * 1000) / 10).toFixed(1)}%`
        : "undefined";
      // Ordinal form: that distinct level in the group sums,
      // ties at the level named together, like every other
      // ordinal branch; before, list position picked inside a
      // tie and a tied pair read as two different ranks.
      const GROUP_ORDINALS = ordinalLookup();
      const ordinalWord = meaningful.find((t) => GROUP_ORDINALS[t]);
      const ordinal = ordinalWord ? GROUP_ORDINALS[ordinalWord] : null;
      const ranked = wantsFewest ? [...rows].reverse() : rows;
      const ordinalLevels = [...new Set(ranked.map(value))];
      const ordinalPick = ordinal && ordinal <= ordinalLevels.length
        ? ranked.find((r) => value(r) === ordinalLevels[ordinal - 1])
        : null;
      const ordinalLeaders = ordinalPick
        ? ranked.filter((r) => value(r) === value(ordinalPick)) : [];
      const ordinalHeadline = ordinal
        ? (() => {
            const word = ordinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)));
            const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
            if (!ordinalPick) {
              return `${capWord} ${stateGroupFootprintAsk.noun} by ${metric} in ${stateLabel} clients: none, there are only ${ordinalLevels.length} distinct levels (${ordinalLevels.join(", ")}).`;
            }
            const names = ordinalLeaders.map((r) => r.name).join(" and ");
            return `${capWord} ${stateGroupFootprintAsk.noun} by ${metric} in ${stateLabel} clients: ${names} (${ordinalPick.sum} ${metric} across ${clientWord(ordinalPick.count)}${ordinalLeaders.length > 1 ? " each" : ""}, rank ${ordinal} of ${rows.length} ${stateGroupFootprintAsk.plural}).`;
          })()
        : null;
      const allAssignedIds = new Set(
        [...byGroup.values()].flat());
      const allAssignments = rows.reduce((sum, r) => sum + r.total, 0);
      const allUnassigned = evaluatedRecords.length -
        allAssignedIds.size;
      const emptyPoolNote = allUnassigned > 0 ||
          allAssignments !== allAssignedIds.size
        ? ` (${allUnassigned} of ${evaluatedRecords.length} clients have no ${stateGroupFootprintAsk.noun} recorded${allAssignments !== allAssignedIds.size ? `, and ${allAssignedIds.size} clients sit under ${allAssignments} ${stateGroupFootprintAsk.plural} between them` : ""})`
        : "";
      const shareHeadline = wantsShare
        ? stateTotal > 0
          ? `Share of ${metric} in ${stateLabel} clients by ${stateGroupFootprintAsk.noun}: ${rows.map((r) => `${r.name} ${shareOf(r)} (${r.sum} of ${stateTotal} ${metric})`).join("; ")}${shareNote}.`
          : `Share of ${metric} in ${stateLabel} clients by ${stateGroupFootprintAsk.noun}: no ${stateLabel} clients, so the share is undefined for every ${stateGroupFootprintAsk.noun} (0 of 0 ${metric})${emptyPoolNote}.`
        : null;
      const headline = ordinalHeadline || shareHeadline || (byAverage
        ? leaders.length > 1
          ? `${wantsFewest ? "Lowest" : "Highest"} average ${metric} per ${stateLabel} client by ${stateGroupFootprintAsk.noun}: tie between ${leaderText} (${fmtAvg(edge.avg)} ${metric} per client each).`
          : `${wantsFewest ? "Lowest" : "Highest"} average ${metric} per ${stateLabel} client by ${stateGroupFootprintAsk.noun}: ${leaderText} (${fmtAvg(edge.avg)} ${metric} per client, ${edge.sum} ${metric} across ${clientWord(edge.count)}).`
        : wantsFewest
          ? `Fewest ${metric} in ${stateLabel} clients by ${stateGroupFootprintAsk.noun}: ${leaderText} (${edge.sum} ${metric} each).`
          : leaders.length > 1
            ? `Most ${metric} in ${stateLabel} clients by ${stateGroupFootprintAsk.noun}: tie between ${leaderText} (${edge.sum} ${metric} each).`
            : `Most ${metric} in ${stateLabel} clients by ${stateGroupFootprintAsk.noun}: ${leaderText} (${edge.sum} ${metric} across ${clientWord(edge.count)}).`);
      parts.push(`${headline} ${metric[0].toUpperCase()}${metric.slice(1)} in ${stateLabel} clients per ${stateGroupFootprintAsk.noun}: ${rows.map((r) => `${r.name} ${r.sum} ${metric} (${wantsShare ? `${shareOf(r)} of ${stateTotal} ${metric}, ` : ""}${clientWord(r.count)}${byAverage ? `, average ${fmtAvg(r.avg)} per client` : ""}${r.clients.length ? `: ${r.clients.join(", ")}` : ""})`).join("; ")}.`);
    }
  }
  const edgeGroupRankings = {};
  for (const group of wantsEdgeGroups) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const byTarget = new Map();
    for (const e of edges) {
      if (e?.type !== group.type) continue;
      const rawTarget = labelById.get(e.target) || String(e.target);
      const target = group.transform ? group.transform(rawTarget) : rawTarget;
      if (!byTarget.has(target)) byTarget.set(target, []);
      byTarget.get(target).push(labelById.get(e.source) || String(e.source));
    }
    const ranking = [...byTarget.entries()]
      .map(([name, clients]) => ({ name, count: clients.length, clients: clients.sort() }))
      .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name));
    edgeGroupRankings[group.key || group.type] = ranking;
    if (!ranking.length) {
      parts.push(`No ${group.type} relations in the graph, so no ${group.label.toLowerCase()} are recorded.`);
      continue;
    }
    if (wantsGroupFootprint) {
      const metric = footprintMetricAsk || "devices";
      const sums = [...byTarget.entries()].map(([name, clients]) => {
        const rows = clients.map((label) => {
          const id = nodes.find((n) => String(n.label || n.id) === label)?.id;
          return { label, id, count: clientFootprintById.get(id)?.[metric] || 0 };
        }).sort((a, b) => a.label.localeCompare(b.label));
        return { name, rows,
          sum: rows.reduce((acc, r) => acc + r.count, 0) };
      }).sort((a, b) => (b.sum - a.sum) || a.name.localeCompare(b.name));
      // Group ratio asks ("which city has the highest devices
      // per user ratio?", "lowest users per device by stack")
      // divide each group's summed footprint; before, naming
      // both metrics read as the combined users+devices sum and
      // the ratio asked for never appeared. First metric named
      // is the numerator, same as the per-client ratio path.
      const groupRatioMatch = cleanQ.toLowerCase()
        .match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
      const groupMetricOrder = meaningful.filter((t) =>
        ["users", "user", "devices", "device"].includes(t))
        .map((t) => t.startsWith("device") ? "devices" : "users");
      const groupRatioPair = groupRatioMatch
          && groupRatioMatch[1][0] !== groupRatioMatch[2][0]
        ? { num: groupRatioMatch[1].startsWith("device") ? "devices" : "users",
            den: groupRatioMatch[2].startsWith("device") ? "devices" : "users" }
        : meaningful.some((t) => ["ratio", "ratios"].includes(t)) &&
            groupMetricOrder.includes("devices") &&
            groupMetricOrder.includes("users")
          ? { num: groupMetricOrder[0],
              den: groupMetricOrder[0] === "devices" ? "users" : "devices" }
          // Bare "by ratio" ("second last city by ratio") names
          // neither metric; the footprint ratio convention is
          // devices per user, same default as the holder path.
          : meaningful.some((t) => ["ratio", "ratios"].includes(t))
            ? { num: "devices", den: "users" }
            : null;
      if (groupRatioPair) {
        const fmtRatio = (v) => (Math.round(v * 100) / 100).toFixed(2);
        const ratioRows = [...byTarget.entries()].map(([name, clients]) => {
          const rows = clients.map((label) => {
            const id = nodes.find((n) =>
              String(n.label || n.id) === label)?.id;
            return clientFootprintById.get(id) || { users: 0, devices: 0 };
          });
          const numTotal = rows.reduce((acc, r) =>
            acc + (r[groupRatioPair.num] || 0), 0);
          const denTotal = rows.reduce((acc, r) =>
            acc + (r[groupRatioPair.den] || 0), 0);
          return { name, clients: clients.length, numTotal, denTotal,
            ratio: denTotal > 0 ? numTotal / denTotal : null };
        }).filter((r) => r.ratio !== null)
          .sort((a, b) => (b.ratio - a.ratio)
            || a.name.localeCompare(b.name));
        if (ratioRows.length) {
          const wantsLowestRatio = meaningful.some((t) =>
            ["fewest", "least", "smallest", "lowest"].includes(t));
          const ordered = wantsLowestRatio
            ? [...ratioRows].reverse() : ratioRows;
          const lead = ordered[0];
          const unit = `${groupRatioPair.num} per ${groupRatioPair.den === "users" ? "user" : "device"}`;
          // Ordinal group-ratio asks ("second city by devices
          // per user ratio") want that distinct ratio level;
          // before, the ordinal was ignored and the highest
          // headline answered a second-place ask.
          const RATIO_ORDINALS = ordinalLookup();
          const ratioOrdinalWord = meaningful.find((t) => RATIO_ORDINALS[t]);
          const ratioOrdinal = ratioOrdinalWord
            ? RATIO_ORDINALS[ratioOrdinalWord] : null;
          let ratioHeadline = `${wantsLowestRatio ? "Lowest" : "Highest"} ${unit} ratio by ${group.noun}: ${lead.name} (${fmtRatio(lead.ratio)} ${unit}, ${lead.numTotal} ${groupRatioPair.num} / ${lead.denTotal} ${groupRatioPair.den} across ${lead.clients} client${lead.clients === 1 ? "" : "s"}).`;
          // Reverse group-ratio ("second last city by ratio")
          // counts distinct levels up from the bottom; before,
          // the bare ordinal ranked from the top.
          const groupRatioReverse = reverseOrdinal(group.words);
          if (groupRatioReverse) {
            const levels = [...new Set(ratioRows.map((r) =>
              Math.round(r.ratio * 1e9) / 1e9))].sort((a, b) => a - b);
            const label = reverseOrdinalLabel(groupRatioReverse);
            if (groupRatioReverse <= levels.length) {
              const level = levels[groupRatioReverse - 1];
              const picks = ratioRows.filter((r) =>
                Math.abs(r.ratio - level) < 1e-9);
              const bottomNames = ratioRows.filter((r) =>
                Math.abs(r.ratio - levels[0]) < 1e-9).map((r) => r.name);
              ratioHeadline = `${label} ${group.noun} by ${unit} ratio: ${picks.map((r) => r.name).join(" and ")} (${fmtRatio(level)} ${unit}${picks.length > 1 ? " each" : `, ${picks[0].numTotal} ${groupRatioPair.num} / ${picks[0].denTotal} ${groupRatioPair.den} across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}`}; bottom level ${fmtRatio(levels[0])} held by ${bottomNames.join(" and ")}).`;
            } else {
              ratioHeadline = `${label} ${group.noun} by ${unit} ratio: none, there are only ${levels.length} distinct levels (${levels.map(fmtRatio).join(", ")}).`;
            }
          } else if (ratioOrdinal) {
            const levels = [...new Set(ordered.map((r) =>
              Math.round(r.ratio * 1e9) / 1e9))];
            const word = ratioOrdinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)));
            const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
            if (ratioOrdinal <= levels.length) {
              const level = levels[ratioOrdinal - 1];
              const picks = ordered.filter((r) =>
                Math.abs(r.ratio - level) < 1e-9);
              const topNames = ordered.filter((r) =>
                Math.abs(r.ratio - levels[0]) < 1e-9).map((r) => r.name);
              ratioHeadline = `${capWord} distinct level by ${unit} ratio per ${group.noun}: ${picks.map((r) => r.name).join(" and ")} (${fmtRatio(level)} ${unit}${picks.length > 1 ? " each" : `, ${picks[0].numTotal} ${groupRatioPair.num} / ${picks[0].denTotal} ${groupRatioPair.den} across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}`}; top level ${fmtRatio(levels[0])} held by ${topNames.join(" and ")}).`;
            } else {
              ratioHeadline = `${capWord} distinct level by ${unit} ratio per ${group.noun}: none, there are only ${levels.length} distinct levels (${levels.map(fmtRatio).join(", ")}).`;
            }
          } else if (topN || bottomN) {
            // Top/bottom-N group-ratio slice ("top 2 cities by
            // devices per user ratio", "bottom 2 stacks by
            // ratio") wants that slice, ties at the cutoff
            // shown; before, the N and direction were ignored
            // and the highest headline answered a bottom ask.
            const n = bottomN || topN;
            const ranked = bottomN
              ? [...ratioRows].sort((a, b) => (a.ratio - b.ratio) ||
                  a.name.localeCompare(b.name))
              : ratioRows;
            const shown = ranked.length <= n ? ranked
              : ranked.filter((r, i) => i < n ||
                  Math.abs(r.ratio - ranked[n - 1].ratio) < 1e-9);
            const tieNote = shown.length > n
              ? ` (${shown.length} shown: tie at the cutoff)` : "";
            ratioHeadline = `${bottomN ? "Bottom" : "Top"} ${n} ${group.label.toLowerCase()} by ${unit} ratio${tieNote}: ${shown.map((r) => `${r.name} ${fmtRatio(r.ratio)} (${r.numTotal} ${groupRatioPair.num}, ${r.denTotal} ${groupRatioPair.den}, ${r.clients} client${r.clients === 1 ? "" : "s"})`).join("; ")}.`;
          }
          parts.push(`${ratioHeadline} ${group.label} by ${unit} ratio: ${ordered.map((r) => `${r.name} ${fmtRatio(r.ratio)} (${r.numTotal} ${groupRatioPair.num}, ${r.denTotal} ${groupRatioPair.den}, ${r.clients} client${r.clients === 1 ? "" : "s"})`).join("; ")}.`);
          continue;
        }
      }
      const wantsFewestSum = meaningful.some((t) =>
        ["fewest", "least", "smallest", "lowest"].includes(t));
      const wantsMostSum = meaningful.some((t) =>
        ["most", "biggest", "largest", "busiest", "highest", "top"].includes(t));
      // Group average asks ("second city by average devices?",
      // "which stack has the highest average users?") rank by
      // per-client average, like the role-footprint branch;
      // before, "average" was ignored here and the total ranking
      // answered (Calgary named second city when it holds the
      // top average, 169, and Metro Vancouver is second at 99).
      const wantsGroupAverage = meaningful.some((t) =>
        ["average", "mean"].includes(t));
      // Group median asks ("clients by city median devices")
      // state each group's median in the list, like the average
      // form; before, only totals answered.
      const wantsGroupMedian = meaningful.includes("median");
      for (const r of sums) {
        r.average = Math.round((r.sum / r.rows.length) * 10) / 10;
        const sorted = r.rows.map((c) => c.count).sort((a, b) => a - b);
        r.median = r.rows.length % 2
          ? sorted[(r.rows.length - 1) / 2]
          : (sorted[r.rows.length / 2 - 1] + sorted[r.rows.length / 2]) / 2;
      }
      const groupValue = (r) => wantsGroupAverage ? r.average : r.sum;
      const rankedSums = [...sums].sort((a, b) =>
        (groupValue(b) - groupValue(a)) || a.name.localeCompare(b.name));
      // Group share denominator is the footprint total across
      // ALL clients, never the sum of group sums: compliance
      // is multi-assignment (framework sums total 908 devices
      // against 863 real, 4 clients under 2 frameworks each),
      // so a group-sum denominator fabricates a total and
      // every share under it is wrong. Partition groups
      // (city/industry/stack) sum to the same total, so their
      // percentages do not move.
      const groupShareTotal = [...clientFootprintById.values()]
        .reduce((acc, r) => acc + (r[metric] || 0), 0);
      const wantsGroupShare = !wantsGroupAverage &&
        meaningful.some((t) => ["share", "percentage", "percent",
          "proportion"].includes(t)) && groupShareTotal > 0;
      const groupSharePct = (v) =>
        `${(Math.round((v / groupShareTotal) * 1000) / 10).toFixed(1)}% of all ${metric}`;
      // Combined slice share counts each client once: the
      // bottom 2 compliance frameworks are the same client
      // (CL-004, 62 devices), so "124 of 908 combined" double
      // counted the client over a fabricated total; distinct
      // combined is 62 of 863.
      const combinedSlice = (groups) => {
        const ids = new Set(groups.flatMap((r) =>
          r.rows.map((c) => c.id).filter(Boolean)));
        const distinct = [...ids].reduce((acc, id) =>
          acc + (clientFootprintById.get(id)?.[metric] || 0), 0);
        const groupSum = groups.reduce((acc, r) => acc + r.sum, 0);
        return { distinct, overlap: distinct < groupSum };
      };
      // Ordinal group asks ("second largest city by total
      // users?", Hinglish "dusra sabse bada sheher users ke
      // hisaab se") want that distinct level, ties named
      // together, like every other ordinal branch; before,
      // list position picked one of a tied pair (fourth and
      // fifth compliance framework both 62 devices, PCI named
      // fourth and PIPEDA fifth as if they differed).
      const GROUP_ORDINALS = ordinalLookup();
      const groupOrdinalWord = meaningful.find((t) => GROUP_ORDINALS[t]);
      const groupOrdinal = groupOrdinalWord ? GROUP_ORDINALS[groupOrdinalWord] : null;
      const groupReverse = reverseOrdinal(group.words);
      let headline = "";
      // Threshold group asks ("cities with more than 100
      // users", "stacks with fewer than 50 devices", Hinglish
      // "100 se zyada users wale sheher", "50 se kam devices
      // wale sheher", "kam se kam 100 users wale sheher") want
      // the groups whose summed footprint passes the
      // comparison; before, the threshold was dropped and the
      // full ranking (or a most/fewest headline, zyada/kam
      // normalizing to most/fewest) answered with no filter
      // stated. Hinglish forms parse on the raw question like
      // the client threshold patterns.
      // Ordinal/reverse beside a threshold ("second city with
      // more than 250 users", "dusra sheher 250 se zyada
      // users") ranks within the passing groups only; before,
      // the gate below dropped the threshold entirely and the
      // unfiltered second place answered (Calgary 207 named
      // for a >250 ask only Metro Vancouver passes).
      const groupThresholdRaw = !wantsGroupAverage && !wantsGroupMedian
        ? cleanQ.toLowerCase() : "";
      const groupThresholdEn = groupThresholdRaw.match(
        /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
      const groupThresholdHi = groupThresholdEn ? null
        : groupThresholdRaw.match(
          /(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/)
          || groupThresholdRaw.match(
            /\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
      const groupThreshold = groupThresholdEn
        ? { phrase: groupThresholdEn[1], value: groupThresholdEn[2],
            metricWord: groupThresholdEn[3] }
        : groupThresholdHi
          ? (/^\d/.test(groupThresholdHi[1])
            ? { phrase: groupThresholdHi[2] === "kam" ? "fewer than" : "more than",
                value: groupThresholdHi[1], metricWord: groupThresholdHi[3] }
            : { phrase: groupThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                value: groupThresholdHi[2], metricWord: groupThresholdHi[3] })
          : null;
      const groupFilter = groupThreshold
        && groupThreshold.metricWord.startsWith(metric.slice(0, -1))
        ? (() => {
            const phrase = groupThreshold.phrase;
            const n = Number(groupThreshold.value.replace(/,/g, ""));
            const passes = (v) => phrase === "exactly" ? v === n
              : ["more than", "greater than", "over", "above"].includes(phrase) ? v > n
              : phrase === "at least" ? v >= n
              : phrase === "at most" ? v <= n : v < n;
            return { phrase, n, passes,
              pool: rankedSums.filter((r) => passes(r.sum)) };
          })()
        : null;
      const groupThrNote = groupFilter
        ? ` with ${groupFilter.phrase} ${groupFilter.n} ${metric}` : "";
      if (groupFilter && !groupOrdinal && !groupReverse) {
        const { phrase, n } = groupFilter;
        const shown = groupFilter.pool;
        headline = `${group.label} with ${phrase} ${n} ${metric} (${shown.length} of ${sums.length}): ${shown.length ? shown.map((r) => `${r.name} ${r.sum}`).join("; ") : "none"}. `;
      } else if (bottomN && bottomN >= 1 && !groupReverse) {
        const ascending = [...rankedSums].reverse();
        const shown = bottomSlice(ascending, groupValue);
        const tieNote = shown.length > bottomN
          ? ` (${shown.length} shown: tie at the cutoff)` : "";
        const wantsShare = meaningful.some((t) => ["share",
          "percentage", "percent", "proportion", "combined",
          "hold", "holds"].includes(t)) && !wantsGroupAverage;
        if (wantsShare && bottomN < sums.length) {
          const bottomGroups = ascending.slice(0, bottomN);
          const { distinct, overlap } = combinedSlice(bottomGroups);
          headline = `Bottom ${bottomN} ${group.label.toLowerCase()} by ${metric} (${bottomGroups.map((r) => `${r.name} ${r.sum}`).join("; ")}) hold ${distinct} of ${groupShareTotal} ${metric} combined (${groupSharePct(distinct)}${overlap ? "; overlapping clients counted once" : ""}). `;
        } else {
          headline = `Bottom ${bottomN} ${group.label.toLowerCase()} by ${wantsGroupAverage ? `average ${metric} per client` : `total ${metric}`}${tieNote}: ${shown.map((r) => `${r.name} ${groupValue(r)}`).join("; ")}. `;
        }
      } else if (groupReverse) {
        const reversePool = groupFilter ? groupFilter.pool : rankedSums;
        const levels = [...new Set(reversePool.map(groupValue))]
          .sort((a, b) => a - b);
        const label = reverseOrdinalLabel(groupReverse);
        if (groupReverse <= levels.length) {
          const level = levels[groupReverse - 1];
          const picks = reversePool.filter((r) => groupValue(r) === level);
          const bottomNames = reversePool.filter((r) =>
            groupValue(r) === levels[0]).map((r) => r.name);
          headline = wantsGroupAverage
            ? `${label} ${group.noun} by average ${metric} per client: ${picks.map((r) => r.name).join(" and ")} (${level} ${metric} average per client${picks.length > 1 ? " each" : `, ${picks[0].sum} total across ${picks[0].rows.length} client${picks[0].rows.length === 1 ? "" : "s"}`}; bottom level ${levels[0]} held by ${bottomNames.join(" and ")}). `
            : `${label} ${group.noun} by total ${metric}: ${picks.map((r) => r.name).join(" and ")} (${level} ${metric} total${picks.length > 1 ? " each" : ` across ${picks[0].rows.length} client${picks[0].rows.length === 1 ? "" : "s"}`}${wantsGroupShare ? `, ${groupSharePct(level)}${picks.length > 1 ? " each" : ""}` : ""}; bottom level ${levels[0]} held by ${bottomNames.join(" and ")}). `;
        } else {
          headline = `${label} ${group.noun}${groupThrNote} by ${wantsGroupAverage ? "average " : "total "}${metric}: none, there ${levels.length === 1 ? "is only 1 distinct level" : `are only ${levels.length} distinct levels`} (${levels.join(", ")})${groupFilter ? ` among ${group.label.toLowerCase()}${groupThrNote}` : ""}. `;
        }
      } else if (groupOrdinal) {
        const ordinalPool = groupFilter ? groupFilter.pool : rankedSums;
        const ranked = wantsFewestSum ? [...ordinalPool].reverse() : ordinalPool;
        const levels = [...new Set(ranked.map(groupValue))];
        const word = groupOrdinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (groupOrdinal <= levels.length) {
          const level = levels[groupOrdinal - 1];
          const picks = ranked.filter((r) => groupValue(r) === level);
          const topNames = ranked.filter((r) =>
            groupValue(r) === levels[0]).map((r) => r.name);
          if (wantsGroupAverage) {
            const figure = picks.length > 1
              ? `${level} ${metric} average per client each`
              : `${level} ${metric} average per client (${picks[0].sum} total across ${picks[0].rows.length} client${picks[0].rows.length === 1 ? "" : "s"})`;
            headline = `${capWord} distinct level by average ${metric} per ${group.noun}: ${picks.map((r) => r.name).join(" and ")} (${figure}; top level ${levels[0]} held by ${topNames.join(" and ")}). `;
          } else if (picks.length > 1) {
            headline = `${capWord} distinct level by total ${metric} per ${group.noun}: ${picks.map((r) => r.name).join(" and ")} (${level} ${metric} total each${wantsGroupShare ? `, ${groupSharePct(level)} each` : ""}; top level ${levels[0]} held by ${topNames.join(" and ")}). `;
          } else {
            const pick = picks[0];
            headline = `${capWord} ${wantsFewestSum ? "smallest" : "largest"} ${group.noun}${groupThrNote} by total ${metric}: ${pick.name} (${pick.sum} ${metric} total across ${pick.rows.length} client${pick.rows.length === 1 ? "" : "s"}${wantsGroupShare ? `, ${groupSharePct(pick.sum)}` : ""}, rank ${groupOrdinal} of ${groupFilter ? ordinalPool.length : sums.length} ${group.label.toLowerCase()}${groupThrNote}). `;
          }
        } else {
          headline = `${capWord} distinct level by ${wantsGroupAverage ? "average " : "total "}${metric} per ${group.noun}${groupThrNote}: none, there ${levels.length === 1 ? "is only 1 distinct level" : `are only ${levels.length} distinct levels`} (${levels.join(", ")})${groupFilter ? ` among ${group.label.toLowerCase()}${groupThrNote}` : ""}. `;
        }
      } else if (topN && topN >= 1 && !wantsFewestSum) {
        // Top-N group footprint ("top 2 cities by devices")
        // wants that slice; before, only the full list (or, for
        // the share form, the combined slice below) answered.
        const wantsShare = meaningful.some((t) => ["share",
          "percentage", "percent", "proportion", "combined",
          "hold", "holds"].includes(t)) && !wantsGroupAverage;
        if (wantsShare && topN < sums.length) {
          const topGroups = sums.slice(0, topN);
          const { distinct, overlap } = combinedSlice(topGroups);
          headline = `Top ${topN} ${group.label.toLowerCase()} by ${metric} (${topGroups.map((r) => `${r.name} ${r.sum}`).join("; ")}) hold ${distinct} of ${groupShareTotal} ${metric} combined (${groupSharePct(distinct)}${overlap ? "; overlapping clients counted once" : ""}). `;
        } else {
          const shown = rankedSums.length <= topN ? rankedSums
            : rankedSums.filter((r, i) =>
              i < topN || groupValue(r) === groupValue(rankedSums[topN - 1]));
          const tieNote = shown.length > topN
            ? ` (${shown.length} shown: tie at the cutoff)` : "";
          headline = `Top ${topN} ${group.label.toLowerCase()} by ${wantsGroupAverage ? `average ${metric} per client` : `total ${metric}`}${tieNote}: ${shown.map((r) => `${r.name} ${groupValue(r)}`).join("; ")}. `;
        }
      } else if (wantsMostSum || wantsFewestSum || wantsGroupAverage) {
        const edgeValue = wantsFewestSum
          ? groupValue(rankedSums[rankedSums.length - 1])
          : groupValue(rankedSums[0]);
        const leaders = rankedSums.filter((r) => groupValue(r) === edgeValue);
        headline = wantsGroupAverage
          ? `${wantsFewestSum ? "Lowest" : "Highest"} average ${metric} by ${group.noun}: ${leaders.map((r) => r.name).join(" and ")} (${edgeValue} ${metric} average per client${leaders.length > 1 ? " each" : `, ${leaders[0].sum} total across ${leaders[0].rows.length} client${leaders[0].rows.length === 1 ? "" : "s"}`}). `
          // Bare by-share group asks ("top stacks by share",
          // "top compliance by share") carry the percentage in
          // the headline like the manager form; before, stack
          // and compliance answered devices only with no share
          // anywhere in the answer.
          : `${wantsFewestSum ? "Fewest" : "Most"} ${metric} by ${group.noun}: ${leaders.map((r) => r.name).join(" and ")} (${edgeValue} ${metric} total${leaders.length > 1 ? " each" : ` across ${leaders[0].rows.length} client${leaders[0].rows.length === 1 ? "" : "s"}`}${wantsGroupShare ? `, ${groupSharePct(edgeValue)}` : ""}). `;
      }
      // Top-N group share asks ("what share of total users do
      // the top 2 cities hold?") want the combined slice of
      // those groups; before, only the per-group list answered
      // with no combined sum or share.
      if (!headline && topN && topN >= 1 && topN < sums.length
        && meaningful.some((t) => ["share", "percentage", "percent",
          "proportion", "combined", "hold", "holds"].includes(t))) {
        const topGroups = sums.slice(0, topN);
        const { distinct, overlap } = combinedSlice(topGroups);
        headline = `Top ${topN} ${group.label.toLowerCase()} by ${metric} (${topGroups.map((r) => `${r.name} ${r.sum}`).join("; ")}) hold ${distinct} of ${groupShareTotal} ${metric} combined (${groupSharePct(distinct)}${overlap ? "; overlapping clients counted once" : ""}). `;
      }
      // Share asks carry each group's percentage of the
      // all-client total, like the role branch. Stack joins
      // city/industry (one stack per client, a partition);
      // compliance shares use the same honest denominator
      // with an overlap note, since a client can sit under
      // more than one framework and the shares do not sum
      // to 100%. Before, both answered counts only.
      const showGroupShare = wantsGroupShare;
      const overlapNote = showGroupShare && group.type === "SUBJECT_TO"
        ? ` Framework shares overlap: a client can sit under more than one framework, so they do not sum to 100%.`
        : "";
      parts.push(wantsGroupAverage || wantsGroupMedian
        ? `${headline}${group.label} by ${wantsGroupAverage ? "average" : "median"} ${metric} per client: ${[...sums].sort((a, b) => ((wantsGroupAverage ? b.average - a.average : b.median - a.median)) || a.name.localeCompare(b.name)).map((r) => `${r.name} ${wantsGroupAverage ? r.average : r.median}${wantsGroupAverage && wantsGroupMedian ? `, median ${r.median}` : ""} (${r.sum} total across ${r.rows.length} client${r.rows.length === 1 ? "" : "s"})`).join("; ")}.`
        : `${headline}${group.label} by total ${metric}: ${sums.map((r) => `${r.name} ${r.sum}${showGroupShare ? ` (${groupSharePct(r.sum)})` : ""} (${r.rows.map((c) => `${c.label} ${c.count}`).join("; ")})`).join("; ")}.${overlapNote}`);
      continue;
    }
    const wantsFewest = meaningful.some((t) => ["fewest", "least"].includes(t));
    const wantsMost = meaningful.some((t) => ["most", "common", "popular", "busiest"].includes(t));
    let headline = "";
    // Ordinal mode asks ("second most common city?", Hinglish
    // "dusra sabse aam sheher") want that frequency level, ties
    // named together; before, the ordinal was ignored and the
    // most-common headline answered a second-place ask. Levels
    // are distinct client counts, so a tie at second place does
    // not invent a third-place group out of the same count.
    const MODE_ORDINALS = ordinalLookup();
    const modeOrdinalWord = meaningful.find((t) => MODE_ORDINALS[t]);
    const modeOrdinal = modeOrdinalWord ? MODE_ORDINALS[modeOrdinalWord] : null;
    if (modeOrdinal && (wantsMost || wantsFewest)) {
      const levels = [...new Set(ranking.map((r) => r.count))]
        .sort((a, b) => wantsFewest ? a - b : b - a);
      const word = modeOrdinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
        ordinalWordFor(parseInt(d, 10)));
      if (modeOrdinal <= levels.length) {
        const levelCount = levels[modeOrdinal - 1];
        const leaders = ranking.filter((r) => r.count === levelCount)
          .map((r) => r.name);
        headline = `${word[0].toUpperCase()}${word.slice(1)} ${wantsFewest ? "least" : "most"} common ${group.noun}: ${leaders.join(" and ")} (${levelCount} client${levelCount === 1 ? "" : "s"}${leaders.length > 1 ? " each" : ""}). `;
      } else {
        headline = `There is no ${word} ${wantsFewest ? "least" : "most"} common ${group.noun}: only ${levels.length} distinct client count${levels.length === 1 ? "" : "s"} across ${ranking.length} ${group.label.toLowerCase()}. `;
      }
    } else if (wantsMost || wantsFewest) {
      const edgeCount = wantsFewest ? ranking[ranking.length - 1].count : ranking[0].count;
      const leaders = ranking.filter((r) => r.count === edgeCount).map((r) => r.name);
      headline = wantsFewest
        ? `Fewest clients by ${group.noun}: ${leaders.join(" and ")} (${edgeCount} each). `
        : meaningful.includes("common") || meaningful.includes("popular")
          ? `Most common ${group.noun}: ${leaders.join(" and ")} (${edgeCount} clients${leaders.length > 1 ? " each" : ""}). `
          : `Most clients by ${group.noun}: ${leaders.join(" and ")} (${edgeCount}${leaders.length > 1 ? " each" : ""}). `;
    }
    if (!headline && meaningful.some((t) => ["unique", "distinct"].includes(t))) {
      headline = `Unique ${group.label.toLowerCase()}: ${ranking.length}. `;
    }
    if (!headline && meaningful.some((t) =>
      ["distribution", "distributed", "breakdown"].includes(t))) {
      headline = `Distribution of clients by ${group.noun}: `;
    }
    parts.push(`${headline}${group.label} (${ranking.length}): ${ranking.map((r) => `${r.name} ${r.count} (${r.clients.join(", ")})`).join("; ")}.`);
  }
  // Footprint asks ("which client has the most users?", "which client
  // is biggest/smallest?", "how many devices in total?") rank clients
  // by the user/device counts in their footprint facts; token search
  // matched a decision record or every record. Exclusive.
  // Combined footprint ("largest total footprint users plus
  // devices", "biggest footprint", "total users and devices
  // combined") ranks by users+devices; before, the device ranking
  // answered (CL-002 most devices) or a decision record did, and
  // the combined leader (CL-007) was never named. Ratio and
  // metric-vs-metric forms name both metrics without plus/combined,
  // so they keep their own paths below.
  const wantsCombinedFootprint = !meaningful.some((t) => ["ratio", "ratios"].includes(t)) &&
    (meaningful.includes("footprint") ||
    (meaningful.some((t) => ["users", "user"].includes(t)) &&
      meaningful.some((t) => ["devices", "device"].includes(t)) &&
      meaningful.some((t) => ["plus", "combined", "together", "total"].includes(t))));
  // A bare sites ask ("which client has the most sites", "total
  // sites across all clients", "average sites per client") ranks
  // by the site count in the footprint fact; before, "sites"
  // fell into the users metric and the most/total/average users
  // headline answered a sites question. Sites beside users or
  // devices keeps those metrics (ratio/per-site forms own it).
  const footprintMetric = wantsCombinedFootprint
    ? "users+devices"
    : meaningful.some((t) => ["devices", "device"].includes(t))
      ? "devices"
      : meaningful.some((t) => ["sites", "site"].includes(t)) &&
          !meaningful.some((t) => ["users", "user"].includes(t)) ? "sites"
      : meaningful.some((t) => ["users", "user", "biggest", "largest", "smallest"].includes(t)) ? "users"
      // Bare "by ratio" ("last manager by ratio") names neither
      // metric; admit it on the devices-per-user convention so
      // the ratio branches below can rank it. Bare by-share
      // ("top managers by share") admits the same way, share
      // of total devices.
      : meaningful.some((t) => ["ratio", "ratios"].includes(t)) ||
          wantsBareShareRanking ? "devices" : null;
  const wantsFootprintRanking = footprintMetric !== null &&
    !clientMetricAsk && !wantsRegionCompare &&
    !wantsGroupFootprint && !wantsStateFootprintTotal &&
    !meaningful.some((t) => ["fresh", "stale", "missing", "questions",
      "question", "attention", "flagged", "verified", "unverified",
      "complete", "incomplete", "oldest",
      "newest"].includes(t));
  let clientFootprintRanking = null;
  if (wantsFootprintRanking && evaluatedRecords.length) {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    clientFootprintRanking = evaluatedRecords.map((r) => {
      const node = nodeById.get(r.clientId);
      let users = null;
      let devices = null;
      let sites = null;
      for (const f of Array.isArray(node?.facts) ? node.facts : []) {
        const m = String(f?.text || "").match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?:\s+across\s+(\d+)\s+site)?/);
        if (m) {
          users = Number(m[1].replace(/,/g, ""));
          devices = Number(m[2].replace(/,/g, ""));
          sites = m[3] ? Number(m[3]) : 0;
          break;
        }
      }
      return { clientId: r.clientId, label: r.label, users, devices, sites,
        count: footprintMetric === "devices" ? devices
          : footprintMetric === "users" ? users
            : footprintMetric === "sites" ? sites
            : (users !== null && devices !== null ? users + devices : null) };
    }).filter((r) => r.count !== null)
      .sort((a, b) => (b.count - a.count) || String(a.clientId).localeCompare(String(b.clientId)));
    if (clientFootprintRanking.length) {
      const total = clientFootprintRanking.reduce((sum, r) => sum + r.count, 0);
      const clientCount = clientFootprintRanking.length;
      const average = Math.round((total / clientCount) * 10) / 10;
      const sortedCounts = clientFootprintRanking.map((r) => r.count).sort((a, b) => a - b);
      const mid = Math.floor(clientCount / 2);
      const median = clientCount % 2
        ? sortedCounts[mid]
        : (sortedCounts[mid - 1] + sortedCounts[mid]) / 2;
      const wantsFewest = meaningful.some((t) => ["fewest", "least", "smallest", "lowest"].includes(t));
      const wantsMost = meaningful.some((t) => ["most", "biggest", "largest", "busiest", "highest"].includes(t));
      // Direct total/average/median asks ("how many users in total
      // across all clients?", "average users per client?", "kul kitne
      // users hain?") lead with that number; before, "across"/"average"
      // fell off the aggregate vocabulary into node noise, and a bare
      // total ask got a "Most users" headline it never asked for.
      const wantsFootprintTotal = meaningful.some((t) =>
        ["total", "combined", "altogether", "sum", "across"].includes(t));
      const wantsFootprintAverage = meaningful.some((t) =>
        ["average", "mean"].includes(t));
      const wantsFootprintMedian = meaningful.includes("median");
      const edgeCount = wantsFewest
        ? clientFootprintRanking[clientCount - 1].count
        : clientFootprintRanking[0].count;
      const leaders = clientFootprintRanking.filter((r) => r.count === edgeCount).map((r) => r.label);
      let headline;
      if (wantsFootprintMedian && !wantsMost && !wantsFewest) {
        headline = `Median ${footprintMetric} per client: ${median} (${total} ${footprintMetric} total across ${clientCount} clients, average ${average}).`;
      } else if (wantsFootprintAverage && !wantsMost && !wantsFewest) {
        headline = `Average ${footprintMetric} per client: ${average} (${total} ${footprintMetric} total across ${clientCount} clients, median ${median}).`;
      } else if (wantsFootprintTotal && !wantsMost && !wantsFewest) {
        headline = footprintMetric === "users+devices"
          ? `Total users and devices combined: ${total} (${clientFootprintRanking.reduce((sum, r) => sum + (r.users || 0), 0)} users + ${clientFootprintRanking.reduce((sum, r) => sum + (r.devices || 0), 0)} devices across ${clientCount} clients, average ${average} combined per client).`
          : `Total ${footprintMetric}: ${total} ${footprintMetric} total across ${clientCount} clients (average ${average} per client, median ${median}).`;
      } else {
        headline = wantsFewest
          ? `Fewest ${footprintMetric}: ${leaders.join(" and ")} (${edgeCount} ${footprintMetric} each).`
          : leaders.length > 1
            ? `Most ${footprintMetric}: tie between ${leaders.join(" and ")} (${edgeCount} ${footprintMetric} each).`
            : `Most ${footprintMetric}: ${leaders[0]} (${edgeCount} ${footprintMetric}).`;
      }
      // Threshold asks ("clients with more than 50 users", "at
      // least 100 users", "fewer than 30 users", Hinglish "50 se
      // zyada users wale clients", "kam se kam 100 users") want
      // the filtered list, never the most-users headline. Parse
      // the raw question: Hinglish zyada/kam normalize to
      // most/fewest and "se" drops out, so tokens alone lose the
      // comparison direction.
      const rawQ = ` ${cleanQ.toLowerCase()} `;
      const thresholdPatterns = [
        { op: "gt", phrase: "more than", re: /\b(?:more than|over|above|greater than|exceeding|exceeds?)\s+(\d[\d,]*)/ },
        // Metric-in-the-middle word order ("more users than
        // 100", "fewer devices than 60") is the same
        // threshold; before, the whole per-client roster
        // answered and the number was dropped. The
        // metric-vs-metric form ("more devices than users")
        // has no digit after "than", so it never matches.
        { op: "gt", phrase: "more than", re: /\bmore\s+(?:users?|devices?)\s+than\s+(\d[\d,]*)/ },
        { op: "gt", phrase: "more than", re: /\b(\d[\d,]*)\s+se\s+(?:zyada|jyada|adhik)\b/ },
        { op: "gte", phrase: "at least", re: /\b(?:at least|minimum(?: of)?|kam se kam)\s+(\d[\d,]*)/ },
        { op: "gte", phrase: "at least", re: /\b(\d[\d,]*)\s+or more\b/ },
        { op: "lt", phrase: "fewer than", re: /\b(?:fewer than|less than|under|below)\s+(\d[\d,]*)/ },
        { op: "lt", phrase: "fewer than", re: /\b(?:fewer|less)\s+(?:users?|devices?)\s+than\s+(\d[\d,]*)/ },
        { op: "lt", phrase: "fewer than", re: /\b(\d[\d,]*)\s+se\s+kam\b/ },
        { op: "lte", phrase: "at most", re: /\b(?:at most|maximum(?: of)?)\s+(\d[\d,]*)/ },
        { op: "lte", phrase: "at most", re: /\b(\d[\d,]*)\s+or (?:fewer|less)\b/ }
      ];
      let thresholdMatch = null;
      let thresholdValue = null;
      for (const pattern of thresholdPatterns) {
        const m = rawQ.match(pattern.re);
        if (m) {
          thresholdMatch = pattern;
          thresholdValue = Number(m[1].replace(/,/g, ""));
          break;
        }
      }
      // Between-range asks ("clients with between 50 and 100
      // users", Hinglish "50 aur 100 ke beech users wale clients",
      // "50-100 users") want the inclusive band, never a decision
      // record whose text mentions a user range.
      const betweenMatch = rawQ.match(/\bbetween\s+(\d[\d,]*)\s+and\s+(\d[\d,]*)/)
        || rawQ.match(/\b(\d[\d,]*)\s+(?:aur|and|to|se)\s+(\d[\d,]*)\s+(?:(?:users|devices)\s+)?(?:ke\s+)?beech\b/)
        || rawQ.match(/\b(\d[\d,]*)\s*[-–]\s*(\d[\d,]*)\s+(?:users|devices)\b/);
      // Ordinal asks ("second largest client by users", Hinglish
      // "dusra sabse bada client") want that rank position.
      const ORDINALS = ordinalLookup();
      const ordinalWord = meaningful.find((t) => ORDINALS[t]);
      const ordinal = ordinalWord ? ORDINALS[ordinalWord] : null;
      // Slice asks ("top 3 clients by users", "smallest 3",
      // "bottom 3", Hinglish "sabse bade 3 clients") want only
      // that slice, ties at the cutoff shown, not the full roster
      // under a most/fewest headline. Last-N beside a client
      // ranking ("aakhri teen client by devices", "last three
      // clients by users") is the same bottom slice the group
      // paths already answer; before, "last" was missing here
      // and the Most headline + full roster answered instead.
      // The shared bottomN guard keeps "last 30 days" windows
      // out, so a window beside a top slice never flips it.
      let sliceN = topN;
      if (!sliceN) {
        for (let i = 0; i < meaningful.length; i += 1) {
          if (!/^\d+$/.test(meaningful[i])) continue;
          const near = [meaningful[i - 1], meaningful[i + 1]];
          // "lowest 3 / highest 3 clients by users" is the same
          // slice with the direction word beside the digit;
          // before, only the fewest/most headline answered.
          if (near.some((t) => ["top", "bottom", "biggest", "largest",
            "smallest", "fewest", "lowest", "highest", "least"].includes(t)) ||
              (bottomN && Number(meaningful[i]) === bottomN &&
                near.includes("last"))) {
            sliceN = Number(meaningful[i]);
            break;
          }
        }
      }
      // Difference asks ("difference between the largest and
      // smallest client by users?", Hinglish "sabse bade aur
      // sabse chhote client mein kitna farak hai?") want the
      // largest-minus-smallest gap; before, a decision record
      // whose text mentions a user range answered instead.
      const wantsDifference =
        meaningful.some((t) => ["difference", "gap"].includes(t)) &&
        meaningful.some((t) => ["largest", "biggest", "most", "highest"].includes(t)) &&
        meaningful.some((t) => ["smallest", "fewest", "least", "lowest"].includes(t));
      const wantsRange = meaningful.some((t) => ["range", "spread"].includes(t))
        || wantsDifference;
      // Half-quadrant asks ("top half by users but bottom half
      // by devices") split each metric at its own median and
      // intersect; before, an industry topic card answered.
      const halfMatch = rawQ.match(
        /\b(top|upper|bottom|lower)\s+half\s+(?:by|in)\s+(users?|devices?)\b[^?]*\b(top|upper|bottom|lower)\s+half\s+(?:by|in)\s+(users?|devices?)\b/);
      const halfQuadrant = halfMatch && halfMatch[2][0] !== halfMatch[4][0]
        ? { dir1: halfMatch[1] === "top" || halfMatch[1] === "upper" ? "top" : "bottom",
            metric1: halfMatch[2].startsWith("device") ? "devices" : "users",
            dir2: halfMatch[3] === "top" || halfMatch[3] === "upper" ? "top" : "bottom",
            metric2: halfMatch[4].startsWith("device") ? "devices" : "users" }
        : null;
      // Benchmark asks ("which clients have more users than the
      // average?", "how many clients are above average in
      // devices?", "clients below the median", Hinglish
      // "average se zyada users wale clients", "ausat se kam
      // devices wale clients") want the filtered list against
      // the average/median itself; before, only the average
      // headline answered (or the most/fewest headline in
      // Hinglish, where zyada/kam normalize to most/fewest).
      // Direction comes from the raw phrase for that reason.
      const benchmarkWord = /\bmedian\b/.test(rawQ) ? "median"
        : /\b(average|mean|ausat|ausatan)\b/.test(rawQ) ? "average" : null;
      const benchmarkDir = !benchmarkWord ? null
        : /\b(more|greater|higher|above|over|exceeding)\b[^?]*\b(average|mean|median)\b/.test(rawQ)
          || /\b(average|mean|median|ausat|ausatan)\s+se\s+(zyada|jyada|adhik)\b/.test(rawQ)
          ? "above"
          : /\b(fewer|less|lower|below|under)\b[^?]*\b(average|mean|median)\b/.test(rawQ)
            || /\b(average|mean|median|ausat|ausatan)\s+se\s+kam\b/.test(rawQ)
            ? "below"
            // "which clients are at the median in users" wants
            // the exact-benchmark roster (often honestly none),
            // mirroring the maturity at-average/at-median form;
            // before, only the median figure + full roster
            // answered and the at-side was dropped.
            : /\bat\s+(?:the\s+)?(average|mean|median)\b/.test(rawQ)
              ? "at" : null;
      const wantsBenchmark = benchmarkDir !== null &&
        !meaningful.some((t) => ["manager", "managers", "manages", "managed",
          "tech", "lead", "leads"].includes(t));
      // Closest-to-benchmark asks ("which client has devices
      // closest to the average?", Hinglish "average ke sabse
      // kareeb devices wala client") want the nearest client to
      // the average/median; before, a generic match list answered.
      const wantsClosest = benchmarkWord !== null &&
        /\b(closest|nearest|kareeb|qareeb)\b/.test(rawQ) &&
        !meaningful.some((t) => ["manager", "managers", "manages", "managed",
          "tech", "lead", "leads"].includes(t));
      const ascending = [...clientFootprintRanking]
        .sort((a, b) => (a.count - b.count)
          || String(a.clientId).localeCompare(String(b.clientId)));
      const sliceOf = (ranking, n) => {
        if (ranking.length <= n) return ranking;
        const cutoff = ranking[n - 1].count;
        return ranking.filter((r, i) => i < n || r.count === cutoff);
      };
      // Ratio asks ("average devices per user", "which client has
      // the most devices per user?", "users per device") divide
      // the two footprint counts; before, the denominator was
      // silently the client count ("86.3 devices per client")
      // or the raw device ranking answered a ratio question.
      // Direction comes from the raw phrase; a manager/tech-lead
      // word keeps the role-sum path below.
      const ratioMatch = rawQ.match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
      // Overall ratio asks ("ratio of total devices to total
      // users?", Hinglish "kul devices aur kul users ka ratio")
      // name both metrics with the word ratio and no "per";
      // before, the combined users+devices total answered.
      // First metric named is the numerator.
      const ratioMetricOrder = meaningful.filter((t) =>
        ["users", "user", "devices", "device"].includes(t))
        .map((t) => t.startsWith("device") ? "devices" : "users");
      const ratioPair = ratioMatch && ratioMatch[1][0] !== ratioMatch[2][0]
        ? { num: ratioMatch[1].startsWith("device") ? "devices" : "users",
            den: ratioMatch[2].startsWith("device") ? "devices" : "users" }
        : meaningful.some((t) => ["ratio", "ratios"].includes(t)) &&
            ratioMetricOrder.includes("devices") && ratioMetricOrder.includes("users")
          ? { num: ratioMetricOrder[0],
              den: ratioMetricOrder[0] === "devices" ? "users" : "devices" }
          // Bare "by ratio" defaults to devices per user, the
          // footprint ratio convention ("last manager by ratio"
          // answered a plain manager list before).
          : meaningful.some((t) => ["ratio", "ratios"].includes(t))
            ? { num: "devices", den: "users" }
            : null;
      // A manager/tech-lead word used to exclude the ratio path
      // entirely, so "second manager by devices per user ratio"
      // answered the total-devices ranking; the ratio branch
      // below now ranks holders by summed ratio instead.
      const wantsRatio = ratioPair !== null;
      // Metric-vs-metric asks ("which clients have more devices
      // than users?", Hinglish "devices users se zyada wale
      // clients") compare the two footprint counts per client;
      // before, the raw device ranking answered instead.
      // Factor compares ("more than twice as many devices as
      // users", "devices users ke dugne se zyada") scale the
      // right side; before, a place node card answered.
      const factorCompare = rawQ.match(/\bmore than (?:twice|double) as many (devices?|users?) as (devices?|users?)\b/)
        || rawQ.match(/\b(devices?|users?)\s+(devices?|users?)\s+ke\s+dugne\s+se\s+(zyada|jyada)\b/);
      // Difference-threshold asks ("at least 50 more devices than
      // users", "more than 20 more devices than users", Hinglish
      // "devices users se kam se kam 50 zyada") filter on the
      // per-client gap itself; before, the plain more-than list
      // answered and the threshold was ignored (Hinglish even
      // flipped to fewer).
      const diffCompare = rawQ.match(/\b(at least|more than|over)\s+(\d[\d,]*)\s+(more|fewer|less)\s+(devices?|users?)\s+than\s+(devices?|users?)\b/)
        || rawQ.match(/\b(devices?|users?)\s+(devices?|users?)\s+se\s+(kam se kam\s+)?(\d[\d,]*)\s+(zyada|jyada|kam)\b/);
      const metricCompare = rawQ.match(/\b(more|fewer|less)\s+(devices?|users?)\s+than\s+(devices?|users?)\b/)
        || rawQ.match(/\b(devices?|users?)\s+(devices?|users?)\s+se\s+(zyada|jyada|kam)\b/);
      const comparePair = diffCompare && !wantsRoleFootprintRanking
        ? (diffCompare[1] === "at least" || diffCompare[1] === "more than" || diffCompare[1] === "over"
          ? { dir: diffCompare[3] === "more" ? "more" : "fewer",
              left: diffCompare[4].startsWith("device") ? "devices" : "users",
              right: diffCompare[5].startsWith("device") ? "devices" : "users",
              minDiff: Number(diffCompare[2].replace(/,/g, "")),
              strictDiff: diffCompare[1] !== "at least" }
          : { dir: diffCompare[5] === "kam" ? "fewer" : "more",
              left: diffCompare[1].startsWith("device") ? "devices" : "users",
              right: diffCompare[2].startsWith("device") ? "devices" : "users",
              minDiff: Number(diffCompare[4].replace(/,/g, "")),
              strictDiff: false })
        : factorCompare && !wantsRoleFootprintRanking
        ? { dir: "more", factor: 2,
            left: factorCompare[1].startsWith("device") ? "devices" : "users",
            right: factorCompare[2].startsWith("device") ? "devices" : "users" }
        : metricCompare && !wantsRoleFootprintRanking
        ? (metricCompare[1] === "more" || metricCompare[1] === "fewer" || metricCompare[1] === "less"
          ? { dir: metricCompare[1] === "more" ? "more" : "fewer",
              left: metricCompare[2].startsWith("device") ? "devices" : "users",
              right: metricCompare[3].startsWith("device") ? "devices" : "users" }
          : { dir: metricCompare[3] === "kam" ? "fewer" : "more",
              left: metricCompare[1].startsWith("device") ? "devices" : "users",
              right: metricCompare[2].startsWith("device") ? "devices" : "users" })
        : null;
      // Exact-match asks ("how many clients have exactly 2
      // users?", "which clients have exactly 62 devices?",
      // Hinglish "bilkul 2 users wale clients") want the
      // equality filter; before, a decision record answered.
      const exactMatch = rawQ.match(/\b(?:exactly|bilkul)\s+(\d[\d,]*)\s*(users?|devices?)?/);
      const exactValue = exactMatch ? Number(exactMatch[1].replace(/,/g, "")) : null;
      // Largest/smallest share asks ("what share of devices
      // does the largest client hold?", Hinglish "sabse bade
      // client ke paas kul devices ka kitna hissa hai?") want
      // that client's slice of the metric total; before, token
      // noise or a people list answered.
      // An ordinal beside the share ("second most devices
      // share") ranks distinct levels in the ordinal branch
      // below, which already states the percentage; before,
      // this edge branch dropped the ordinal and the largest
      // client's share answered a second-place ask.
      const wantsEdgeShare = footprintMetric !== "users+devices" &&
        !(ordinal && ordinal >= 2) &&
        !(sliceN && sliceN > 1) &&
        meaningful.some((t) => ["share", "percentage", "percent", "proportion"].includes(t)) &&
        meaningful.some((t) => ["largest", "biggest", "most", "highest",
          "top", "smallest", "fewest", "least", "lowest"].includes(t)) &&
        !meaningful.some((t) => ["manager", "managers", "manages", "managed",
          "tech", "lead", "leads"].includes(t));
      // Distribution-statistics asks ("standard deviation of
      // users", "variance of devices", "90th percentile of
      // users", "interquartile range of devices", Hinglish
      // "users ka standard deviation kitna hai") want the
      // statistic itself over the per-client counts; before,
      // "deviation"/"percentile" fell out of the vocabulary into
      // a decision-record card or a generic matched list.
      // Population figures lead (these clients are the whole
      // recorded set, not a sample), sample SD named beside it;
      // percentiles use linear interpolation between closest
      // ranks (the spreadsheet PERCENTILE.INC method).
      const percentileMatch = rawQ.match(
        /\b(\d{1,3})(?:st|nd|rd|th)?\s*(?:percentile|percentiles)\b/);
      const statsAsk = {
        deviation: meaningful.includes("deviation"),
        variance: meaningful.includes("variance"),
        percentile: percentileMatch
          ? Math.min(100, Number(percentileMatch[1])) : null,
        quartiles: meaningful.some((t) =>
          ["quartile", "quartiles", "interquartile", "iqr"].includes(t)),
        mode: meaningful.includes("mode")
      };
      const wantsStats = statsAsk.deviation || statsAsk.variance
        || statsAsk.percentile !== null || statsAsk.quartiles
        || statsAsk.mode;
      if (wantsStats) {
        const fmt1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
        const mean = total / clientCount;
        const variance = sortedCounts.reduce((acc, c) =>
          acc + (c - mean) ** 2, 0) / clientCount;
        const sd = Math.sqrt(variance);
        const sampleSd = clientCount > 1
          ? Math.sqrt(variance * clientCount / (clientCount - 1)) : sd;
        const percentileOf = (p) => {
          if (clientCount === 1) return sortedCounts[0];
          const rank = (p / 100) * (clientCount - 1);
          const lo = Math.floor(rank);
          const hi = Math.ceil(rank);
          return sortedCounts[lo]
            + (sortedCounts[hi] - sortedCounts[lo]) * (rank - lo);
        };
        const metricLabel = footprintMetric === "users+devices"
          ? "users+devices" : footprintMetric;
        const sentences = [];
        if (statsAsk.deviation) {
          sentences.push(`Standard deviation of ${metricLabel} across clients: ${fmt1(sd)} ${metricLabel} (population, mean ${fmt1(mean)}, variance ${fmt1(variance)}, across ${clientCount} clients; sample standard deviation ${fmt1(sampleSd)}).`);
        }
        if (statsAsk.variance) {
          sentences.push(`Variance of ${metricLabel} across clients: ${fmt1(variance)} (population, mean ${fmt1(mean)}, standard deviation ${fmt1(sd)} ${metricLabel}, across ${clientCount} clients).`);
        }
        if (statsAsk.percentile !== null) {
          const p = statsAsk.percentile;
          const suffix = p % 100 >= 11 && p % 100 <= 13 ? "th"
            : p % 10 === 1 ? "st" : p % 10 === 2 ? "nd"
            : p % 10 === 3 ? "rd" : "th";
          sentences.push(`${p}${suffix} percentile of ${metricLabel}: ${fmt1(percentileOf(p))} ${metricLabel} (linear interpolation across ${clientCount} clients, median ${median}, range ${sortedCounts[0]} to ${sortedCounts[clientCount - 1]}).`);
        }
        if (statsAsk.quartiles) {
          const q1 = percentileOf(25);
          const q3 = percentileOf(75);
          sentences.push(`${metricLabel[0].toUpperCase()}${metricLabel.slice(1)} quartiles: Q1 ${fmt1(q1)}, median ${fmt1(median)}, Q3 ${fmt1(q3)}, interquartile range ${fmt1(q3 - q1)} ${metricLabel} (across ${clientCount} clients).`);
        }
        if (statsAsk.mode) {
          const freq = new Map();
          for (const c of sortedCounts) {
            freq.set(c, (freq.get(c) || 0) + 1);
          }
          const topFreq = Math.max(...freq.values());
          const modes = [...freq.entries()]
            .filter(([, n]) => n === topFreq)
            .map(([value]) => value).sort((a, b) => a - b);
          sentences.push(topFreq > 1
            ? `Mode of ${metricLabel}: ${modes.join(" and ")} ${metricLabel} (${topFreq} clients each, across ${clientCount} clients).`
            : `Mode of ${metricLabel}: none (every client has a distinct ${metricLabel} count, across ${clientCount} clients).`);
        }
        parts.push(sentences.join(" "));
      } else if (halfQuadrant) {
        const medianOf = (metric) => {
          const sorted = clientFootprintRanking.map((r) => r[metric])
            .filter((v) => v !== null && v !== undefined)
            .sort((a, b) => a - b);
          const midAt = Math.floor(sorted.length / 2);
          return sorted.length % 2
            ? sorted[midAt] : (sorted[midAt - 1] + sorted[midAt]) / 2;
        };
        const med1 = medianOf(halfQuadrant.metric1);
        const med2 = medianOf(halfQuadrant.metric2);
        const inHalf = (value, dir, med) =>
          dir === "top" ? value > med : value < med;
        const rows = clientFootprintRanking
          .filter((r) => r.users !== null && r.devices !== null)
          .filter((r) => inHalf(r[halfQuadrant.metric1], halfQuadrant.dir1, med1)
            && inHalf(r[halfQuadrant.metric2], halfQuadrant.dir2, med2))
          .sort((a, b) => String(a.clientId).localeCompare(String(b.clientId)));
        parts.push(`Clients in the ${halfQuadrant.dir1} half by ${halfQuadrant.metric1} but ${halfQuadrant.dir2} half by ${halfQuadrant.metric2} (${rows.length} of ${clientCount}, median ${halfQuadrant.metric1} ${med1}, median ${halfQuadrant.metric2} ${med2}): ${rows.length ? rows.map((r) => `${r.label} ${r.users} users, ${r.devices} devices`).join("; ") : "none"}.`);
      } else if (exactMatch && Number.isFinite(exactValue)) {
        const rows = clientFootprintRanking
          .filter((r) => r.count === exactValue)
          .sort((a, b) => String(a.clientId).localeCompare(String(b.clientId)));
        parts.push(rows.length
          ? `Clients with exactly ${exactValue} ${footprintMetric} (${rows.length} of ${clientCount}): ${rows.map((r) => `${r.label} ${r.count}`).join("; ")}.`
          : `Clients with exactly ${exactValue} ${footprintMetric} (0 of ${clientCount}): none.`);
      } else if (wantsEdgeShare) {
        const edgeRows = clientFootprintRanking.filter((r) => r.count === edgeCount);
        const sharePct = total > 0
          ? Math.round((edgeCount / total) * 1000) / 10 : 0;
        parts.push(`${wantsFewest ? "Smallest" : "Largest"} client by ${footprintMetric}: ${edgeRows.map((r) => r.label).join(" and ")} holds ${edgeCount} of ${total} ${footprintMetric} (${sharePct.toFixed(1)}% of all ${footprintMetric}${edgeRows.length > 1 ? " each" : ""}, across ${clientCount} clients).`);
      } else if (comparePair && comparePair.left !== comparePair.right) {
        const rows = clientFootprintRanking
          .filter((r) => r.users !== null && r.devices !== null)
          .filter((r) => comparePair.minDiff !== undefined
            ? (comparePair.dir === "more"
              ? r[comparePair.left] - r[comparePair.right]
              : r[comparePair.right] - r[comparePair.left])
              > comparePair.minDiff - (comparePair.strictDiff ? 0 : 1)
            : comparePair.dir === "more"
            ? r[comparePair.left] > (comparePair.factor || 1) * r[comparePair.right]
            : r[comparePair.left] < r[comparePair.right])
          .sort((a, b) => String(a.clientId).localeCompare(String(b.clientId)));
        const compareLabel = comparePair.minDiff !== undefined
          ? `${comparePair.strictDiff ? "more than" : "at least"} ${comparePair.minDiff} ${comparePair.dir} ${comparePair.left} than ${comparePair.right}`
          : comparePair.factor
          ? `more than twice as many ${comparePair.left} as ${comparePair.right}`
          : `${comparePair.dir} ${comparePair.left} than ${comparePair.right}`;
        parts.push(rows.length
          ? `Clients with ${compareLabel} (${rows.length} of ${clientCount}): ${rows.map((r) => `${r.label} ${r.devices} devices, ${r.users} users${comparePair.minDiff !== undefined ? ` (${Math.abs(r.devices - r.users)} ${r.devices >= r.users ? "more devices" : "more users"})` : ""}`).join("; ")}.`
          : `Clients with ${compareLabel} (0 of ${clientCount}): none.`);
      } else if (wantsRatio && (meaningful.some((t) =>
          ["manager", "managers", "manages", "managed"].includes(t)) ||
          (meaningful.includes("tech") &&
            meaningful.some((t) => ["lead", "leads"].includes(t))))) {
        // Holder ratio asks ("second manager by devices per
        // user ratio", "which manager has the highest devices
        // per user?") divide each holder's summed footprint;
        // before, the total-devices ranking answered and the
        // ratio (and any ordinal) was ignored.
        const fmt = (v) => (Math.round(v * 100) / 100).toFixed(2);
        const unit = `${ratioPair.num} per ${ratioPair.den === "users" ? "user" : "device"}`;
        const byClientId = new Map(clientFootprintRanking.map((r) => [r.clientId, r]));
        const roleGroups = [
          ...(meaningful.some((t) => ["manager", "managers", "manages", "managed"].includes(t))
            ? [{ type: "MANAGED_BY", noun: "manager", plural: "Managers" }] : []),
          ...(meaningful.includes("tech") && meaningful.some((t) => ["lead", "leads"].includes(t))
            ? [{ type: "TECH_LEAD", noun: "tech lead", plural: "Tech leads" }] : [])
        ];
        for (const group of roleGroups) {
          const byHolder = new Map();
          for (const e of edges) {
            if (e?.type !== group.type || !byClientId.has(e.source)) continue;
            const holder = nodeById.get(e.target)?.label || String(e.target);
            if (!byHolder.has(holder)) byHolder.set(holder, []);
            byHolder.get(holder).push(byClientId.get(e.source));
          }
          const holders = [...byHolder.entries()].map(([holder, clients]) => {
            const numTotal = clients.reduce((acc, c) => acc + (c[ratioPair.num] || 0), 0);
            const denTotal = clients.reduce((acc, c) => acc + (c[ratioPair.den] || 0), 0);
            return { holder, clients, numTotal, denTotal,
              ratio: denTotal > 0 ? numTotal / denTotal : null };
          }).filter((h) => h.ratio !== null)
            .sort((a, b) => (b.ratio - a.ratio) || a.holder.localeCompare(b.holder));
          const ordered = wantsFewest ? [...holders].reverse() : holders;
          const HOLDER_RATIO_ORDINALS = ordinalLookup();
          const ordWord = meaningful.find((t) => HOLDER_RATIO_ORDINALS[t]);
          const ord = ordWord ? HOLDER_RATIO_ORDINALS[ordWord] : null;
          let headline;
          // Reverse holder-ratio ("second last manager by
          // ratio", "dusra aakhri manager ratio mein") counts
          // distinct levels up from the bottom; before, the
          // bare ordinal ranked from the top and a bare "last"
          // named nobody.
          const holderReverse = reverseOrdinal(
            group.noun === "manager" ? ["manager", "managers"] : ["tech"]);
          if (holderReverse) {
            const levels = [...new Set(holders.map((h) =>
              Math.round(h.ratio * 1e9) / 1e9))].sort((a, b) => a - b);
            const label = reverseOrdinalLabel(holderReverse);
            if (holderReverse <= levels.length) {
              const level = levels[holderReverse - 1];
              const picks = holders.filter((h) =>
                Math.abs(h.ratio - level) < 1e-9);
              const bottomNames = holders.filter((h) =>
                Math.abs(h.ratio - levels[0]) < 1e-9).map((h) => h.holder);
              headline = `${label} ${group.noun} by ${unit} ratio: ${picks.map((h) => h.holder).join(" and ")} (${fmt(level)} ${unit}${picks.length > 1 ? " each" : `, ${picks[0].numTotal} ${ratioPair.num} / ${picks[0].denTotal} ${ratioPair.den} across ${picks[0].clients.length} client${picks[0].clients.length === 1 ? "" : "s"}`}; bottom level ${fmt(levels[0])} held by ${bottomNames.join(" and ")}).`;
            } else {
              headline = `${label} ${group.noun} by ${unit} ratio: none, there are only ${levels.length} distinct levels (${levels.map(fmt).join(", ")}).`;
            }
          } else if (ord) {
            const levels = [...new Set(ordered.map((h) =>
              Math.round(h.ratio * 1e9) / 1e9))];
            const word = ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)));
            const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
            if (ord <= levels.length) {
              const level = levels[ord - 1];
              const picks = ordered.filter((h) => Math.abs(h.ratio - level) < 1e-9);
              const topNames = ordered.filter((h) =>
                Math.abs(h.ratio - levels[0]) < 1e-9).map((h) => h.holder);
              headline = `${capWord} distinct level by ${unit} ratio per ${group.noun}: ${picks.map((h) => h.holder).join(" and ")} (${fmt(level)} ${unit}${picks.length > 1 ? " each" : `, ${picks[0].numTotal} ${ratioPair.num} / ${picks[0].denTotal} ${ratioPair.den} across ${picks[0].clients.length} client${picks[0].clients.length === 1 ? "" : "s"}`}; top level ${fmt(levels[0])} held by ${topNames.join(" and ")}).`;
            } else {
              headline = `${capWord} distinct level by ${unit} ratio per ${group.noun}: none, there are only ${levels.length} distinct levels (${levels.map(fmt).join(", ")}).`;
            }
          } else if (topN || bottomN) {
            // Top/bottom-N holder-ratio slice ("top 2 managers
            // by devices per user ratio", "bottom 2 managers
            // by ratio", Hinglish "sabse zyada devices per
            // user ratio wale 2 manager") wants that slice,
            // ties at the cutoff shown; before, the N and
            // direction were ignored and the highest headline
            // answered a bottom ask.
            const n = bottomN || topN;
            const ranked = bottomN
              ? [...holders].sort((a, b) => (a.ratio - b.ratio) ||
                  a.holder.localeCompare(b.holder))
              : holders;
            const shown = ranked.length <= n ? ranked
              : ranked.filter((h, i) => i < n ||
                  Math.abs(h.ratio - ranked[n - 1].ratio) < 1e-9);
            const tieNote = shown.length > n
              ? ` (${shown.length} shown: tie at the cutoff)` : "";
            headline = `${bottomN ? "Bottom" : "Top"} ${n} ${group.plural.toLowerCase()} by ${unit} ratio${tieNote}: ${shown.map((h) => `${h.holder} ${fmt(h.ratio)} (${h.numTotal} ${ratioPair.num}, ${h.denTotal} ${ratioPair.den}, ${h.clients.length} client${h.clients.length === 1 ? "" : "s"})`).join("; ")}.`;
          } else {
            const lead = ordered[0];
            headline = `${wantsFewest ? "Lowest" : "Highest"} ${unit} ratio by ${group.noun}: ${lead.holder} (${fmt(lead.ratio)} ${unit}, ${lead.numTotal} ${ratioPair.num} / ${lead.denTotal} ${ratioPair.den} across ${lead.clients.length} client${lead.clients.length === 1 ? "" : "s"}).`;
          }
          parts.push(`${headline} ${group.plural} by ${unit} ratio: ${ordered.map((h) => `${h.holder} ${fmt(h.ratio)} (${h.numTotal} ${ratioPair.num}, ${h.denTotal} ${ratioPair.den}, ${h.clients.length} client${h.clients.length === 1 ? "" : "s"})`).join("; ")}.`);
        }
      } else if (wantsRatio) {
        const fmt = (v) => (Math.round(v * 100) / 100).toFixed(2);
        const rows = clientFootprintRanking
          .filter((r) => r.users !== null && r.devices !== null && r[ratioPair.den] > 0)
          .map((r) => ({ ...r, ratio: r[ratioPair.num] / r[ratioPair.den] }))
          .sort((a, b) => (b.ratio - a.ratio)
            || String(a.clientId).localeCompare(String(b.clientId)));
        if (rows.length) {
          const numTotal = rows.reduce((sum, r) => sum + r[ratioPair.num], 0);
          const denTotal = rows.reduce((sum, r) => sum + r[ratioPair.den], 0);
          const overall = numTotal / denTotal;
          const unit = `${ratioPair.num} per ${ratioPair.den === "users" ? "user" : "device"}`;
          const edgeRatio = wantsFewest ? rows[rows.length - 1].ratio : rows[0].ratio;
          const edgeRows = rows.filter((r) => Math.abs(r.ratio - edgeRatio) < 1e-9);
          const ordered = wantsFewest ? [...rows].reverse() : rows;
          // Ordinal client-ratio asks ("third client by devices
          // per user") want that distinct ratio level; before,
          // only the average headline and list answered.
          const CLIENT_RATIO_ORDINALS = ordinalLookup();
          const ratioOrdWord = meaningful.find((t) => CLIENT_RATIO_ORDINALS[t]);
          const ratioOrd = ratioOrdWord ? CLIENT_RATIO_ORDINALS[ratioOrdWord] : null;
          let ratioHeadline = wantsMost || wantsFewest
            ? `${wantsFewest ? "Lowest" : "Highest"} ${unit}: ${edgeRows.map((r) => r.label).join(" and ")} (${fmt(edgeRatio)} ${unit}${edgeRows.length > 1 ? " each" : ""}).`
            : `Average ${unit}: ${fmt(overall)} (${numTotal} ${ratioPair.num} / ${denTotal} ${ratioPair.den} across ${rows.length} clients).`;
          // Reverse client-ratio ("second last client by
          // devices per user") counts distinct levels up from
          // the bottom, ties at the top level counting once.
          const clientRatioReverse = reverseOrdinal(["client", "clients"]);
          if (clientRatioReverse) {
            const levels = [...new Set(rows.map((r) =>
              Math.round(r.ratio * 1e9) / 1e9))].sort((a, b) => a - b);
            const label = reverseOrdinalLabel(clientRatioReverse);
            if (clientRatioReverse <= levels.length) {
              const level = levels[clientRatioReverse - 1];
              const picks = rows.filter((r) =>
                Math.abs(r.ratio - level) < 1e-9);
              const bottomNames = rows.filter((r) =>
                Math.abs(r.ratio - levels[0]) < 1e-9).map((r) => r.label);
              ratioHeadline = `${label} client by ${unit}: ${picks.map((r) => r.label).join(" and ")} (${fmt(level)} ${unit}${picks.length > 1 ? " each" : `, ${picks[0].devices} devices, ${picks[0].users} users`}; bottom level ${fmt(levels[0])} held by ${bottomNames.join(" and ")}).`;
            } else {
              ratioHeadline = `${label} client by ${unit}: none, there are only ${levels.length} distinct levels (${levels.map(fmt).join(", ")}).`;
            }
          } else if (ratioOrd) {
            const levels = [...new Set(ordered.map((r) =>
              Math.round(r.ratio * 1e9) / 1e9))];
            const word = ratioOrdWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)));
            const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
            if (ratioOrd <= levels.length) {
              const level = levels[ratioOrd - 1];
              const picks = ordered.filter((r) => Math.abs(r.ratio - level) < 1e-9);
              const topNames = ordered.filter((r) =>
                Math.abs(r.ratio - levels[0]) < 1e-9).map((r) => r.label);
              ratioHeadline = `${capWord} distinct level by ${unit} per client: ${picks.map((r) => r.label).join(" and ")} (${fmt(level)} ${unit}${picks.length > 1 ? " each" : `, ${picks[0].devices} devices, ${picks[0].users} users`}; top level ${fmt(levels[0])} held by ${topNames.join(" and ")}).`;
            } else {
              ratioHeadline = `${capWord} distinct level by ${unit} per client: none, there are only ${levels.length} distinct levels (${levels.map(fmt).join(", ")}).`;
            }
          } else if (topN || bottomN) {
            // Top/bottom-N client-ratio slice ("top 2 clients
            // by devices per user ratio", "bottom 2 clients
            // by ratio", Hinglish "sabse kam ratio wale 2
            // client") wants that slice, ties at the cutoff
            // shown; before, the N and direction were ignored
            // and the average / highest / lowest headline
            // answered a slice ask.
            const n = bottomN || topN;
            const ranked = bottomN
              ? [...rows].sort((a, b) => (a.ratio - b.ratio) ||
                  String(a.clientId).localeCompare(String(b.clientId)))
              : rows;
            const shown = ranked.length <= n ? ranked
              : ranked.filter((r, i) => i < n ||
                  Math.abs(r.ratio - ranked[n - 1].ratio) < 1e-9);
            const tieNote = shown.length > n
              ? ` (${shown.length} shown: tie at the cutoff)` : "";
            ratioHeadline = `${bottomN ? "Bottom" : "Top"} ${n} clients by ${unit} ratio${tieNote}: ${shown.map((r) => `${r.label} ${fmt(r.ratio)} (${r.devices} devices, ${r.users} users)`).join("; ")}.`;
          }
          // Ratio threshold ("clients with more than 1.5
          // devices per user", "devices per user at least
          // 1.5", Hinglish "1.5 se zyada devices per user
          // wale clients") filters clients by the ratio
          // itself; before, the average headline and the
          // whole unfiltered list answered and the threshold
          // was dropped. The phrase must sit beside the
          // ratio so a scope threshold ("most devices per
          // user among clients with more than 50 users")
          // keeps its own reading.
          const ratioThresholdEn = rawQ.match(
            /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d+(?:\.\d+)?)\s+(devices?|users?)\s+per\s+(devices?|users?)\b/)
            || rawQ.match(/\b(devices?|users?)\s+per\s+(devices?|users?)\s+(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d+(?:\.\d+)?)\b/);
          const ratioThresholdHi = ratioThresholdEn ? null
            : rawQ.match(/\b(\d+(?:\.\d+)?)\s+se\s+(zyada|jyada|adhik|kam)\s+(devices?|users?)\s+per\s+(devices?|users?)\b/)
              || rawQ.match(/\b(kam se kam|zyada se zyada)\s+(\d+(?:\.\d+)?)\s+(devices?|users?)\s+per\s+(devices?|users?)\b/);
          const ratioThreshold = ratioThresholdEn
            ? (/^\d/.test(ratioThresholdEn[2])
              ? { phrase: ratioThresholdEn[1], n: Number(ratioThresholdEn[2]) }
              : { phrase: ratioThresholdEn[3], n: Number(ratioThresholdEn[4]) })
            : ratioThresholdHi
              ? (/^\d/.test(ratioThresholdHi[1])
                ? { phrase: ratioThresholdHi[2] === "kam" ? "fewer than" : "more than",
                    n: Number(ratioThresholdHi[1]) }
                : { phrase: ratioThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                    n: Number(ratioThresholdHi[2]) })
              : null;
          if (ratioThreshold && !ratioOrd && !topN && !bottomN
            && !clientRatioReverse) {
            const { phrase, n } = ratioThreshold;
            const passes = ["more than", "greater than", "over", "above"].includes(phrase)
              ? (r) => r.ratio > n
              : phrase === "at least" ? (r) => r.ratio >= n
              : phrase === "at most" ? (r) => r.ratio <= n
              : phrase === "exactly" ? (r) => Math.abs(r.ratio - n) < 1e-9
              : (r) => r.ratio < n;
            const shown = rows.filter(passes);
            parts.push(
              `Clients with ${phrase} ${n} ${unit} (${shown.length} of ${rows.length}): `
              + `${shown.length ? shown.map((r) => `${r.label} ${fmt(r.ratio)} (${r.devices} devices, ${r.users} users)`).join("; ") : "none"}.`);
          } else {
            parts.push(`${ratioHeadline} ${unit[0].toUpperCase()}${unit.slice(1)} by client: ${ordered.map((r) => `${r.label} ${fmt(r.ratio)} (${r.devices} devices, ${r.users} users)`).join("; ")}.`);
          }
        } else {
          parts.push(`No client footprint facts record both users and devices yet, so no ${ratioPair.num}-per-${ratioPair.den === "users" ? "user" : "device"} ratio can be computed.`);
        }
      } else if (betweenMatch) {
        const lo = Math.min(Number(betweenMatch[1].replace(/,/g, "")),
          Number(betweenMatch[2].replace(/,/g, "")));
        const hi = Math.max(Number(betweenMatch[1].replace(/,/g, "")),
          Number(betweenMatch[2].replace(/,/g, "")));
        const inBand = clientFootprintRanking.filter((r) => r.count >= lo && r.count <= hi);
        parts.push(inBand.length
          ? `Clients with between ${lo} and ${hi} ${footprintMetric} (${inBand.length} of ${clientCount}): ${inBand.map((r) => `${r.label} ${r.count}`).join("; ")}.`
          : `Clients with between ${lo} and ${hi} ${footprintMetric} (0 of ${clientCount}): none.`);
      } else if (meaningful.some((t) => ["largest", "biggest", "smallest"].includes(t)) &&
        meaningful.some((t) => ["clients", "client"].includes(t)) &&
        (meaningful.some((t) => ["manager", "managers", "manages", "managed"].includes(t)) ||
          (meaningful.includes("tech") &&
            meaningful.some((t) => ["lead", "leads"].includes(t)))) &&
        !meaningful.some((t) => ["total", "combined", "average", "median",
          "share", "percentage", "percent", "proportion"].includes(t))) {
        // Role-of-edge-client asks ("who manages the largest
        // client?", "who is the tech lead for the smallest
        // client?", Hinglish "sabse bade client ka manager kaun
        // hai?") want that one client's holder; before, the
        // role-footprint totals answered and named whoever holds
        // the most users overall instead.
        const edgeRows = clientFootprintRanking.filter((r) => r.count === edgeCount);
        const holderOf = (clientId, type) => {
          const e = edges.find((x) => x?.type === type && x?.source === clientId);
          return e ? (nodeById.get(e.target)?.label || String(e.target)) : "none recorded";
        };
        parts.push(`${wantsFewest ? "Smallest" : "Largest"} client by ${footprintMetric}: ${edgeRows.map((r) =>
          `${r.label} (${r.count} ${footprintMetric}; manager: ${holderOf(r.clientId, "MANAGED_BY")}; tech lead: ${holderOf(r.clientId, "TECH_LEAD")})`).join("; ")}.`);
      } else if (wantsRoleFootprintRanking) {
        const byClientId = new Map(clientFootprintRanking.map((r) => [r.clientId, r]));
        const roleGroups = [
          ...(meaningful.some((t) => ["manager", "managers", "manages", "managed"].includes(t))
            ? [{ type: "MANAGED_BY", noun: "manager", plural: "Managers" }] : []),
          ...(meaningful.includes("tech") && meaningful.some((t) => ["lead", "leads"].includes(t))
            ? [{ type: "TECH_LEAD", noun: "tech lead", plural: "Tech leads" }] : [])
        ];
        for (const group of roleGroups) {
          const byHolder = new Map();
          for (const e of edges) {
            if (e?.type !== group.type || !byClientId.has(e.source)) continue;
            const holder = nodeById.get(e.target)?.label || String(e.target);
            if (!byHolder.has(holder)) byHolder.set(holder, []);
            byHolder.get(holder).push(byClientId.get(e.source));
          }
          const holders = [...byHolder.entries()].map(([holder, clients]) => {
            const sum = clients.reduce((acc, c) => acc + c.count, 0);
            const sorted = clients.map((c) => c.count).sort((a, b) => a - b);
            const median = clients.length % 2
              ? sorted[(clients.length - 1) / 2]
              : (sorted[clients.length / 2 - 1] + sorted[clients.length / 2]) / 2;
            return { holder, clients, sum, median,
              average: Math.round((sum / clients.length) * 10) / 10 };
          }).sort((a, b) => ((wantsFootprintAverage ? b.average - a.average
              : wantsFootprintMedian ? b.median - a.median : b.sum - a.sum))
            || a.holder.localeCompare(b.holder));
          const ordered = wantsFewest ? [...holders].reverse() : holders;
          const lead = ordered[0];
          const leadFigure = wantsFootprintAverage
            ? `${lead.average} ${footprintMetric} average per client (${lead.sum} total across ${lead.clients.length} client${lead.clients.length === 1 ? "" : "s"})`
            : wantsFootprintMedian
              ? `${lead.median} ${footprintMetric} median per client (${lead.sum} total across ${lead.clients.length} client${lead.clients.length === 1 ? "" : "s"})`
              : `${lead.sum} ${footprintMetric} total across ${lead.clients.length} client${lead.clients.length === 1 ? "" : "s"}`;
          // Ordinal role-footprint asks ("second manager by
          // devices?", Hinglish "dusra manager devices ke hisab
          // se") want that distinct level, ties named together,
          // like the state-group ordinal; before, the ordinal
          // was ignored and the most-devices headline answered
          // a second-place ask.
          const ROLE_ORDINALS = ordinalLookup();
          const roleOrdinalWord = meaningful.find((t) => ROLE_ORDINALS[t]);
          const roleOrdinal = roleOrdinalWord
            ? ROLE_ORDINALS[roleOrdinalWord] : null;
          const roleShare = meaningful.some((t) => ["share",
            "percentage", "percent", "proportion"].includes(t)) &&
            !wantsFootprintAverage && total > 0;
          const roleSharePct = (v) =>
            `${(Math.round((v / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric}`;
          let roleHeadline = `${wantsFewest ? "Fewest" : "Most"} ${footprintMetric} by ${group.noun}: ${lead.holder} (${leadFigure}${roleShare ? `, ${roleSharePct(lead.sum)}` : ""}).`;
          // Reverse role footprint / share ("second last manager
          // by share of total devices", bare "last manager by
          // devices") counts distinct levels up from the bottom;
          // before, the bare ordinal ranked from the top, so
          // second-last named the second-largest holder. Share
          // asks also carry the percentage of the total.
          const roleReverse = reverseOrdinal(
            group.noun === "manager" ? ["manager", "managers"] : ["tech"]);
          if (thresholdMatch && Number.isFinite(thresholdValue)
            && !wantsFootprintAverage && !wantsFootprintMedian
            && !roleOrdinal && !roleReverse && !topN && !bottomN) {
            // Threshold holder asks ("managers with more than
            // 100 users", "tech leads with fewer than 50
            // devices") want holders whose summed footprint
            // passes the comparison; before, the threshold was
            // dropped and the most-users headline answered.
            const passes = (v) => thresholdMatch.op === "gt" ? v > thresholdValue
              : thresholdMatch.op === "gte" ? v >= thresholdValue
              : thresholdMatch.op === "lt" ? v < thresholdValue
              : v <= thresholdValue;
            const shown = holders.filter((h) => passes(h.sum));
            roleHeadline = `${group.plural} with ${thresholdMatch.phrase} ${thresholdValue} ${footprintMetric} (${shown.length} of ${holders.length}): ${shown.length ? shown.map((h) => `${h.holder} ${h.sum}`).join("; ") : "none"}.`;
          } else if (bottomN && bottomN >= 1 && !roleReverse) {
            const valueOf = (h) => wantsFootprintAverage ? h.average : h.sum;
            const ascending = [...holders].sort((a, b) =>
              (valueOf(a) - valueOf(b)) || a.holder.localeCompare(b.holder));
            const shown = bottomSlice(ascending, valueOf);
            const tieNote = shown.length > bottomN
              ? ` (${shown.length} shown: tie at the cutoff)` : "";
            const shareNote = meaningful.some((t) => ["share",
              "percentage", "percent", "proportion"].includes(t)) &&
              !wantsFootprintAverage && total > 0;
            roleHeadline = `Bottom ${bottomN} ${group.plural.toLowerCase()} by ${shareNote ? `share of total ${footprintMetric}` : footprintMetric}${tieNote}: ${shown.map((h) => `${h.holder} ${valueOf(h)} ${footprintMetric}${shareNote ? ` (${(Math.round((valueOf(h) / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric})` : ""}`).join("; ")}.`;
          } else if (topN && topN >= 1 && !roleReverse && !wantsFewest) {
            // Top-N role footprint ("top 2 managers by devices",
            // Hinglish "sabse zyada devices wale 2 manager")
            // wants that slice; before, only the most headline
            // and the full list answered.
            const valueOf = (h) => wantsFootprintAverage ? h.average : h.sum;
            const descending = [...holders].sort((a, b) =>
              (valueOf(b) - valueOf(a)) || a.holder.localeCompare(b.holder));
            const shown = descending.length <= topN ? descending
              : descending.filter((h, i) =>
                i < topN || valueOf(h) === valueOf(descending[topN - 1]));
            const tieNote = shown.length > topN
              ? ` (${shown.length} shown: tie at the cutoff)` : "";
            const shareNote = meaningful.some((t) => ["share",
              "percentage", "percent", "proportion"].includes(t)) &&
              !wantsFootprintAverage && total > 0;
            roleHeadline = `Top ${topN} ${group.plural.toLowerCase()} by ${shareNote ? `share of total ${footprintMetric}` : footprintMetric}${tieNote}: ${shown.map((h) => `${h.holder} ${valueOf(h)} ${footprintMetric}${shareNote ? ` (${(Math.round((valueOf(h) / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric})` : ""}`).join("; ")}.`;
          } else if (roleReverse) {
            const valueOf = (h) => wantsFootprintAverage ? h.average : h.sum;
            const levels = [...new Set(holders.map(valueOf))]
              .sort((a, b) => a - b);
            const label = reverseOrdinalLabel(roleReverse);
            const shareNote = meaningful.some((t) => ["share",
              "percentage", "percent", "proportion"].includes(t)) &&
              !wantsFootprintAverage && total > 0;
            if (roleReverse <= levels.length) {
              const level = levels[roleReverse - 1];
              const picks = holders.filter((h) => valueOf(h) === level);
              const bottomHolders = holders
                .filter((h) => valueOf(h) === levels[0])
                .map((h) => h.holder);
              const figure = picks.length > 1
                ? `${level} ${footprintMetric} each`
                : wantsFootprintAverage
                  ? `${level} ${footprintMetric} average per client (${picks[0].sum} total across ${picks[0].clients.length} client${picks[0].clients.length === 1 ? "" : "s"})`
                  : `${level} ${footprintMetric} across ${picks[0].clients.length} client${picks[0].clients.length === 1 ? "" : "s"}${shareNote ? `, ${(Math.round((level / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric}` : ""}`;
              roleHeadline = `${label} ${group.noun} by ${shareNote ? `share of total ${footprintMetric}` : footprintMetric}: ${picks.map((h) => h.holder).join(" and ")} (${figure}; bottom level ${levels[0]} held by ${bottomHolders.join(" and ")}).`;
            } else {
              roleHeadline = `${label} ${group.noun} by ${shareNote ? `share of total ${footprintMetric}` : footprintMetric}: none, there are only ${levels.length} distinct levels (${levels.join(", ")}).`;
            }
          } else if (roleOrdinal) {
            const valueOf = (h) => wantsFootprintAverage ? h.average : h.sum;
            const levels = [...new Set(ordered.map(valueOf))];
            const word = roleOrdinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)));
            const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
            if (roleOrdinal <= levels.length) {
              const level = levels[roleOrdinal - 1];
              const picks = ordered.filter((h) => valueOf(h) === level);
              const topHolders = ordered.filter((h) =>
                valueOf(h) === levels[0]).map((h) => h.holder);
              // Ordinal share asks ("second manager by share")
              // carry the percentage in the headline like the
              // most/fewest and reverse forms; before, only the
              // list below showed it.
              const figure = picks.length > 1
                ? `${level} ${footprintMetric} each${roleShare ? `, ${roleSharePct(level)} each` : ""}`
                : wantsFootprintAverage
                  ? `${level} ${footprintMetric} average per client (${picks[0].sum} total across ${picks[0].clients.length} client${picks[0].clients.length === 1 ? "" : "s"})`
                  : `${level} ${footprintMetric} across ${picks[0].clients.length} client${picks[0].clients.length === 1 ? "" : "s"}${roleShare ? `, ${roleSharePct(level)}` : ""}`;
              roleHeadline = `${capWord} distinct level by ${footprintMetric} per ${group.noun}: ${picks.map((h) => h.holder).join(" and ")} (${figure}; top level ${levels[0]} held by ${topHolders.join(" and ")}).`;
            } else {
              roleHeadline = `${capWord} distinct level by ${footprintMetric} per ${group.noun}: none, there are only ${levels.length} distinct levels (${levels.join(", ")}).`;
            }
          }
          // Average/median beside a role group ("clients by
          // manager average devices", "manager wise median
          // users") lists each holder's per-client figure; before,
          // only the headline carried the average and the list
          // stated totals, and the median never appeared at all.
          parts.push(wantsFootprintAverage || wantsFootprintMedian
            ? `${roleHeadline} ${group.plural} by ${wantsFootprintAverage ? "average" : "median"} ${footprintMetric} per client: ${holders.map((h) => `${h.holder} ${wantsFootprintAverage ? h.average : h.median}${wantsFootprintAverage && wantsFootprintMedian ? `, median ${h.median}` : ""} (${h.sum} total across ${h.clients.length} client${h.clients.length === 1 ? "" : "s"}: ${h.clients.map((c) => `${c.label} ${c.count}`).join("; ")})`).join("; ")}.`
            : `${roleHeadline} ${group.plural} by total ${footprintMetric}: ${holders.map((h) => `${h.holder} ${h.sum}${roleShare ? ` (${roleSharePct(h.sum)})` : ""} (${h.clients.map((c) => `${c.label} ${c.count}`).join("; ")})`).join("; ")}.`);
        }
      } else if (wantsClosest) {
        const benchmarkValue = benchmarkWord === "median"
          ? median : total / clientCount;
        const benchmarkShown = benchmarkWord === "median" ? median : average;
        const nearest = Math.min(...clientFootprintRanking
          .map((r) => Math.abs(r.count - benchmarkValue)));
        const rows = clientFootprintRanking
          .filter((r) => Math.abs(Math.abs(r.count - benchmarkValue) - nearest) < 1e-9)
          .sort((a, b) => String(a.clientId).localeCompare(String(b.clientId)));
        const diffShown = Math.round(nearest * 10) / 10;
        parts.push(`Closest to the ${benchmarkWord} in ${footprintMetric} (${benchmarkWord} ${benchmarkShown} ${footprintMetric} per client): ${rows.map((r) => `${r.label} ${r.count}`).join("; ")} (${diffShown} ${nearest === 0 ? "exactly at" : rows[0].count > benchmarkValue ? "above" : "below"} the ${benchmarkWord}, across ${clientCount} clients).`);
      } else if (wantsBenchmark) {
        const benchmarkValue = benchmarkWord === "median"
          ? median : total / clientCount;
        const benchmarkShown = benchmarkWord === "median" ? median : average;
        const rows = clientFootprintRanking.filter((r) =>
          benchmarkDir === "above" ? r.count > benchmarkValue
            : benchmarkDir === "below" ? r.count < benchmarkValue
            : r.count === benchmarkValue);
        const benchmarkPhrase = benchmarkWord === "median"
          ? "the median" : benchmarkDir === "at" ? "the average" : "average";
        parts.push(rows.length
          ? `Clients ${benchmarkDir} ${benchmarkPhrase} in ${footprintMetric} (${rows.length} of ${clientCount}, ${benchmarkWord} ${benchmarkShown} ${footprintMetric} per client): ${rows.map((r) => `${r.label} ${r.count}`).join("; ")}.`
          : `Clients ${benchmarkDir} ${benchmarkPhrase} in ${footprintMetric} (0 of ${clientCount}, ${benchmarkWord} ${benchmarkShown} ${footprintMetric} per client): none.`);
      } else if (reverseOrdinal(["client", "clients"])) {
        const rev = reverseOrdinal(["client", "clients"]);
        const levels = [...new Set(ascending.map((r) => r.count))];
        const label = reverseOrdinalLabel(rev);
        if (rev <= levels.length) {
          const level = levels[rev - 1];
          const picks = ascending.filter((r) => r.count === level);
          parts.push(`${label} client by ${footprintMetric}: ${picks.map((r) => r.label).join(" and ")} (${level} ${footprintMetric}${picks.length > 1 ? " each" : ""}${meaningful.some((t) => ["share", "percentage", "percent", "proportion"].includes(t)) && total > 0 ? `, ${(Math.round((level / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric}${picks.length > 1 ? " each" : ""}` : ""}, distinct level ${rev} from the bottom of ${levels.length} distinct levels across ${clientCount} clients, ${total} ${footprintMetric} total).`);
        } else {
          parts.push(`${label} client by ${footprintMetric}: none, there are only ${levels.length} distinct levels (${levels.join(", ")}) across ${clientCount} clients.`);
        }
      } else if (ordinal) {
        // Ordinal ranks distinct levels, ties named together:
        // "second fewest devices" is the 7-device level, not one
        // of the two tied 4-device clients picked by sort order.
        const ranked = wantsFewest ? ascending : clientFootprintRanking;
        const levels = [...new Set(ranked.map((r) => r.count))];
        const word = ordinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) => ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (ordinal <= levels.length) {
          const level = levels[ordinal - 1];
          const picks = ranked.filter((r) => r.count === level);
          parts.push(`${capWord} ${wantsFewest ? "smallest" : "largest"} client by ${footprintMetric}: ${picks.map((r) => r.label).join(" and ")} (${level} ${footprintMetric}${picks.length > 1 ? " each" : ""}${meaningful.some((t) => ["share", "percentage", "percent", "proportion"].includes(t)) && total > 0 ? `, ${(Math.round((level / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric}${picks.length > 1 ? " each" : ""}` : ""}, distinct level ${ordinal} of ${levels.length} distinct levels across ${clientCount} clients, ${total} ${footprintMetric} total).`);
        } else {
          parts.push(`${capWord} ${wantsFewest ? "smallest" : "largest"} client by ${footprintMetric}: none, there are only ${levels.length} distinct levels (${levels.join(", ")}) across ${clientCount} clients.`);
        }
      } else if (wantsRange) {
        const smallest = ascending[0];
        const largest = clientFootprintRanking[0];
        const smallestAll = ascending.filter((r) => r.count === smallest.count);
        const largestAll = clientFootprintRanking.filter((r) => r.count === largest.count);
        parts.push(wantsDifference
          ? `Difference between the largest and smallest client by ${footprintMetric}: ${largest.count - smallest.count} ${footprintMetric} (largest ${largestAll.map((r) => r.label).join(" and ")} ${largest.count}${largestAll.length > 1 ? " each" : ""}, smallest ${smallestAll.map((r) => r.label).join(" and ")} ${smallest.count}${smallestAll.length > 1 ? " each" : ""}), across ${clientCount} clients (total ${total}, average ${average}, median ${median}).`
          : `${footprintMetric[0].toUpperCase()}${footprintMetric.slice(1)} range: ${smallest.count} to ${largest.count} ${footprintMetric} (spread ${largest.count - smallest.count}), smallest ${smallestAll.map((r) => r.label).join(" and ")} (${smallest.count}${smallestAll.length > 1 ? " each" : ""}), largest ${largestAll.map((r) => r.label).join(" and ")} (${largest.count}${largestAll.length > 1 ? " each" : ""}), across ${clientCount} clients (total ${total}, average ${average}, median ${median}).`);
      } else if (sliceN && sliceN >= 1 && !thresholdMatch) {
        const ranked = wantsFewest || meaningful.includes("bottom") ||
            (bottomN && sliceN === bottomN && !topN)
          ? ascending : clientFootprintRanking;
        const shown = sliceOf(ranked, Math.min(sliceN, clientCount));
        const tieNote = shown.length > sliceN
          ? ` (${shown.length} shown: tie at the cutoff)` : "";
        const label = ranked === ascending
          ? `Smallest ${sliceN} clients by ${footprintMetric}`
          : `Top ${sliceN} clients by ${footprintMetric}`;
        const sliceSum = shown.reduce((acc, r) => acc + r.count, 0);
        const slicePct = total > 0
          ? Math.round((sliceSum / total) * 1000) / 10 : 0;
        parts.push(`${label}${tieNote}: ${shown.map((r) => `${r.label} ${r.count}`).join("; ")}. Combined: ${sliceSum} of ${total} ${footprintMetric} (${slicePct.toFixed(1)}% of all ${footprintMetric}).`);
      } else if (thresholdMatch && Number.isFinite(thresholdValue)) {
        const inThreshold = clientFootprintRanking.filter((r) =>
          thresholdMatch.op === "gt" ? r.count > thresholdValue
            : thresholdMatch.op === "gte" ? r.count >= thresholdValue
              : thresholdMatch.op === "lt" ? r.count < thresholdValue
                : r.count <= thresholdValue);
        parts.push(inThreshold.length
          ? `Clients with ${thresholdMatch.phrase} ${thresholdValue} ${footprintMetric} (${inThreshold.length} of ${clientCount}): ${inThreshold.map((r) => `${r.label} ${r.count}`).join("; ")}.`
          : `Clients with ${thresholdMatch.phrase} ${thresholdValue} ${footprintMetric} (0 of ${clientCount}): none.`);
      } else if (meaningful.some((t) => ["sort", "sorted"].includes(t))) {
        const isAscending = meaningful.includes("ascending");
        const ordered = isAscending ? ascending : clientFootprintRanking;
        parts.push(`Clients sorted by ${footprintMetric} ${isAscending ? "ascending" : "descending"} (${clientCount}): ${ordered.map((r) => `${r.label} ${r.count}`).join("; ")}.`);
      } else {
        const listShare = footprintMetric !== "users+devices" &&
          meaningful.some((t) => ["share", "percentage", "percent", "proportion"].includes(t)) && total > 0;
        parts.push(`${headline} ${footprintMetric[0].toUpperCase()}${footprintMetric.slice(1)} per client (${total} ${footprintMetric} total across ${clientCount} clients): ${clientFootprintRanking.map((r) => footprintMetric === "users+devices" ? `${r.label} ${r.count} (${r.users} users + ${r.devices} devices)` : `${r.label} ${r.count}${listShare ? ` (${(Math.round((r.count / total) * 1000) / 10).toFixed(1)}% of all ${footprintMetric})` : ""}`).join("; ")}.`);
      }
    } else {
      parts.push(`No client footprint facts record ${footprintMetric} counts yet.`);
    }
  }
  let stateDifference = null;
  if (wantsRegionCompare) {
    const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
    const footprintOf = (clientId) => {
      const node = nodes.find((n) => n?.id === clientId);
      for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
        const m = String(f?.text || "").match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) return { users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, "")) };
      }
      return { users: 0, devices: 0 };
    };
    const CANADA_CODES = new Set(["BC", "AB", "SK", "MB", "ON", "QC",
      "NB", "NS", "PE", "NL", "YT", "NT", "NU"]);
    const regionOf = (placeLabel) => {
      const code = placeLabel.includes(",")
        ? placeLabel.split(",").pop().trim().toUpperCase() : "";
      return { code, country: CANADA_CODES.has(code) ? "Canada" : "USA" };
    };
    const clientsByRegion = new Map();
    for (const e of edges) {
      if (e?.type !== "LOCATED_IN") continue;
      const place = labelById.get(e.target) || String(e.target);
      const { code, country } = regionOf(place);
      const keys = [code, country,
        ...(code === "AB" ? ["Alberta"] : []),
        ...(code === "BC" ? ["BC"] : [])];
      for (const key of new Set(keys)) {
        if (!clientsByRegion.has(key)) clientsByRegion.set(key, new Set());
        clientsByRegion.get(key).add(e.source);
      }
    }
    const named = [];
    for (const t of meaningful) {
      const key = t === "bc" ? "BC" : t === "alberta" ? "Alberta"
        : ["canada", "canadian"].includes(t) ? "Canada"
        : ["usa", "america", "american"].includes(t) ? "USA" : null;
      if (key && !named.includes(key)) named.push(key);
    }
    const metric = meaningful.some((t) => ["devices", "device"].includes(t))
      && !meaningful.some((t) => ["users", "user"].includes(t))
      ? "devices" : "users";
    const wantsAverage = meaningful.some((t) => ["average", "mean"].includes(t));
    const sides = named.map((key) => {
      const ids = [...(clientsByRegion.get(key) || [])];
      const total = ids.reduce((sum, id) => sum + footprintOf(id)[metric], 0);
      const avg = ids.length ? Math.round((total / ids.length) * 10) / 10 : 0;
      return { key, count: ids.length, total, avg,
        labels: ids.map((id) => labelById.get(id) || id).sort() };
    }).filter((side) => side.count > 0);
    if (sides.length >= 2) {
      const describeSide = (side) => wantsAverage
        ? `${side.key}: average ${side.avg} ${metric} per client (${side.total} ${metric} across ${side.count} clients: ${side.labels.join(", ")})`
        : `${side.key}: ${side.total} ${metric} across ${side.count} clients (${side.labels.join(", ")})`;
      const [a, b] = sides;
      const aVal = wantsAverage ? a.avg : a.total;
      const bVal = wantsAverage ? b.avg : b.total;
      const verdict = aVal === bVal
        ? `${a.key} and ${b.key} are equal on ${wantsAverage ? "average " : "total "}${metric} (${aVal} each)`
        : `${aVal > bVal ? a.key : b.key} has more ${wantsAverage ? "average " : "total "}${metric} than ${aVal > bVal ? b.key : a.key} (${Math.max(aVal, bVal)} vs ${Math.min(aVal, bVal)})`;
      parts.push(`${verdict}. ${sides.map(describeSide).join("; ")}.`);
    }
  }
  const exclusive = Boolean(stateGroupAsk) || Boolean(stateGroupFootprintAsk) || wantsRolePair || wantsVerifiedWindow || wantsRegionCompare || wantsAttention || wantsQuestions || wantsOldest || wantsNewest || wantsLastVerified || wantsManagerRanking || wantsManagerList || wantsRelationTypes || wantsClientList || wantsChanges || wantsHelp || wantsMissingList || wantsStatusList || wantsDomainList || wantsOverview || wantsDataAge || roleCoverage.length > 0 || wantsCompleteList || wantsUnverifiedList || wantsVerifiedList || wantsBareCount || wantsTechLeadList || wantsClientSizeRanking || wantsNodeConnectionRanking || wantsVerification || wantsEdgeGroups.length > 0 || wantsFootprintRanking || wantsStateFootprintTotal || wantsSharedManager || wantsSharedTechLead || wantsSharedPair || wantsBothRoles || wantsRecordAgeStats || wantsPercentage || combinedStates || wantsStateDifference || wantsCallFirst || wantsQueuePosition || wantsQueueList || Boolean(queueSlice) || wantsVerifiedRoster || wantsMostOpenQuestions || verifiedCompletenessAsk || Boolean(clientMetricAsk);
  if (exclusive && evaluatedRecords.length) {
    const ageOf = (r) => (r.ageDays === null ? Number.MAX_SAFE_INTEGER : r.ageDays);
    const oldestFirst = [...evaluatedRecords].sort((a, b) =>
      (ageOf(b) - ageOf(a)) || String(a.clientId).localeCompare(String(b.clientId)));
    const describe = (r) => `${r.label} (${r.ageDays === null ? "unverified" : `${r.ageDays}d since ${r.lastVerified}`}${r.reasons?.length ? `, ${r.reasons.join(", ")}` : ""})`;
    if (wantsHelp) {
      parts.push("Ask me about the synthetic MSP graph: a client by name or ID (Rossi, CL-001), a person or place (who is Lucia Fernandez?), totals (how many clients?), the flagged queue (what needs attention?), open questions, missing information, who manages the most clients, what changed recently, or what to do next. Search finds a client, person or place by name; Dump saves a note locally; Sync re-reads the graph and freshness summary.");
    }
    if (clientMetricAsk) {
      const footprintOfClient = (clientId) => {
        const node = nodes.find((n) => n?.id === clientId);
        for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
          const m = String(f?.text || "").match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
          if (m) return { users: Number(m[1].replace(/,/g, "")),
            devices: Number(m[2].replace(/,/g, "")) };
        }
        return { users: 0, devices: 0 };
      };
      const askedDevices = meaningful.some((t) =>
        ["devices", "device"].includes(t));
      const askedUsers = meaningful.some((t) =>
        ["users", "user"].includes(t));
      const askedShare = meaningful.some((t) =>
        ["share", "percentage", "percent", "proportion"].includes(t));
      const askedRatio = meaningful.some((t) =>
        ["ratio", "ratios"].includes(t));
      const allFootprints = evaluatedRecords.map((r) =>
        footprintOfClient(r.clientId));
      const totalDevices = allFootprints.reduce((s, f) => s + f.devices, 0);
      const totalUsers = allFootprints.reduce((s, f) => s + f.users, 0);
      const pctOf = (n, d) => d
        ? `${Math.round((n / d) * 1000) / 10}%` : "undefined";
      const rows = clientMetricAsk.matches.map((r) => {
        const fp = footprintOfClient(r.clientId);
        if (askedRatio) {
          const perUser = fp.users
            ? Math.round((fp.devices / fp.users) * 100) / 100 : 0;
          const perDevice = fp.devices
            ? Math.round((fp.users / fp.devices) * 100) / 100 : 0;
          return `${r.label}: ${perUser} devices per user (${perDevice} users per device; ${fp.devices} devices, ${fp.users} users)`;
        }
        if (askedShare) {
          return askedDevices && !askedUsers
            ? `${r.label}: ${pctOf(fp.devices, totalDevices)} of all devices (${fp.devices} of ${totalDevices})`
            : askedUsers && !askedDevices
              ? `${r.label}: ${pctOf(fp.users, totalUsers)} of all users (${fp.users} of ${totalUsers})`
              : `${r.label}: ${pctOf(fp.devices, totalDevices)} of all devices (${fp.devices} of ${totalDevices}), ${pctOf(fp.users, totalUsers)} of all users (${fp.users} of ${totalUsers})`;
        }
        return askedDevices && !askedUsers
          ? `${r.label}: ${fp.devices} devices (${fp.users} users)`
          : askedUsers && !askedDevices
            ? `${r.label}: ${fp.users} users (${fp.devices} devices)`
            : `${r.label}: ${fp.users} users, ${fp.devices} devices`;
      });
      const askedMedian = meaningful.includes("median");
      const askedAverage = meaningful.some((t) =>
        ["average", "mean", "avg"].includes(t));
      let metricSummary = "";
      if (askedAverage || askedMedian) {
        const statOf = (values) => {
          const sorted = [...values].sort((a, b) => a - b);
          const mid = Math.floor(sorted.length / 2);
          const raw = askedMedian
            ? (sorted.length % 2 ? sorted[mid]
              : (sorted[mid - 1] + sorted[mid]) / 2)
            : values.reduce((s, v) => s + v, 0) / values.length;
          return Math.round(raw * 10) / 10;
        };
        const matchFps = clientMetricAsk.matches.map((r) =>
          footprintOfClient(r.clientId));
        const statWord = askedMedian ? "Median" : "Average";
        const across = clientMetricAsk.matches.length > 1
          ? ` across the ${clientMetricAsk.matches.length} matched clients`
          : "";
        metricSummary = askedDevices && !askedUsers
          ? `${statWord} ${statOf(matchFps.map((f) => f.devices))} devices per client${across}. `
          : askedUsers && !askedDevices
            ? `${statWord} ${statOf(matchFps.map((f) => f.users))} users per client${across}. `
            : `${statWord} ${statOf(matchFps.map((f) => f.devices))} devices and ${statOf(matchFps.map((f) => f.users))} users per client${across}. `;
      }
      parts.push(metricSummary + (clientMetricAsk.matches.length > 1
        ? `"${clientMetricAsk.nameTokens.join(" ")}" matches ${clientMetricAsk.matches.length} clients: ${rows.join("; ")}.`
        : `${rows[0]}.`));
    }
    if (wantsPercentage && !clientMetricAsk && !stateGroupAsk && !stateGroupFootprintAsk && !verifiedCompletenessAsk) {
      const total = summary.totalRecords || evaluatedRecords.length;
      const share = (label, count) => {
        const pct = total ? Math.round((count / total) * 1000) / 10 : 0;
        return `${label}: ${Number.isInteger(pct) ? pct : pct.toFixed(1)}% (${count} of ${total} records)`;
      };
      // A named state qualifier owns the share, negated or combined:
      // "what percentage are not stale?" is the complement share
      // (0%), never the named state's 100%; "stale but not missing
      // info" shares the intersection. No state named keeps the
      // fresh/stale/missing-info trio.
      // Flagged/attention and verified read through their extra
      // states here ("flagged share", "verified percentage"):
      // aggregateStates never carries them, so those forms
      // printed the fresh/stale/missing trio instead.
      const percentageState = bareStateShare
        ? qualifierState(meaningful, true)
        : aggregateStates || flaggedGroupState || verifiedGroupState;
      if (percentageState) {
        const label = stateGroupLabel(percentageState);
        const count = evaluatedRecords.filter((r) =>
          clientInStateGroup(percentageState, r)).length;
        parts.push(`${share(`${label[0].toUpperCase()}${label.slice(1)}`, count)}.`);
      } else {
        parts.push(`${share("Fresh", summary.fresh)}; ${share("Stale", summary.stale)}; ${share("Missing-info", summary.missingInfo)}.`);
      }
    }
    if (wantsStateDifference && !wantsPercentage) {
      const [stateA, stateB] = aggregateStateParts;
      const countA = evaluatedRecords.filter((r) =>
        clientInStateGroup(stateA, r)).length;
      const countB = evaluatedRecords.filter((r) =>
        clientInStateGroup(stateB, r)).length;
      const labelA = stateGroupLabel(stateA);
      const labelB = stateGroupLabel(stateB);
      const diff = countA - countB;
      const verdict = diff > 0
        ? `${diff} more ${labelA} than ${labelB}`
        : diff < 0
          ? `${-diff} fewer ${labelA} than ${labelB}`
          : `no difference, equal numbers of ${labelA} and ${labelB}`;
      stateDifference = {
        states: [stateA, stateB], counts: [countA, countB], difference: diff
      };
      parts.push(`Difference: ${countA} ${labelA} vs ${countB} ${labelB}, ${verdict}.`);
    }
    if (combinedStates && !wantsPercentage && !wantsStateDifference
      && !stateGroupAsk && !stateGroupFootprintAsk) {
      const inCombined = oldestFirst.filter((r) =>
        clientInStateGroup(aggregateStates, r));
      const label = stateGroupLabel(aggregateStates);
      const heading = `${label[0].toUpperCase()}${label.slice(1)}`;
      parts.push(inCombined.length
        ? `${heading} records (${inCombined.length}, oldest first): ${inCombined.map((r) => r.label).join("; ")}.`
        : `${heading} records: none.`);
      // Share form ("what share of stale clients are complete?",
      // "what share of complete clients are stale?"): the first
      // named state is the denominator pool, so the two phrasings
      // honestly differ (3 of 10 stale = 30%, 3 of 3 complete =
      // 100%) instead of listing records with no share at all.
      if (meaningful.includes("share")
        && aggregateStates.includes("&")
        && aggregateStateParts.length === 2) {
        const pool = evaluatedRecords.filter((r) =>
          clientInStateGroup(aggregateStateParts[0], r)).length;
        // An empty denominator pool has no share: "0% (0 of 0
        // unverified clients)" invents a percentage over
        // nothing, so state undefined like sharePercent does.
        parts.push(`Share: ${sharePercent(inCombined.length, pool)} (${inCombined.length} of ${pool} ${stateGroupLabel(aggregateStateParts[0])} clients${pool ? "" : ", pool is empty"}).`);
      }
    }
    if (wantsStatusList) {
      // A negated state is its exact complement ("not stale" also
      // includes incomplete records, "not fresh" stale + incomplete),
      // never the opposite pole alone.
      for (const state of ["fresh", "stale"]) {
        if (!meaningful.includes(state)) continue;
        const neg = stateWordNegated(meaningful, [state]);
        const inState = oldestFirst.filter((r) =>
          neg ? r.status !== state : r.status === state);
        const label = neg ? `Not ${state}` : `${state[0].toUpperCase()}${state.slice(1)}`;
        parts.push(inState.length
          ? `${label} records (${inState.length}, oldest first): ${inState.map(describe).join("; ")}.`
          : neg
            ? `Not ${state} records: none, every record is ${state}.`
            : `No records are ${state}: ${state === "fresh" ? "every record is flagged stale or incomplete" : "every record is fresh"}.`);
      }
    }
    if (wantsMissingList && !wantsClientCoverage.length && !verifiedCompletenessAsk) {
      if (stateWordNegated(meaningful, ["missing"])) {
        const complete = oldestFirst.filter((r) => !hasMissingInfoReasons(r.reasons));
        parts.push(complete.length
          ? `Not missing information (${complete.length} records, complete): ${complete.map((r) => r.label).join("; ")}.`
          : "Every record is missing information: no record is complete.");
      } else {
        const missing = oldestFirst.filter((r) => hasMissingInfoReasons(r.reasons));
        parts.push(missing.length
          ? `Missing information (${missing.length} records, oldest first): ${missing.map((r) => `${r.label} on ${primaryFieldForReasons(r.reasons || [])}`).join("; ")}.`
          : "No records are missing information: every record is complete.");
      }
    }
    if (wantsOldest) {
      parts.push(`Oldest record: ${describe(oldestFirst[0])}. Next oldest: ${oldestFirst.slice(1, 4).map(describe).join("; ")}.`);
    }
    if (wantsNewest) {
      const newestFirst = [...oldestFirst].reverse();
      parts.push(`Newest record: ${describe(newestFirst[0])}. Next newest: ${newestFirst.slice(1, 4).map(describe).join("; ")}.`);
    }
    if (wantsLastVerified) {
      const dated = oldestFirst.filter((r) => r.ageDays !== null && r.lastVerified);
      const undated = oldestFirst.filter((r) => r.ageDays === null || !r.lastVerified);
      if (!dated.length) {
        parts.push(`Last verified: no client has a verified date recorded yet (${undated.length} of ${oldestFirst.length} unverified).`);
      } else {
        const newestDate = dated[dated.length - 1].lastVerified;
        const oldestDate = dated[0].lastVerified;
        const mostRecent = dated.filter((r) => r.lastVerified === newestDate);
        const longestAgo = dated.filter((r) => r.lastVerified === oldestDate);
        const roster = [...dated].sort((a, b) =>
          String(a.clientId).localeCompare(String(b.clientId)))
          .map((r) => `${r.label} ${r.lastVerified} (${r.ageDays}d ago)`)
          .join("; ");
        parts.push(newestDate === oldestDate
          ? `Last verified: every dated client was last verified on the same date, ${newestDate} (${dated[0].ageDays}d ago, ${dated.length} of ${oldestFirst.length} clients), so most recently and longest ago are the same set. Last verified by client: ${roster}.${undated.length ? ` No verified date: ${undated.map((r) => r.label).join("; ")}.` : ""}`
          : `Most recently verified: ${newestDate} (${mostRecent[0].ageDays}d ago): ${mostRecent.map((r) => r.label).join("; ")}. Verified longest ago: ${oldestDate} (${longestAgo[0].ageDays}d ago): ${longestAgo.map((r) => r.label).join("; ")}. Last verified by client: ${roster}.${undated.length ? ` No verified date: ${undated.map((r) => r.label).join("; ")}.` : ""}`);
        // Completeness-scoped recency ("which complete client
        // was verified most recently?"): the roster above is
        // every client, so name the scoped winner set and its
        // tie explicitly instead of leaving the reader to
        // intersect two lists by eye.
        if (completenessTarget) {
          const scoped = dated.filter((r) =>
            completenessTarget === "complete"
              ? !hasMissingInfoReasons(r.reasons)
              : hasMissingInfoReasons(r.reasons));
          const scopedLabel = completenessTarget === "complete"
            ? "complete" : "missing info";
          if (scoped.length) {
            const scopedNewest = scoped[scoped.length - 1].lastVerified;
            const tied = scoped.filter((r) =>
              r.lastVerified === scopedNewest);
            parts.push(`Most recently verified among ${scopedLabel} clients: ${scopedNewest} (${tied[0].ageDays}d ago)${tied.length > 1 ? `, tied ${tied.length} of ${scoped.length} ${scopedLabel} clients` : ""}: ${tied.map((r) => r.label).join("; ")}.`);
          } else {
            parts.push(`Most recently verified among ${scopedLabel} clients: none, no ${scopedLabel} client has a verified date.`);
          }
        }
      }
    }
    if (wantsVerifiedWindow) {
      const dated = oldestFirst.filter((r) => r.lastVerified);
      // Share form ("verified last 30 days share kitna hai")
      // wants the percentage beside the count; before, only
      // "0 of 10" answered and the share word was dropped.
      const windowShare = meaningful.includes("share")
        || wantsPercentageAsk(meaningful);
      const shareOf = (count) => windowShare
        ? `${sharePercent(count, oldestFirst.length)} (${count} of ${oldestFirst.length} clients)`
        : `${count} of ${oldestFirst.length} clients`;
      if (verifiedWindowMatch || recentVerifiedShare) {
        const days = verifiedWindowMatch
          ? Number(verifiedWindowMatch[1])
          : (evaluatedRecords[0]?.windowDays ?? DEFAULT_WINDOW_DAYS);
        const inside = dated.filter((r) => r.ageDays !== null && r.ageDays <= days);
        if (verifiedWindowOutside) {
          // "Which clients have not been verified in the last 30
          // days?" wants the outside-window roster named, not
          // only the inside count.
          const outside = oldestFirst.filter((r) => !inside.includes(r));
          parts.push(outside.length
            ? `Not verified in the last ${days} days: ${shareOf(outside.length)}: ${outside.map((r) => r.lastVerified ? `${r.label} ${r.lastVerified} (${r.ageDays}d ago)` : `${r.label} (no verified date)`).join("; ")}.`
            : `Not verified in the last ${days} days: none, every client was verified inside that window.`);
        } else {
          parts.push(`Verified in the last ${days} days: ${shareOf(inside.length)}${inside.length ? `: ${inside.map((r) => `${r.label} ${r.lastVerified} (${r.ageDays}d ago)`).join("; ")}` : ""}. ${oldestFirst.length - inside.length} not verified in that window${dated.length && inside.length < dated.length ? ` (oldest verified ${dated[0].lastVerified}, ${dated[0].ageDays}d ago)` : ""}.`);
        }
      } else if (verifiedMonthMatch) {
        const [, dir, monthName, year] = verifiedMonthMatch;
        const monthStart = `${year}-${String(MONTHS[monthName]).padStart(2, "0")}-01`;
        const nextMonth = MONTHS[monthName] === 12
          ? `${Number(year) + 1}-01-01`
          : `${year}-${String(MONTHS[monthName] + 1).padStart(2, "0")}-01`;
        const inside = dated.filter((r) => dir === "before"
          ? r.lastVerified < monthStart
          : dir === "in"
            ? r.lastVerified >= monthStart && r.lastVerified < nextMonth
            : r.lastVerified >= monthStart);
        const phrase = dir === "in"
          ? `in ${monthName[0].toUpperCase()}${monthName.slice(1)} ${year}`
          : `${dir} ${monthName[0].toUpperCase()}${monthName.slice(1)} ${year}`;
        parts.push(`Verified ${phrase}: ${shareOf(inside.length)}${inside.length ? `: ${inside.map((r) => `${r.label} ${r.lastVerified}`).join("; ")}` : ""}.`);
      }
    }
    if (verifiedCompletenessAsk) {
      const days = verifiedWindowMatch
        ? Number(verifiedWindowMatch[1]) : null;
      const pool = oldestFirst.filter((r) =>
        verifiedScope === "ever" ? r.ageDays !== null
          : verifiedScope === "never" ? r.ageDays === null
            : verifiedScope === "inside-window"
              ? r.ageDays !== null && r.ageDays <= days
              : !(r.ageDays !== null && r.ageDays <= days));
      const poolLabel = verifiedScope === "ever" ? "verified"
        : verifiedScope === "never"
          ? "not verified (no verified date)"
          : verifiedScope === "inside-window"
            ? `verified in the last ${days} days`
            : `not verified in the last ${days} days`;
      const hits = pool.filter((r) => completenessTarget === "complete"
        ? !hasMissingInfoReasons(r.reasons)
        : hasMissingInfoReasons(r.reasons));
      const targetLabel = completenessTarget === "complete"
        ? "complete" : "missing info";
      parts.push(`Among ${poolLabel} clients (${pool.length}), ${targetLabel}: ${hits.length} (${pool.length ? `${sharePercent(hits.length, pool.length)} of ${poolLabel} clients` : "share undefined, pool is empty"})${hits.length ? `: ${hits.map((r) => r.label).join("; ")}` : ""}.`);
    }
    // A flagged group share/ranking already answered above;
    // printing the whole flagged queue under it buries the
    // share the user asked for.
    if (wantsAttention && !bareStateShare && !stateGroupAsk &&
        !stateGroupFootprintAsk && !wantsStateFootprintTotal &&
        !wantsCallFirst && !queueSlice) {
      const flagged = oldestFirst.filter((r) => r.flagged);
      parts.push(flagged.length
        ? `Needs attention (${flagged.length} flagged, oldest first): ${flagged.slice(0, 10).map(describe).join("; ")}.`
        : "Nothing needs attention: no records are flagged.");
    }
    if (wantsClientList) {
      const alphabetical = meaningful.some((t) =>
        ["alphabetically", "alphabetical", "name", "names"].includes(t));
      const nameOf = (r) => String(r.label).split("·").pop().trim();
      const roster = [...evaluatedRecords].sort((a, b) => alphabetical
        ? nameOf(a).localeCompare(nameOf(b))
        : String(a.clientId).localeCompare(String(b.clientId)));
      parts.push(alphabetical
        ? `Clients alphabetically (${roster.length}): ${roster.map((r) => r.label).join("; ")}.`
        : `Clients (${roster.length}): ${roster.map((r) => r.label).join("; ")}.`);
    }
    if (wantsChanges) {
      const total = Number(summary.changelogTotal || 0);
      parts.push(total
        ? `Changes recorded: ${total} changelog entr${total === 1 ? "y" : "ies"}.`
        : "No changes recorded yet: the changelog is empty, so nothing has been updated since the synthetic records were seeded.");
    }
    if (wantsDataAge) {
      const dated = oldestFirst.filter((r) => r.ageDays !== null && r.lastVerified);
      if (dated.length) {
        const oldest = dated[0];
        const newest = dated[dated.length - 1];
        parts.push(`Data freshness: newest record last verified ${newest.lastVerified} (${newest.ageDays}d ago, ${newest.label}); oldest verified ${oldest.lastVerified} (${oldest.ageDays}d ago, ${oldest.label}). ${summary.fresh} fresh, ${summary.stale} stale of ${summary.totalRecords} records.`);
      } else {
        parts.push("No record has a verified date yet, so data age cannot be measured.");
      }
    }
    if (wantsRecordAgeStats) {
      const ages = evaluatedRecords
        .map((r) => r.ageDays)
        .filter((a) => a !== null && a !== undefined)
        .sort((a, b) => a - b);
      if (ages.length) {
        const totalAge = ages.reduce((sum, a) => sum + a, 0);
        const averageAge = Math.round((totalAge / ages.length) * 10) / 10;
        const mid = Math.floor(ages.length / 2);
        const medianAge = ages.length % 2
          ? ages[mid]
          : (ages[mid - 1] + ages[mid]) / 2;
        const unverifiedCount = evaluatedRecords.length - ages.length;
        parts.push(`Record age: average ${averageAge} days, median ${medianAge} days, youngest ${ages[0]} days, oldest ${ages[ages.length - 1]} days across ${ages.length} dated record${ages.length === 1 ? "" : "s"}${unverifiedCount ? ` (${unverifiedCount} unverified, no age)` : ""}.`);
      } else {
        parts.push("No record has a verified date yet, so record age cannot be measured.");
      }
    }
    if (wantsQuestions) {
      const flagged = oldestFirst.filter((r) => r.flagged);
      parts.push(flagged.length
        ? `Open questions (${flagged.length}, oldest first): ${flagged.slice(0, 10).map((r) => `${r.label} on ${primaryFieldForReasons(r.reasons || [])}`).join("; ")}.`
        : "No open questions: every record is fresh and complete.");
    }
    if (wantsMostOpenQuestions) {
      const fewest = meaningful.some((t) => ["fewest", "least"].includes(t));
      const counted = oldestFirst.map((r) => ({
        label: r.label, count: r.flagged ? 1 : 0
      }));
      const target = fewest
        ? Math.min(...counted.map((c) => c.count))
        : Math.max(...counted.map((c) => c.count));
      const tied = counted.filter((c) => c.count === target);
      const noun = target === 1 ? "open question" : "open questions";
      parts.push(tied.length === counted.length
        ? `${fewest ? "Fewest" : "Most"} open questions: tie between all ${counted.length} clients (${target} ${noun} each).`
        : `${fewest ? "Fewest" : "Most"} open questions: ${tied.map((c) => c.label).join("; ")} (${target} ${noun} each).`);
    }
    if (wantsOpenQuestionsGroup) {
      const labelById = new Map(nodes.map((n) =>
        [n.id, String(n.label || n.id)]));
      const recordById = new Map(evaluatedRecords.map((r) =>
        [r.clientId, r]));
      const byGroup = new Map();
      for (const e of edges) {
        if (e?.type !== wantsOpenQuestionsGroup.type) continue;
        const rawTarget = labelById.get(e.target) || String(e.target);
        const target = wantsOpenQuestionsGroup.transform
          ? wantsOpenQuestionsGroup.transform(rawTarget) : rawTarget;
        if (!byGroup.has(target)) byGroup.set(target, []);
        byGroup.get(target).push(e.source);
      }
      const rows = [...byGroup.entries()].map(([name, ids]) => {
        const flaggedIds = ids.filter((id) => {
          const record = recordById.get(id);
          return record?.flagged && (!aggregateStates ||
            clientInStateGroup(aggregateStates, record));
        });
        return { name, count: flaggedIds.length, ids: flaggedIds,
          clients: flaggedIds.map((id) =>
            labelById.get(id) || id).sort() };
      }).sort((a, b) => (b.count - a.count) ||
        a.name.localeCompare(b.name));
      if (rows.length) {
        const fewest = meaningful.some((t) =>
          ["fewest", "least", "lowest"].includes(t));
        // Bare "top" is the most direction here too ("top
        // managers by open questions"), mirroring bare "bottom"
        // mapping to fewest in normalizeAskTokens; before, the
        // bottom form headlined Fewest while the top form gave
        // only the per-group rows with no Most headline. A top-N
        // slice still wins over this headline below.
        const ranking = meaningful.some((t) =>
          ["most", "fewest", "least", "largest", "highest",
            "lowest", "top"].includes(t));
        const edge = fewest ? rows[rows.length - 1] : rows[0];
        const leaders = rows.filter((r) => r.count === edge.count);
        const leaderText = leaders.map((r) => r.name).join(" and ");
        // Pool share: each group's slice of ALL open questions,
        // so the denominator is the flagged pool itself, not the
        // sum of group counts. For one-group-per-client kinds
        // (manager / tech lead / city / stack) the two agree and
        // slices sum to 100%; compliance is multi-assignment
        // (4 clients under 2 frameworks each, 6 under none), and
        // dividing by the 8 assignments hid the 6 unassigned
        // clients behind a fabricated 25.0% (2 of 8). An empty
        // pool has no share: say undefined, never 0% of 0.
        const poolTotal = oldestFirst.filter((r) => r.flagged &&
          (!aggregateStates ||
            clientInStateGroup(aggregateStates, r))).length;
        const assignedIds = new Set(rows.flatMap((r) => r.ids));
        const assignments = rows.reduce((sum, r) => sum + r.count, 0);
        const unassigned = poolTotal - assignedIds.size;
        const wantsShare = meaningful.some((t) =>
          ["share", "percentage", "percent",
            "proportion"].includes(t));
        const shareOf = (r) => poolTotal > 0
          ? `${(Math.round((r.count / poolTotal) * 1000) / 10).toFixed(1)}%`
          : "undefined";
        const shareNote = unassigned > 0 ||
            assignments !== assignedIds.size
          ? ` (${unassigned} of ${poolTotal} flagged clients have no ${wantsOpenQuestionsGroup.noun} recorded${assignments !== assignedIds.size ? `, and ${assignedIds.size} clients sit under ${assignments} ${wantsOpenQuestionsGroup.plural} between them` : ""}, so shares are of all ${poolTotal} open questions and need not sum to 100%)`
          : "";
        const shareHeadline = wantsShare
          ? poolTotal > 0
            ? `Share of open questions by ${wantsOpenQuestionsGroup.noun}: ${rows.map((r) => `${r.name} ${shareOf(r)} (${r.count} of ${poolTotal})`).join("; ")}${shareNote}. `
            : `Share of open questions by ${wantsOpenQuestionsGroup.noun}: no open questions (0 of 0), so the share is undefined for every ${wantsOpenQuestionsGroup.noun}. `
          : "";
        // Ordinal form: that distinct count level, ties named
        // together (top tied at 4, so second-most is the 1 level).
        const GROUP_ORDINALS = ordinalLookup();
        const ordinalWord = meaningful.find((t) =>
          GROUP_ORDINALS[t]);
        let ordinalHeadline = "";
        if (ordinalWord) {
          const levels = [...new Set(rows.map((r) => r.count))]
            .sort((a, b) => b - a);
          const level = levels[GROUP_ORDINALS[ordinalWord] - 1];
          const atLevel = level === undefined ? []
            : rows.filter((r) => r.count === level);
          const levelText = atLevel.map((r) => r.name).join(" and ");
          ordinalHeadline = atLevel.length
            ? `${ordinalWord[0].toUpperCase()}${ordinalWord.slice(1)} most open questions by ${wantsOpenQuestionsGroup.noun}: ${atLevel.length > 1 ? `tie between ${levelText} (${level} each)` : `${levelText} (${level})`}. `
            : `No ${ordinalWord} most open questions by ${wantsOpenQuestionsGroup.noun}: only ${levels.length} distinct count level${levels.length === 1 ? "" : "s"} (${levels.join(", ")}). `;
        }
        const headline = ranking && !ordinalWord
          ? `${fewest ? "Fewest" : "Most"} open questions by ${wantsOpenQuestionsGroup.noun}: ${leaders.length > 1 ? `tie between ${leaderText} (${edge.count} each)` : `${leaderText} (${edge.count})`}. `
          : "";
        // Top/bottom-N and reverse open-question slices
        // ("bottom 2 managers by open questions", "last manager
        // by open questions") want that slice / bottom level;
        // before, bottom-N answered the bare question list and
        // top-N the workload ranking (same numbers by accident,
        // wrong label).
        const oqReverse = reverseOrdinal(
          wantsOpenQuestionsGroup.words);
        let sliceHeadline = "";
        if (bottomN && bottomN >= 1 && !oqReverse) {
          const ascending = [...rows].sort((a, b) =>
            (a.count - b.count) || a.name.localeCompare(b.name));
          const shown = bottomSlice(ascending, (r) => r.count);
          const tieNote = shown.length > bottomN
            ? ` (${shown.length} shown: tie at the cutoff)` : "";
          sliceHeadline = `Bottom ${bottomN} ${wantsOpenQuestionsGroup.plural} by open questions${tieNote}: ${shown.map((r) => `${r.name} ${r.count}`).join("; ")}. `;
        } else if (topN && topN >= 1 && !oqReverse && !ordinalWord) {
          const shown = rows.length <= topN ? rows
            : rows.filter((r, i) =>
              i < topN || r.count === rows[topN - 1].count);
          const tieNote = shown.length > topN
            ? ` (${shown.length} shown: tie at the cutoff)` : "";
          sliceHeadline = `Top ${topN} ${wantsOpenQuestionsGroup.plural} by open questions${tieNote}: ${shown.map((r) => `${r.name} ${r.count}`).join("; ")}. `;
        } else if (oqReverse) {
          const ascLevels = [...new Set(rows.map((r) => r.count))]
            .sort((a, b) => a - b);
          const label = reverseOrdinalLabel(oqReverse);
          if (oqReverse <= ascLevels.length) {
            const level = ascLevels[oqReverse - 1];
            const names = rows.filter((r) => r.count === level)
              .map((r) => r.name).join(" and ");
            const bottomNames = rows
              .filter((r) => r.count === ascLevels[0])
              .map((r) => r.name).join(" and ");
            sliceHeadline = `${label} ${wantsOpenQuestionsGroup.noun} by open questions: ${names} (${level} each; bottom level ${ascLevels[0]} held by ${bottomNames}). `;
          } else {
            sliceHeadline = `${label} ${wantsOpenQuestionsGroup.noun} by open questions: none, there are only ${ascLevels.length} distinct levels (${ascLevels.join(", ")}). `;
          }
        }
        parts.push(`${sliceHeadline}${sliceHeadline ? "" : shareHeadline}${sliceHeadline ? "" : ordinalHeadline}${sliceHeadline ? "" : headline}Open questions per ${wantsOpenQuestionsGroup.noun}: ${rows.map((r) => `${r.name} ${r.count}${r.clients.length ? ` (${r.clients.join(", ")})` : ""}`).join("; ")}.`);
      }
    }
    if (wantsCallFirst) {
      const flagged = oldestFirst.filter((r) => r.flagged);
      const positionWord = wantsCallLast &&
          callQueuePosition === flagged.length
        ? "last"
        : ordinalWordFor(callQueuePosition) || "first";
      const pick = flagged[callQueuePosition - 1];
      // Fresh-scoped call asks ("who should I call first among
      // fresh clients?", Hinglish "fresh client ko pehle call
      // karun?") must not silently name the stale queue head:
      // fresh clients hold no flagged-queue position. Before,
      // CL-001 (stale) answered as the fresh call-first pick.
      // Negated freshness is its complement pool, never the
      // fresh pool: "not fresh" is the flagged queue itself,
      // "not stale" the flagged-but-incomplete subset. Before,
      // "which not fresh client should I call first?" answered
      // the fresh nobody line, the exact inversion.
      const freshNegatedCall = meaningful.includes("fresh") &&
        stateWordNegated(meaningful, ["fresh"]);
      const staleNegatedCall = meaningful.includes("stale") &&
        stateWordNegated(meaningful, ["stale"]);
      const freshScopedCall = meaningful.includes("fresh") &&
        !meaningful.includes("stale") && !freshNegatedCall;
      // Completeness-scoped call asks ("which complete client
      // should I call first?", "complete client ko pehle call
      // karun?", second/last forms) pick within that subset of
      // the flagged queue: complete clients are still stale, so
      // CL-004 is first complete but 4th overall. Before, the
      // unscoped head/tail (CL-001 / CL-010, both missing-info)
      // answered a complete-scoped ask, and the missing-scoped
      // next list walked into complete CL-004.
      // "Not missing-info" / "not incomplete" name the complete
      // pool by negation; before, the list said complete but
      // the call pick stayed unscoped CL-001 (missing-info).
      // Hinglish "verified nahi aur complete hai" tokenizes to
      // verified/no/complete once "aur" drops, so the "no" that
      // negates verified sits directly before complete and
      // inverted the completeness scope to missing-info.
      const completeAfterVerifiedNo = meaningful.some((t, i) =>
        t === "complete" && meaningful[i - 1] === "no" &&
        meaningful[i - 2] === "verified");
      const completeScopedCall = (meaningful.includes("complete") &&
          !meaningful.includes("incomplete") &&
          (!stateWordNegated(meaningful, ["complete"]) ||
            completeAfterVerifiedNo)) ||
        (meaningful.includes("missing") &&
          stateWordNegated(meaningful, ["missing"])) ||
        (meaningful.includes("incomplete") &&
          stateWordNegated(meaningful, ["incomplete"]));
      const missingScopedCall = !completeScopedCall &&
        (meaningful.includes("incomplete") ||
          (meaningful.includes("missing") &&
            !stateWordNegated(meaningful, ["missing"])) ||
          (meaningful.includes("complete") &&
            stateWordNegated(meaningful, ["complete"])));
      // Verification-scoped call asks ("which unverified client
      // should I call first?", Hinglish "jo verified nahi hai
      // use pehle call karun?", "not-unverified" / verified
      // forms) pick within that subset of the flagged queue.
      // Before, the unscoped head CL-001 answered an unverified
      // ask while the same answer said no record is unverified.
      const unverifiedScopedCall =
        (meaningful.includes("unverified") &&
          !stateWordNegated(meaningful, ["unverified"])) ||
        (meaningful.includes("verified") &&
          stateWordNegated(meaningful, ["verified"]));
      const verifiedScopedCall = !unverifiedScopedCall &&
        ((meaningful.includes("verified") &&
            !stateWordNegated(meaningful, ["verified"])) ||
          (meaningful.includes("unverified") &&
            stateWordNegated(meaningful, ["unverified"])));
      // Verification-window call asks ("clients not verified
      // in 30 days, who should I call first?", "verified
      // within 30 days, call first?", Hinglish "30 din se
      // verified nahi hai, pehle kise call karun?") scope the
      // pick to that window pool, ahead of the plain
      // verified/unverified scope: not-verified-in-window is
      // every stale record (10 of 10 here), never the empty
      // never-verified pool, and verified-in-window is empty
      // here even though every record has a verified date.
      const windowScopedCall = verifiedWindowMatch
        ? (() => {
            const days = Number(verifiedWindowMatch[1]);
            const insideWindow = (r) =>
              r.ageDays !== null && r.ageDays <= days;
            return verifiedWindowOutside
              ? { label: `not verified in the last ${days} days`,
                  queue: flagged.filter((r) => !insideWindow(r)) }
              : { label: `verified in the last ${days} days`,
                  queue: flagged.filter(insideWindow) };
          })()
        : null;
      // Window + completeness is an intersection, never the
      // window alone: "complete clients not verified in 30
      // days, call first?" named CL-001 (missing-info) and the
      // missing-info form's next list walked into complete
      // CL-004. The pick and next list stay inside both scopes.
      const windowCompletenessCall = windowScopedCall &&
          (completeScopedCall || missingScopedCall)
        ? { label: `${completeScopedCall ? "complete" : "missing-info"} and ${windowScopedCall.label}`,
            queue: windowScopedCall.queue.filter((r) =>
              completeScopedCall
                ? !hasMissingInfoReasons(r.reasons)
                : hasMissingInfoReasons(r.reasons)) }
        : null;
      // Plain verified/unverified + completeness is likewise
      // an intersection: "which verified complete client
      // should I call first?" named CL-001 (missing-info)
      // because the verified scope alone won the chain.
      const verifiedCompletenessCall = !windowScopedCall &&
          (verifiedScopedCall || unverifiedScopedCall) &&
          (completeScopedCall || missingScopedCall)
        ? { label: `${completeScopedCall ? "complete" : "missing-info"} and ${verifiedScopedCall ? "verified" : "unverified"}`,
            queue: flagged.filter((r) =>
              (verifiedScopedCall
                ? r.ageDays !== null : r.ageDays === null) &&
              (completeScopedCall
                ? !hasMissingInfoReasons(r.reasons)
                : hasMissingInfoReasons(r.reasons))) }
        : null;
      const scopedCall = freshScopedCall ? null
        : windowCompletenessCall ? windowCompletenessCall
        : windowScopedCall ? windowScopedCall
        : verifiedCompletenessCall ? verifiedCompletenessCall
        : unverifiedScopedCall
          ? { label: "unverified",
              queue: flagged.filter((r) => r.ageDays === null) }
          : verifiedScopedCall
            ? { label: "verified",
                queue: flagged.filter((r) => r.ageDays !== null) }
            : completeScopedCall
          ? { label: "complete",
              queue: flagged.filter((r) =>
                !hasMissingInfoReasons(r.reasons)) }
          : missingScopedCall
            ? { label: "missing-info",
                queue: flagged.filter((r) =>
                  hasMissingInfoReasons(r.reasons)) }
            : freshNegatedCall
              ? { label: "not fresh", queue: flagged }
              : staleNegatedCall
                ? { label: "not stale",
                    queue: flagged.filter((r) =>
                      r.status !== "stale") }
                : null;
      if (scopedCall) {
        const scopedIndex = wantsCallLast && !callOrdinalWord
          ? scopedCall.queue.length - 1
          : callQueuePosition - 1;
        const scopedPick = scopedCall.queue[scopedIndex];
        const scopedWord = wantsCallLast && !callOrdinalWord
          ? "last" : positionWord;
        if (!scopedPick) {
          parts.push(`Call ${scopedWord} among ${scopedCall.label} clients: nobody, there are ${scopedCall.queue.length} ${scopedCall.label} clients in the flagged queue (${flagged.length} flagged), so no ${scopedCall.label} client holds that position.`);
        } else {
          const overall = flagged.findIndex((r) =>
            r.clientId === scopedPick.clientId) + 1;
          const ordinalOf = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th"
            : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
          const nextScoped = scopedCall.queue.slice(scopedIndex + 1,
            scopedIndex + 4);
          parts.push(`Call ${scopedWord} among ${scopedCall.label} clients: ${scopedPick.label}, ${ordinalOf(scopedIndex + 1)} of ${scopedCall.queue.length} ${scopedCall.label} clients in the flagged queue (${ordinalOf(overall)} of ${flagged.length} overall${scopedCall.label.startsWith("complete") ? "; complete means no missing information, but the record is still stale and flagged" : ""}).${nextScoped.length ? ` Next ${scopedCall.label} in queue: ${nextScoped.map((r) => r.label).join("; ")}.` : ""}`);
        }
      } else if (freshScopedCall) {
        const freshRecords = oldestFirst.filter((r) => !r.flagged);
        parts.push(freshRecords.length
          ? `Call ${positionWord} among fresh clients: nobody in the flagged queue, fresh clients are not flagged (${freshRecords.length} fresh: ${freshRecords.map((r) => r.label).join("; ")}; ${flagged.length} flagged in the call queue), so no fresh client holds a queue position.`
          : `Call ${positionWord} among fresh clients: nobody, there are 0 fresh clients (${flagged.length} flagged in the call queue, all stale or incomplete), so no fresh client holds a queue position.`);
      } else if (!flagged.length) {
        parts.push("Call first: nobody, no record is flagged, so there is no stale-documentation queue.");
      } else if (!pick) {
        parts.push(`Call ${positionWord}: nobody, the flagged queue has only ${flagged.length} record${flagged.length === 1 ? "" : "s"}, so there is no ${positionWord} in queue.`);
      } else if (callQueuePosition === 1 && !wantsCallLast) {
        const headAge = flagged[0].ageDays;
        const sameAge = flagged.filter((r) => r.ageDays === headAge);
        parts.push(sameAge.length === flagged.length && flagged.length > 1
          ? `Call first: ${flagged[0].label}, head of the flagged queue (${flagged.length} flagged, all last verified ${flagged[0].lastVerified}, ${headAge}d ago, so the queue order is by client ID, not age). Next in queue: ${flagged.slice(1, 4).map((r) => r.label).join("; ")}.`
          : `Call first: ${describe(flagged[0])}, oldest of ${flagged.length} flagged records. Next in queue: ${flagged.slice(1, 4).map((r) => r.label).join("; ")}.`);
      } else {
        const pickAge = pick.ageDays;
        const sameAge = flagged.filter((r) => r.ageDays === pickAge);
        const next = flagged.slice(callQueuePosition,
          callQueuePosition + 3);
        parts.push(sameAge.length === flagged.length && flagged.length > 1
          ? `Call ${positionWord}: ${pick.label}, ${positionWord} in the flagged queue (${flagged.length} flagged, all last verified ${pick.lastVerified}, ${pickAge}d ago, so the queue order is by client ID, not age).${next.length ? ` Next in queue: ${next.map((r) => r.label).join("; ")}.` : ""}`
          : `Call ${positionWord}: ${describe(pick)}, ${positionWord} of ${flagged.length} flagged records.${next.length ? ` Next in queue: ${next.map((r) => r.label).join("; ")}.` : ""}`);
      }
    }
    if (wantsQueueList) {
      const flagged = oldestFirst.filter((r) => r.flagged);
      if (!flagged.length) {
        parts.push("Flagged queue: nobody, no record is flagged, so there is no stale-documentation queue.");
      } else {
        const headAge = flagged[0].ageDays;
        const sameAge = flagged.every((r) => r.ageDays === headAge);
        const orderNote = sameAge && flagged.length > 1
          ? `all last verified ${flagged[0].lastVerified}, ${headAge}d ago, so the queue order is by client ID, not age`
          : "oldest first";
        parts.push(`Flagged queue (${flagged.length} flagged, ${orderNote}): ${flagged.map((r, i) => `${i + 1}. ${r.label}`).join("; ")}.`);
      }
    }
    if (queueSlice) {
      const flagged = oldestFirst.filter((r) => r.flagged);
      // A state word scopes the slice like the scoped call
      // pick ("missing queue ke top 3", "complete queue ke
      // aakhri 2"); fresh clients hold no queue position, so
      // a fresh slice is honestly empty. Stale/attention name
      // the flagged queue itself. A verified/unverified word
      // scopes it too ("top 3 unverified clients in the
      // queue" is honestly empty here, never the unscoped
      // head three; before, the scope word was ignored and
      // CL-001..CL-003 answered an unverified ask), and
      // verified + completeness intersect like the scoped
      // call pick.
      const sliceVerified = (meaningful.includes("verified") &&
          !stateWordNegated(meaningful, ["verified"])) ||
        (meaningful.includes("unverified") &&
          stateWordNegated(meaningful, ["unverified"]));
      const sliceUnverified = !sliceVerified &&
        ((meaningful.includes("unverified") &&
            !stateWordNegated(meaningful, ["unverified"])) ||
          (meaningful.includes("verified") &&
            stateWordNegated(meaningful, ["verified"])));
      const sliceComplete = meaningful.includes("complete") &&
        !meaningful.includes("incomplete") &&
        !stateWordNegated(meaningful, ["complete"]);
      const sliceMissing = !sliceComplete &&
        (meaningful.includes("incomplete") ||
          (meaningful.includes("missing") &&
            !stateWordNegated(meaningful, ["missing"])));
      const scope = meaningful.includes("fresh") &&
          !stateWordNegated(meaningful, ["fresh"])
        ? { label: "fresh", queue: [] }
        : (sliceComplete || sliceMissing ||
            sliceVerified || sliceUnverified)
          ? { label: [sliceComplete ? "complete"
                : sliceMissing ? "missing-info" : null,
              sliceVerified ? "verified"
                : sliceUnverified ? "unverified" : null]
              .filter(Boolean).join(" and "),
              queue: flagged.filter((r) =>
                (!sliceComplete ||
                  !hasMissingInfoReasons(r.reasons)) &&
                (!sliceMissing ||
                  hasMissingInfoReasons(r.reasons)) &&
                (!sliceVerified || r.ageDays !== null) &&
                (!sliceUnverified || r.ageDays === null)) }
          : null;
      const pool = scope ? scope.queue : flagged;
      const dirWord = queueSlice.fromTail ? "Bottom" : "Top";
      const scopeNote = scope ? ` among ${scope.label} clients` : "";
      if (!pool.length) {
        parts.push(`${dirWord} ${queueSlice.n} in the flagged queue${scopeNote}: nobody, there are 0${scope ? ` ${scope.label}` : " flagged"} clients in the queue (${flagged.length} flagged), so no client holds that place.`);
      } else {
        const start = queueSlice.fromTail
          ? Math.max(pool.length - queueSlice.n, 0) : 0;
        const shown = pool.slice(start, start + queueSlice.n);
        const rows = shown.map((r, i) => {
          const overall = flagged.findIndex((x) =>
            x.clientId === r.clientId) + 1;
          return `${start + i + 1}. ${r.label}${scope && overall !== start + i + 1 ? ` (${overall} of ${flagged.length} overall)` : ""}`;
        }).join("; ");
        const allNote = queueSlice.n >= pool.length
          ? `, which is the whole ${scope ? `${scope.label} ` : ""}queue` : "";
        parts.push(`${dirWord} ${queueSlice.n} in the flagged queue${scopeNote} (${pool.length} ${scope ? scope.label : "flagged"}${allNote}): ${rows}.`);
      }
    }
    if (wantsQueuePosition) {
      const flagged = oldestFirst.filter((r) => r.flagged);
      const wantedId = queueClientToken
        ? queueClientToken.toUpperCase() : null;
      const at = flagged.findIndex((r) => wantedId
        ? String(r.label || "").toUpperCase().startsWith(wantedId) ||
          String(r.clientId || "").toLowerCase().endsWith(queueClientToken)
        : queueNameMatches.length > 0
          ? queueNameMatches.some(({ record }) =>
              record.clientId === r.clientId)
          : queuePartialMatches.length === 1 &&
            queuePartialMatches[0].clientId === r.clientId);
      const ordinalOf = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th"
        : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
      // State-scoped position asks ("Rossi fresh queue mein hai
      // kya?", "Rossi Fabrication complete queue mein kis
      // number par hai?") must say when the named client is not
      // in that scope at all, instead of silently substituting
      // its flagged-queue place; a client inside the scope gets
      // its rank among scoped clients plus the overall place.
      // Negated scopes name the complement pool here too:
      // "CL-004 not-complete queue mein" is a missing-info
      // position ask, "not missing-info queue" the complete
      // pool, "not fresh queue" the flagged queue itself.
      // A verification window scopes the position to that
      // window pool ahead of plain verified/unverified:
      // "Rossi not verified in 30 days queue mein kis number
      // par hai?" was answered as an unverified-scope ask
      // ("none of them is an unverified client") even though
      // both Rossis sit in the not-verified-in-window pool,
      // and the verified-in-window form gave flagged places
      // with no not-in-scope honesty.
      // Completeness is its own scope axis: window/verified +
      // completeness position asks intersect, never the base
      // scope alone ("Birchfieldline among complete clients
      // not verified in 30 days" answered 4th of 10 window-only
      // instead of 1st of 3 complete).
      const completenessQueueScope = (meaningful.includes("complete") &&
            !meaningful.includes("incomplete") &&
            !stateWordNegated(meaningful, ["complete"])) ||
          (meaningful.includes("missing") &&
            stateWordNegated(meaningful, ["missing"])) ||
          (meaningful.includes("incomplete") &&
            stateWordNegated(meaningful, ["incomplete"]))
        ? { label: "complete", article: "a complete",
            queue: flagged.filter((r) =>
              !hasMissingInfoReasons(r.reasons)) }
        : meaningful.includes("incomplete") ||
            (meaningful.includes("missing") &&
              !stateWordNegated(meaningful, ["missing"])) ||
            (meaningful.includes("complete") &&
              stateWordNegated(meaningful, ["complete"]))
          ? { label: "missing-info", article: "a missing-info",
              queue: flagged.filter((r) =>
                hasMissingInfoReasons(r.reasons)) }
          : null;
      const baseQueueScope = verifiedWindowMatch
        ? (() => {
            const days = Number(verifiedWindowMatch[1]);
            const insideWindow = (r) =>
              r.ageDays !== null && r.ageDays <= days;
            return verifiedWindowOutside
              ? { label: `not verified in the last ${days} days`,
                  article: `a not-verified-in-the-last-${days}-days`,
                  queue: flagged.filter((r) => !insideWindow(r)) }
              : { label: `verified in the last ${days} days`,
                  article: `a verified-in-the-last-${days}-days`,
                  queue: flagged.filter(insideWindow) };
          })()
        : (meaningful.includes("unverified") &&
              !stateWordNegated(meaningful, ["unverified"])) ||
            (meaningful.includes("verified") &&
              stateWordNegated(meaningful, ["verified"]))
        ? { label: "unverified", article: "an unverified",
            queue: flagged.filter((r) => r.ageDays === null) }
        : (meaningful.includes("verified") &&
              !stateWordNegated(meaningful, ["verified"])) ||
            (meaningful.includes("unverified") &&
              stateWordNegated(meaningful, ["unverified"]))
          ? { label: "verified", article: "a verified",
              queue: flagged.filter((r) => r.ageDays !== null) }
          : meaningful.includes("fresh") &&
            !meaningful.includes("stale") &&
            !stateWordNegated(meaningful, ["fresh"])
        ? { label: "fresh", article: "a fresh",
            queue: oldestFirst.filter((r) => !r.flagged) }
            : meaningful.includes("fresh") &&
                stateWordNegated(meaningful, ["fresh"])
              ? { label: "not fresh", article: "a not-fresh",
                  queue: flagged }
              : meaningful.includes("stale") &&
                  stateWordNegated(meaningful, ["stale"])
                ? { label: "not stale", article: "a not-stale",
                    queue: flagged.filter((r) =>
                      r.status !== "stale") }
                : null;
      const queueScope = baseQueueScope && completenessQueueScope
        ? { label: `${completenessQueueScope.label} and ${baseQueueScope.label}`,
            article: `a ${completenessQueueScope.label}-and-${baseQueueScope.label.replaceAll(" ", "-")}`,
            queue: baseQueueScope.queue.filter((r) =>
              completenessQueueScope.label === "complete"
                ? !hasMissingInfoReasons(r.reasons)
                : hasMissingInfoReasons(r.reasons)) }
        : baseQueueScope || completenessQueueScope;
      const inScope = (r) => queueScope?.queue.some((s) =>
        s.clientId === r.clientId);
      if (!wantedId && queueNameMatches.length === 0 &&
          queuePartialMatches.length > 1) {
        const named = queuePartialTokens.join(" ");
        const places = queuePartialMatches.map((r) => {
          const i = flagged.findIndex((f) => f.clientId === r.clientId);
          if (i === -1) return `${r.label} (not in the flagged queue)`;
          const scopedI = queueScope
            ? queueScope.queue.findIndex((s) =>
                s.clientId === r.clientId)
            : -1;
          return scopedI === -1
            ? `${r.label} is ${ordinalOf(i + 1)} of ${flagged.length}`
            : `${r.label} is ${ordinalOf(scopedI + 1)} of ${queueScope.queue.length} among ${queueScope.label} clients (${ordinalOf(i + 1)} of ${flagged.length} overall)`;
        });
        const scopeNote = queueScope &&
            !queuePartialMatches.some((r) => inScope(r))
          ? `None of them is ${queueScope.article} client (${queueScope.queue.length} ${queueScope.label} clients), so none holds a position among ${queueScope.label} clients; the places below are in the flagged queue. `
          : "";
        parts.push(`${scopeNote}"${named}" matches ${queuePartialMatches.length} clients, so there is no single queue position: ${places.join("; ")} in the flagged call queue. Ask with the full name or client ID to pick one.`);
      } else if (at === -1) {
        const named = wantedId ||
          queueNameMatches[0]?.record?.label ||
          queuePartialMatches[0]?.label || "That client";
        const known = wantedId
          ? oldestFirst.some((r) =>
              String(r.label || "").toUpperCase().startsWith(wantedId))
          : queueNameMatches.length > 0 ||
            queuePartialMatches.length > 0;
        parts.push(known
          ? `${named} is not in the flagged queue: it has no open question (${flagged.length} flagged).`
          : `${named} is not in the flagged queue: no such client record (${flagged.length} flagged).`);
      } else {
        const pick = flagged[at];
        const allSameDate = flagged.length > 1 &&
          flagged.every((r) => r.lastVerified === pick.lastVerified);
        const ahead = at;
        const behind = flagged.length - at - 1;
        const scopedAt = queueScope
          ? queueScope.queue.findIndex((r) =>
              r.clientId === pick.clientId)
          : -1;
        const scopePrefix = !queueScope ? ""
          : scopedAt === -1
            ? `${pick.label} is not ${queueScope.article} client, so it holds no position among ${queueScope.label} clients (${queueScope.queue.length} ${queueScope.label} in the queue). In the flagged queue overall: `
            : `${pick.label} is ${ordinalOf(scopedAt + 1)} of ${queueScope.queue.length} among ${queueScope.label} clients in the flagged call queue. Overall: `;
        parts.push(`${scopePrefix}${pick.label} is ${ordinalOf(at + 1)} of ${flagged.length} in the flagged call queue (${ahead} ahead, ${behind} behind${allSameDate ? `; all ${flagged.length} flagged last verified ${pick.lastVerified}, ${pick.ageDays}d ago, so the queue order is by client ID, not age` : ""}).`);
      }
    }
    if (wantsVerifiedRoster) {
      const newestFirstAsk = meaningful.includes("newest") &&
        !meaningful.includes("oldest");
      const roster = newestFirstAsk ? [...oldestFirst].reverse() : oldestFirst;
      parts.push(`Clients by last verified date (${newestFirstAsk ? "newest" : "oldest"} first, ${roster.length}): ${roster.map((r) => r.lastVerified ? `${r.label} ${r.lastVerified} (${r.ageDays}d ago)` : `${r.label} (no verified date)`).join("; ")}.`);
    }
    for (const role of wantsClientCoverage) {
      const covered = new Set(edges.filter((e) => e?.type === role.type).map((e) => e.source));
      const without = oldestFirst.filter((r) => !covered.has(r.clientId));
      parts.push(without.length
        ? `Clients without a ${role.noun} (${without.length} of ${oldestFirst.length}): ${without.map((r) => r.label).join("; ")}.`
        : `Every client has a ${role.noun} (${oldestFirst.length} of ${oldestFirst.length}); no client is without a ${role.noun}.`);
    }
    if (wantsPeopleWithoutClients) {
      for (const role of roleCoverage) {
        const holders = new Set(edges.filter((e) => e?.type === role.type).map((e) => e.target));
        const idle = nodes.filter((n) => n?.domain === "people" && !holders.has(n.id))
          .map((n) => String(n.label || n.id));
        parts.push(idle.length
          ? `People who are not a ${role.noun} for any client (${idle.length}): ${idle.join(", ")}.`
          : `Every person is a ${role.noun} for at least one client.`);
      }
    }
    if (wantsCompleteList) {
      const incomplete = oldestFirst.filter((r) => hasMissingInfoReasons(r.reasons));
      const complete = oldestFirst.filter((r) => !hasMissingInfoReasons(r.reasons));
      const incompletePart = incomplete.length
        ? `Incomplete records (${incomplete.length}, oldest first): ${incomplete.map((r) => `${r.label} on ${primaryFieldForReasons(r.reasons || [])}`).join("; ")}.`
        : "No incomplete records: every record is complete.";
      const completePart = complete.length
        ? `Complete records (${complete.length}, no missing information): ${complete.map((r) => r.label).join("; ")}.`
        : "No complete records: every record is missing information.";
      if (meaningful.includes("incomplete")) {
        parts.push(stateWordNegated(meaningful, ["incomplete"])
          ? completePart : incompletePart);
      }
      if (meaningful.includes("complete")) {
        parts.push(stateWordNegated(meaningful, ["complete"])
          ? incompletePart : completePart);
      }
    }
    if (wantsUnverifiedList) {
      if (stateWordNegated(meaningful, ["unverified"])) {
        const verified = oldestFirst.filter((r) => r.ageDays !== null);
        parts.push(verified.length
          ? `Verified records (${verified.length}, not unverified): ${verified.map((r) => r.label).join("; ")}.`
          : "No records are verified: every record is unverified.");
      } else {
        const unverified = oldestFirst.filter((r) => r.ageDays === null);
        parts.push(unverified.length
          ? `Unverified records (${unverified.length}): ${unverified.map((r) => r.label).join("; ")}.`
          : `No records are unverified: every record has a verified date (${oldestFirst.length} of ${oldestFirst.length}).`);
      }
    }
    if (wantsVerifiedList) {
      const verified = oldestFirst.filter((r) => r.ageDays !== null);
      const countAsk = meaningful.some((t) =>
        ["total", "count", "counts", "many", "number"].includes(t));
      parts.push(verified.length
        ? `${countAsk ? "Verified clients total" : "Verified records"} (${verified.length} of ${oldestFirst.length}, every listed record has a verified date): ${verified.map((r) => r.label).join("; ")}.`
        : `No records are verified: every record is unverified (0 of ${oldestFirst.length}).`);
    }
    if (wantsBareCount) {
      parts.push(`Counts: ${summary.totalRecords} clients, ${nodes.length} nodes, ${factCount} facts, ${edges.length} relations, ${domainCounts.size} domains (${domainPart}).`);
    }
    // A verified-window ask ("December 2026 mein kitne clients
    // verify hue?") carries the verify token but wants the
    // window count above, not the re-verification queue too.
    if (wantsVerification && !wantsVerifiedWindow) {
      if (stateWordNegated(meaningful,
        ["needing", "need", "needs", "verification"])) {
        const fresh = oldestFirst.filter((r) => r.status === "fresh");
        parts.push(fresh.length
          ? `Not needing verification (${fresh.length}, fresh): ${fresh.map((r) => r.label).join("; ")}.`
          : "Every record needs verification: no record is fresh, so none are not needing verification.");
      } else {
        const queue = oldestFirst.filter((r) => r.ageDays === null || r.status !== "fresh");
        parts.push(queue.length
          ? `Needs verification (${queue.length}, oldest first): ${queue.map(describe).join("; ")}.`
          : "Nothing needs verification: every record is fresh.");
      }
    }
  }
  return {
    exclusive,
    text: parts.join(" "),
    totalRecords: summary.totalRecords,
    fresh: summary.fresh,
    stale: summary.stale,
    missingInfo: summary.missingInfo,
    openQuestions: summary.openQuestions,
    nodeCount: nodes.length,
    factCount,
    relationCount: edges.length,
    domains: Object.fromEntries(domainCounts),
    managerRanking,
    relationTypes,
    techLeadRanking,
    clientSizeRanking,
    nodeConnectionRanking,
    edgeGroupRankings,
    clientFootprintRanking,
    stateDifference
  };
}

// Benchmark subset beside a scoped pool ("BC clients above
// average devices", "Lucia clients below the median users",
// Hinglish "BC clients average se zyada devices"): the scoped
// paths stated only the pool average/median and never named the
// subset asked for, unlike the fleet benchmark form. Rows are
// {label, value} for the scoped pool; the benchmark is that
// pool's own average/median.
function benchmarkSubsetPart(rows, metric, cleanQ) {
  const rawQ = ` ${String(cleanQ || "").toLowerCase()} `;
  const word = /\bmedian\b/.test(rawQ) ? "median"
    : /\b(average|mean|ausat|ausatan)\b/.test(rawQ) ? "average" : null;
  if (!word || !rows.length) return "";
  const dir = /\b(more|greater|higher|above|over|exceeding)\b[^?]*\b(average|mean|median)\b/.test(rawQ)
      || /\b(average|mean|median|ausat|ausatan)\s+se\s+(zyada|jyada|adhik)\b/.test(rawQ)
    ? "above"
    : /\b(fewer|less|lower|below|under)\b[^?]*\b(average|mean|median)\b/.test(rawQ)
      || /\b(average|mean|median|ausat|ausatan)\s+se\s+kam\b/.test(rawQ)
      ? "below"
      // "which clients are at median sites" wants the exact
      // benchmark roster; before, only the median figure
      // stated and the at-side list never appeared.
      : /\bat\s+(?:the\s+)?(average|mean|median)\b/.test(rawQ)
        ? "at" : null;
  if (!dir) return "";
  const values = rows.map((r) => r.value).sort((a, b) => a - b);
  const sum = values.reduce((acc, v) => acc + v, 0);
  const benchmark = word === "median"
    ? (rows.length % 2 ? values[(rows.length - 1) / 2]
      : (values[rows.length / 2 - 1] + values[rows.length / 2]) / 2)
    : sum / rows.length;
  const shown = word === "median" ? benchmark
    : (Math.round(benchmark * 10) / 10).toFixed(1);
  const subset = rows
    .filter((r) => dir === "above" ? r.value > benchmark
      : dir === "below" ? r.value < benchmark : r.value === benchmark)
    .sort((a, b) => (b.value - a.value) || a.label.localeCompare(b.label));
  const phrase = word === "median" ? "the median"
    : dir === "at" ? "the average" : "average";
  return ` Clients ${dir} ${phrase} in ${metric} among those ${rows.length} (${subset.length} of ${rows.length}, ${word} ${shown} ${metric} per client): ${subset.length ? subset.map((r) => `${r.label} ${r.value}`).join("; ") : "none"}.`;
}

// Shared exclusion resolution for person and roster asks: excluded
// clients resolve by explicit ID or by a distinctive name token (a
// shared name excludes every match, Rossi = CL-001 + CL-003). An
// exclusion that resolves to nothing ("except CL-999", "except
// Banana") is reported honestly instead of falling into token noise.
const EXCLUSION_GENERIC = new Set([
  "management", "engineering", "clinic", "hotel", "foundation",
  "manufacturing", "property", "medical", "wellness", "chartered",
  "accountants", "machining", "group"
]);
const EXCLUSION_MARKERS = ["besides", "except", "excluding", "exclude",
  "excluded", "without"];

function hasExclusionIntent(tokens) {
  return EXCLUSION_MARKERS.some((w) => tokens.includes(w))
    || (tokens.includes("other") && tokens.includes("than"));
}

function resolveExcludedClients(nodes, tokens, explicitIds) {
  const candidates = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
    .map((n) => {
      const label = String(n.label || n.id);
      const labelTokens = label.toLowerCase()
        .split(/[^a-z0-9-]+/).filter(Boolean)
        .filter((t) => !/^cl-\d+$/.test(t));
      const matched = labelTokens.filter((t) => t.length >= 4
        && !EXCLUSION_GENERIC.has(t) && tokens.includes(t));
      return { id: n.id, label, labelTokens, matched,
        byId: explicitIds.some((id) => label.toUpperCase().startsWith(id)) };
    })
    .filter((c) => c.byId || c.matched.length);
  // A full name narrows a shared name: "except Rossi Fabrication"
  // leaves out CL-001 only, not every Rossi; bare "except Rossi"
  // still excludes both. An adjacent token pair that appears in a
  // candidate's name ("rossi fabrication", "rossi foundation")
  // drops sibling candidates matched only through a token inside
  // that pair, while unrelated exclusions beside it ("... and
  // Ahmed") stay.
  const pairs = [];
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const pair = [tokens[i], tokens[i + 1]];
    // The pair may be spoken reversed ("except Fabrication
    // Rossi"): store it in the candidate name's own order so
    // the narrowing below still leaves only that one client
    // out, not every sibling sharing a token.
    for (const c of candidates) {
      c.labelTokens.forEach((t, j) => {
        const next = c.labelTokens[j + 1];
        if ((t === pair[0] && next === pair[1])
          || (t === pair[1] && next === pair[0])) {
          pairs.push([t, next]);
        }
      });
    }
  }
  const narrowed = pairs.length ? candidates.filter((c) =>
    c.labelTokens.some((t, j) => pairs.some((p) =>
      p[0] === t && p[1] === c.labelTokens[j + 1]))
    || !c.matched.some((t) => pairs.some((p) => p.includes(t))))
    : candidates;
  return narrowed
    .map(({ id, label }) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function findUnknownExclusions(nodes, tokens, explicitIds, excluded) {
  const knownIds = new Set(nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
    .map((n) => String(n.label || "").split(" ")[0].toUpperCase()));
  const unknown = explicitIds.filter((id) => !knownIds.has(id));
  if (unknown.length || excluded.length) return unknown;
  // No ID and nothing resolved: a leftover word that is neither ask
  // vocabulary nor part of any node label is the unknown name the
  // user tried to exclude ("except Banana", either word order).
  const labelParts = new Set();
  for (const n of nodes) {
    for (const part of String(n?.label || "").toLowerCase()
      .split(/[^a-z0-9-]+/).filter(Boolean)) {
      labelParts.add(part);
      // Stack patterns are named by their short form ("ARCH-02" for
      // "DR-ARCH-02"), the same alias matchClientTargets reads.
      if (part.startsWith("dr-")) labelParts.add(part.slice(3));
    }
  }
  // Group-reference words name a set, never a client: "except those
  // running ARCH-02" / "except these in Seattle" / Hinglish "Seattle
  // walon ke alawa" exclude the group the rest of the phrase names.
  // Reading "those" as an unknown client name killed the negation
  // and listed exactly the group asked to leave out.
  const guard = new Set(["clients", "client", "records", "record", "than",
    "and", "or", "but", "both", "either", "neither", "nor",
    "other", "others", "one", "ones", "rest", "remaining",
    "those", "these", "them", "that", "running", "subject",
    "walon", "wale", "wala", "wali", "needing",
    ...EXCLUSION_MARKERS]);
  const leftover = tokens.filter((t) => t.length >= 3
    && !AGGREGATE_VOCAB.has(t) && !ASK_STOPWORDS.has(t)
    && !guard.has(t) && !labelParts.has(t) && !/^cl-\d+$/.test(t));
  return leftover.length ? [leftover[0]] : [];
}

// Which side of the exclusion marker the excluded name sits on:
// English "except CL-005" / "besides Lucia" puts it after the marker;
// Hinglish "CL-005 ke alawa" / "Lucia ke alawa" / "CL-005 chhod ke"
// puts it before. normalizeAskTokens maps alawa/chhod/bina onto the
// English markers, so the raw question decides the side. Combined
// forms (target + exclusion, sibling + exclusion) resolve the
// excluded client from that side only, so an anchor ID or a target
// name on the other side is never mistaken for the exclusion.
function exclusionSideTokens(tokens, cleanQ) {
  const markerAt = tokens.findIndex((t, i) =>
    EXCLUSION_MARKERS.includes(t)
    || (t === "other" && tokens[i + 1] === "than"));
  if (markerAt < 0) return [];
  return /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ)
    ? tokens.slice(0, markerAt)
    : tokens.slice(markerAt + 1);
}
function exclusionOutsideTokens(tokens, cleanQ) {
  const markerAt = tokens.findIndex((t, i) =>
    EXCLUSION_MARKERS.includes(t)
    || (t === "other" && tokens[i + 1] === "than"));
  if (markerAt < 0) return tokens;
  return /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ)
    ? tokens.slice(markerAt + 1)
    : tokens.slice(0, markerAt);
}

// State-group exclusion: the state word sits on the exclusion side
// of the marker ("clients except those that are stale", "clients in
// Metro Vancouver except incomplete ones", "Lucia's clients except
// stale ones", Hinglish "stale walon ke alawa"), so that state group
// is what leaves the list. Before this the state read as a qualifier
// on the remaining list (or fell into token noise), so "except stale"
// listed stale clients. A negated state flips ("except those that
// are not stale" leaves out the fresh group). "Needing verification"
// is the verification queue (status not fresh); "unverified" stays
// the never-verified group (no verified date), as elsewhere.
const STATE_GROUP_PHRASE = {
  stale: "stale ones",
  "not-stale": "not stale ones",
  fresh: "fresh ones",
  "not-fresh": "not fresh ones",
  "missing-info": "incomplete ones",
  complete: "complete ones",
  unverified: "unverified ones",
  verified: "verified ones",
  "not-verified": "not verified ones",
  flagged: "flagged ones",
  "not-flagged": "not flagged ones",
  "needs-verification": "ones needing verification"
};
// State negation is adjacency, not any "not" in the question:
// English puts it before the state word ("not stale", "not missing
// info", "without missing info", "no longer stale"), Hinglish after
// it ("stale nahi", "missing info nahi" — nahi normalizes to "no").
// "Lucia's clients not in Seattle, stale ones" negates the place,
// never the state. A negated state is its exact complement: not
// stale includes incomplete records, not fresh includes stale and
// incomplete, not missing info is complete, not unverified has a
// verified date, not needing verification is fresh.
function stateWordNegated(tokens, words) {
  const at = tokens.findIndex((t) => words.includes(t));
  if (at < 0) return false;
  const before = tokens[at - 1];
  if (["not", "no", "never", "without", "neither", "nor"].includes(before)) return true;
  if (before === "longer" && ["not", "no"].includes(tokens[at - 2])) return true;
  if (tokens[at + 1] === "no") return true;
  if (["info", "information", "ones"].includes(tokens[at + 1])
    && tokens[at + 2] === "no") return true;
  return false;
}
// Verified (has a verified date) and flagged/attention (the
// flagged queue) join the qualifier states: before, a person
// list beside those words ("Lucia ke verified clients",
// "Lucia ke flagged clients", "Lucia ke not verified
// clients") answered the plain unfiltered list with no state
// in the wording, and the not-verified form listed the very
// clients it asked to leave out. The last-verified date
// phrase and verified-window forms keep their own paths
// (guard in qualifierState / detectStateGroup below).
const STATE_CANDIDATES = [
  ["stale", ["stale"]],
  ["fresh", ["fresh"]],
  ["missing-info", ["missing", "incomplete"]],
  ["complete", ["complete"]],
  ["unverified", ["unverified"]]
];
// Extra qualifier states for person lists and exclusion
// groups only: the aggregate group paths read verified /
// flagged through their own scoped handling, so folding
// them into STATE_CANDIDATES broke group share/footprint.
const EXTRA_STATE_CANDIDATES = [
  ["verified", ["verified"]],
  ["flagged", ["flagged", "attention"]]
];
const STATE_GROUP_STEM = {
  stale: "stale", "not-stale": "not stale",
  fresh: "fresh", "not-fresh": "not fresh",
  "missing-info": "incomplete", "not-missing-info": "not incomplete",
  complete: "complete", "not-complete": "not complete",
  unverified: "unverified", "not-unverified": "not unverified",
  verified: "verified", "not-verified": "not verified",
  flagged: "flagged", "not-flagged": "not flagged",
  "needs-verification": "needing verification",
  "not-needs-verification": "not needing verification"
};
// Predicate boundary on the exclusion side: "clients except
// incomplete ones are stale" / "what percentage of clients except
// stale ones are complete?" -- the state before "ones are" names
// the excluded group, the state after it qualifies what REMAINS.
// Reading both as the group excluded the intersection and listed
// the opposite set. "except those that are stale" has no state
// before the boundary word, so it stays a plain group description;
// "except stale ones that are complete" (that-form) also stays an
// intersection description, not a predicate.
const STATE_WORDS = ["stale", "fresh", "missing", "incomplete",
  "complete", "unverified", "verified", "flagged", "attention",
  "verification"];
function exclusionPredicateAt(sideTokens) {
  for (let i = 0; i < sideTokens.length - 1; i += 1) {
    const t = sideTokens[i];
    if (!["are", "is"].includes(sideTokens[i + 1])) continue;
    const after = sideTokens.slice(i + 2);
    if (!after.some((w) => STATE_WORDS.includes(w))) continue;
    if (["ones", "one", "clients", "client"].includes(t)
      && sideTokens.slice(0, i).some((w) => STATE_WORDS.includes(w))) {
      return i + 1;
    }
    if (STATE_WORDS.includes(t)) return i + 1;
  }
  return -1;
}
function detectStateGroup(sideTokens) {
  const predicateAt = exclusionPredicateAt(sideTokens);
  if (predicateAt >= 0) sideTokens = sideTokens.slice(0, predicateAt);
  const has = (...words) => words.some((w) => sideTokens.includes(w));
  // A state word AFTER a named client on the exclusion side is a
  // qualifier on what remains ("clients except CL-001 are stale",
  // "Lucia's clients except CL-001 are stale"), never the excluded
  // group -- reading it as the group excluded every stale client
  // and answered none. The group form names the state first
  // ("except stale ones", "except those that are stale").
  const stateWords = ["stale", "fresh", "missing", "incomplete",
    "complete", "unverified", "verified", "flagged", "attention",
    "verification"];
  const firstStateAt = sideTokens.findIndex((t) => stateWords.includes(t));
  if (firstStateAt > 0
    && sideTokens.slice(0, firstStateAt).some((t) => /^cl-\d+$/.test(t))) {
    return null;
  }
  // Two states on the exclusion side name a combined group
  // ("except stale or missing info ones" leaves out the union,
  // "except stale but not missing info ones" the intersection),
  // the same & / | algebra qualifierState already gives the
  // qualifier side. Before this only the first state in priority
  // order left the list, so "except stale or missing info"
  // kept the 3 complete clients it should have excluded.
  const present = STATE_CANDIDATES
    .filter(([, words]) => has(...words)).length
    + EXTRA_STATE_CANDIDATES
      .filter(([, words]) => has(...words)).length
    + (has("verification") && has("needing", "need", "needs") ? 1 : 0);
  if (present > 1) {
    const composite = qualifierState(sideTokens, true);
    if (composite && (composite.includes("&") || composite.includes("|"))) {
      const phrase = composite.split(/[&|]/)
        .map((part) => STATE_GROUP_STEM[part] || part)
        .join(composite.includes("|") ? " or " : " and ") + " ones";
      return { state: composite, phrase };
    }
  }
  let state = null;
  let negated = false;
  if (has("verification") && has("needing", "need", "needs")) {
    state = "needs-verification";
    negated = stateWordNegated(sideTokens, ["needing", "need", "needs", "verification"]);
  } else {
    // Exclusion-side order is the older priority: unverified and
    // incomplete name the group before a stale/fresh mention does.
    const order = ["unverified", "verified", "flagged",
      "missing-info", "complete", "stale", "fresh"];
    for (const [name, words] of order.map((n) =>
      [...STATE_CANDIDATES, ...EXTRA_STATE_CANDIDATES]
        .find(([c]) => c === n))) {
      if (!has(...words)) continue;
      state = name;
      negated = stateWordNegated(sideTokens, words);
      break;
    }
  }
  if (!state) return null;
  if (negated) {
    const flip = { stale: "not-stale", fresh: "not-fresh",
      "missing-info": "complete", complete: "missing-info",
      unverified: "verified", verified: "unverified",
      flagged: "not-flagged", "needs-verification": "fresh" };
    state = flip[state];
  }
  return { state, phrase: STATE_GROUP_PHRASE[state] };
}
function clientInStateGroup(state, ev) {
  if (!ev) return false;
  // Composite qualifier ("stale&not-missing-info", "fresh|stale")
  // from qualifierState: every part must hold for &, any for |.
  if (state.includes("&")) {
    return state.split("&").every((part) => clientInStateGroup(part, ev));
  }
  if (state.includes("|")) {
    return state.split("|").some((part) => clientInStateGroup(part, ev));
  }
  // Attention/flagged pool: the same flagged set the attention
  // queue lists (any staleness/missing/legacy reason), so a
  // group share of attention clients slices that queue.
  if (state === "flagged") return Boolean(ev.flagged);
  if (state === "not-flagged") return !ev.flagged;
  if (state === "stale") return ev.status === "stale";
  if (state === "not-stale") return ev.status !== "stale";
  if (state === "fresh") return ev.status === "fresh";
  if (state === "not-fresh") return ev.status !== "fresh";
  if (state === "unverified" || state === "not-verified") return ev.ageDays === null;
  if (state === "verified" || state === "not-unverified") return ev.ageDays !== null;
  if (state === "needs-verification") return ev.status !== "fresh";
  if (state === "not-needs-verification") return ev.status === "fresh";
  const missing = hasMissingInfoReasons(ev.reasons);
  if (state === "complete" || state === "not-missing-info") return !missing;
  return missing;
}
// Qualifier state from the tokens OUTSIDE the exclusion side, so a
// state word naming the excluded group never also filters what
// remains. Complete / needs-verification join the older states, and
// a negated qualifier ("Lucia's clients not stale", "clients not
// missing info", Hinglish "stale nahi") filters to the complement
// instead of listing the very group asked to leave out.
function qualifierState(tokens, extra = false) {
  const has = (...words) => words.some((w) => tokens.includes(w));
  // Every state qualifier in the question, in the order named,
  // each with its own negation ("stale but not missing info" =
  // stale + not-missing-info). Before this only the first
  // candidate in priority order applied, so the second qualifier
  // was silently dropped in every path. Two qualifiers join with
  // & (AND/but, the default) or | when "or" sits between them
  // with no and/but in the span ("fresh or stale" unions).
  const found = [];
  if (has("verification") && has("needing", "need", "needs")) {
    const at = Math.min(...["needing", "need", "needs", "verification"]
      .map((w) => tokens.indexOf(w)).filter((i) => i >= 0));
    found.push({ at, state: stateWordNegated(tokens,
      ["needing", "need", "needs", "verification"])
      ? "not-needs-verification" : "needs-verification" });
  }
  for (const [name, words] of extra
    ? [...STATE_CANDIDATES, ...EXTRA_STATE_CANDIDATES]
    : STATE_CANDIDATES) {
    if (!has(...words)) continue;
    const at = Math.min(...words.map((w) => tokens.indexOf(w))
      .filter((i) => i >= 0));
    // "last verified" (date roster) and "verified in the last
    // N days" (window) are their own asks, never the dated
    // pool: reading them as the verified qualifier would list
    // every dated client as if it answered the window.
    if (name === "verified" && (tokens[at - 1] === "last"
      || tokens.slice(at + 1, at + 5).includes("last")
      || verifiedWindowAsk(tokens))) continue;
    found.push({ at, state: stateWordNegated(tokens, words)
      ? `not-${name}` : name });
  }
  if (!found.length) return null;
  found.sort((a, b) => a.at - b.at);
  const states = [...new Set(found.map((f) => f.state))];
  if (states.length === 1) return states[0];
  const span = tokens.slice(found[0].at, found[found.length - 1].at + 1);
  const orMode = span.includes("or")
    && !span.some((t) => ["and", "but"].includes(t));
  return states.join(orMode ? "|" : "&");
}
// Verified-window ask inside a scoped list ("Lucia ke clients
// verified in last 30 days", "clients in Seattle not verified in
// last 30 days", Hinglish "last 30 days me verified"): the window
// filters THAT list by lastVerified age, same inside rule as the
// roster window (ageDays <= days). Before, the person/target paths
// dropped the window words and listed every dated client as if it
// answered the window. Returns null when no window is named.
function verifiedWindowAsk(tokens) {
  if (!tokens.includes("verified") || !tokens.includes("last")) return null;
  const daysAt = tokens.findIndex((t) => /^\d+$/.test(t));
  if (daysAt < 0) return null;
  if (!tokens.some((t) => ["days", "day"].includes(t))) return null;
  const negated = stateWordNegated(tokens, ["verified"]);
  return { days: Number(tokens[daysAt]), negated };
}
function inVerifiedWindow(window, ev) {
  if (!ev) return false;
  const inside = ev.ageDays !== null && ev.ageDays <= window.days;
  return window.negated ? !inside : inside;
}
function verifiedWindowLabel(window) {
  return `${window.negated ? "not " : ""}verified in the last ${window.days} days`;
}
// Hinglish puts base, qualifier, and excluded group all before the
// marker ("Metro Vancouver ke clients stale walon ke alawa"): the
// excluded state sits right before the marker, a qualifier earlier
// ("stale clients ... CL-001 ke alawa"). English puts the excluded
// group after the marker, so the whole side is the group.
// Hinglish excluded group sits after the last "clients" word
// ("sab clients stale aur missing info walon ke alawa",
// "stale clients missing info walon ke alawa" -- qualifier before
// "clients", group after it). The old fixed last-4 slice cut a
// two-state group down to its second state and leaked the first
// into the qualifier. No "clients" word keeps the last-4 slice.
function hinglishGroupStart(sideTokens) {
  const at = Math.max(sideTokens.lastIndexOf("clients"),
    sideTokens.lastIndexOf("client"));
  return at >= 0 && at < sideTokens.length - 1
    ? at + 1
    : Math.max(0, sideTokens.length - 4);
}
function detectStateGroupFor(sideTokens, cleanQ) {
  return /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ)
    ? detectStateGroup(sideTokens.slice(hinglishGroupStart(sideTokens)))
    : detectStateGroup(sideTokens);
}
function qualifierTokensFor(tokens, cleanQ) {
  if (!hasExclusionIntent(tokens)) return tokens;
  if (/\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ)) {
    const side = exclusionSideTokens(tokens, cleanQ);
    return [
      ...side.slice(0, hinglishGroupStart(side)),
      ...exclusionOutsideTokens(tokens, cleanQ)
    ];
  }
  // English state word after a named excluded client qualifies
  // what remains ("clients except CL-001 are stale"), matching
  // the detectStateGroup guard: it is not the excluded group, so
  // it must reach the qualifier instead of vanishing with the side.
  const side = exclusionSideTokens(tokens, cleanQ);
  const idAt = side.findIndex((t) => /^cl-\d+$/.test(t));
  const stateAt = idAt >= 0
    ? side.findIndex((t, i) => i > idAt
      && ["stale", "fresh", "missing", "incomplete", "complete",
        "unverified", "verified", "flagged", "attention",
        "verification"].includes(t))
    : -1;
  if (stateAt >= 0) {
    return [...exclusionOutsideTokens(tokens, cleanQ), ...side.slice(stateAt)];
  }
  // Predicate state after the excluded group ("except incomplete
  // ones are stale") qualifies what remains, matching the
  // detectStateGroup truncation: it must reach the qualifier
  // instead of vanishing with the exclusion side.
  const predicateAt = exclusionPredicateAt(side);
  return predicateAt >= 0
    ? [...exclusionOutsideTokens(tokens, cleanQ), ...side.slice(predicateAt + 1)]
    : exclusionOutsideTokens(tokens, cleanQ);
}
function stateGroupLabel(state) {
  if (state && (state.includes("&") || state.includes("|"))) {
    return state.split(state.includes("|") ? "|" : "&")
      .map((part) => stateGroupLabel(part))
      .join(state.includes("|") ? " or " : " and ");
  }
  const labels = {
    "missing-info": "missing info",
    "not-missing-info": "not missing info",
    "not-complete": "not complete",
    "not-stale": "not stale",
    "not-fresh": "not fresh",
    "not-unverified": "not unverified",
    "not-verified": "not verified",
    "not-flagged": "not flagged",
    "needs-verification": "needing verification",
    "not-needs-verification": "not needing verification"
  };
  return labels[state] || state;
}
// Scoped share for percentage asks inside a person / target list
// ("what percentage of Lucia's clients are stale?", "clients in
// Seattle ka kitna pratishat stale hai"): the share of THAT list,
// one decimal like the aggregate percentage, never the roster's.
function sharePercent(count, total) {
  // An empty denominator has no share to state: "0% of 0 fresh
  // users" invents a percentage over nothing, so say undefined.
  if (!total) return "undefined";
  const pct = Math.round((count / total) * 1000) / 10;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}
function wantsPercentageAsk(tokens) {
  return tokens.some((t) =>
    ["percentage", "percent", "proportion", "fraction"].includes(t));
}

// Negation of a person ("clients not managed by Lucia", "clients
// Lucia does not manage", "clients not tech-led by Yuki") asks for
// the roster complement, the same set "clients except those managed
// by Lucia" already answers. Without this the person path read only
// the name + role words and listed that person's OWN clients, the
// exact inversion. Adjacency matters: "Lucia's clients not in
// Seattle" negates the place, not the person, and stays hers.
function personNegationRole(tokens) {
  const joined = ` ${tokens.join(" ")} `;
  if (/\bnot (tech-led|tech lead)\b/.test(joined)
    || /\bnot the tech lead\b/.test(joined)
    // Role-noun negation ("clients managed by Lucia but tech lead
    // is not Yuki", "Lucia ke clients jinke tech lead Yuki nahi
    // hain"): the not/nahi sits after the role, before the name,
    // so the intersection answered the exact opposite set.
    || /\btech lead is not\b/.test(joined)
    || /\btech lead \S+ no\b/.test(joined)) return "tech-lead";
  if (/\bnot (managed|manage|manages|manager)\b/.test(joined)
    || /\bnot the manager\b/.test(joined)
    || /\bmanager is not\b/.test(joined)
    || /\bmanager \S+ no\b/.test(joined)
    || /\b(manage|manages|managed) no\b/.test(joined)) return "managed";
  return null;
}

// A person named as the exclusion object ("list all clients except
// Lucia", "clients in Seattle except Lucia") excludes that person's
// clients: managed clients when they manage any, else the clients
// they tech-lead. A role hint from the question ("except those
// tech-led by Yuki", "not managed by Lucia") wins over that default.
// Returns null when no person is named on that side.
function resolveExcludedPerson(nodes, edges, sideTokens, roleHint = null) {
  const people = nodes.filter((n) => n?.domain === "people");
  const namePartCount = new Map();
  for (const p of people) {
    for (const part of String(p.label || "").toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean)) {
      namePartCount.set(part, (namePartCount.get(part) || 0) + 1);
    }
  }
  const person = people.find((p) => {
    const parts = String(p.label || "").toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    return parts.some((part) => sideTokens.includes(part) && namePartCount.get(part) === 1);
  });
  if (!person) return null;
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const clientsFor = (type) => edges
    .filter((e) => e?.type === type && e?.target === person.id
      && typeof e?.source === "string" && e.source.startsWith("client-"))
    .map((e) => ({ id: e.source, label: labelById.get(e.source) || String(e.source) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const managed = clientsFor("MANAGED_BY");
  const techLead = clientsFor("TECH_LEAD");
  const role = roleHint || (managed.length ? "managed" : "tech-lead");
  return {
    id: person.id,
    label: String(person.label || person.id),
    role,
    clients: role === "managed" ? managed : techLead
  };
}

// Named edge targets a client list can be filtered by: a place, an
// industry, a compliance standard, or a stack pattern, matched by a
// distinctive label token ("Seattle", "healthcare", "PCI", "ARCH-08").
// Shared by the person-scoped and plain target-filter asks so both
// read the same targets off the same edges.
const TARGET_REL_PHRASE = {
  LOCATED_IN: "in",
  IN_INDUSTRY: "in",
  SUBJECT_TO: "subject to",
  RUNS_STACK: "running"
};
function matchClientTargets(nodes, edges, tokens) {
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const GENERIC = new Set([
    "decision", "record", "standard", "privacy", "law", "card",
    "payments", "security", "requirements", "and", "wa", "ab", "or", "bc"
  ]);
  const clientEdges = edges.filter((e) =>
    TARGET_REL_PHRASE[e?.type] && typeof e?.source === "string" && e.source.startsWith("client-"));
  const matchedTargets = [];
  for (const targetId of [...new Set(clientEdges.map((e) => e.target))]) {
    const label = labelById.get(targetId) || String(targetId);
    const labelTokens = label.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean)
      .flatMap((t) => (t.startsWith("dr-") ? [t, t.slice(3)] : [t]))
      .filter((t) => t.length >= 3 && !GENERIC.has(t));
    if (labelTokens.some((t) => tokens.includes(t))) {
      const type = clientEdges.find((e) => e.target === targetId).type;
      matchedTargets.push({ id: targetId, label, type });
    }
  }
  return matchedTargets;
}

// Per-target negation: each named target carries its own not/outside/
// neither/nor ("not in Seattle and not running ARCH-02", "in Seattle
// but not running ARCH-02", "neither in Seattle nor running
// ARCH-02"). Before this one boolean negated the whole AND, so
// "not in Seattle and not running ARCH-02" listed the ARCH-02
// runners and "in Seattle but not running ARCH-02" listed everyone
// outside ARCH-02. A negation word counts only when filler words
// alone sit between it and the target name, so "not stale in
// Seattle" and "not in Seattle running ARCH-02" keep Seattle /
// ARCH-02 positive respectively.
function negatedTargetIds(matchedTargets, tokens) {
  const GENERIC = new Set([
    "decision", "record", "standard", "privacy", "law", "card",
    "payments", "security", "requirements", "and", "wa", "ab", "or", "bc"
  ]);
  const FILLER = new Set(["in", "running", "subject", "to", "located",
    "are", "is", "be", "those", "ones", "one", "clients", "client",
    "the", "a", "an"]);
  const negated = new Set();
  for (const t of matchedTargets) {
    const labelTokens = t.label.toLowerCase().split(/[^a-z0-9-]+/)
      .filter(Boolean)
      .flatMap((x) => (x.startsWith("dr-") ? [x, x.slice(3)] : [x]))
      .filter((x) => x.length >= 3 && !GENERIC.has(x));
    for (let i = 0; i < tokens.length; i++) {
      if (!labelTokens.includes(tokens[i])) continue;
      for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
        if (["not", "outside", "neither", "nor"].includes(tokens[j])) {
          negated.add(t.id);
          break;
        }
        if (!FILLER.has(tokens[j])) break;
      }
      if (negated.has(t.id)) break;
    }
  }
  return negated;
}
function targetPhraseFor(matchedTargets, negIds, joiner = " and ") {
  return matchedTargets
    .map((t) => `${negIds.has(t.id) ? "not " : ""}${TARGET_REL_PHRASE[t.type]} ${t.label}`)
    .join(joiner);
}

// An "or" (Hinglish "ya") sitting between two target mentions
// unions the targets ("in Seattle or Portland"); an "or" elsewhere
// ("in Seattle, or stale ones") belongs to the state qualifier.
function targetsJoinedByOr(matchedTargets, tokens) {
  if (matchedTargets.length < 2) return false;
  // Combined-place asks ("combined users of clients in Calgary
  // and Seattle") union the places; bare "in Seattle and
  // Portland" keeps the intersection convention (empty).
  if (matchedTargets.every((t) => t.type === "LOCATED_IN")
    && tokens.some((t) => ["combined", "together", "milakar",
      "milake"].includes(t))) return true;
  const GENERIC = new Set([
    "decision", "record", "standard", "privacy", "law", "card",
    "payments", "security", "requirements", "and", "wa", "ab", "or", "bc"
  ]);
  const positions = matchedTargets.flatMap((t) => t.label.toLowerCase()
    .split(/[^a-z0-9-]+/).filter(Boolean)
    .flatMap((x) => (x.startsWith("dr-") ? [x, x.slice(3)] : [x]))
    .filter((x) => x.length >= 3 && !GENERIC.has(x))
    .map((x) => tokens.indexOf(x)).filter((i) => i >= 0));
  return positions.length > 1 && tokens.some((t, i) => t === "or"
    && i > Math.min(...positions) && i < Math.max(...positions));
}

// Person-scoped client asks ("show Lucia's clients", "clients managed by
// Lucia Fernandez", "which clients does Lucia manage?", "clients where
// Yuki Tanabe is tech lead") want that person's clients by role, from the
// MANAGED_BY / TECH_LEAD edges. Token search answered with the systems
// node and every record the word "clients" matched. A bare person
// question ("who is Lucia Fernandez?") has no client intent and never
// takes this path.
// Person-scoped client lists ("show Lucia's clients") answer from the
// MANAGED_BY / TECH_LEAD edges. A state qualifier ("which of Lucia's
// clients are stale?", "Lucia ke kaun se clients stale hain?") filters
// that person's clients by evaluated state; before this the qualifier
// was ignored and the full list came back as if it were the answer.
// Person + exclusion asks ("who else does Lucia manage besides
// CL-001?", "show Lucia's clients except CL-001", "excluding CL-001
// and CL-003", Hinglish "CL-001 ke alawa" / "CL-001 chhod ke") want
// the person's client list MINUS the named client(s). Before this the
// explicit ID scoped the answer to the excluded client itself (or a
// two-ID compare), so the one client asked to leave out was the only
// one named. Excluded clients resolve by explicit ID or by name (a
// shared name excludes every match, Rossi = CL-001 + CL-003).
// Person + target asks ("which of Lucia's clients are in Seattle?",
// "Lucia's clients in healthcare except CL-003", "Lucia's clients not
// in Seattle", Hinglish "Lucia ke Seattle wale clients CL-001 ke
// alawa") want the person's list INTERSECTED with the named place /
// industry / compliance / stack target. Before this the person path
// won outright and the target was ignored: Lucia-in-Seattle listed
// all 4 of her clients, and the Seattle-minus-CL-001 form listed the
// other 3 as if Seattle had never been named. The intersection
// composes with exclusion and state; "not/outside/except <target>"
// is the complement within the person's own list.
function buildPersonClientsAnswer(graph, cleanQ, evaluatedRecords = [], explicitIds = []) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  const wantsManaged = has("manages", "manage", "managed", "manager");
  const wantsTechLead = has("tech", "lead", "leads", "tech-lead", "tech-led");
  // Footprint asks naming a person without a role word ("how many
  // users and devices in total does Lucia support?") still want
  // that person's summed footprint; "support" is a stopword, so
  // before only the node card answered.
  const wantsPersonFootprint = has("users", "user", "devices", "device",
    "footprint");
  // Named-person open-question asks ("what share of open
  // questions does Lucia Fernandez hold?", "how many open
  // questions does Yuki have?") want that person's flagged
  // clients against the whole question pool; before, only her
  // node card and a matched-record list answered.
  const wantsPersonOpenQuestions = has("questions", "question");
  // Bare person share ("Lucia share kitna", "Lu share kitna",
  // "what share does Lucia hold") names no client/metric noun,
  // so the gate below dropped it to her node card + matched
  // list with no percentage at all.
  const wantsPersonShare = has("share", "percentage", "percent",
    "proportion", "ratio");
  // Named-person workload ("Lucia ka workload kitna hai",
  // "how much workload does Lucia have", "Yuki ka workload")
  // names no client/metric noun, so the gate below dropped
  // it to her node card + matched list while the roster
  // workload form answered totals.
  const wantsPersonWorkload = has("workload", "workloads");
  if (!has("clients", "client") && !wantsManaged && !wantsTechLead
    && !wantsPersonFootprint && !wantsPersonOpenQuestions
    && !wantsPersonShare && !wantsPersonWorkload) return null;
  // Person negation and the Hinglish remaining form ("Lucia ke alawa
  // baaki clients dikhao" = show the remaining clients besides
  // Lucia) want the roster complement, not this person's list.
  // Yield to the roster path below; a named excluded client ID
  // ("Lucia ke clients CL-001 ke alawa baaki dikhao") stays here.
  // Two-person role difference ("clients managed by Lucia but not
  // tech-led by Yuki") negates only the second role, so it stays
  // here instead of yielding to the roster complement. The
  // Hinglish form ("Lucia ke clients Yuki ke tech-lead wale chhod
  // ke") names the kept person first and the dropped role second;
  // it also stays here, never the roster complement.
  const hinglishMarker = /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
  // A negated role with TWO named people ("Lucia ke clients jinke
  // tech lead Yuki nahi hain") keeps the first person's list minus
  // the second person's negated role, even when only the negated
  // role carries a cue word; one named person still yields to the
  // roster complement ("clients not managed by Lucia").
  const namedPeopleCount = nodes
    .filter((n) => n?.domain === "people")
    .filter((personNode) => String(personNode.label || "")
      .toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean)
      .some((part) => tokens.includes(part))).length;
  if (personNegationRole(tokens) && !(wantsManaged && wantsTechLead)
    && namedPeopleCount < 2
    && !hinglishMarker) return null;
  if (has("remaining") && !explicitIds.length
    && /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ)) return null;
  const exclusion = hasExclusionIntent(tokens);
  // An explicit client ID normally scopes the answer to that record;
  // only the exclusion form lets a person list carry IDs.
  if (explicitIds.length && !exclusion) return null;
  const people = nodes.filter((n) => n?.domain === "people");
  const namePartCount = new Map();
  for (const p of people) {
    for (const part of String(p.label || "").toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean)) {
      namePartCount.set(part, (namePartCount.get(part) || 0) + 1);
    }
  }
  const exactPerson = people.find((p) => {
    const parts = String(p.label || "").toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    return parts.length > 0 && parts.some((part) => tokens.includes(part) && namePartCount.get(part) === 1);
  });
  // Person-name fragment beside a metric/client/state ask
  // ("Lu devices kitne", "Lu ke clients", "Lu ke stale
  // clients", "लू डिवाइस"): a 2+ letter
  // fragment that starts exactly one person's name part names
  // that person, same rule as partial-name search; before it
  // fell into the generic matched list. Pure shape only:
  // every other word must be metric/client/count/role filler,
  // so ordinary words that happen to start a name never fire.
  const PERSON_FRAGMENT_ALLOWED = ["users", "user", "devices",
    "device", "footprint", "client", "clients", "many", "total",
    "count", "manages", "manage", "managed", "manager", "tech",
    "lead", "leads", "give", "has", "have", "which", "how",
    "number", "both", "and", "plus", "combined", "average",
    "mean", "median", "share", "percentage", "percent",
    "proportion", "ratio", "per", "questions", "question",
    "workload", "workloads",
    "open", "stale", "fresh", "flagged", "missing", "info",
    "incomplete", "complete", "verified", "unverified",
    "attention", "needs", "outdated", "me", "mein", "hain",
    "hai", "wale", "wali", "kaun", "by", "stack", "stacks",
    "architecture", "city", "cities", "industry", "industries",
    "location", "locations", "place", "places", "compliance",
    "framework", "frameworks", "standard", "standards", "hipaa", "gdpr",
    "nist", "cmmc", "fedramp", "hitrust", "ccpa", "sox", "soc",
    "iso", "last", "days", "day"];
  // A fragment beside a place/industry target ("Lu ke Seattle
  // clients", "Lu ke Healthcare clients", "Lu ke Metro
  // Vancouver clients") names that person inside the target:
  // the target label words are allowed beside the fragment,
  // same intersection the full name already answered. Before,
  // the target words broke the pure shape, the fragment was
  // dropped, and the unscoped target list answered.
  const fragmentTargetTokens = matchClientTargets(nodes, edges, tokens)
    .flatMap((t) => t.label.toLowerCase().split(/[^a-z0-9-]+/)
      .filter(Boolean)
      .flatMap((x) => (x.startsWith("dr-") ? [x, x.slice(3)] : [x])));
  const fragmentAllowed = (t) => PERSON_FRAGMENT_ALLOWED.includes(t)
    || /^\d+$/.test(t)
    || fragmentTargetTokens.includes(t)
    || ["in", "located", "running", "subject", "to", "not",
      "outside", "or"].includes(t);
  const fragmentPerson = exactPerson ? null : (() => {
    const fragments = tokens.filter((t) => t.length >= 2
      && !fragmentAllowed(t)
      && !namePartCount.has(t));
    if (fragments.length !== 1) return null;
    if (!tokens.every((t) => t === fragments[0]
      || fragmentAllowed(t))) return null;
    const matches = people.filter((p) =>
      String(p.label || "").toLowerCase().split(/[^a-z0-9-]+/)
        .filter(Boolean)
        .some((part) => part.length > fragments[0].length
          && part.startsWith(fragments[0])));
    return matches.length === 1 ? matches[0] : null;
  })();
  const person = exactPerson || fragmentPerson;
  if (!person) return null;
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const clientsFor = (type) => edges
    .filter((e) => e?.type === type && e?.target === person.id)
    .map((e) => ({ id: e.source, label: labelById.get(e.source) || String(e.source) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  let managed = clientsFor("MANAGED_BY");
  let techLead = clientsFor("TECH_LEAD");
  const label = String(person.label || person.id);
  // Two named people: role intersection ("clients managed by Lucia
  // and also tech-led by Yuki") wants the clients in BOTH lists, and
  // a person-person difference ("how many more clients does Lucia
  // manage than Kevin?") wants the count gap. Before this only the
  // first person answered and the second name was silently dropped.
  if ((!exclusion || personNegationRole(tokens) || hinglishMarker)
    && !explicitIds.length && !tokens.includes("or")) {
    const namedPeople = people
      .map((p) => {
        const parts = String(p.label || "").toLowerCase()
          .split(/[^a-z0-9-]+/).filter(Boolean)
          .filter((part) => namePartCount.get(part) === 1);
        const hits = parts.map((part) => tokens.indexOf(part))
          .filter((i) => i >= 0);
        return { person: p, at: hits.length ? Math.min(...hits) : -1 };
      })
      .filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at);
    if (namedPeople.length === 2) {
      const clientsOf = (type, targetId) => edges
        .filter((e) => e?.type === type && e?.target === targetId
          && typeof e?.source === "string" && e.source.startsWith("client-"))
        .map((e) => ({ id: e.source, label: labelById.get(e.source) || String(e.source) }))
        .sort((a, b) => a.label.localeCompare(b.label));
      const base = {
        personId: namedPeople[0].person.id,
        personIds: namedPeople.map((x) => x.person.id),
        state: null,
        excludedIds: [],
        excludedState: null,
        unknownIds: [],
        notHeldIds: [],
        targetIds: [],
        targetTypes: [],
        targetNegated: false,
        negatedTargetIds: [],
        notInTargetIds: []
      };
      // A trailing state qualifier ("... that are stale/fresh")
      // filters the two-person set; before it was silently dropped
      // and the unfiltered list answered a fresh ask with stale
      // clients.
      const twoState = qualifierState(tokens, true);
      const twoStateLabel = stateGroupLabel(twoState);
      const applyTwoState = (subject, list) => {
        if (!twoState) {
          return { shown: list, text: list.length
            ? `${subject} (${list.length}): ${list.map((c) => c.label).join("; ")}.`
            : `${subject} (0): none.` };
        }
        const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
        const shown = list.filter((c) =>
          clientInStateGroup(twoState, byId.get(c.id)));
        return { shown, text: shown.length
          ? `${subject} (${list.length}), ${shown.length} ${twoStateLabel}: ${shown.map((c) => c.label).join("; ")}.`
          : `${subject} (${list.length}), none ${twoStateLabel}: none.` };
      };
      // Percentage + state inside a two-person set ("what
      // percentage of common clients of Lucia and Yuki are
      // stale?") shares within THAT set (2 of 2 = 100%), never
      // the roster (2 of 10). Without a state the roster share
      // answers, as before.
      const scopedSharePrefix = (setLabel, set, shown) => {
        if (!wantsPercentageAsk(tokens) || !twoState) return "";
        return `${sharePercent(shown.length, set.length)} of ${setLabel} are ${twoStateLabel} (${shown.length} of ${set.length}). `;
      };
      // Hinglish two-person difference ("Lucia ke clients Yuki ke
      // tech-lead wale chhod ke", "Yuki ke tech-lead clients Lucia
      // ke manager wale chhod ke", "Lucia ke clients Yuki ke
      // clients ke alawa"): the first person is kept, the second
      // person's named role is dropped. Before this the form fell
      // to the roster complement or read "tech-lead" as an unknown
      // client and listed nobody. A role cue in each person's own
      // segment wins; no cue defaults to managed when they manage
      // any, else tech-led (Yuki's clients are her tech-led set),
      // while an explicit "manager wale" for Yuki drops her empty
      // managed set and excludes nothing, said plainly.
      const markerAt = tokens.findIndex((t) =>
        ["except", "besides", "without"].includes(t));
      if (exclusion && hinglishMarker && markerAt > namedPeople[1].at
        && !has("both", "common", "shared", "same", "all")
        && !/\bdono\b/i.test(cleanQ)) {
        const segmentRole = (from, to) => {
          const seg = tokens.slice(from, to);
          if (seg.some((t) => ["tech", "lead", "leads", "tech-lead", "tech-led"].includes(t))) return "TECH_LEAD";
          if (seg.some((t) => ["manages", "manage", "managed", "manager"].includes(t))) return "MANAGED_BY";
          return null;
        };
        const resolveSide = (x, cue) => {
          const managedClients = clientsOf("MANAGED_BY", x.person.id);
          const techClients = clientsOf("TECH_LEAD", x.person.id);
          const type = cue || (managedClients.length ? "MANAGED_BY" : "TECH_LEAD");
          return {
            type,
            label: String(x.person.label || x.person.id),
            clients: type === "MANAGED_BY" ? managedClients : techClients,
            phrase: type === "MANAGED_BY"
              ? `managed by ${x.person.label}` : `tech-led by ${x.person.label}`
          };
        };
        const kept = resolveSide(namedPeople[0],
          segmentRole(namedPeople[0].at, namedPeople[1].at));
        const dropped = resolveSide(namedPeople[1],
          segmentRole(namedPeople[1].at, markerAt));
        const droppedIds = new Set(dropped.clients.map((c) => c.id));
        const rest = kept.clients.filter((c) => !droppedIds.has(c.id));
        const removed = kept.clients.filter((c) => droppedIds.has(c.id));
        const applied = applyTwoState(
          `Clients ${kept.phrase} but not ${dropped.phrase}`, rest);
        const nothingNote = dropped.clients.length
          ? (removed.length ? ""
            : ` None of the clients ${dropped.phrase} were among them, so nothing was excluded.`)
          : ` ${dropped.label} ${dropped.type === "MANAGED_BY" ? "manages no clients" : "is not tech lead for any client"}, so nothing was excluded.`;
        return {
          ...base,
          state: twoState,
          excludedIds: removed
            .map((c) => String(c.label).split(" ")[0]).sort(),
          clientIds: applied.shown
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: scopedSharePrefix(
            `clients ${kept.phrase} but not ${dropped.phrase}`,
            rest, applied.shown) + applied.text + nothingNote
        };
      }
      // Single-cue negated role ("Lucia ke clients jinke tech
      // lead Yuki nahi hain", "Lucia's clients whose tech lead is
      // not Yuki"): only the dropped role carries a cue, so the
      // kept side is the first named person's own list (managed
      // when they manage any, else tech-led) minus the second
      // person's negated-role list. Before this the form answered
      // the first person alone, or the exact opposite set.
      const singleCueNegated = personNegationRole(tokens);
      if (singleCueNegated && !(wantsManaged && wantsTechLead)
        && !has("both", "common", "shared", "same")) {
        const droppedType = singleCueNegated === "managed"
          ? "MANAGED_BY" : "TECH_LEAD";
        const keptPerson = namedPeople[0].person;
        const droppedPerson = namedPeople[1].person;
        const keptManaged = clientsOf("MANAGED_BY", keptPerson.id);
        const keptType = keptManaged.length ? "MANAGED_BY" : "TECH_LEAD";
        const keptClients = keptType === "MANAGED_BY"
          ? keptManaged : clientsOf("TECH_LEAD", keptPerson.id);
        const keptPhrase = keptType === "MANAGED_BY"
          ? `managed by ${keptPerson.label}`
          : `tech-led by ${keptPerson.label}`;
        const droppedPhrase = droppedType === "MANAGED_BY"
          ? `managed by ${droppedPerson.label}`
          : `tech-led by ${droppedPerson.label}`;
        const droppedIds = new Set(
          clientsOf(droppedType, droppedPerson.id).map((c) => c.id));
        const rest = keptClients.filter((c) => !droppedIds.has(c.id));
        const applied = applyTwoState(
          `Clients ${keptPhrase} but not ${droppedPhrase}`, rest);
        return {
          ...base,
          state: twoState,
          excludedIds: keptClients
            .filter((c) => droppedIds.has(c.id))
            .map((c) => String(c.label).split(" ")[0]).sort(),
          clientIds: applied.shown
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: scopedSharePrefix(
            `clients ${keptPhrase} but not ${droppedPhrase}`,
            rest, applied.shown) + applied.text
        };
      }
      // Share/count difference between two named people in one
      // state ("difference in share of stale clients between
      // Harpreet Gill and Kevin Nakamura?", Hinglish "...ke
      // stale clients ke share mein kitna farak hai?") wants
      // both pool shares and the gap; before, only the second
      // person's card answered.
      if (twoState && !has("users", "user", "devices", "device",
          "both", "common", "shared", "same")
        && (has("difference", "gap")
          || (has("share") && has("between")))) {
        const managedCounts = namedPeople.map((x) =>
          clientsOf("MANAGED_BY", x.person.id).length);
        const type = wantsTechLead && !wantsManaged
          ? "TECH_LEAD"
          : managedCounts.some((n) => n > 0) ? "MANAGED_BY" : "TECH_LEAD";
        const verb = type === "TECH_LEAD" ? "tech-leads for" : "manages";
        const byId = new Map(evaluatedRecords.map((r) =>
          [r.clientId, r]));
        const poolTotal = evaluatedRecords.filter((r) =>
          clientInStateGroup(twoState, r)).length;
        const sides = namedPeople.map((x) => {
          const all = clientsOf(type, x.person.id);
          const inState = all.filter((c) =>
            clientInStateGroup(twoState, byId.get(c.id)));
          return { label: String(x.person.label || x.person.id),
            all, inState };
        });
        const shareOf = (n) => poolTotal > 0
          ? sharePercent(n, poolTotal) : "undefined";
        const diff = sides[0].inState.length - sides[1].inState.length;
        const pp = poolTotal > 0
          ? (Math.round(Math.abs(diff) / poolTotal * 1000) / 10)
              .toFixed(1)
          : null;
        const gap = diff === 0
          ? `no difference, both hold ${sides[0].inState.length} ${twoStateLabel} clients (${shareOf(sides[0].inState.length)} each of ${poolTotal} ${twoStateLabel} clients)`
          : `${diff > 0 ? sides[0].label : sides[1].label} holds ${Math.abs(diff)} more ${twoStateLabel} client${Math.abs(diff) === 1 ? "" : "s"}${pp !== null ? `, a ${pp} percentage point share difference` : ""} (${sides[0].label} ${sides[0].inState.length} of ${poolTotal} = ${shareOf(sides[0].inState.length)} vs ${sides[1].label} ${sides[1].inState.length} of ${poolTotal} = ${shareOf(sides[1].inState.length)})`;
        return {
          ...base,
          state: twoState,
          clientIds: sides.flatMap((s) => s.inState)
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: `Difference in share of ${twoStateLabel} clients between ${sides[0].label} and ${sides[1].label}: ${gap}. ${sides.map((s) => `${s.label} ${verb} ${s.all.length} client${s.all.length === 1 ? "" : "s"}, ${s.inState.length} ${twoStateLabel}${s.inState.length ? `: ${s.inState.map((c) => c.label).join("; ")}` : ""}`).join(". ")}.`
        };
      }
      const wantsDifference = tokens.includes("than")
        && has("more", "fewer", "less");
      if (wantsDifference && (wantsManaged || wantsTechLead)) {
        const type = wantsTechLead && !wantsManaged ? "TECH_LEAD" : "MANAGED_BY";
        const verb = type === "TECH_LEAD" ? "tech-leads" : "manages";
        const [first, second] = namedPeople.map((x) => ({
          label: String(x.person.label || x.person.id),
          clients: clientsOf(type, x.person.id)
        }));
        const diff = first.clients.length - second.clients.length;
        const gap = diff === 0
          ? `${first.label} and ${second.label} ${verb} the same number of clients (${first.clients.length} each)`
          : diff > 0
            ? `${first.label} ${verb} ${diff} more client${diff === 1 ? "" : "s"} than ${second.label} (${first.clients.length} vs ${second.clients.length})`
            : `${first.label} ${verb} ${-diff} fewer client${diff === -1 ? "" : "s"} than ${second.label} (${first.clients.length} vs ${second.clients.length})`;
        return {
          ...base,
          clientIds: [...first.clients, ...second.clients]
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: `${gap}: ${first.label} (${first.clients.length}): ${first.clients.map((c) => c.label).join("; ") || "none"}. ${second.label} (${second.clients.length}): ${second.clients.map((c) => c.label).join("; ") || "none"}.`
        };
      }
      // Two-person footprint compare ("how many users do
      // Lucia's clients have combined compared to Yuki's?",
      // Hinglish "Lucia ke clients ke total users Yuki ke
      // clients se kitne zyada hain?") wants both summed
      // totals and the gap; before, only the first person's
      // total answered and the second name was dropped.
      const footprintMetricWord = has("users", "user")
        && !has("devices", "device") ? "users"
        : has("devices", "device") && !has("users", "user")
          ? "devices" : null;
      if (footprintMetricWord
        && !has("both", "common", "shared", "same", "all")
        && (has("compared", "compare", "comparing", "vs", "versus",
            "combined", "total", "altogether", "sum")
          || /\b(kitne|zyada|jyada|kam)\b/i.test(cleanQ))) {
        const footprintOf = (clientId) => {
          const node = nodes.find((n) => n?.id === clientId);
          for (const f of Array.isArray(node?.facts) ? node.facts : []) {
            const m = String(f?.text || "")
              .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
            if (m) return { users: Number(m[1].replace(/,/g, "")),
              devices: Number(m[2].replace(/,/g, "")) };
          }
          return { users: 0, devices: 0 };
        };
        const segmentRole = (from, to) => {
          const seg = tokens.slice(from, to);
          if (seg.some((t) => ["tech", "lead", "leads", "tech-lead", "tech-led"].includes(t))) return "TECH_LEAD";
          if (seg.some((t) => ["manages", "manage", "managed", "manager"].includes(t))) return "MANAGED_BY";
          return null;
        };
        const sides = namedPeople.map((x, i) => {
          const cue = segmentRole(x.at,
            i === 0 ? namedPeople[1].at : tokens.length);
          const managedClients = clientsOf("MANAGED_BY", x.person.id);
          const techClients = clientsOf("TECH_LEAD", x.person.id);
          const type = cue || (managedClients.length
            ? "MANAGED_BY" : "TECH_LEAD");
          const clients = type === "MANAGED_BY"
            ? managedClients : techClients;
          return {
            label: String(x.person.label || x.person.id),
            phrase: type === "MANAGED_BY"
              ? `clients managed by ${x.person.label}`
              : `clients tech-led by ${x.person.label}`,
            clients,
            sum: clients.reduce((acc, c) =>
              acc + footprintOf(c.id)[footprintMetricWord], 0)
          };
        });
        const [firstSide, secondSide] = sides;
        const gap = firstSide.sum - secondSide.sum;
        const gapText = gap === 0
          ? `${firstSide.label} and ${secondSide.label} hold the same total ${footprintMetricWord} (${firstSide.sum} each)`
          : gap > 0
            ? `${firstSide.label} holds ${gap} more ${footprintMetricWord} than ${secondSide.label} (${firstSide.sum} vs ${secondSide.sum})`
            : `${secondSide.label} holds ${-gap} more ${footprintMetricWord} than ${firstSide.label} (${secondSide.sum} vs ${firstSide.sum})`;
        const sideText = (s) => `${s.phrase[0].toUpperCase()}${s.phrase.slice(1)}: ${s.sum} ${footprintMetricWord} across ${s.clients.length} client${s.clients.length === 1 ? "" : "s"} (${s.clients.map((c) => `${c.label} ${footprintOf(c.id)[footprintMetricWord]}`).join("; ") || "none"}).`;
        return {
          ...base,
          clientIds: [...firstSide.clients, ...secondSide.clients]
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: `${gapText}. ${sideText(firstSide)} ${sideText(secondSide)}`
        };
      }
      // Two-person compare with no single metric ("Lucia vs
      // Harpreet clients", Hinglish "Lucia aur Harpreet me zyada
      // clients kiske hain?") wants both sides side by side:
      // client count, users, devices, and who is ahead. Before,
      // only the first person answered and the second name was
      // silently dropped. Common/both asks keep their path below.
      const wantsPersonCompare = !has("both", "common", "shared", "same", "all")
        && (has("vs", "versus", "compare", "comparing", "comparison")
          || (has("which") && has("most", "fewest")));
      if (wantsPersonCompare) {
        const footprintOf = (clientId) => {
          const node = nodes.find((n) => n?.id === clientId);
          for (const f of Array.isArray(node?.facts) ? node.facts : []) {
            const m = String(f?.text || "")
              .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
            if (m) return { users: Number(m[1].replace(/,/g, "")),
              devices: Number(m[2].replace(/,/g, "")) };
          }
          return { users: 0, devices: 0 };
        };
        const segmentRole = (from, to) => {
          const seg = tokens.slice(from, to);
          if (seg.some((t) => ["tech", "lead", "leads", "tech-lead", "tech-led"].includes(t))) return "TECH_LEAD";
          if (seg.some((t) => ["manages", "manage", "managed", "manager"].includes(t))) return "MANAGED_BY";
          return null;
        };
        const sides = namedPeople.map((x, i) => {
          const cue = segmentRole(x.at,
            i === 0 ? namedPeople[1].at : tokens.length);
          const managedClients = clientsOf("MANAGED_BY", x.person.id);
          const techClients = clientsOf("TECH_LEAD", x.person.id);
          const type = cue || (managedClients.length
            ? "MANAGED_BY" : "TECH_LEAD");
          const clients = type === "MANAGED_BY"
            ? managedClients : techClients;
          const sum = (metric) => clients.reduce((acc, c) =>
            acc + footprintOf(c.id)[metric], 0);
          return {
            label: String(x.person.label || x.person.id),
            verb: type === "MANAGED_BY" ? "manages" : "is tech lead for",
            clients,
            users: sum("users"),
            devices: sum("devices")
          };
        });
        const [firstSide, secondSide] = sides;
        const verdict = (metric, word) => {
          const diff = firstSide[metric] - secondSide[metric];
          if (diff === 0) return `tied on ${word} (${firstSide[metric]} each)`;
          const ahead = diff > 0 ? firstSide : secondSide;
          const behind = diff > 0 ? secondSide : firstSide;
          return `${ahead.label} ahead on ${word} by ${Math.abs(diff)} (${ahead[metric]} vs ${behind[metric]})`;
        };
        const countDiff = firstSide.clients.length - secondSide.clients.length;
        const countVerdict = countDiff === 0
          ? `tied on clients (${firstSide.clients.length} each)`
          : `${countDiff > 0 ? firstSide.label : secondSide.label} ahead on clients by ${Math.abs(countDiff)} (${Math.max(firstSide.clients.length, secondSide.clients.length)} vs ${Math.min(firstSide.clients.length, secondSide.clients.length)})`;
        const sideText = (s) =>
          `${s.label} ${s.verb} ${s.clients.length} client${s.clients.length === 1 ? "" : "s"} (${s.clients.map((c) => c.label).join("; ") || "none"}), ${s.users} users, ${s.devices} devices.`;
        return {
          ...base,
          state: twoState,
          clientIds: [...firstSide.clients, ...secondSide.clients]
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: `${firstSide.label} vs ${secondSide.label}: ${countVerdict}; ${verdict("users", "users")}; ${verdict("devices", "devices")}. ${sideText(firstSide)} ${sideText(secondSide)}`
        };
      }
      if (wantsManaged && wantsTechLead) {
        // Assign each person the role whose cue sits closest to
        // their name ("managed by Lucia ... tech-led by Yuki",
        // "Lucia manages ... Yuki tech-leads"); same-role or
        // cueless forms fall through to the single-person answer.
        const cueAt = (words) => tokens
          .map((t, i) => (words.includes(t) ? i : -1))
          .filter((i) => i >= 0);
        const managedCues = cueAt(["manages", "manage", "managed", "manager"]);
        const techCues = cueAt(["tech", "lead", "leads", "tech-lead", "tech-led"]);
        // A cue before the name ("tech-led by Yuki") outranks an
        // equally near cue after it that belongs to the next person.
        const nearest = (cues, at) => cues.length
          ? Math.min(...cues.map((c) => Math.abs(c - at) - (c < at ? 0.5 : 0)))
          : Infinity;
        const roles = namedPeople.map((x) =>
          nearest(managedCues, x.at) <= nearest(techCues, x.at)
            ? "MANAGED_BY" : "TECH_LEAD");
        if (roles[0] !== roles[1]) {
          const manager = namedPeople[roles.indexOf("MANAGED_BY")].person;
          const lead = namedPeople[roles.indexOf("TECH_LEAD")].person;
          // Role difference ("clients managed by Lucia but not
          // tech-led by Yuki"): subtract the negated role's list
          // from the kept role's list, never the roster complement.
          const negatedRole = personNegationRole(tokens);
          if (negatedRole) {
            const kept = negatedRole === "managed"
              ? { type: "TECH_LEAD", person: lead, phrase: `tech-led by ${lead.label}` }
              : { type: "MANAGED_BY", person: manager, phrase: `managed by ${manager.label}` };
            const dropped = negatedRole === "managed"
              ? { type: "MANAGED_BY", person: manager, phrase: `managed by ${manager.label}` }
              : { type: "TECH_LEAD", person: lead, phrase: `tech-led by ${lead.label}` };
            const droppedIds = new Set(
              clientsOf(dropped.type, dropped.person.id).map((c) => c.id));
            const rest = clientsOf(kept.type, kept.person.id)
              .filter((c) => !droppedIds.has(c.id));
            const applied = applyTwoState(
              `Clients ${kept.phrase} but not ${dropped.phrase}`, rest);
            return {
              ...base,
              state: twoState,
              clientIds: applied.shown
                .map((c) => String(c.label).split(" ")[0]).sort(),
              text: scopedSharePrefix(
                `clients ${kept.phrase} but not ${dropped.phrase}`,
                rest, applied.shown) + applied.text
            };
          }
          const leadIds = new Set(clientsOf("TECH_LEAD", lead.id).map((c) => c.id));
          const both = clientsOf("MANAGED_BY", manager.id)
            .filter((c) => leadIds.has(c.id));
          // "What percentage of clients are managed by Lucia and
          // tech-led by Yuki?" wants the share of the whole
          // roster leading the list, not the list alone.
          const rosterTotal = evaluatedRecords.length
            || nodes.filter((n) => typeof n?.id === "string"
              && n.id.startsWith("client-")).length;
          const applied = applyTwoState(
            `Clients managed by ${manager.label} and tech-led by ${lead.label}`,
            both);
          const sharePrefix = scopedSharePrefix(
            `clients managed by ${manager.label} and tech-led by ${lead.label}`,
            both, applied.shown)
            || (wantsPercentageAsk(tokens) && rosterTotal
              ? `${sharePercent(applied.shown.length, rosterTotal)} of clients (${applied.shown.length} of ${rosterTotal}) are managed by ${manager.label} and tech-led by ${lead.label}. `
              : "");
          return {
            ...base,
            state: twoState,
            clientIds: applied.shown
              .map((c) => String(c.label).split(" ")[0]).sort(),
            text: sharePrefix + applied.text
          };
        }
      }
      // Two-person common/both asks without role cues ("how many
      // clients do Lucia and Yuki both work on?", Hinglish "Lucia
      // aur Yuki dono ke common clients kaun se hain?") want the
      // intersection of each person's all-role clients (managed
      // union tech-led). Before this only the first person
      // answered and the second name was silently dropped.
      const wantsCommon = has("both", "common", "shared", "same")
        || /\bdono\b/i.test(cleanQ);
      if (wantsCommon) {
        const allRoleClients = (personId) => {
          const byId = new Map();
          for (const type of ["MANAGED_BY", "TECH_LEAD"]) {
            for (const c of clientsOf(type, personId)) byId.set(c.id, c);
          }
          return [...byId.values()]
            .sort((a, b) => a.label.localeCompare(b.label));
        };
        const [first, second] = namedPeople.map((x) => ({
          label: String(x.person.label || x.person.id),
          clients: allRoleClients(x.person.id)
        }));
        const secondIds = new Set(second.clients.map((c) => c.id));
        const common = first.clients.filter((c) => secondIds.has(c.id));
        const rosterTotal = evaluatedRecords.length
          || nodes.filter((n) => typeof n?.id === "string"
            && n.id.startsWith("client-")).length;
        const applied = applyTwoState(
          `Common clients of ${first.label} and ${second.label}`, common);
        const sharePrefix = scopedSharePrefix(
          `common clients of ${first.label} and ${second.label}`,
          common, applied.shown)
          || (wantsPercentageAsk(tokens) && rosterTotal
            ? `${sharePercent(applied.shown.length, rosterTotal)} of clients (${applied.shown.length} of ${rosterTotal}) are common to ${first.label} and ${second.label}. `
            : "");
        return {
          ...base,
          state: twoState,
          clientIds: applied.shown
            .map((c) => String(c.label).split(" ")[0]).sort(),
          text: sharePrefix + applied.text
        };
      }
    }
  }
  // Target intersection: a named place/industry/compliance/stack
  // filters the person's own list; negation ("not in Seattle",
  // "except Seattle") is the complement inside that list, never the
  // whole roster.
  let matchedTargets = matchClientTargets(nodes, edges, tokens);
  // "clients by architecture" groups by stack pattern; the word
  // architecture alone must not match the "Engineering and
  // architecture" industry and shrink the list to that industry.
  if (has("by") && has("architecture") && !has("engineering")) {
    matchedTargets = matchedTargets.filter((t) => {
      if (t.type !== "IN_INDUSTRY") return true;
      const labelTokens = t.label.toLowerCase().split(/[^a-z0-9-]+/)
        .filter(Boolean);
      return labelTokens.some((x) => x !== "architecture"
        && tokens.includes(x));
    });
  }
  // A well-known compliance standard no client is recorded under
  // ("Lucia ke HIPAA clients", "Lu ke GDPR clients") filters this
  // person's list to none, said scoped; before, the full name
  // listed all her clients and the fragment fell to the unscoped
  // roster term answer.
  const unknownComplianceTerm = (() => {
    if (has("soc")) return "SOC 2";
    if (has("iso")) return "ISO 27001";
    const hit = [["hipaa", "HIPAA"], ["gdpr", "GDPR"], ["nist", "NIST"],
      ["cmmc", "CMMC"], ["fedramp", "FedRAMP"], ["hitrust", "HITRUST"],
      ["ccpa", "CCPA"], ["sox", "SOX"]]
      .find(([token]) => tokens.includes(token));
    return hit ? hit[1] : null;
  })();
  const side = exclusion ? exclusionSideTokens(tokens, cleanQ) : [];
  // OR-union across people / target+person ("clients managed by
  // Lucia or Harpreet", "which clients are in Seattle or managed
  // by Lucia?", Hinglish "Lucia ya Harpreet ke clients", "Seattle
  // ya Lucia ke clients") wants the union of both lists. Before
  // this only the first person answered (Harpreet silently
  // dropped) and the target+person form intersected to the one
  // client in both. An "or" between two targets alone ("Lucia's
  // clients in Seattle or Portland") stays the target union
  // inside her list below: only an adjacent mention pair that
  // involves a person unions across components.
  if (!exclusion && !explicitIds.length && tokens.includes("or")) {
    const mentionAt = (parts) => {
      const hits = parts.map((part) => tokens.indexOf(part))
        .filter((i) => i >= 0);
      return hits.length ? Math.min(...hits) : -1;
    };
    const namedPeople = people
      .map((p) => ({
        person: p,
        at: mentionAt(String(p.label || "").toLowerCase()
          .split(/[^a-z0-9-]+/).filter(Boolean)
          .filter((part) => namePartCount.get(part) === 1))
      }))
      .filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at);
    const TARGET_GENERIC = new Set([
      "decision", "record", "standard", "privacy", "law", "card",
      "payments", "security", "requirements", "and", "wa", "ab", "or", "bc"
    ]);
    const components = [
      ...namedPeople.map((x) => ({ kind: "person", at: x.at, person: x.person })),
      ...matchedTargets.map((t) => ({
        kind: "target",
        at: mentionAt(t.label.toLowerCase().split(/[^a-z0-9-]+/)
          .filter(Boolean)
          .flatMap((x) => (x.startsWith("dr-") ? [x, x.slice(3)] : [x]))
          .filter((x) => x.length >= 3 && !TARGET_GENERIC.has(x))),
        target: t
      }))
    ].filter((c) => c.at >= 0).sort((a, b) => a.at - b.at);
    const orJoinsPerson = components.some((c, i) => {
      const next = components[i + 1];
      if (!next || (c.kind === "target" && next.kind === "target")) return false;
      return tokens.some((t, j) => t === "or" && j > c.at && j < next.at);
    });
    if (orJoinsPerson && components.length > 1) {
      const clientsOf = (type, targetId) => edges
        .filter((e) => e?.type === type && e?.target === targetId
          && typeof e?.source === "string" && e.source.startsWith("client-"))
        .map((e) => ({ id: e.source, label: labelById.get(e.source) || String(e.source) }));
      const unionById = new Map();
      const phrases = [];
      for (const c of components) {
        if (c.kind === "target") {
          phrases.push(`${TARGET_REL_PHRASE[c.target.type]} ${c.target.label}`);
          for (const cl of clientsOf(c.target.type, c.target.id)) {
            unionById.set(cl.id, cl);
          }
        } else {
          const managedClients = clientsOf("MANAGED_BY", c.person.id);
          const techClients = clientsOf("TECH_LEAD", c.person.id);
          const useTech = wantsTechLead && !wantsManaged
            ? true
            : !wantsManaged && !managedClients.length && techClients.length > 0;
          phrases.push(useTech
            ? `tech-led by ${c.person.label}`
            : `managed by ${c.person.label}`);
          for (const cl of (useTech ? techClients : managedClients)) {
            unionById.set(cl.id, cl);
          }
        }
      }
      const unionClients = [...unionById.values()]
        .sort((a, b) => a.label.localeCompare(b.label));
      const unionState = qualifierState(tokens, true);
      const unionStateLabel = stateGroupLabel(unionState);
      const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
      const shown = unionState
        ? unionClients.filter((c) =>
          clientInStateGroup(unionState, byId.get(c.id)))
        : unionClients;
      const subject = `Clients ${phrases.join(" or ")} (${unionClients.length})`;
      let text;
      if (!unionState) {
        text = unionClients.length
          ? `${subject}: ${unionClients.map((c) => c.label).join("; ")}.`
          : `${subject}: none.`;
      } else {
        const sharePart = wantsPercentageAsk(tokens)
          ? ` (${sharePercent(shown.length, unionClients.length)} of ${unionClients.length})`
          : "";
        text = shown.length
          ? `${subject}, ${shown.length} ${unionStateLabel}${sharePart}: ${shown.map((c) => c.label).join("; ")}.`
          : `${subject}, none ${unionStateLabel}${sharePart}: none.`;
      }
      return {
        personId: namedPeople[0]?.person.id || person.id,
        personIds: namedPeople.map((x) => x.person.id),
        state: unionState,
        excludedIds: [],
        excludedState: null,
        unknownIds: [],
        notHeldIds: [],
        targetIds: matchedTargets.map((t) => t.id),
        targetTypes: [...new Set(matchedTargets.map((t) => t.type))],
        unionTargets: matchedTargets.length > 0,
        unionPeople: namedPeople.length > 1,
        targetNegated: false,
        negatedTargetIds: [],
        notInTargetIds: [],
        clientIds: shown.map((c) => String(c.label).split(" ")[0]).sort(),
        text
      };
    }
  }
  // Sibling / compare asks naming this person only as the excluded
  // group ("share a tech lead with CL-001 except Lucia's clients",
  // "compare CL-001 and CL-002 and CL-003 except Lucia's clients",
  // Hinglish "... Yuki ke clients ke alawa") want that person's
  // clients subtracted from the sibling / compared set. Reading the
  // name here listed the person's own clients instead. Yield to
  // those paths; the person named outside the exclusion side (the
  // list owner) stays here.
  if (exclusion && explicitIds.length
    && (has("share", "shares", "sharing", "shared", "same",
      "compare", "common", "vs", "versus")
      || /\baur (clients?|kaun)\b/i.test(cleanQ))) {
    const personParts = label.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    if (/\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ)) {
      // The excluded person sits after the anchor ID, right before
      // the marker ("CL-001 ke manager ke aur clients Yuki ke
      // clients ke alawa"). The list owner sits first with the
      // excluded client ID at the end ("Lucia ke aur clients kaun
      // se hain CL-001 ke alawa") and stays on this path.
      const lastAt = Math.max(...personParts.map((p) => side.lastIndexOf(p)));
      const anchorAt = side.findIndex((t) => /^cl-\d+$/.test(t));
      if (lastAt > anchorAt && lastAt >= side.length - 6
        && !/^cl-\d+$/.test(side[side.length - 1] || "")) return null;
    } else if (personParts.some((p) => side.includes(p))
      && !personParts.some((p) =>
        exclusionOutsideTokens(tokens, cleanQ).includes(p))) {
      return null;
    }
  }
  // Roster complement ("clients except those managed by Lucia in
  // Seattle", Hinglish "sab clients Lucia ke Seattle wale clients ke
  // alawa") excludes the person+target group from the WHOLE roster,
  // so the other 9 clients answer. Reading it here listed Lucia's
  // non-Seattle clients instead. The person+target group sits on the
  // exclusion side (English) or after a roster prefix (Hinglish);
  // "Lucia's clients except Seattle" keeps this path. Yield to the
  // target path, which subtracts the group from every client.
  if (exclusion && matchedTargets.length) {
    const personParts = label.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    const hinglish = /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
    const personAt = tokens.findIndex((t) => personParts.includes(t));
    const rosterPrefix = personAt > 0 && tokens.slice(0, personAt)
      .some((t) => ["all", "clients", "client"].includes(t));
    const personInSide = personParts.some((p) => side.includes(p));
    const personOutside = personParts.some((p) =>
      exclusionOutsideTokens(tokens, cleanQ).includes(p));
    if ((hinglish && rosterPrefix)
      || (!hinglish && personInSide && !personOutside)) return null;
  }
  const targetLabelTokens = matchedTargets.flatMap((t) =>
    t.label.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean));
  // Each target negates on its own ("not in Seattle and not running
  // ARCH-02" leaves both out of the person's list; "in Seattle but
  // not running ARCH-02" keeps Seattle). The bare except-target
  // form ("Lucia's clients except Seattle") negates every target
  // named on the exclusion side, as before.
  let negIds = negatedTargetIds(matchedTargets, tokens);
  if (!negIds.size && exclusion && !explicitIds.length
    && side.some((t) => targetLabelTokens.includes(t))) {
    negIds = new Set(matchedTargets.map((t) => t.id));
  }
  const negated = negIds.size > 0;
  // "Lucia's clients in Seattle or Portland" unions the targets
  // inside her list, same as the plain target path; a negated
  // pair ("except Seattle or Portland") already complements the
  // union through the per-target negation below.
  const orUnion = !negated && targetsJoinedByOr(matchedTargets, tokens);
  let targetPhrase = [
    matchedTargets.length
      ? targetPhraseFor(matchedTargets, negIds, orUnion ? " or " : " and ")
      : "",
    unknownComplianceTerm ? `subject to ${unknownComplianceTerm}` : ""
  ].filter(Boolean).join(" and ");
  if (unknownComplianceTerm && !exclusion) {
    managed = [];
    techLead = [];
  }
  if (matchedTargets.length) {
    const holds = (c, t) => edges.some((e) =>
      e?.type === t.type && e?.source === c.id && e?.target === t.id);
    const keep = (c) => orUnion
      ? matchedTargets.some((t) => holds(c, t))
      : matchedTargets.every((t) =>
        negIds.has(t.id) ? !holds(c, t) : holds(c, t));
    managed = managed.filter(keep);
    techLead = techLead.filter(keep);
  }
  // Region scope beside the person ("Lucia BC clients",
  // "Lucia ke Canada wale clients"): a province/state/country
  // is the union of its place nodes, like the profile builder;
  // before, no single place target matched "BC" (two letters)
  // or "Canada", so the person's whole list answered and the
  // region word was silently dropped. Only when no named
  // place target matched, so "Lucia Seattle clients" keeps
  // its exact target reading. "not in BC" / "outside BC" /
  // "except BC" scope to the complement inside her list.
  let regionScoped = false;
  // "BC share except Lucia" names the person as the exclusion
  // object and the region as the roster scope; that form
  // belongs to the target path (region minus her clients),
  // so region-scoping her own list here would invert it.
  const regionPersonParts = label.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
  const personIsExclusionObject = exclusion
    && regionPersonParts.some((p) => side.includes(p))
    && !regionPersonParts.some((p) =>
      exclusionOutsideTokens(tokens, cleanQ).includes(p))
    // Hinglish "Lucia BC ke alawa clients" puts person AND
    // region on the exclusion side; there the region is the
    // excluded scope inside her list, not the roster scope.
    && !side.some((t) => ["bc", "alberta", "ab", "washington", "wa",
      "oregon", "ontario", "manitoba", "saskatchewan", "quebec",
      "california", "texas", "canada", "canadian", "usa", "america",
      "american"].includes(t));
  if (!personIsExclusionObject
    && !matchedTargets.some((t) => t.type === "LOCATED_IN")) {
    const joinedTokens = ` ${tokens.join(" ")} `;
    const regionDefs = [
      { label: "BC", suffixes: ["BC"], words: ["bc"],
        hit: has("bc") || joinedTokens.includes(" british columbia ") },
      { label: "Alberta (AB)", suffixes: ["AB"], words: ["alberta", "ab"],
        hit: has("alberta", "ab") },
      { label: "Washington (WA)", suffixes: ["WA"], words: ["washington", "wa"],
        hit: has("washington", "wa") },
      { label: "Oregon (OR)", suffixes: ["OR"], words: ["oregon"],
        hit: has("oregon") },
      { label: "Ontario (ON)", suffixes: ["ON"], words: ["ontario"],
        hit: has("ontario") },
      { label: "Manitoba (MB)", suffixes: ["MB"], words: ["manitoba"],
        hit: has("manitoba") },
      { label: "Saskatchewan (SK)", suffixes: ["SK"], words: ["saskatchewan"],
        hit: has("saskatchewan") },
      { label: "Quebec (QC)", suffixes: ["QC"], words: ["quebec"],
        hit: has("quebec") },
      { label: "California (CA)", suffixes: ["CA"], words: ["california"],
        hit: has("california") },
      { label: "Texas (TX)", suffixes: ["TX"], words: ["texas"],
        hit: has("texas") },
      { label: "Canada", suffixes: ["BC", "AB"], words: ["canada", "canadian"],
        hit: has("canada", "canadian") },
      { label: "the US", suffixes: ["WA", "OR"],
        words: ["usa", "america", "american"],
        hit: has("usa", "america", "american")
          || joinedTokens.includes(" united states ") }
    ].filter((r) => r.hit);
    const regions = regionDefs.filter((r) =>
      !(regionDefs.some((c) => c.label === "Canada")
        && ["BC", "Alberta (AB)"].includes(r.label))
      && !(regionDefs.some((c) => c.label === "the US")
        && ["Washington (WA)", "Oregon (OR)"].includes(r.label)));
    if (regions.length) {
      const suffixes = new Set(regions.flatMap((r) => r.suffixes));
      const placeIds = new Set(nodes
        .filter((n) => n.domain === "places"
          && suffixes.has(String(n.label || "").split(", ").pop().trim()))
        .map((n) => n.id));
      const held = new Set(edges
        .filter((e) => e?.type === "LOCATED_IN" && placeIds.has(e.target))
        .map((e) => e.source));
      const regionWordIdx = regions.flatMap((r) => r.words)
        .map((w) => tokens.indexOf(w)).filter((i) => i >= 0);
      const negatedRegion = has("outside")
        || regionWordIdx.some((i) =>
          ["not", "except"].includes(tokens[i - 1])
          || ["not", "except"].includes(tokens[i - 2])
          || tokens[i + 1] === "besides"
          || (tokens[i + 1] === "ke" && tokens[i + 2] === "besides"));
      const inRegion = (c) => negatedRegion ? !held.has(c.id) : held.has(c.id);
      managed = managed.filter(inRegion);
      techLead = techLead.filter(inRegion);
      const regionPhrase = `${negatedRegion ? "not " : ""}in ${regions.map((r) => r.label).join(" and ")}`;
      targetPhrase = [targetPhrase, regionPhrase].filter(Boolean).join(" and ");
      regionScoped = true;
    }
  }
  let excluded = [];
  let unknownIds = [];
  let notHeld = [];
  let stateExcluded = [];
  const stateGroup = exclusion ? detectStateGroupFor(side, cleanQ) : null;
  const managedBefore = managed;
  const techLeadBefore = techLead;
  if (exclusion) {
    excluded = resolveExcludedClients(nodes, tokens, explicitIds);
    unknownIds = findUnknownExclusions(nodes, tokens, explicitIds, excluded);
    // "Except <target>" with no client named is target negation
    // (handled above), not a failed client exclusion. A state group
    // on the exclusion side ("except stale ones") is the exclusion.
    if (!excluded.length && !unknownIds.length && !negated && !stateGroup && !regionScoped) return null;
    // An excluded client this person does not hold excludes nothing:
    // "Lucia's clients except CL-002" must not claim "4 other clients
    // besides CL-002" when CL-002 was never hers to leave out.
    const heldIds = new Set([
      ...(wantsManaged || !wantsTechLead ? managedBefore : []),
      ...(wantsTechLead || !wantsManaged ? techLeadBefore : [])
    ].map((c) => c.id));
    notHeld = excluded.filter((c) => !heldIds.has(c.id));
    const excludedIds = new Set(excluded.map((c) => c.id));
    managed = managed.filter((c) => !excludedIds.has(c.id));
    techLead = techLead.filter((c) => !excludedIds.has(c.id));
    if (stateGroup) {
      const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
      const inGroup = (c) => clientInStateGroup(stateGroup.state, byId.get(c.id));
      stateExcluded = [...managed, ...techLead].filter(inGroup);
      managed = managed.filter((c) => !inGroup(c));
      techLead = techLead.filter((c) => !inGroup(c));
    }
  }
  const besidesFor = (before) => {
    const held = excluded.filter((c) => before.some((b) => b.id === c.id));
    const named = held.length
      ? ` besides ${held.map((c) => c.label).join(" and ")}`
      : "";
    return stateGroup ? `${named} except ${stateGroup.phrase}` : named;
  };
  const state = qualifierState(qualifierTokensFor(tokens, cleanQ), true);
  const stateLabel = stateGroupLabel(state);
  const inState = (clients) => {
    if (!state) return clients;
    const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    return clients.filter((c) => clientInStateGroup(state, byId.get(c.id)));
  };
  // Person footprint totals ("total users managed by Lucia",
  // "how many devices do Lucia's clients have in total?", Hinglish
  // "Lucia ke clients ke total users kitne hain?") lead the list
  // with the summed footprint; before only the client list answered
  // and the number asked for never appeared. Average / median asks
  // scoped to a person ("average users per Lucia client", "median
  // users per Lucia client", Hinglish "Lucia ke clients ke ausat
  // users kitne hain?") report that person's per-client figure,
  // never the roster average and never an invented figure over an
  // empty set ("average users of Lucia's fresh clients" has no
  // average to report).
  const footprintMetrics = [
    ...(has("users", "user") ? ["users"] : []),
    ...(has("devices", "device") ? ["devices"] : [])
  ];
  // "many" is what kitne/kitna/kinne normalize onto, so the
  // Hinglish count form ("Lucia devices kitne hain", "Yuki ke
  // devices kitne hain") never fired the old kitne/kul check
  // and only the client list answered, no number. The bare
  // person+metric shape ("Lucia devices", "devices of Lucia
  // clients", "Lu devices") asks the same total with no count
  // word at all; pure shape only, so ranking/state/compare
  // asks keep their own paths.
  const barePersonMetric = footprintMetrics.length > 0
    && tokens.every((t) => ["users", "user", "devices",
      "device", "footprint", "client", "clients", "total",
      "count", "many", "give", "has", "have", "which",
      "number", "both", "and", "plus", "combined"].includes(t)
      || label.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean)
        .some((part) => part === t
          || (t.length >= 2 && part.startsWith(t))));
  const wantsFootprintTotal = footprintMetrics.length > 0
    && (has("total", "many", "altogether", "combined", "sum")
      || barePersonMetric);
  const wantsFootprintAverage = footprintMetrics.length > 0
    && has("average", "mean");
  const wantsFootprintMedian = footprintMetrics.length > 0
    && has("median");
  // Share-of-roster asks ("what percentage of all users does Lucia
  // manage?") report this person's summed metric against every
  // client's, not the state share of their own list. With a state
  // qualifier ("what percentage of stale users sit with Tom
  // Becker's clients?", Hinglish "stale users ka kitna percent
  // Tom Becker ke clients ke paas hai?") the denominator is the
  // whole state set's footprint and the numerator this person's
  // in-state sum; before, only the count share of their own list
  // answered and the footprint share never appeared.
  const wantsFootprintShare = footprintMetrics.length > 0
    && (wantsPercentageAsk(tokens) || has("share"));
  const footprintOf = (clientId) => {
    const node = nodes.find((n) => n?.id === clientId);
    for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
      const m = String(f?.text || f || "")
        .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?: across (\d[\d,]*)\s+site)?/);
      if (m) return {
        users: Number(m[1].replace(/,/g, "")),
        devices: Number(m[2].replace(/,/g, "")),
        sites: m[3] ? Number(m[3].replace(/,/g, "")) : 0
      };
    }
    return { users: 0, devices: 0, sites: 0 };
  };
  const footprintSuffix = (shown) => {
    if (!wantsFootprintTotal && !wantsFootprintAverage
      && !wantsFootprintMedian && !wantsFootprintShare) return "";
    return footprintMetrics.map((metric) => {
      const values = shown.map((c) => footprintOf(c.id)[metric]);
      const sum = values.reduce((acc, v) => acc + v, 0);
      const breakdown = shown.length
        ? ` (${shown.map((c) => `${c.label} ${footprintOf(c.id)[metric]}`).join("; ")})`
        : "";
      const parts = [];
      if (wantsFootprintAverage || wantsFootprintMedian) {
        if (!shown.length) {
          parts.push(` No ${wantsFootprintAverage ? "average" : "median"} ${metric} to report across those 0 clients: none in that set.`);
        } else {
          const sorted = [...values].sort((a, b) => a - b);
          const average = (Math.round((sum / shown.length) * 10) / 10).toFixed(1);
          const median = shown.length % 2
            ? sorted[(shown.length - 1) / 2]
            : (sorted[shown.length / 2 - 1] + sorted[shown.length / 2]) / 2;
          const stat = wantsFootprintAverage && wantsFootprintMedian
            ? `Average ${metric} across those ${shown.length} clients: ${average} per client, median ${median}`
            : wantsFootprintAverage
              ? `Average ${metric} across those ${shown.length} clients: ${average} per client`
              : `Median ${metric} across those ${shown.length} clients: ${median} per client`;
          parts.push(` ${stat} (${sum} ${metric} total${breakdown ? `; ${breakdown.slice(2, -1)}` : ""}).`
            + benchmarkSubsetPart(shown.map((c) => ({ label: c.label, value: footprintOf(c.id)[metric] })), metric, cleanQ));
        }
      }
      if (wantsFootprintTotal) {
        parts.push(` Total ${metric} across those ${shown.length} client${shown.length === 1 ? "" : "s"}: ${sum}${breakdown}.`);
      }
      if (wantsFootprintShare) {
        const allIds = nodes
          .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
          .map((n) => n.id);
        const rosterIds = state
          ? allIds.filter((id) => {
              const byId = new Map(evaluatedRecords.map((r) =>
                [r.clientId, r]));
              return clientInStateGroup(state, byId.get(id));
            })
          : allIds;
        const rosterTotal = rosterIds
          .reduce((acc, id) => acc + footprintOf(id)[metric], 0);
        parts.push(!rosterTotal
          ? ` That share is undefined: no ${state ? `${stateLabel} ` : ""}${metric} to share (${sum} of 0 ${state ? `${stateLabel} ` : ""}${metric} across ${rosterIds.length} ${state ? `${stateLabel} ` : ""}clients)${breakdown}.`
          : state
          ? ` That is ${sharePercent(sum, rosterTotal)} of all ${stateLabel} ${metric} (${sum} of ${rosterTotal} ${stateLabel} ${metric} across ${rosterIds.length} ${stateLabel} clients)${breakdown}.`
          : ` That is ${sharePercent(sum, rosterTotal)} of all ${metric} (${sum} of ${rosterTotal} ${metric} across ${rosterIds.length} clients)${breakdown}.`);
      }
      return parts.join("");
    }).join("");
  };
  const openQuestionsSuffix = (shown) => {
    if (!wantsPersonOpenQuestions) return "";
    const flaggedIds = new Set(evaluatedRecords
      .filter((r) => r.flagged).map((r) => r.clientId));
    const mine = shown.filter((c) => flaggedIds.has(c.id)).length;
    const total = flaggedIds.size;
    return total > 0
      ? ` Open questions on those clients: ${mine} of ${total} open questions (${sharePercent(mine, total)} share).`
      : ` Open questions on those clients: 0 of 0 open questions, so the share is undefined.`;
  };
  // Person group-by asks ("Lucia ke clients city wise", "Lucia's
  // clients by industry", Hinglish "sheher wise") want her list
  // grouped by place / industry; before the grouping words were
  // dropped and only the flat list answered. wise normalizes to
  // by and sheher to locations, so by + group word is the cue.
  const groupSuffix = (shown) => {
    if (!has("by") || !shown.length) return "";
    const groups = [];
    if (has("city", "cities", "location", "locations", "place", "places")) {
      groups.push(["city", "LOCATED_IN"]);
    }
    if (has("industry", "industries")) {
      groups.push(["industry", "IN_INDUSTRY"]);
    }
    if (has("stack", "stacks", "architecture")) {
      groups.push(["stack", "RUNS_STACK"]);
    }
    if (has("compliance", "framework", "frameworks", "standard",
      "standards")) {
      groups.push(["compliance", "SUBJECT_TO"]);
    }
    return groups.map(([word, type]) => {
      const buckets = new Map();
      for (const c of shown) {
        // Compliance is multi-assignment: a client can sit under
        // several standards, and one under none must say so
        // instead of vanishing from the grouping.
        const keys = type === "SUBJECT_TO"
          ? edges.filter((e) => e?.type === type && e?.source === c.id)
            .map((e) => labelById.get(e.target) || String(e.target))
          : [(() => {
            const edge = edges.find((e) => e?.type === type && e?.source === c.id);
            return edge ? (labelById.get(edge.target) || String(edge.target)) : "not recorded";
          })()];
        for (const key of keys.length ? keys : ["no compliance recorded"]) {
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(c);
        }
      }
      const rows = [...buckets.entries()]
        .sort((a, b) => (a[0] === "no compliance recorded")
          - (b[0] === "no compliance recorded")
          || b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .map(([key, list]) =>
          `${key} ${list.length} (${list.map((c) => String(c.label).split(" ")[0]).join(", ")})`);
      return ` By ${word}: ${rows.join("; ")}.`;
    }).join("");
  };
  // Person superlative asks ("Lucia ke sabse bada client",
  // "Lucia ka sabse chhota client devices me", "Yuki's largest
  // client by users") want the extreme client inside that
  // person's own list; before only the flat list answered and
  // the biggest/smallest client was never named. Devices is
  // the default basis, said plainly; ties name every client.
  const superlativeSuffix = (shown) => {
    // Metric superlatives beside the person ("Lucia ke clients
    // mein sabse zyada devices kis ke paas hai", "which of
    // Lucia's clients has most devices") rank inside her list
    // the same way; before, only biggest/largest/smallest
    // triggered and the flat list answered with no winner.
    const metricNamed = has("devices", "device", "users", "user");
    // Hinglish "sabse kam" normalizes to most+fewest together;
    // the raw "kam" is the direction, "sabse" only intensifies.
    const hinglishFewest = /\bkam\b/i.test(cleanQ);
    // An explicit size word wins over the metric form:
    // "sabse chhota client devices me" carries most (sabse)
    // beside smallest (chhota), and smallest is the ask.
    const largest = has("biggest", "largest")
      || (has("most") && metricNamed && !hinglishFewest
        && !has("fewest", "least", "smallest"));
    const smallest = has("smallest")
      || (has("fewest", "least") && metricNamed
        && (hinglishFewest || !has("most"))
        && !has("biggest", "largest"));
    if ((!largest && !smallest) || !shown.length) return "";
    const metric = has("users", "user") && !has("devices", "device")
      ? "users" : "devices";
    const other = metric === "devices" ? "users" : "devices";
    const values = shown.map((c) => footprintOf(c.id)[metric]);
    // A share word beside the person superlative ("Lucia dusra
    // sabse zyada devices share") wants the RANKED client's own
    // percentage; before, only the person's group share stated
    // (21.7%) and the winner's slice never did, so the group
    // figure read as the winner's. Both denominators labelled:
    // all fleet, and inside this person's list.
    const winnerShare = (value) => {
      if (!has("share", "percentage", "percent", "proportion")) return "";
      const fleetTotal = nodes
        .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
        .reduce((acc, n) => acc + footprintOf(n.id)[metric], 0);
      const listTotal = values.reduce((acc, v) => acc + v, 0);
      return `, ${sharePercent(value, fleetTotal)} of all ${metric} (${value} of ${fleetTotal}), ${sharePercent(value, listTotal)} of those ${shown.length} clients' ${listTotal} ${metric}`;
    };
    // An ordinal beside the superlative ranks distinct levels
    // inside this person's list ("Lucia ke clients mein dusra
    // sabse zyada devices", "second most devices among Lucia
    // clients"); before, the ordinal dropped and the largest
    // client answered a second-place ask.
    const ORDINALS = ordinalLookup();
    const ordinalWord = tokens.find((t) => ORDINALS[t] >= 2);
    const ordinal = ordinalWord ? ORDINALS[ordinalWord] : null;
    if (ordinal) {
      const levels = [...new Set(values)]
        .sort((a, b) => largest ? b - a : a - b);
      const word = ordinalWordFor(ordinal);
      const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
      const label = `${capWord} ${largest ? "largest" : "smallest"} client by ${metric} among those ${shown.length} clients`;
      if (ordinal > levels.length) {
        return ` ${label}: none, there are only ${levels.length} distinct levels (${levels.join(", ")}) among those clients.`;
      }
      const level = levels[ordinal - 1];
      const winners = shown.filter((c) => footprintOf(c.id)[metric] === level);
      return ` ${label}: ${winners.map((c) => `${c.label} (${footprintOf(c.id)[metric]} ${metric}${winnerShare(level)}, ${footprintOf(c.id)[other]} ${other})`).join("; ")}.`;
    }
    const extreme = largest ? Math.max(...values) : Math.min(...values);
    const winners = shown.filter((c) => footprintOf(c.id)[metric] === extreme);
    return ` ${largest ? "Largest" : "Smallest"} client by ${metric} among those ${shown.length} clients: ${winners.map((c) => `${c.label} (${footprintOf(c.id)[metric]} ${metric}${winnerShare(extreme)}, ${footprintOf(c.id)[other]} ${other})`).join("; ")}.`;
  };
  const window = verifiedWindowAsk(tokens);
  const applyWindow = (clients) => {
    if (!window) return clients;
    const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    return clients.filter((c) => inVerifiedWindow(window, byId.get(c.id)));
  };
  const describe = (clients, verb, before) => {
    const besidesPart = besidesFor(before);
    const total = `${clients.length} ${besidesPart ? "other " : ""}client${clients.length === 1 ? "" : "s"}${targetPhrase ? ` ${targetPhrase}` : ""}${besidesPart}`;
    if (!state && !window) {
      // Bare share with no metric/state ("Lucia share kitna",
      // "Lucia clients share kitna") wants her slice of the
      // roster: clients, devices and users, same three numbers
      // the named-client share form reports. With a metric the
      // footprint share above already answers, never twice.
      const bareShareSuffix = wantsPersonShare && !footprintMetrics.length
        && !wantsPersonOpenQuestions
        ? (() => {
            const allIds = nodes
              .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
              .map((n) => n.id);
            const mine = (metric) => clients
              .reduce((acc, c) => acc + footprintOf(c.id)[metric], 0);
            const roster = (metric) => allIds
              .reduce((acc, id) => acc + footprintOf(id)[metric], 0);
            return ` That is ${sharePercent(clients.length, allIds.length)} of all clients (${clients.length} of ${allIds.length}), ${sharePercent(mine("devices"), roster("devices"))} of all devices (${mine("devices")} of ${roster("devices")}), ${sharePercent(mine("users"), roster("users"))} of all users (${mine("users")} of ${roster("users")}).`;
          })()
        : "";
      // Named-person workload wants the weight behind the
      // count, same three numbers the roster workload form
      // reports per holder.
      const workloadSuffix = wantsPersonWorkload
        ? (() => {
            const sum = clients.reduce((acc, c) => {
              const fp = footprintOf(c.id);
              return { users: acc.users + fp.users,
                devices: acc.devices + fp.devices,
                sites: acc.sites + fp.sites };
            }, { users: 0, devices: 0, sites: 0 });
            return ` Workload totals: ${sum.users} users, ${sum.devices} devices, ${sum.sites} site${sum.sites === 1 ? "" : "s"} across those ${clients.length} client${clients.length === 1 ? "" : "s"}.`;
          })()
        : "";
      return `${label} ${verb} ${total}: ${clients.map((c) => c.label).join("; ")}.${workloadSuffix}${footprintSuffix(clients)}${openQuestionsSuffix(clients)}${bareShareSuffix}${groupSuffix(clients)}${superlativeSuffix(clients)}`;
    }
    const filtered = applyWindow(inState(clients));
    const filterLabel = [state ? stateLabel : "",
      window ? verifiedWindowLabel(window) : ""].filter(Boolean).join(" and ");
    // Percentage ask scoped to this person: report the share of
    // their list in that state, not just the filtered list.
    const sharePart = wantsPercentageAsk(tokens) && !wantsFootprintShare
      ? ` (${sharePercent(filtered.length, clients.length)} of ${clients.length})`
      : "";
    // Named-person pool share ("what share of stale clients
    // does Harpreet Gill manage?", Hinglish "stale clients
    // mein Harpreet Gill ka share kitna hai?") wants this
    // person's slice of the whole state pool; before, only
    // their client list answered and no share appeared.
    const poolShareSuffix = has("share") && !footprintMetrics.length
        && !wantsPersonOpenQuestions
      ? (() => {
          const poolTotal = evaluatedRecords.filter((r) =>
            (!state || clientInStateGroup(state, r))
            && (!window || inVerifiedWindow(window, r))).length;
          return poolTotal > 0
            ? ` That is ${sharePercent(filtered.length, poolTotal)} of all ${filterLabel} clients (${filtered.length} of ${poolTotal}).`
            : ` That share is undefined: no ${filterLabel} clients (0 of ${evaluatedRecords.length}).`;
        })()
      : "";
    if (!filtered.length) return `${label} ${verb} ${total}, none ${filterLabel}${sharePart}.${footprintSuffix(filtered)}${openQuestionsSuffix(filtered)}${poolShareSuffix}`;
    return `${label} ${verb} ${total}, ${filtered.length} ${filterLabel}${sharePart}: ${filtered.map((c) => c.label).join("; ")}.${footprintSuffix(filtered)}${openQuestionsSuffix(filtered)}${poolShareSuffix}${groupSuffix(filtered)}${superlativeSuffix(filtered)}`;
  };
  const parts = [];
  if (unknownIds.length) {
    parts.push(`No client ${unknownIds.join(" or ")} is recorded, so nothing was excluded for that name.`);
  }
  if (notHeld.length) {
    const nothingExcluded = !excluded.some((c) => !notHeld.includes(c));
    parts.push(`${notHeld.map((c) => c.label).join(" and ")} ${notHeld.length === 1 ? "is" : "are"} not among ${label}'s clients${targetPhrase ? ` ${targetPhrase}` : ""}${nothingExcluded && !unknownIds.length ? ", so nothing was excluded" : ""}.`);
  }
  const shownIds = new Set();
  const managedWanted = wantsManaged || !wantsTechLead;
  const techLeadWanted = wantsTechLead || !wantsManaged;
  const anyShown = (managedWanted && managed.length > 0)
    || (techLeadWanted && techLead.length > 0);
  const targetPart = targetPhrase ? ` ${targetPhrase}` : "";
  if (managedWanted) {
    if (managed.length) {
      parts.push(describe(managed, "manages", managedBefore));
      for (const c of applyWindow(inState(managed))) shownIds.add(String(c.label).split(" ")[0]);
    } else if (wantsManaged || stateGroup || unknownComplianceTerm || regionScoped || (matchedTargets.length && !anyShown)) {
      const besidesPart = besidesFor(managedBefore);
      parts.push(besidesPart
        ? `${label} manages no other clients${targetPart}${besidesPart}: none.`
        : `${label} manages no clients${targetPart}: none.`);
    }
  }
  if (techLeadWanted) {
    if (techLead.length) {
      parts.push(describe(techLead, "is tech lead for", techLeadBefore));
      for (const c of applyWindow(inState(techLead))) shownIds.add(String(c.label).split(" ")[0]);
    } else if (wantsTechLead || stateGroup || (matchedTargets.length && !anyShown && !managedWanted)) {
      const besidesPart = besidesFor(techLeadBefore);
      parts.push(besidesPart
        ? `${label} is not tech lead for any other client${targetPart}${besidesPart}: none.`
        : `${label} is not tech lead for any client${targetPart}: none.`);
    }
  }
  if (!parts.length) {
    parts.push(`${label} is not recorded as manager or tech lead for any client.`);
  }
  const heldExcluded = excluded.filter((c) =>
    (managedWanted && managedBefore.some((b) => b.id === c.id))
    || (techLeadWanted && techLeadBefore.some((b) => b.id === c.id)));
  return {
    personId: person.id,
    state,
    // excludedIds is only what actually left the (target-scoped)
    // list; a named client outside it lands in notHeldIds /
    // notInTargetIds with the honest note above.
    excludedIds: [...new Set([...heldExcluded, ...stateExcluded]
      .map((c) => String(c.label).split(" ")[0]))].sort(),
    excludedState: stateGroup ? stateGroup.state : null,
    unknownIds,
    notHeldIds: notHeld.map((c) => String(c.label).split(" ")[0]),
    targetIds: matchedTargets.map((t) => t.id),
    targetTypes: [...new Set(matchedTargets.map((t) => t.type))],
    unionTargets: orUnion,
    targetNegated: negated,
    negatedTargetIds: [...negIds],
    notInTargetIds: matchedTargets.length
      ? notHeld.map((c) => String(c.label).split(" ")[0])
      : [],
    clientIds: [...shownIds].sort(),
    text: parts.join(" ")
  };
}

// Bare metric superlative scoped by a state qualifier or a
// named-client exclusion ("which stale client has most
// devices", "sabse zyada devices wala stale client kaun hai",
// "which client has most devices except CL-002"): the winner
// ranks inside that scoped pool. Before, the state form
// answered fleet totals plus the stale list with no winner,
// and the exclusion form answered the excluded client's own
// footprint card. Person/target/profile scopes claim earlier
// paths, so this builder only sees the unscoped remainder;
// group nouns and share/ratio/rank forms keep their own
// paths. Ties name every winner; an unknown excluded ID
// is honest and subtracts nothing. The exclusion also reads
// a client or person NAME ("except Ahmed", "Rossi
// Fabrication ke alawa", "except Lucia" leaves out her
// clients) and an ordinal level ("second most devices
// except CL-002", "second stale client by devices", Hinglish
// "dusra sabse zyada devices wala stale client"): before,
// the name forms fell into matched-record noise naming the
// excluded client first, and the ordinal forms answered the
// excluded client's own card or the stale list. Ordinal
// ranks distinct metric levels, ties named; past the last
// level the answer says so honestly.
function buildMetricSuperlativeAnswer(graph, cleanQ, evaluatedRecords = [], explicitIds = []) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  // Ratio superlative beside a scope ("most devices per user
  // except Juniper", Hinglish "sabse zyada devices per user
  // wala client CL-008 ke alawa", "lowest devices per user
  // except CL-005") ranks the same scoped pool by the ratio;
  // before, both metrics named meant no metric here and the
  // excluded client's own footprint card (or a doc hit)
  // answered. Unscoped ratio superlatives still return null
  // below and keep the aggregate ratio path.
  const ratioMatch = cleanQ.toLowerCase()
    .match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
  const ratioPair = ratioMatch && ratioMatch[1][0] !== ratioMatch[2][0]
    ? { num: ratioMatch[1].startsWith("device") ? "devices" : "users",
        den: ratioMatch[2].startsWith("device") ? "devices" : "users" }
    : null;
  const metric = ratioPair ? "ratio"
    : has("devices", "device") && !has("users", "user", "sites", "site")
    ? "devices"
    : has("users", "user") && !has("devices", "device", "sites", "site") ? "users"
    : has("sites", "site") && !has("devices", "device", "users", "user") ? "sites" : null;
  if (!metric) return null;
  // Hinglish "sabse kam" normalizes to most+fewest together;
  // the raw "kam" is the direction, "sabse" only intensifies.
  const hinglishFewest = /\bkam\b/i.test(cleanQ);
  const ordinalWord = ["second", "third", "fourth", "fifth"]
    .find((w) => has(w));
  const ordinal = ordinalWord
    ? ["second", "third", "fourth", "fifth"].indexOf(ordinalWord) + 2
    : 1;
  // An ordinal beside the metric with no superlative word
  // ("second stale client by devices") ranks largest-first.
  const most = (has("most") || (ordinal > 1 && !has("fewest", "least")))
    && !hinglishFewest;
  const fewest = has("fewest", "least");
  if (most === fewest) return null;
  // A share word beside the scoped superlative ("second most
  // devices share except Alder", "most devices share except
  // Alder") ranks in this same pool and states the winner's
  // percentage; before, the share word vetoed this builder
  // and the matched-record list answered, naming the excluded
  // client first. Unscoped share asks still return null below
  // (no state, no exclusion) and keep the edge/ordinal paths.
  const wantsShare = !ratioPair
    && has("share", "percentage", "percent", "proportion");
  if (has(...(ratioPair ? [] : ["per"]), "rank", "ranked",
    "ranking", "top",
    "tier", "tiers", "city", "cities", "industry", "industries",
    "manager", "managers", "stack", "stacks", "region", "regions",
    "compliance", "framework", "frameworks", "province", "provinces",
    "location", "locations", "place", "places", "standard", "standards",
    "total", "average", "median", "compare", "versus", "vs")) return null;
  const state = qualifierState(qualifierTokensFor(tokens, cleanQ));
  const exclusion = hasExclusionIntent(tokens);
  const side = exclusion ? exclusionSideTokens(tokens, cleanQ) : [];
  const hinglishMarker = /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
  const lastSide = side[side.length - 1] || "";
  const excludedIds = !exclusion ? []
    : hinglishMarker
      ? (/^cl-\d+$/.test(lastSide) ? [lastSide.toUpperCase()] : [])
      : explicitIds.filter((id) => side.includes(id.toLowerCase()));
  // Hinglish puts the excluded name right before the marker,
  // so only the tail of that side resolves it; the rest of
  // the question is scope, never the exclusion.
  const sideTokens = hinglishMarker ? side.slice(-4) : side;
  const namedExcluded = exclusion
    ? resolveExcludedClients(nodes, sideTokens, excludedIds) : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const excludedPerson = exclusion && !namedExcluded.length
    ? resolveExcludedPerson(nodes, edges, sideTokens) : null;
  const unknownNames = exclusion && !namedExcluded.length
    && !excludedPerson
    ? findUnknownExclusions(nodes, sideTokens, excludedIds, [])
    : [];
  if (!state && !namedExcluded.length && !excludedPerson
    && !unknownNames.length) return null;
  // An exclusion that resolves to no client, person or
  // unknown name is a group exclusion ("except stale ones")
  // and keeps its own path.
  if (exclusion && !namedExcluded.length && !excludedPerson
    && !unknownNames.length) return null;
  if (explicitIds.length && !excludedIds.length
    && !namedExcluded.length) return null;
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
    .map((n) => {
      let footprint = null;
      for (const f of (Array.isArray(n.facts) ? n.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?:\s+across\s+(\d+)\s+site)?/);
        if (m) {
          footprint = {
            users: Number(m[1].replace(/,/g, "")),
            devices: Number(m[2].replace(/,/g, "")),
            sites: m[3] ? Number(m[3]) : 0
          };
          break;
        }
      }
      return footprint
        ? { id: n.id, label: String(n.label || n.id), ...footprint }
        : null;
    })
    .filter(Boolean);
  const excludedNodeIds = new Set([
    ...namedExcluded.map((e) => e.id),
    ...(excludedPerson ? excludedPerson.clients.map((c) => c.id) : [])
  ]);
  const excluded = rows.filter((r) => excludedNodeIds.has(r.id));
  const evById = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
  const pool = rows.filter((r) =>
    !excludedNodeIds.has(r.id)
    && (!state || clientInStateGroup(state, evById.get(r.id))));
  const scopeParts = [
    state ? `${stateGroupLabel(state)} clients` : "",
    excludedPerson
      ? `excluding ${excludedPerson.label}'s clients` : "",
    !excludedPerson && excluded.length
      ? `excluding ${excluded.map((r) => r.label).join(" and ")}` : ""
  ].filter(Boolean);
  const scope = scopeParts.length ? ` (${scopeParts.join(", ")})` : "";
  const unknownPart = unknownNames.length
    ? `No client ${unknownNames.join(" or ")} is recorded, so nothing was excluded for that name. `
    : "";
  const direction = ordinal > 1
    ? `${ordinalWord[0].toUpperCase()}${ordinalWord.slice(1)} ${most ? "most" : "fewest"}`
    : most ? "Most" : "Fewest";
  const metricLabel = ratioPair
    ? `${ratioPair.num} per ${ratioPair.den === "users" ? "user" : "device"}`
    : metric;
  const valueOf = (r) => ratioPair
    ? (r[ratioPair.den] > 0 ? r[ratioPair.num] / r[ratioPair.den] : null)
    : r[metric];
  const rankedPool = pool.filter((r) => valueOf(r) !== null);
  if (!rankedPool.length) {
    return {
      text: `${unknownPart}${direction} ${metricLabel}${scope}: no clients in that set to name.`,
      clientIds: []
    };
  }
  const levels = [...new Set(rankedPool.map((r) =>
    Math.round(valueOf(r) * 1e9) / 1e9))]
    .sort((a, b) => most ? b - a : a - b);
  if (ordinal > levels.length) {
    return {
      text: `${unknownPart}${direction} ${metricLabel}${scope}: no ${ordinalWord} level, only ${levels.length} distinct ${metricLabel} level(s) among those ${rankedPool.length} clients.`,
      clientIds: rankedPool.map((r) => r.id)
    };
  }
  const extreme = levels[ordinal - 1];
  const winners = rankedPool.filter((r) =>
    Math.abs(valueOf(r) - extreme) < 1e-9);
  const other = metric === "devices" ? "users" : "devices";
  const ranked = [...rankedPool].sort((a, b) =>
    (most ? valueOf(b) - valueOf(a) : valueOf(a) - valueOf(b))
    || a.label.localeCompare(b.label));
  // Share beside the scoped winner states BOTH denominators,
  // labelled: the whole fleet and the scoped pool the ranking
  // ran in ("except" redefines the universe, so one bare
  // percentage would be ambiguous). Same pool as fleet (an
  // unknown exclusion subtracted nothing) states it once.
  const fleetTotal = ratioPair ? 0
    : rows.reduce((acc, r) => acc + r[metric], 0);
  const poolTotal = ratioPair ? 0
    : rankedPool.reduce((acc, r) => acc + r[metric], 0);
  const sharePart = wantsShare
    ? `, ${sharePercent(extreme, fleetTotal)} of all ${metric} (${extreme} of ${fleetTotal})${poolTotal !== fleetTotal ? `, ${sharePercent(extreme, poolTotal)} of the ${poolTotal} ${metric} in that set` : ""}`
    : "";
  const metricWord = (value) =>
    metric === "sites" && value === 1 ? "site" : metric;
  const fmtValue = (r) => ratioPair
    ? (Math.round(valueOf(r) * 100) / 100).toFixed(2)
    : String(valueOf(r));
  return {
    text: ratioPair
      ? `${unknownPart}${direction} ${metricLabel}${scope}: ${winners.map((r) => `${r.label} (${fmtValue(r)} ${metricLabel}, ${r.devices} devices, ${r.users} users)`).join("; ")}. ${metricLabel[0].toUpperCase()}${metricLabel.slice(1)} per client among those ${rankedPool.length} clients: ${ranked.map((r) => `${r.label} ${fmtValue(r)}`).join("; ")}.`
      : `${unknownPart}${direction} ${metric}${scope}: ${winners.map((r) => `${r.label} (${r[metric]} ${metricWord(r[metric])}${sharePart}, ${r[other]} ${other})`).join("; ")}. ${metric[0].toUpperCase()}${metric.slice(1)} per client among those ${rankedPool.length} clients: ${ranked.map((r) => `${r.label} ${r[metric]}`).join("; ")}.`,
    clientIds: rankedPool.map((r) => r.id)
  };
}
// Ratio superlative inside a positive scope another builder
// already resolved ("most devices per user among Lucia
// clients", "in BC", "among tier 2 clients", "among
// healthcare clients"): the scope builder ranked by raw
// devices/users and dropped the ratio, so Lucia's winner
// came back CL-005 (82 devices) instead of CL-001 (1.71 per
// user). Re-rank that builder's own client set by the ratio;
// group-ranking asks ("which tier/manager has most devices
// per user") keep their paths. The same scoped set also
// answers its aggregate average ratio ("average devices per
// user among Lucia clients" = 187/128 = 1.46, not average
// users per client), its median per-client ratio, and
// top/bottom-N plus full ranking by ratio inside the scope;
// before, those dropped the ratio and the scope builder's
// raw-metric roster answered instead.
function buildScopedRatioSuperlativeAnswer(graph, cleanQ, poolShortIds, scopeLabel) {
  const ratioMatch = cleanQ.toLowerCase()
    .match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
  if (!ratioMatch || ratioMatch[1][0] === ratioMatch[2][0]) return null;
  // "at least 40 users" / "at most 50 users" are threshold
  // phrases, not direction words; before, their least/most
  // made most===fewest and the scoped ratio fell through
  // to the fleet-wide answer.
  const tokens = normalizeAskTokens(
    cleanQ.replace(/\bat\s+(least|most)\b/gi, "at$1"));
  const has = (...words) => words.some((w) => tokens.includes(w));
  const wantsAverage = has("average", "mean", "avg");
  const wantsMedian = has("median");
  const wantsRank = has("ranking", "rank", "ranked");
  const topMatch = cleanQ.toLowerCase()
    .match(/\b(top|bottom)\s*(\d+)?\b/);
  if (has("compare", "versus", "vs", "share", "manager", "managers")) return null;
  if (has("total") && !wantsAverage && !wantsMedian) return null;
  if (/\b(by|per)\s+(city|cities|industry|industries|region|regions|stack|stacks|province|provinces|location|locations)\b/i.test(cleanQ)) return null;
  if (has("tier", "tiers") && !/\btier\s*\d/i.test(cleanQ)) return null;
  // Maturity/status group ratio ("which maturity has most
  // devices per user") ranks the GROUPS by aggregate ratio
  // in the profile builder, like tier; a named score or
  // status value ("maturity 2 clients", "at-risk clients")
  // keeps this client ranking inside that group.
  if (has("maturity", "status", "statuses")
    && !/\bmaturity\s*\d/i.test(cleanQ)
    && !/\b(at-risk|remediation|steady|legacy)\b/i.test(cleanQ)) return null;
  if (/\b(which|kis)\s+(tier|manager|city|industry|region|stack|maturity|status|contract)\b/i.test(cleanQ)) return null;
  const num = ratioMatch[1].startsWith("device") ? "devices" : "users";
  const den = ratioMatch[2].startsWith("device") ? "devices" : "users";
  const hinglishFewest = /\bkam\b/i.test(cleanQ);
  const ordinalWord = ["second", "third", "fourth", "fifth"]
    .find((w) => has(w));
  const ordinal = ordinalWord
    ? ["second", "third", "fourth", "fifth"].indexOf(ordinalWord) + 2
    : 1;
  const topN = topMatch ? Number(topMatch[2] || 1) : 0;
  const bottomN = topMatch?.[1] === "bottom";
  if (topMatch && /\b(top|bottom)\b[\s\S]*\b(top|bottom)\b/i.test(cleanQ)
    && new Set([...cleanQ.toLowerCase().matchAll(/\b(top|bottom)\b/g)]
      .map((m) => m[1])).size > 1) return null;
  const most = ((has("most", "highest", "largest", "biggest")
    || (ordinal > 1 && !has("fewest", "least", "lowest", "smallest"))
    || (topMatch && !bottomN) || wantsRank)
    && !hinglishFewest && !bottomN);
  const fewest = has("fewest", "least", "lowest", "smallest")
    || hinglishFewest || bottomN;
  // A bare average/median ask has no direction word; it is
  // the aggregate over the scoped set, not a winner. With a
  // direction word ("highest average ... among Lucia
  // clients") the superlative client below answers.
  const aggregateOnly = (wantsAverage || wantsMedian)
    && !topMatch && !wantsRank && ordinal === 1
    && !has("most", "fewest", "least", "highest", "lowest",
      "largest", "biggest", "smallest") && !hinglishFewest;
  if (!aggregateOnly && most === fewest) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const poolIds = new Set((poolShortIds || [])
    .map((id) => String(id).toUpperCase()));
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-")
      && poolIds.has(String(n.label || "").split(" ")[0].toUpperCase()))
    .map((n) => {
      for (const f of (Array.isArray(n.facts) ? n.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) return {
          id: n.id, label: String(n.label || n.id),
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, ""))
        };
      }
      return null;
    })
    .filter((r) => r && r[den] > 0);
  if (!rows.length) return null;
  const valueOf = (r) => r[num] / r[den];
  const metricLabel = `${num} per ${den === "users" ? "user" : "device"}`;
  const direction = ordinal > 1
    ? `${ordinalWord[0].toUpperCase()}${ordinalWord.slice(1)} ${most ? "most" : "fewest"}`
    : most ? "Most" : "Fewest";
  const scope = scopeLabel ? ` (${scopeLabel})` : "";
  const levels = [...new Set(rows.map((r) =>
    Math.round(valueOf(r) * 1e9) / 1e9))]
    .sort((a, b) => most ? b - a : a - b);
  if (ordinal > levels.length) {
    return {
      text: `${direction} ${metricLabel}${scope}: no ${ordinalWord} level, only ${levels.length} distinct ${metricLabel} level(s) among those ${rows.length} clients.`,
      clientIds: rows.map((r) => r.id)
    };
  }
  const extreme = levels[ordinal - 1];
  const winners = rows.filter((r) => Math.abs(valueOf(r) - extreme) < 1e-9);
  const ranked = [...rows].sort((a, b) =>
    ((most || aggregateOnly) ? valueOf(b) - valueOf(a)
      : valueOf(a) - valueOf(b))
    || a.label.localeCompare(b.label));
  const fmt = (r) => (Math.round(valueOf(r) * 100) / 100).toFixed(2);
  const fmtValue = (v) => (Math.round(v * 100) / 100).toFixed(2);
  const perClient = `${metricLabel[0].toUpperCase()}${metricLabel.slice(1)} per client among those ${rows.length} clients: ${ranked.map((r) => `${r.label} ${fmt(r)}`).join("; ")}.`;
  if (aggregateOnly) {
    const numTotal = rows.reduce((acc, r) => acc + r[num], 0);
    const denTotal = rows.reduce((acc, r) => acc + r[den], 0);
    const sortedValues = rows.map(valueOf).sort((a, b) => a - b);
    const mid = Math.floor(sortedValues.length / 2);
    const median = sortedValues.length % 2
      ? sortedValues[mid]
      : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
    const headline = wantsMedian && !wantsAverage
      ? `Median ${metricLabel}${scope}: ${fmtValue(median)} ${metricLabel} per client (${numTotal} ${num} / ${denTotal} ${den} across ${rows.length} clients).`
      : `Average ${metricLabel}${scope}: ${fmtValue(numTotal / denTotal)} ${metricLabel} (${numTotal} ${num} / ${denTotal} ${den} across ${rows.length} clients).`;
    return {
      text: `${headline} ${perClient}`,
      clientIds: rows.map((r) => r.id)
    };
  }
  if (topMatch || wantsRank) {
    const n = wantsRank && !topMatch ? ranked.length
      : Math.min(topN, ranked.length);
    let shown = ranked.slice(0, n);
    // Ties at the cutoff are all named, never cut silently.
    if (shown.length && shown.length < ranked.length) {
      const cutoff = valueOf(shown[shown.length - 1]);
      shown = ranked.filter((r, i) =>
        i < n || Math.abs(valueOf(r) - cutoff) < 1e-9);
    }
    const tieNote = shown.length > n
      ? ` (tie at the cutoff, ${shown.length} shown)` : "";
    const label = wantsRank && !topMatch
      ? `Ranking by ${metricLabel}${scope}`
      : `${bottomN ? "Bottom" : "Top"} ${n} by ${metricLabel}${scope}${tieNote}`;
    return {
      text: `${label}: ${shown.map((r) => `${r.label} ${fmt(r)} (${r.devices} devices, ${r.users} users)`).join("; ")}.`,
      clientIds: rows.map((r) => r.id)
    };
  }
  return {
    text: `${direction} ${metricLabel}${scope}: ${winners.map((r) => `${r.label} (${fmt(r)} ${metricLabel}, ${r.devices} devices, ${r.users} users)`).join("; ")}. ${metricLabel[0].toUpperCase()}${metricLabel.slice(1)} per client among those ${rows.length} clients: ${ranked.map((r) => `${r.label} ${fmt(r)}`).join("; ")}.`,
    clientIds: rows.map((r) => r.id)
  };
}
// Plain-metric top/bottom/rank inside a resolved scope
// ("top 3 clients by users in BC", "rank Lucia clients by
// users", "bottom 3 clients by users among tier 2 clients")
// and the unscoped rank/bottom forms ("rank clients by
// devices", "bottom 2 clients by sites"): before, the ratio
// builder claimed only "per" forms, so these dropped the
// ranking and the scope builder's bare roster (or the sites
// list, largest-first even for bottom) answered instead.
// Unscoped top-N keeps the aggregate path with its combined
// share; group rankings (by tier/manager/city) keep theirs.
function buildScopedMetricRankAnswer(graph, cleanQ, poolShortIds, scopeLabel) {
  const lower = cleanQ.toLowerCase();
  if (/\bper\b/.test(lower)) return null;
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  const wantsRank = has("ranking", "rank", "ranked");
  const topMatch = lower.match(/\b(top|bottom)\s*(\d+)?\b/);
  if (!wantsRank && !topMatch) return null;

  if (has("compare", "versus", "vs", "share", "percentage", "percent",
    "average", "median", "total", "manager", "managers", "city",
    "cities", "industry", "industries", "region", "regions",
    "stack", "stacks", "province", "provinces", "location",
    "locations", "maturity", "status", "statuses", "half")) return null;
  if (has("tier", "tiers") && !/\btier\s*\d/i.test(cleanQ)) return null;
  if (hasExclusionIntent(tokens)) return null;
  // A named client's own rank ("what is CL-007 rank by
  // devices") keeps the footprint path.
  if (/\bcl-\d+\b/i.test(cleanQ)) return null;
  const byMatch = lower.match(/\bby\s+(users?|devices?|sites?)\b/);
  const metric = byMatch
    ? (byMatch[1].startsWith("user") ? "users"
      : byMatch[1].startsWith("device") ? "devices" : "sites")
    : has("devices", "device") && !has("users", "user", "sites", "site") ? "devices"
    : has("users", "user") && !has("devices", "device", "sites", "site") ? "users"
    : has("sites", "site") && !has("devices", "device", "users", "user") ? "sites" : null;
  if (!metric) return null;
  if (!poolShortIds && topMatch?.[1] === "top" && !wantsRank
    && metric !== "sites") return null;
  const bottom = topMatch?.[1] === "bottom";
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const poolIds = poolShortIds
    ? new Set(poolShortIds.map((id) => String(id).toUpperCase()))
    : null;
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-")
      && (!poolIds
        || poolIds.has(String(n.label || "").split(" ")[0].toUpperCase())))
    .map((n) => {
      for (const f of (Array.isArray(n.facts) ? n.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?:\s+across\s+(\d+)\s+site)?/);
        if (m) return {
          id: n.id, label: String(n.label || n.id),
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, "")),
          sites: m[3] ? Number(m[3]) : 0
        };
      }
      return null;
    })
    .filter(Boolean);
  if (!rows.length) return null;
  const ranked = [...rows].sort((a, b) =>
    (bottom ? a[metric] - b[metric] : b[metric] - a[metric])
    || a.label.localeCompare(b.label));
  const scope = scopeLabel ? ` (${scopeLabel})` : "";
  const detail = (r) => metric === "users"
    ? `${r.users} users (${r.devices} devices, ${r.sites} site${r.sites === 1 ? "" : "s"})`
    : metric === "devices"
      ? `${r.devices} devices (${r.users} users, ${r.sites} site${r.sites === 1 ? "" : "s"})`
      : `${r.sites} site${r.sites === 1 ? "" : "s"} (${r.users} users, ${r.devices} devices)`;
  if (wantsRank && !topMatch) {
    return {
      text: `Ranking by ${metric}${scope}: ${ranked.map((r) => `${r.label} ${detail(r)}`).join("; ")}.`,
      clientIds: rows.map((r) => r.id)
    };
  }
  const n = Math.min(Number(topMatch[2] || 1), ranked.length);
  let shown = ranked.slice(0, n);
  // Ties at the cutoff are all named, never cut silently.
  if (shown.length && shown.length < ranked.length) {
    const cutoff = shown[shown.length - 1][metric];
    shown = ranked.filter((r, i) => i < n || r[metric] === cutoff);
  }
  const tieNote = shown.length > n
    ? ` (tie at the cutoff, ${shown.length} shown)` : "";
  return {
    text: `${bottom ? "Bottom" : "Top"} ${n} by ${metric}${scope}${tieNote}: ${shown.map((r) => `${r.label} ${detail(r)}`).join("; ")}.`,
    clientIds: rows.map((r) => r.id)
  };
}
// Plain-metric extreme / range inside a resolved scope
// ("highest users in BC", "second highest users in BC",
// "fewest devices among tier 2 clients", "range of users
// among Lucia clients"): before, highest/lowest/max/min
// synonyms and the tier-scope superlative dropped the
// extreme and the scope builder's roster/total answered,
// and range/spread never appeared at all. Claims only when
// the claimed answer carries no winner sentence of its own,
// so working most/largest/fewest forms keep their format.
function buildScopedMetricExtremeAnswer(graph, cleanQ, poolShortIds, scopeLabel, claimedText = "") {
  const lower = cleanQ.toLowerCase();
  if (/\bper\b/.test(lower)) return null;
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  const wantsRange = has("range", "spread")
    || (has("difference", "gap") && has("highest", "maximum", "max", "most", "largest")
      && has("lowest", "minimum", "min", "fewest", "least", "smallest"));
  const high = has("highest", "maximum", "max", "most", "largest", "biggest");
  const low = has("lowest", "minimum", "min", "fewest", "least", "smallest");
  if (!wantsRange && high === low) return null;
  if (has("compare", "versus", "vs", "share", "percentage", "percent",
    "average", "median", "total", "manager", "managers", "manages",
    "manage", "managed", "city", "cities", "industry", "industries",
    "region", "regions", "stack", "stacks", "province", "provinces",
    "location", "locations", "maturity", "status", "statuses", "half",
    "top", "bottom", "rank", "ranking", "ranked", "contract",
    "contracts", "expiry", "expires", "earliest", "latest", "distinct",
    "level", "levels", "tied", "tie", "tech", "lead", "leads",
    "stale", "fresh", "flagged", "verified", "missing", "attention")) return null;
  // Threshold forms ("tier with more than 200 devices") and
  // bare profile groups keep their aggregate readings; only
  // a named tier scope claims here.
  if (/\b(more|fewer|less|over|under|above|below)\s+than\s+\d/i.test(cleanQ)
    || /\d+\s+se\s+(zyada|kam)\b/i.test(cleanQ)
    || scopeLabel === "that profile group") return null;
  const tierNum = cleanQ.match(/\btier\s*(\d+)/i);
  if (tierNum && !["1", "2", "3"].includes(tierNum[1])) return null;
  // No metric word and no size word ("zyada clients kiske
  // hain") is a client-count compare, not a metric extreme.
  if (!has("users", "user", "devices", "device", "sites", "site",
      "largest", "smallest", "biggest")) return null;
  if (has("tier", "tiers") && !/\btier\s*\d/i.test(cleanQ)) return null;
  if (hasExclusionIntent(tokens)) return null;
  if (/\bcl-\d+\b/i.test(cleanQ)) return null;
  if (!wantsRange && /(largest|smallest) client by/i.test(claimedText)) return null;
  const byMatch = lower.match(/\bby\s+(users?|devices?|sites?)\b/);
  const metric = byMatch
    ? (byMatch[1].startsWith("user") ? "users"
      : byMatch[1].startsWith("device") ? "devices" : "sites")
    : has("devices", "device") && !has("users", "user", "sites", "site") ? "devices"
    : has("sites", "site") && !has("devices", "device", "users", "user") ? "sites"
    : "users";
  if (metric === "sites" && !wantsRange
    && !has("highest", "lowest", "maximum", "minimum", "max", "min")) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const poolIds = new Set((poolShortIds || [])
    .map((id) => String(id).toUpperCase()));
  if (!poolIds.size) return null;
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-")
      && poolIds.has(String(n.label || "").split(" ")[0].toUpperCase()))
    .map((n) => {
      for (const f of (Array.isArray(n.facts) ? n.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?:\s+across\s+(\d+)\s+site)?/);
        if (m) return {
          id: n.id, label: String(n.label || n.id),
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, "")),
          sites: m[3] ? Number(m[3]) : 0
        };
      }
      return null;
    })
    .filter(Boolean);
  if (!rows.length) return null;
  const scope = scopeLabel ? ` (${scopeLabel})` : "";
  const detail = (r) => metric === "users"
    ? `${r.users} users (${r.devices} devices, ${r.sites} site${r.sites === 1 ? "" : "s"})`
    : metric === "devices"
      ? `${r.devices} devices (${r.users} users, ${r.sites} site${r.sites === 1 ? "" : "s"})`
      : `${r.sites} site${r.sites === 1 ? "" : "s"} (${r.users} users, ${r.devices} devices)`;
  if (wantsRange) {
    const values = rows.map((r) => r[metric]);
    const lo = Math.min(...values), hi = Math.max(...values);
    const at = (v) => rows.filter((r) => r[metric] === v)
      .map((r) => r.label).join(" and ");
    return {
      text: `Range of ${metric}${scope}: ${hi - lo} ${metric}, from ${lo} (${at(lo)}) to ${hi} (${at(hi)}), across ${rows.length} client${rows.length === 1 ? "" : "s"}.`,
      clientIds: rows.map((r) => r.id)
    };
  }
  const ranked = [...rows].sort((a, b) =>
    (low ? a[metric] - b[metric] : b[metric] - a[metric])
    || a.label.localeCompare(b.label));
  const ORDINALS = ordinalLookup();
  const ordinalWord = tokens.find((t) => ORDINALS[t] && ORDINALS[t] > 1);
  const ordinal = ordinalWord ? ORDINALS[ordinalWord] : null;
  if (ordinal) {
    if (ordinal > ranked.length) {
      return {
        text: `There is no ${ordinalWordFor(ordinal)} ${low ? "lowest" : "highest"} client by ${metric}${scope}: only ${ranked.length} client${ranked.length === 1 ? "" : "s"} in that set.`,
        clientIds: rows.map((r) => r.id)
      };
    }
    const pick = ranked[ordinal - 1];
    const cap = ordinalWordFor(ordinal);
    return {
      text: `${cap[0].toUpperCase()}${cap.slice(1)} ${low ? "lowest" : "highest"} by ${metric}${scope}: ${pick.label} ${detail(pick)}, rank ${ordinal} of ${ranked.length}.`,
      clientIds: rows.map((r) => r.id)
    };
  }
  const winners = ranked.filter((r) => r[metric] === ranked[0][metric]);
  return {
    text: `${low ? "Smallest" : "Largest"} client by ${metric}${scope}: ${winners.map((r) => `${r.label} ${detail(r)}`).join(" and ")}${winners.length > 1 ? " (tie)" : ""}.`,
    clientIds: rows.map((r) => r.id)
  };
}
// Metric threshold filter inside a resolved scope ("clients
// with more than 50 users in BC", "tier 2 clients with fewer
// than 10 users", "Lucia clients with at least 40 users",
// "BC mein 50 se zyada users wale clients"): before, the
// scope builder claimed the set and dropped the threshold,
// listing every client in scope; the bare global threshold
// list already worked. Filter the claimed pool by the named
// metric threshold and answer the passing clients only.
// Superlative/rank/aggregate forms keep their own builders.
function buildScopedMetricThresholdAnswer(graph, cleanQ, poolShortIds, scopeLabel) {
  const lower = cleanQ.toLowerCase();
  if (/\bper\b/.test(lower)) return null;
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  // "at least/at most" and the Hinglish threshold ("50 se
  // zyada users", zyada/kam normalize onto most/fewest) carry
  // superlative tokens that are threshold words here, not a
  // winner ask; only a bare most/fewest/least blocks.
  const thresholdWords = /\b(at least|at most)\b/.test(lower)
    || /\b\d[\d,]*\s+se\s+(zyada|kam)\s+(users?|devices?|sites?)\b/.test(lower);
  if ((!thresholdWords && has("most", "fewest", "least"))
    || has("largest", "smallest", "biggest",
    "highest", "lowest", "maximum", "minimum", "max", "min", "top",
    "bottom", "rank", "ranking", "ranked", "average", "median",
    "total", "share", "percentage", "percent", "compare", "versus",
    "vs", "range", "spread", "manager", "managers", "manages",
    "manage", "managed", "city", "cities", "industry", "industries",
    "region", "regions", "stack", "stacks", "province", "provinces",
    "location", "locations", "maturity", "status", "statuses",
    "contract", "contracts", "expiry", "expires", "earliest",
    "latest", "distinct", "level", "levels", "tied", "tie", "tech",
    "lead", "leads", "stale", "fresh", "flagged", "verified",
    "missing", "attention", "sabse")) return null;
  if (scopeLabel === "that profile group") return null;
  if (has("tier", "tiers") && !/\btier\s*\d/i.test(cleanQ)) return null;
  // Ordinal group asks ("second tier with more than 200
  // devices", Hinglish "dusra tier 200 se zyada devices")
  // rank profile groups, not clients in a named tier; a
  // tier number outside the real tiers is that same form.
  const ORDINALS = ordinalLookup();
  if (tokens.some((t) => ORDINALS[t] && ORDINALS[t] > 1)) return null;
  const tierNum = cleanQ.match(/\btier\s*(\d+)/i);
  if (tierNum && !["1", "2", "3", "4"].includes(tierNum[1])) return null;
  if (hasExclusionIntent(tokens)) return null;
  if (/\bcl-\d+\b/i.test(cleanQ)) return null;
  const metricOf = (w) => w.startsWith("user") ? "users"
    : w.startsWith("device") ? "devices" : "sites";
  let metric = null, phrase = null, testFn = null;
  const between = lower.match(
    /\b(users?|devices?|sites?)\s+between\s+(\d[\d,]*)\s+and\s+(\d[\d,]*)\b/)
    || lower.match(
      /\bbetween\s+(\d[\d,]*)\s+and\s+(\d[\d,]*)\s+(users?|devices?|sites?)\b/);
  if (between) {
    const flipped = /^\d/.test(between[1]);
    metric = metricOf(flipped ? between[3] : between[1]);
    const lo = Number((flipped ? between[1] : between[2]).replace(/,/g, ""));
    const hi = Number((flipped ? between[2] : between[3]).replace(/,/g, ""));
    phrase = `between ${lo} and ${hi}`;
    testFn = (v) => v >= lo && v <= hi;
  } else {
    const hinglish = lower.match(
      /(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|kam)\s+(users?|devices?|sites?)\b/);
    const english = lower.match(
      /\b(more than|fewer than|less than|at least|at most|over|under|above|below)\s+(\d[\d,]*)\s+(users?|devices?|sites?)\b/);
    const plus = lower.match(/\b(\d[\d,]*)\+\s*(users?|devices?|sites?)\b/);
    if (hinglish) {
      const n = Number(hinglish[1].replace(/,/g, ""));
      metric = metricOf(hinglish[3]);
      phrase = hinglish[2] === "zyada" ? `more than ${n}` : `fewer than ${n}`;
      testFn = hinglish[2] === "zyada" ? (v) => v > n : (v) => v < n;
    } else if (english) {
      const n = Number(english[2].replace(/,/g, ""));
      metric = metricOf(english[3]);
      const op = english[1];
      if (["more than", "over", "above"].includes(op)) {
        phrase = `more than ${n}`; testFn = (v) => v > n;
      } else if (["fewer than", "less than", "under", "below"].includes(op)) {
        phrase = `fewer than ${n}`; testFn = (v) => v < n;
      } else if (op === "at least") {
        phrase = `at least ${n}`; testFn = (v) => v >= n;
      } else {
        phrase = `at most ${n}`; testFn = (v) => v <= n;
      }
    } else if (plus) {
      const n = Number(plus[1].replace(/,/g, ""));
      metric = metricOf(plus[2]);
      phrase = `at least ${n}`; testFn = (v) => v >= n;
    } else return null;
  }
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const poolIds = new Set((poolShortIds || [])
    .map((id) => String(id).toUpperCase()));
  if (!poolIds.size) return null;
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-")
      && (poolIds.has(String(n.label || "").split(" ")[0].toUpperCase())
        || poolIds.has(n.id.toUpperCase())))
    .map((n) => {
      for (const f of (Array.isArray(n.facts) ? n.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?:\s+across\s+(\d+)\s+site)?/);
        if (m) return {
          id: n.id, label: String(n.label || n.id),
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, "")),
          sites: m[3] ? Number(m[3]) : 0
        };
      }
      return null;
    })
    .filter(Boolean);
  if (!rows.length) return null;
  const passing = rows.filter((r) => testFn(r[metric]))
    .sort((a, b) => b[metric] - a[metric]
      || a.label.localeCompare(b.label));
  const scope = scopeLabel ? ` (${scopeLabel})` : "";
  return {
    text: `Clients with ${phrase} ${metric}${scope} (${passing.length} of ${rows.length}): ${passing.length ? passing.map((r) => `${r.label} ${r[metric]} ${metric}`).join("; ") : "none"}.`,
    clientIds: rows.map((r) => r.id)
  };
}
// Superlative inside a footprint-threshold scope ("most
// devices per user among clients with more than 50 users",
// "fewest devices among clients with fewer than 50 users",
// Hinglish "sabse zyada devices 50 se zyada users wale
// clients mein", "50+ users"): before, the threshold was
// dropped and the fleet-wide winner answered (CL-008/CL-010
// at 2.00 for the >50-user pool), or the threshold metric
// was swapped for the ranked metric ("most devices among
// clients with more than 50 users" listed >50-device
// clients). Rank only the clients passing the threshold;
// plain threshold lists and group forms keep their paths.
// Average/median/top/rank ratio forms delegate to the
// scoped ratio builder over the threshold pool; before,
// "average devices per user among clients with more than
// 50 users" fell through to the fleet-wide 1.53.
function buildThresholdScopedSuperlativeAnswer(graph, cleanQ, explicitIds = []) {
  const lower = cleanQ.toLowerCase();
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  if (has("total", "compare", "versus", "vs", "share")) return null;
  if (/\b(which|kis)\s+(tier|manager|city|industry|region|stack|status|maturity)\b/i.test(cleanQ)) return null;
  const en = lower.match(
    /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
  const plus = en ? null : lower.match(/\b(\d[\d,]*)\+\s*(users?|devices?)\b/);
  const hi = (en || plus) ? null
    : lower.match(/(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/)
      || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
  const threshold = en
    ? { phrase: en[1], value: en[2], metric: en[3] }
    : plus
      ? { phrase: "at least", value: plus[1], metric: plus[2] }
      : hi
        ? (/^\d/.test(hi[1])
          ? { phrase: hi[2] === "kam" ? "fewer than" : "more than",
              value: hi[1], metric: hi[3] }
          : { phrase: hi[1] === "kam se kam" ? "at least" : "at most",
              value: hi[2], metric: hi[3] })
        : null;
  if (!threshold) return null;
  const thresholdMetric = threshold.metric.startsWith("device")
    ? "devices" : "users";
  const n = Number(threshold.value.replace(/,/g, ""));
  const passes = (v) => threshold.phrase === "exactly" ? v === n
    : ["more than", "greater than", "over", "above"].includes(threshold.phrase)
      ? v > n
      : threshold.phrase === "at least" ? v >= n
        : threshold.phrase === "at most" ? v <= n : v < n;
  const scopeLabel = `clients with ${threshold.phrase} ${n} ${thresholdMetric}`;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  let rows = nodes
    .filter((node) => typeof node?.id === "string"
      && node.id.startsWith("client-"))
    .map((node) => {
      for (const f of (Array.isArray(node.facts) ? node.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) return {
          id: node.id, label: String(node.label || node.id),
          shortId: String(node.label || "").split(" ")[0].toUpperCase(),
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, ""))
        };
      }
      return null;
    })
    .filter((r) => r && passes(r[thresholdMetric]));
  // An explicit ID beside an exclusion marker leaves that
  // client out of the threshold pool; without the marker it
  // scopes to that one record and keeps its own path.
  if (explicitIds.length) {
    if (!hasExclusionIntent(tokens)) return null;
    rows = rows.filter((r) => !explicitIds.includes(r.shortId));
  }
  const metricRank = buildScopedMetricRankAnswer(
    graph, cleanQ, rows.map((r) => r.shortId), scopeLabel);
  if (metricRank) return metricRank;
  const ratio = /\b(devices?|users?)\s+per\s+(devices?|users?)\b/.test(lower);
  if (ratio) {
    if (!rows.length) {
      return {
        text: `No ${scopeLabel} to rank.`,
        clientIds: []
      };
    }
    return buildScopedRatioSuperlativeAnswer(
      graph, cleanQ, rows.map((r) => r.shortId), scopeLabel);
  }
  const raw = lower.match(
    /\b(second|third|fourth|fifth)?\s*(most|fewest|least|highest|lowest|largest|smallest|biggest)\s+(devices?|users?)\b(?!\s+per\b)/)
    || lower.match(/\bsabse\s+(zyada|jyada|adhik|kam)\s+(devices?|users?)\b(?!\s+per\b)/);
  if (!raw) return null;
  const hinglish = raw[0].startsWith("sabse");
  const ordinalWord = hinglish ? null : raw[1] || null;
  const ordinal = ordinalWord
    ? ["second", "third", "fourth", "fifth"].indexOf(ordinalWord) + 2
    : 1;
  const most = hinglish
    ? raw[1] !== "kam"
    : ["most", "highest", "largest", "biggest"].includes(raw[2]);
  const metric = (hinglish ? raw[2] : raw[3]).startsWith("device")
    ? "devices" : "users";
  if (!rows.length) {
    return { text: `No ${scopeLabel} to rank.`, clientIds: [] };
  }
  const direction = ordinal > 1
    ? `${ordinalWord[0].toUpperCase()}${ordinalWord.slice(1)} ${most ? "most" : "fewest"}`
    : most ? "Most" : "Fewest";
  const levels = [...new Set(rows.map((r) => r[metric]))]
    .sort((a, b) => most ? b - a : a - b);
  if (ordinal > levels.length) {
    return {
      text: `${direction} ${metric} (${scopeLabel}): no ${ordinalWord} level, only ${levels.length} distinct ${metric} level(s) among those ${rows.length} clients.`,
      clientIds: rows.map((r) => r.id)
    };
  }
  const extreme = levels[ordinal - 1];
  const winners = rows.filter((r) => r[metric] === extreme);
  const ranked = [...rows].sort((a, b) =>
    (most ? b[metric] - a[metric] : a[metric] - b[metric])
    || a.label.localeCompare(b.label));
  return {
    text: `${direction} ${metric} (${scopeLabel}): ${winners.map((r) => `${r.label} (${r.devices} devices, ${r.users} users)`).join("; ")}. ${metric[0].toUpperCase()}${metric.slice(1)} per client among those ${rows.length} clients: ${ranked.map((r) => `${r.label} ${r[metric]}`).join("; ")}.`,
    clientIds: rows.map((r) => r.id)
  };
}
// Roster exclusion without a person ("list all clients except
// CL-001", "which clients are stale except CL-001?", Hinglish "sab
// clients CL-001 ke alawa dikhao") wants every client MINUS the named
// one(s). Before this the explicit ID scoped the answer to the
// excluded client itself, so the one client asked to leave out was
// the only one named, exactly the inversion the person form had.
// A state qualifier filters the remaining clients; an unknown
// exclusion answers honest and lists the full roster. Exclusive.
function buildRosterExclusionAnswer(graph, cleanQ, evaluatedRecords = [], explicitIds = []) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  // Exclusion-total asks ("total users excluding CL-007",
  // Hinglish "CL-007 ko chhod kar total users kitne hain?")
  // want the remaining roster's summed footprint; before, the
  // named client's own card answered and the total never did.
  // The average/median forms ("average devices except CL-007",
  // "median users except Lucia") are the same remaining-roster
  // reading; before, they inverted to the excluded client's own
  // card or fell into token noise.
  // Sites joins the same remaining-roster reading ("average
  // sites except CL-007", "median sites except Lucia"); before,
  // only devices/users claimed it and the sites form fell into
  // matched-record noise naming the excluded client itself.
  const exclusionMetric = has("users", "user") && !has("devices", "device")
    ? "users"
    : has("devices", "device") && !has("users", "user") ? "devices"
    : has("sites", "site") && !has("users", "user", "devices", "device")
      ? "sites" : null;
  const wantsExclusionAverage = has("average", "mean", "avg");
  const wantsExclusionMedian = has("median");
  const wantsExclusionTotal = exclusionMetric !== null
    && hasExclusionIntent(tokens)
    && (has("total", "combined", "sum", "altogether")
      || wantsExclusionAverage || wantsExclusionMedian
      || /\b(kitne|kul)\b/i.test(cleanQ));
  if (!has("clients", "client", "records", "record")
    && !wantsExclusionTotal) return null;
  // Compare / commonality asks naming two or more clients ("compare
  // CL-001 and CL-002 and CL-003 except Lucia's clients") subtract
  // inside the compared set, never from the whole roster.
  if (explicitIds.length > 1
    && has("compare", "common", "vs", "versus", "share", "shared",
      "sharing", "same")) return null;
  // Person negation ("clients not managed by Lucia") and the
  // Hinglish remaining form ("Lucia ke alawa baaki clients") are the
  // same roster complement as the exclusion-marker form, with the
  // person named anywhere in the question instead of on one side.
  const negationRole = personNegationRole(tokens);
  const remainingForm = has("remaining") && !explicitIds.length
    && /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
  if (!hasExclusionIntent(tokens) && !negationRole && !remainingForm) return null;
  // A person named outside the exclusion ("Lucia's clients except
  // CL-001") belongs to the person path above; a person named AS the
  // exclusion ("list all clients except Lucia", Hinglish "sab clients
  // Lucia ke alawa dikhao") excludes that person's clients, the same
  // complement the place form already answered ("except Seattle").
  // Before this it fell into token noise and matched 5 records.
  const side = hasExclusionIntent(tokens) && !negationRole
    ? exclusionSideTokens(tokens, cleanQ)
    : tokens;
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const roleHint = negationRole
    || (has("tech", "lead", "leads", "tech-lead")
      && !has("manages", "manage", "managed", "manager", "managers")
      ? "tech-lead" : null);
  const excludedPerson = resolveExcludedPerson(nodes, edges, side, roleHint);
  // Role / relation / ranking / queue asks keep their own paths
  // ("list clients without a manager" is the coverage answer). The
  // role words alone do not block the group form "clients except
  // those managed by Lucia": there the person IS the exclusion, so
  // the complement is this path's answer, not her client list.
  // In the negation form a state word qualifies the complement
  // ("stale clients not managed by Lucia"), it is not an excluded
  // group, so no state group is read off the whole question.
  const stateGroup = negationRole && !hasExclusionIntent(tokens)
    ? null
    : detectStateGroupFor(side, cleanQ);
  if (!wantsExclusionTotal && has("location", "located", "stack", "stacks", "industry",
    "industries", "compliance", "standard", "standards", "share",
    "shared", "sharing", "same", "connected", "connection",
    "connections", "provider", "served", "most", "fewest", "biggest",
    "smallest", "total", "average", "median", "questions", "question",
    "attention", "oldest", "newest", "changed",
    "changelog")) return null;
  // "except those not needing verification" excludes the fresh
  // group; the verification words on the exclusion side are that
  // group, not the queue ask.
  if (has("verification")
    && !(stateGroup?.state || "").split(/[&|]/).includes("needs-verification")
    && !((stateGroup?.state || "").split(/[&|]/).includes("fresh")
      && side.includes("verification"))) return null;
  // Scoped exclusion stat ("BC average sites except CL-007",
  // "healthcare median sites except CL-007", "Lucia average
  // sites except CL-005"): a region, industry/place target or
  // person named OUTSIDE the exclusion scopes the pool first,
  // then the exclusion subtracts inside it, mirroring the
  // devices/users scoped form the target path already answers.
  // Before, sites reached this roster path and the scope word
  // was dropped, so the whole fleet minus the excluded client
  // answered (or, with a person scope, matched-record noise).
  const outsideTokens = hasExclusionIntent(tokens) && !negationRole
    ? exclusionOutsideTokens(tokens, cleanQ) : [];
  let scopeIds = null;
  const scopePhrases = [];
  if (wantsExclusionTotal && outsideTokens.length) {
    const narrow = (ids, phrase) => {
      scopeIds = scopeIds === null
        ? new Set(ids)
        : new Set([...scopeIds].filter((id) => ids.has(id)));
      scopePhrases.push(phrase);
    };
    const scopePerson = !excludedPerson
      ? resolveExcludedPerson(nodes, edges, outsideTokens, roleHint)
      : null;
    if (scopePerson) {
      narrow(new Set(scopePerson.clients.map((c) => c.id)),
        `among ${scopePerson.label}'s clients`);
    }
    for (const target of matchClientTargets(nodes, edges, outsideTokens)) {
      narrow(new Set(edges
        .filter((e) => e?.type === target.type && e?.target === target.id
          && typeof e?.source === "string" && e.source.startsWith("client-"))
        .map((e) => e.source)), `among clients in ${target.label}`);
    }
    const REGION_SUFFIXES = [
      ["BC", ["bc"], ["BC"]], ["Alberta (AB)", ["alberta", "ab"], ["AB"]],
      ["Washington (WA)", ["washington", "wa"], ["WA"]],
      ["Oregon (OR)", ["oregon"], ["OR"]],
      ["Ontario (ON)", ["ontario"], ["ON"]],
      ["Manitoba (MB)", ["manitoba"], ["MB"]],
      ["Saskatchewan (SK)", ["saskatchewan"], ["SK"]],
      ["Quebec (QC)", ["quebec"], ["QC"]],
      ["California (CA)", ["california"], ["CA"]],
      ["Texas (TX)", ["texas"], ["TX"]],
      ["Canada", ["canada", "canadian"], ["BC", "AB", "ON", "MB", "SK", "QC"]],
      ["USA", ["usa", "america", "american"], ["WA", "OR", "CA", "TX"]]
    ];
    const region = REGION_SUFFIXES.find(([, words]) =>
      words.some((w) => outsideTokens.includes(w))
      || (words.includes("bc")
        && ` ${outsideTokens.join(" ")} `.includes(" british columbia ")));
    if (region) {
      const placeIds = new Set(nodes
        .filter((n) => n?.domain === "places"
          && region[2].some((s) => String(n.label || "").endsWith(`, ${s}`)))
        .map((n) => n.id));
      narrow(new Set(edges
        .filter((e) => e?.type === "LOCATED_IN" && placeIds.has(e.target)
          && typeof e?.source === "string" && e.source.startsWith("client-"))
        .map((e) => e.source)), `among clients in ${region[0]}`);
    }
  }
  const hasScope = scopeIds !== null;
  if (!excludedPerson && !hasScope && has("manager", "managers", "manages", "managed",
    "tech", "lead", "leads")) return null;
  const personNamed = nodes
    .filter((n) => n?.domain === "people")
    .some((p) => String(p.label || "").toLowerCase()
      .split(/[^a-z0-9-]+/).filter(Boolean)
      .some((part) => tokens.includes(part)));
  if (personNamed && !excludedPerson && !hasScope) return null;
  const clients = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
    .map((n) => ({ id: n.id, label: String(n.label || n.id) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (!clients.length) return null;
  const namedExcluded = resolveExcludedClients(nodes, tokens, explicitIds);
  const unknownIds = findUnknownExclusions(nodes, tokens, explicitIds, namedExcluded);
  const excludedById = new Map(namedExcluded.map((c) => [c.id, c]));
  if (excludedPerson) {
    for (const c of excludedPerson.clients) excludedById.set(c.id, c);
  }
  const stateExcluded = stateGroup
    ? clients.filter((c) => clientInStateGroup(stateGroup.state,
      evaluatedRecords.find((r) => r.clientId === c.id)))
    : [];
  for (const c of stateExcluded) excludedById.set(c.id, c);
  const excluded = [...excludedById.values()]
    .sort((a, b) => a.label.localeCompare(b.label));
  if (!excluded.length && !unknownIds.length && !stateGroup) return null;
  const excludedIds = new Set(excluded.map((c) => c.id));
  const poolClients = hasScope && wantsExclusionTotal
    ? clients.filter((c) => scopeIds.has(c.id)) : clients;
  const remaining = poolClients.filter((c) => !excludedIds.has(c.id));
  if (wantsExclusionTotal && excluded.length) {
    const footprintOf = (clientId) => {
      const node = nodes.find((n) => n?.id === clientId);
      for (const f of Array.isArray(node?.facts) ? node.facts : []) {
        const m = String(f?.text || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices across\s+(\d+)\s+site/);
        if (m) return { users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, "")),
          sites: Number(m[3]) };
      }
      return { users: 0, devices: 0, sites: 0 };
    };
    const metric = exclusionMetric;
    const remainingSum = remaining.reduce((acc, c) =>
      acc + footprintOf(c.id)[metric], 0);
    const grandSum = poolClients.reduce((acc, c) =>
      acc + footprintOf(c.id)[metric], 0);
    const excludedSum = grandSum - remainingSum;
    const unknownPart = unknownIds.length
      ? ` No client ${unknownIds.join(" or ")} is recorded, so nothing was excluded for that name.`
      : "";
    const excludedNames = excluded.map((c) => c.label).join(" and ");
    const scopePart = hasScope
      ? ` ${scopePhrases.join(" and ")}` : "";
    let statText;
    if ((wantsExclusionAverage || wantsExclusionMedian) && remaining.length) {
      const values = remaining.map((c) => footprintOf(c.id)[metric])
        .sort((a, b) => a - b);
      const average = (Math.round((remainingSum / remaining.length) * 10) / 10).toFixed(1);
      const median = remaining.length % 2
        ? values[(remaining.length - 1) / 2]
        : (values[remaining.length / 2 - 1] + values[remaining.length / 2]) / 2;
      statText = wantsExclusionAverage && wantsExclusionMedian
        ? `Average ${metric}${scopePart} excluding ${excludedNames}: ${average} ${metric} per client, median ${median}, across the remaining ${remaining.length} of ${poolClients.length} clients (${remainingSum} ${metric} total; ${grandSum} total minus ${excludedSum} excluded).`
        : wantsExclusionAverage
          ? `Average ${metric}${scopePart} excluding ${excludedNames}: ${average} ${metric} per client across the remaining ${remaining.length} of ${poolClients.length} clients (${remainingSum} ${metric} total; ${grandSum} total minus ${excludedSum} excluded).`
          : `Median ${metric}${scopePart} excluding ${excludedNames}: ${median} ${metric} per client across the remaining ${remaining.length} of ${poolClients.length} clients (${remainingSum} ${metric} total; ${grandSum} total minus ${excludedSum} excluded).`;
    } else if (wantsExclusionAverage || wantsExclusionMedian) {
      statText = `No ${wantsExclusionAverage ? "average" : "median"} ${metric}${scopePart} to report excluding ${excludedNames}: no clients remain.`;
    } else {
      statText = `Total ${metric}${scopePart} excluding ${excludedNames}: ${remainingSum} ${metric} across the remaining ${remaining.length} of ${poolClients.length} clients (${grandSum} ${metric} total minus ${excludedSum} excluded).`;
    }
    return {
      excludedIds: excluded.map((c) => String(c.label).split(" ")[0]),
      excludedState: stateGroup ? stateGroup.state : null,
      excludedPersonId: excludedPerson ? excludedPerson.id : null,
      unknownIds,
      clientIds: remaining.map((c) => String(c.label).split(" ")[0]),
      state: null,
      text: `${statText}${unknownPart}`
    };
  }
  const state = qualifierState(qualifierTokensFor(tokens, cleanQ));
  const stateLabel = stateGroupLabel(state);
  const inState = (list) => {
    if (!state) return list;
    const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    return list.filter((c) => clientInStateGroup(state, byId.get(c.id)));
  };
  const parts = [];
  // Percentage ask scoped to the remaining roster ("what
  // percentage of clients except CL-001 are stale?"): share of
  // what remains after the exclusion, in that state.
  const shareFor = (count) => {
    if (!state || !wantsPercentageAsk(tokens)) return "";
    // Excluding the whole roster leaves no denominator: a "0% of
    // the 0 remaining" share would invent a percentage.
    if (!remaining.length) return ", no clients remain to take a percentage of";
    return `, ${sharePercent(count, remaining.length)} of the ${remaining.length} remaining`;
  };
  if (unknownIds.length) {
    parts.push(`No client ${unknownIds.join(" or ")} is recorded, so nothing was excluded for that name.`);
  }
  const besidesPart = excluded.length
    ? ` besides ${excluded.map((c) => c.label).join(" and ")}`
    : "";
  let listed;
  if (stateGroup) {
    listed = inState(remaining);
    const extraExcluded = excluded.filter((c) =>
      !stateExcluded.some((x) => x.id === c.id));
    const extraPart = extraExcluded.length
      ? ` besides ${extraExcluded.map((c) => c.label).join(" and ")}`
      : "";
    const qualifierPart = state
      ? `${stateLabel[0].toUpperCase()}${stateLabel.slice(1)} clients`
      : "Clients";
    const groupLabel = stateGroupLabel(stateGroup.state);
    const countSentence = stateExcluded.length === clients.length
      ? ` All ${clients.length} clients are ${groupLabel}.`
      : stateExcluded.length === 0
        ? ` No clients are ${groupLabel}, so nothing was excluded for that group.`
        : ` ${stateExcluded.length} of ${clients.length} clients are ${groupLabel}.`;
    parts.push(listed.length
      ? `${qualifierPart} except ${stateGroup.phrase} (${listed.length} of ${clients.length})${shareFor(listed.length)}${extraPart}: ${listed.map((c) => c.label).join("; ")}.${countSentence}`
      : `${qualifierPart} except ${stateGroup.phrase} (${listed.length} of ${clients.length})${shareFor(listed.length)}${extraPart}: none.${countSentence}`);
  } else if (excludedPerson) {
    // Person complement reads as its own subject ("Clients not
    // managed by Lucia Fernandez (6 of 10): ..."), not as a besides
    // list of her four clients.
    const rolePhrase = excludedPerson.role === "managed"
      ? `not managed by ${excludedPerson.label}`
      : `not tech-led by ${excludedPerson.label}`;
    const extraExcluded = namedExcluded
      .filter((c) => !excludedPerson.clients.some((p) => p.id === c.id));
    const extraPart = extraExcluded.length
      ? ` besides ${extraExcluded.map((c) => c.label).join(" and ")}`
      : "";
    if (state) {
      listed = inState(remaining);
      const heading = `${stateLabel[0].toUpperCase()}${stateLabel.slice(1)} clients ${rolePhrase}`;
      parts.push(listed.length
        ? `${heading} (${listed.length} of ${clients.length})${shareFor(listed.length)}${extraPart}: ${listed.map((c) => c.label).join("; ")}.`
        : `${heading}${extraPart}: none remain.`);
    } else {
      listed = remaining;
      parts.push(remaining.length
        ? `Clients ${rolePhrase} (${remaining.length} of ${clients.length})${extraPart}: ${remaining.map((c) => c.label).join("; ")}.`
        : `Clients ${rolePhrase}${extraPart}: none remain.`);
    }
  } else if (state) {
    listed = inState(remaining);
    const totalInState = inState(clients).length;
    const heading = `${stateLabel[0].toUpperCase()}${stateLabel.slice(1)} clients`;
    parts.push(listed.length
      ? `${heading} (${listed.length} of ${totalInState} ${stateLabel})${shareFor(listed.length)}${besidesPart}: ${listed.map((c) => c.label).join("; ")}.`
      : `${heading}${shareFor(listed.length)}${besidesPart}: none remain (${totalInState} of ${clients.length} clients are ${stateLabel}).`);
  } else {
    listed = remaining;
    parts.push(excluded.length
      ? `Clients (${remaining.length} of ${clients.length})${besidesPart}: ${remaining.map((c) => c.label).join("; ")}.`
      : `Clients (${clients.length}): ${clients.map((c) => c.label).join("; ")}.`);
  }
  return {
    excludedIds: excluded.map((c) => String(c.label).split(" ")[0]),
    excludedState: stateGroup ? stateGroup.state : null,
    excludedPersonId: excludedPerson ? excludedPerson.id : null,
    unknownIds,
    clientIds: listed.map((c) => String(c.label).split(" ")[0]),
    state,
    text: parts.join(" ")
  };
}

// Named edge-target client filters ("which clients are in Seattle?",
// "stale clients in Seattle", "clients subject to PCI DSS", "clients
// running ARCH-08", "clients not in Seattle") answer from the client
// edges themselves. Token search led with the target node's fact card
// and trailed unrelated records ("show stale clients in Seattle"
// matched 10 records), and a named compliance standard matched every
// record whose facts mention compliance. Multiple named targets are an
// AND filter; an "or" (Hinglish "ya") between two named targets
// unions them instead ("in Seattle or Portland" = both cities'
// clients -- before this disjoint places answered none), and
// "except Seattle and Portland" complements that union, never the
// empty intersection. A stale/fresh/missing qualifier filters by
// evaluated state; negation returns the complement. Exclusive like the other
// direct answers: no token-search citations trail behind.
// Target + exclusion ("clients in Seattle except CL-001", "clients
// in healthcare except CL-006", Hinglish "Seattle ke clients CL-001
// ke alawa") wants the target set MINUS the named client; before
// this the roster exclusion hijacked it and listed the other 9
// clients as if Seattle had never been named. An excluded client
// outside the target set, or an unknown one, answers honest and
// lists the full target set. "Except <place>" with no client named
// stays the complement negation it always was.
function buildTargetClientsAnswer(graph, cleanQ, evaluatedRecords = [], explicitIds = []) {
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  // Target-scoped footprint asks ("how many users in Seattle?",
  // "average users per client in Metro Vancouver", "what percentage
  // of total users are in Metro Vancouver?") name no "clients" word
  // and used to fall into token noise; the metric word alone opens
  // this path, the matched target still has to resolve below.
  const footprintMetrics = [
    ...(has("users", "user") ? ["users"] : []),
    ...(has("devices", "device") ? ["devices"] : [])
  ];
  // Scoped share asks ("BC share by compliance", "Seattle share
  // by compliance", and the bare forms "BC share kitna hai",
  // "Seattle share", "what percentage in BC", "BC stale share")
  // name no client noun and no metric; before, the fleet-wide
  // totals/cards answered and the named place was dropped. The
  // share/percentage word opens this path; a target/region still
  // has to resolve below, so a bare "share by compliance" or
  // "share kitna hai" keeps its aggregate answer, and the
  // sibling verb form ("clients share a manager") is claimed by
  // the sibling path before this one runs.
  const shareAt = tokens.indexOf("share");
  const bareShareAsk = wantsPercentageAsk(tokens)
    || (shareAt >= 0
      && !["a", "an", "the", "same"].includes(tokens[shareAt + 1]));
  if (!has("clients", "client", "records", "record",
      "biggest", "largest", "smallest")
    && !footprintMetrics.length && !bareShareAsk) return null;
  const sideTokens = hasExclusionIntent(tokens)
    ? exclusionSideTokens(tokens, cleanQ) : [];
  const stateGroup = sideTokens.length ? detectStateGroupFor(sideTokens, cleanQ) : null;
  // Ranking / queue / changelog asks keep their own paths. A
  // verification group on the exclusion side ("except those needing
  // verification") is this path's subtraction, not the queue ask.
  // "attention" is not a blocker here: beside a named target or
  // region ("Seattle attention clients", "BC attention share")
  // it is the flagged qualifier this path already filters by;
  // the bare queue form names no target/region and returns null
  // below, so the attention queue keeps its own path.
  if (has("questions", "question",
    "oldest", "newest", "changed", "changelog")) return null;
  // Scoped superlatives ("BC mein sabse bada client", "largest
  // client in Seattle", "second largest client in BC", "most
  // users in BC") rank inside the named target/region set below;
  // before, the superlative words returned null here and the
  // fleet-wide ranking (or node noise) answered as if the scope
  // had never been named. Group-noun superlatives keep their
  // aggregate path ("largest city by users", "most common
  // industry in BC", "which industry has the most clients"):
  // a group noun not introduced by "by" is the thing being
  // ranked, while "largest client in BC by industry" ranks the
  // client and groups the scoped list. Role-of-edge and
  // share-of-edge forms ("who manages the largest client",
  // "largest share of clients in BC") also keep the aggregate
  // reading that names the manager / the share.
  const scopedSuperlative = has("biggest", "largest", "smallest")
    || (has("most", "fewest", "least") && footprintMetrics.length);
  if (scopedSuperlative || has("most", "fewest", "least")) {
    const GROUP_NOUNS = ["city", "cities", "location", "locations",
      "industry", "industries", "stack", "stacks", "compliance",
      "framework", "frameworks", "standard", "standards", "region",
      "regions", "province", "provinces", "manager", "managers",
      "tech", "lead", "leads"];
    const groupRanked = tokens.some((t, i) =>
      GROUP_NOUNS.includes(t) && tokens[i - 1] !== "by");
    if (groupRanked || has("manages", "manage", "managed")
      || has("share", "percentage", "percent")) return null;
  }
  // Distribution / distinct-count asks ("distribution of clients
  // by industry", "how many unique cities") are aggregate group
  // questions; "distribution" also sits inside the industry name
  // "Manufacturing and distribution", so this path used to claim
  // the ask and answer with that one industry's clients.
  if (has("distribution", "distributed", "breakdown", "unique", "distinct")
    && has("industry", "industries", "city", "cities", "location",
      "locations", "stack", "stacks", "compliance", "framework",
      "frameworks", "region", "regions")) return null;
  // Total/average/median without a metric keep their aggregate path;
  // with users/devices they are this target's footprint figure.
  if (!footprintMetrics.length
    && has("total", "average", "median")) return null;
  if (has("verification", "verify")
    && !(stateGroup?.state || "").split(/[&|]/).includes("needs-verification")
    && !((stateGroup?.state || "").split(/[&|]/).includes("fresh")
      && sideTokens.includes("verification"))) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const REL_PHRASE = TARGET_REL_PHRASE;
  const clientEdges = edges.filter((e) =>
    REL_PHRASE[e?.type] && typeof e?.source === "string" && e.source.startsWith("client-"));
  const matchedTargets = matchClientTargets(nodes, edges, tokens);
  // Scoped superlative suffix: rank only the ids this path
  // resolved (region union, named target, complement, state-
  // filtered), never the whole fleet. Metric defaults to users,
  // matching the aggregate biggest/largest reading, and is named
  // in the sentence so the basis is never hidden. An ordinal
  // beside a single direction picks that rank inside the scope
  // ("second largest client in BC" = CL-005, not fleet CL-002);
  // ties at the extreme are all named; an empty scope says so
  // instead of borrowing a fleet winner ("largest client in
  // Ontario" answered CL-007 before).
  const superlativePartFor = (ids) => {
    if (!scopedSuperlative) return "";
    const directions = [
      ...(has("biggest", "largest")
        || (has("most") && footprintMetrics.length) ? ["largest"] : []),
      ...(has("smallest")
        || (has("fewest", "least") && footprintMetrics.length)
        ? ["smallest"] : [])
    ];
    if (!directions.length) return "";
    if (!ids.length) {
      return ` No ${directions.join(" or ")} client to name: that set is empty.`;
    }
    const metric = footprintMetrics[0] || "users";
    const other = metric === "users" ? "devices" : "users";
    const footprintOf = (clientId) => {
      const node = nodes.find((n) => n?.id === clientId);
      for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) return {
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, ""))
        };
      }
      return { users: 0, devices: 0 };
    };
    const ORDINALS = ordinalLookup();
    const ordinalWord = directions.length === 1
      ? tokens.find((t) => ORDINALS[t]) : null;
    const ordinal = ordinalWord ? ORDINALS[ordinalWord] : null;
    return directions.map((direction) => {
      const rows = ids.map((id) => ({
        id, label: labelById.get(id) || id, ...footprintOf(id)
      })).sort((a, b) => (direction === "largest"
        ? b[metric] - a[metric] : a[metric] - b[metric])
        || a.label.localeCompare(b.label));
      const cap = direction[0].toUpperCase() + direction.slice(1);
      if (ordinal && ordinal > rows.length) {
        return ` There is no ${ordinalWordFor(ordinal)} ${direction} client by ${metric} among those ${rows.length} clients.`;
      }
      const pick = rows[(ordinal || 1) - 1];
      const winners = ordinal && ordinal > 1
        ? [pick]
        : rows.filter((r) => r[metric] === pick[metric]);
      const head = ordinal && ordinal > 1
        ? `${ordinalWordFor(ordinal)[0].toUpperCase()}${ordinalWordFor(ordinal).slice(1)} ${direction}`
        : cap;
      return ` ${head} client by ${metric} among those ${rows.length} client${rows.length === 1 ? "" : "s"}: ${winners.map((r) => `${r.label} (${r[metric]} ${metric}, ${r[other]} ${other})`).join(" and ")}${winners.length > 1 ? " (tie)" : ""}${ordinal && ordinal > 1 ? `, rank ${ordinal} of ${rows.length}` : ""}.`;
    }).join("");
  };
  // Target/region group-by asks ("Seattle clients by compliance",
  // "BC clients by city", "healthcare clients by stack") want the
  // scoped list grouped like the person form already groups hers;
  // before, the grouping words were dropped and only the flat
  // scoped list answered. Compliance is multi-assignment, and a
  // client under no standard says so instead of vanishing.
  const groupSuffixFor = (ids) => {
    if (!has("by") || !ids.length) return "";
    const groups = [];
    if (has("city", "cities", "location", "locations", "place", "places")) {
      groups.push(["city", "LOCATED_IN"]);
    }
    if (has("industry", "industries")) {
      groups.push(["industry", "IN_INDUSTRY"]);
    }
    if (has("stack", "stacks", "architecture")) {
      groups.push(["stack", "RUNS_STACK"]);
    }
    if (has("compliance", "framework", "frameworks", "standard",
      "standards")) {
      groups.push(["compliance", "SUBJECT_TO"]);
    }
    const shown = [...ids].sort((a, b) =>
      String(labelById.get(a) || a).localeCompare(String(labelById.get(b) || b)));
    return groups.map(([word, type]) => {
      const buckets = new Map();
      for (const id of shown) {
        const keys = type === "SUBJECT_TO"
          ? edges.filter((e) => e?.type === type && e?.source === id)
            .map((e) => labelById.get(e.target) || String(e.target))
          : [(() => {
            const edge = edges.find((e) => e?.type === type && e?.source === id);
            return edge ? (labelById.get(edge.target) || String(edge.target)) : "not recorded";
          })()];
        for (const key of keys.length ? keys : ["no compliance recorded"]) {
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(id);
        }
      }
      const rows = [...buckets.entries()]
        .sort((a, b) => (a[0] === "no compliance recorded")
          - (b[0] === "no compliance recorded")
          || b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .map(([key, list]) =>
          `${key} ${list.length}${has("share") || wantsPercentageAsk(tokens) ? ` (${sharePercent(list.length, ids.length)} of ${ids.length})` : ""} (${list.map((id) => String(labelById.get(id) || id).split(" ")[0]).join(", ")})`);
      return ` By ${word}: ${rows.join("; ")}.`;
    }).join("");
  };
  // Region asks ("clients in BC", "how many clients are in
  // Canada?", "what percentage of clients are in Canada?",
  // "total users in BC", "BC mein kitne clients hain?") name a
  // province/state/country, not one place node, so no target
  // matched and the BC PIPA topic card (or a no-match) answered.
  // A region is the union of its place nodes, named in the answer
  // so the grouping is never hidden. Only claimed when no named
  // target matched, so "healthcare clients in Metro Vancouver"
  // keeps its exact target reading.
  if (!matchedTargets.length) {
    const joinedTokens = ` ${tokens.join(" ")} `;
    const REGION_DEFS = [
      { label: "BC", suffixes: ["BC"],
        hit: has("bc") || joinedTokens.includes(" british columbia ") },
      { label: "Alberta (AB)", suffixes: ["AB"],
        hit: has("alberta", "ab") },
      { label: "Washington (WA)", suffixes: ["WA"],
        hit: has("washington", "wa") },
      { label: "Oregon (OR)", suffixes: ["OR"],
        hit: has("oregon") },
      // Named provinces/states with no demo clients still deserve
      // an honest zero ("clients in Ontario" answered no-match
      // before, as if the region were unknown).
      { label: "Ontario (ON)", suffixes: ["ON"],
        hit: has("ontario") },
      { label: "Manitoba (MB)", suffixes: ["MB"],
        hit: has("manitoba") },
      { label: "Saskatchewan (SK)", suffixes: ["SK"],
        hit: has("saskatchewan") },
      { label: "Quebec (QC)", suffixes: ["QC"],
        hit: has("quebec") },
      { label: "California (CA)", suffixes: ["CA"],
        hit: has("california") },
      { label: "Texas (TX)", suffixes: ["TX"],
        hit: has("texas") },
      { label: "New York (NY)", suffixes: ["NY"],
        hit: joinedTokens.includes(" new york ") },
      { label: "Canada", suffixes: ["BC", "AB"],
        hit: has("canada", "canadian") },
      { label: "the US", suffixes: ["WA", "OR"],
        // "the" is a Hinglish stopword here, so "clients in the
        // US" arrives as "clients in us"; a bare pronoun "us"
        // ("show us clients") must not claim the region.
        hit: has("usa", "america", "american")
          || joinedTokens.includes(" united states ")
          || joinedTokens.includes(" in us ")
          || tokens[0] === "us" }
    ];
    const regions = REGION_DEFS.filter((r) => r.hit);
    if (regions.length) {
      // Exclusion beside a region subtracts from the region set
      // when it names a client / person / state group ("BC
      // share except CL-005", "BC clients except stale ones"):
      // before, any except/besides/without word negated the
      // whole region and listed the clients NOT in BC -- the
      // exact inversion. Only a marker naming the region
      // itself ("clients except BC", "BC ke alawa sab") or a
      // plain not/outside still complements the region.
      let regionExcluded = [];
      let regionUnknownIds = [];
      let regionExcludedPerson = null;
      if (hasExclusionIntent(tokens)) {
        const sideIds = explicitIds.filter((id) =>
          sideTokens.includes(id.toLowerCase()));
        regionExcluded = resolveExcludedClients(nodes, sideTokens, sideIds);
        regionUnknownIds = findUnknownExclusions(
          nodes, sideTokens, sideIds, regionExcluded);
        if (!regionExcluded.length && !regionUnknownIds.length) {
          regionExcludedPerson = resolveExcludedPerson(nodes, edges, sideTokens);
          if (regionExcludedPerson) {
            regionExcluded = regionExcludedPerson.clients;
          }
        }
      }
      const regionClientExclusion = regionExcluded.length > 0
        || regionUnknownIds.length > 0;
      const regionNegated = has("not", "outside")
        || (hasExclusionIntent(tokens) && !regionClientExclusion
          && !stateGroup);
      if (!(regionNegated && regions.length > 1)) {
        const suffixes = new Set(regions.flatMap((r) => r.suffixes));
        const places = nodes
          .filter((n) => n?.domain === "places"
            && suffixes.has(String(n.label || "").split(", ").pop()))
          .sort((a, b) => String(a.label).localeCompare(String(b.label)));
        const placeIds = new Set(places.map((pl) => pl.id));
        const allIds = nodes
          .filter((n) => typeof n?.id === "string"
            && n.id.startsWith("client-"))
          .map((n) => n.id);
        const inRegion = allIds.filter((id) => edges.some((e) =>
          e?.type === "LOCATED_IN" && e?.source === id
          && placeIds.has(e?.target)));
        let regionIds = regionNegated
          ? allIds.filter((id) => !inRegion.includes(id)) : inRegion;
        const regionHeldExcluded = regionExcluded.filter((c) =>
          regionIds.includes(c.id));
        const regionNotIn = regionExcludedPerson ? []
          : regionExcluded.filter((c) => !regionIds.includes(c.id));
        if (regionClientExclusion) {
          const drop = new Set(regionExcluded.map((c) => c.id));
          regionIds = regionIds.filter((id) => !drop.has(id));
        }
        const regionGroupExcludedIds = [];
        if (stateGroup) {
          const byId = new Map(
            evaluatedRecords.map((r) => [r.clientId, r]));
          const removed = regionIds.filter((id) =>
            clientInStateGroup(stateGroup.state, byId.get(id)));
          regionGroupExcludedIds.push(...removed);
          regionIds = regionIds.filter((id) => !removed.includes(id));
        }
        // Verified/flagged join the region qualifier like the
        // named-target form ("BC verified clients", "BC flagged
        // share by compliance"); before, those words were dropped
        // here and the plain region list answered unfiltered.
        const regionState = qualifierState(
          qualifierTokensFor(tokens, cleanQ), true);
        const regionTotal = regionIds.length;
        // A well-known compliance standard no client is recorded
        // under beside a region ("BC HIPAA clients", "Canada
        // GDPR clients") filters that region list to none, said
        // scoped, like the named-target form; before, the
        // standard word was dropped and the whole region list
        // answered as if it matched.
        // Negated form too ("clients not in BC HIPAA"): the
        // complement list filters to none, said scoped (0 of 4);
        // before, the standard was dropped there and the whole
        // complement answered as if it matched.
        const regionUnknownCompliance = has("soc") ? "SOC 2"
          : has("iso") ? "ISO 27001"
          : ([["hipaa", "HIPAA"], ["gdpr", "GDPR"], ["nist", "NIST"],
            ["cmmc", "CMMC"], ["fedramp", "FedRAMP"],
            ["hitrust", "HITRUST"], ["ccpa", "CCPA"], ["sox", "SOX"]]
            .find(([token]) => tokens.includes(token)) || [])[1] || null;
        if (regionUnknownCompliance) regionIds = [];
        if (regionState) {
          const byId = new Map(
            evaluatedRecords.map((r) => [r.clientId, r]));
          regionIds = regionIds.filter((id) =>
            clientInStateGroup(regionState, byId.get(id)));
        }
        const regionLabels = regionIds
          .map((id) => labelById.get(id) || id).sort();
        const regionName = regions.map((r) => r.label).join(" or ");
        const placePart = places.map((pl) => pl.label).join("; ");
        const statePart = regionState
          ? `${stateGroupLabel(regionState)} ` : "";
        const countPart = regionUnknownCompliance
          ? `0 of ${regionTotal}`
          : regionState && bareShareAsk
          ? `${sharePercent(regionLabels.length, regionTotal)}, ${regionLabels.length} of ${regionTotal}`
          : !regionState && !footprintMetrics.length
            && bareShareAsk
            ? `${sharePercent(regionLabels.length, allIds.length)}, ${regionLabels.length} of ${allIds.length}`
            : regionState
              ? `${regionLabels.length} of ${regionTotal}`
              : `${regionLabels.length}`;
        const regionBesidesPart = regionExcludedPerson
          && regionHeldExcluded.length
          ? ` besides ${regionExcludedPerson.label}'s clients`
          : regionHeldExcluded.length
            ? ` besides ${regionHeldExcluded.map((c) => c.label).join(" and ")}`
            : "";
        const regionExceptPart = stateGroup
          ? ` except ${stateGroup.phrase}` : "";
        const subject = `${statePart ? statePart[0].toUpperCase() + statePart.slice(1) + "clients" : "Clients"} ${regionNegated ? "not " : ""}in ${regionName}${placePart ? ` (${placePart})` : ""}${regionUnknownCompliance ? ` subject to ${regionUnknownCompliance}` : ""}${regionBesidesPart}${regionExceptPart}`;
        const regionNotes = [
          ...regionUnknownIds.map((id) =>
            `No client ${id} is recorded, so nothing was excluded for it.`),
          ...regionNotIn.map((c) =>
            `${c.label} is not in that set, so nothing was excluded for it.`)
        ];
        const listPart = regionLabels.length
          ? `${subject} (${countPart}): ${regionLabels.join("; ")}.`
          : `${subject} (${countPart}): none.`;
        let footprintPart = "";
        if (footprintMetrics.length) {
          const footprintOf = (clientId) => {
            const node = nodes.find((n) => n?.id === clientId);
            for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
              const m = String(f?.text || f || "")
                .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
              if (m) return {
                users: Number(m[1].replace(/,/g, "")),
                devices: Number(m[2].replace(/,/g, ""))
              };
            }
            return { users: 0, devices: 0 };
          };
          footprintPart = footprintMetrics.map((metric) => {
            const sum = regionIds.reduce(
              (acc, id) => acc + footprintOf(id)[metric], 0);
            const breakdown = regionIds.length
              ? ` (${regionIds.map((id) => `${labelById.get(id) || id} ${footprintOf(id)[metric]}`).join("; ")})`
              : "";
            // Average/median beside a region metric ("BC
            // average devices", "Canada median users share")
            // states the per-client figure over the region
            // pool, mirroring the person/target forms; before,
            // the region path stated only the total/share and
            // the average asked for never appeared. An empty
            // region says there is no average to report.
            const wantsRegionAverage = has("average", "mean", "avg");
            const wantsRegionMedian = has("median");
            let statPart = "";
            if (wantsRegionAverage || wantsRegionMedian) {
              if (!regionIds.length) {
                statPart = ` No ${wantsRegionAverage ? "average" : "median"} ${metric} to report across those 0 clients: none in that set.`;
              } else {
                const values = regionIds.map((id) => footprintOf(id)[metric])
                  .sort((a, b) => a - b);
                const average = (Math.round((sum / regionIds.length) * 10) / 10).toFixed(1);
                const median = regionIds.length % 2
                  ? values[(regionIds.length - 1) / 2]
                  : (values[regionIds.length / 2 - 1] + values[regionIds.length / 2]) / 2;
                statPart = (wantsRegionAverage && wantsRegionMedian
                  ? ` Average ${metric} across those ${regionIds.length} clients: ${average} per client, median ${median}.`
                  : wantsRegionAverage
                    ? ` Average ${metric} across those ${regionIds.length} clients: ${average} per client.`
                    : ` Median ${metric} across those ${regionIds.length} clients: ${median} per client.`)
                  + benchmarkSubsetPart(regionIds.map((id) => ({ label: labelById.get(id) || id, value: footprintOf(id)[metric] })), metric, cleanQ);
              }
            }
            if (!regionState && bareShareAsk) {
              const rosterTotal = allIds.reduce(
                (acc, id) => acc + footprintOf(id)[metric], 0);
              return ` That is ${sharePercent(sum, rosterTotal)} of all ${metric} (${sum} of ${rosterTotal} ${metric} across ${allIds.length} clients)${breakdown}.${statPart}`;
            }
            // State beside the metric share ("BC stale devices
            // share"): the count percentage above is clients in
            // that state, not the devices slice asked for, so
            // state the metric slice beside the total too,
            // mirroring sites share.
            const metricSharePart = regionState && bareShareAsk
              ? ` That is ${sharePercent(sum, allIds.reduce((acc, id) => acc + footprintOf(id)[metric], 0))} of all ${metric} (${sum} of ${allIds.reduce((acc, id) => acc + footprintOf(id)[metric], 0)} ${metric} across ${allIds.length} clients).`
              : "";
            return ` Total ${metric} across those ${regionIds.length} client${regionIds.length === 1 ? "" : "s"}: ${sum}${breakdown}.${metricSharePart}${statPart}`;
          }).join("");
        }
        return {
          targetIds: places.map((pl) => pl.id),
          types: ["LOCATED_IN"],
          clientIds: regionLabels.map((l) => l.split(" ")[0]),
          excludedIds: [...new Set([
            ...regionHeldExcluded.map((c) => String(c.label).split(" ")[0]),
            ...regionGroupExcludedIds.map((id) =>
              String(labelById.get(id) || id).split(" ")[0])
          ])].sort(),
          unionTargets: true,
          negatedTargetIds: [],
          excludedPersonId: regionExcludedPerson
            ? regionExcludedPerson.id : null,
          excludedState: stateGroup ? stateGroup.state : null,
          unknownIds: regionUnknownIds,
          notInTargetIds: regionNotIn.map((c) =>
            String(c.label).split(" ")[0]),
          state: regionState,
          text: [...regionNotes,
            `${listPart}${footprintPart}${superlativePartFor(regionIds)}${groupSuffixFor(regionIds)}`
          ].join(" ")
        };
      }
    }
    return null;
  }
  const targetTokensOf = (t) => t.label.toLowerCase()
    .split(/[^a-z0-9-]+/).filter(Boolean)
    .flatMap((x) => (x.startsWith("dr-") ? [x, x.slice(3)] : [x]))
    .filter((x) => x.length >= 3
      && !["decision", "record", "standard", "privacy", "law", "card",
        "payments", "security", "requirements", "and", "wa", "ab", "or",
        "bc"].includes(x));
  const orUnion = targetsJoinedByOr(matchedTargets, tokens);
  const holdsTarget = (clientId, t) =>
    clientEdges.some((e) => e.source === clientId && e.target === t.id);
  const allClientIds = [...new Set(clientEdges.map((e) => e.source))];
  // Two-target versus asks ("total users in Seattle vs Calgary,
  // what is the difference?", Hinglish "Seattle aur Calgary ke
  // users mein kitna farak hai?") want each side's total and the
  // gap; before this the two targets ANDed and answered the empty
  // intersection (0 clients, 0 users) as if no client sat in either
  // place. Mention order decides which side is named first.
  if (matchedTargets.length === 2 && footprintMetrics.length
    && (has("vs", "versus", "difference"))
    && !hasExclusionIntent(tokens)
    && !qualifierState(qualifierTokensFor(tokens, cleanQ))) {
    const mentionAt = (t) => Math.min(...targetTokensOf(t)
      .map((x) => tokens.indexOf(x)).filter((i) => i >= 0));
    const sides = [...matchedTargets]
      .sort((a, b) => mentionAt(a) - mentionAt(b))
      .map((t) => ({
        target: t,
        clientIds: allClientIds.filter((id) => holdsTarget(id, t))
      }));
    const footprintOf = (clientId) => {
      const node = nodes.find((n) => n?.id === clientId);
      for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) return {
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, ""))
        };
      }
      return { users: 0, devices: 0 };
    };
    const sentences = footprintMetrics.map((metric) => {
      const totals = sides.map((s) => s.clientIds
        .reduce((acc, id) => acc + footprintOf(id)[metric], 0));
      const sidePart = sides.map((s, i) =>
        `${s.target.label} ${totals[i]} (${s.clientIds.length} client${s.clientIds.length === 1 ? "" : "s"}${s.clientIds.length ? `: ${s.clientIds.map((id) => `${labelById.get(id) || id} ${footprintOf(id)[metric]}`).join("; ")}` : ""})`)
        .join(", ");
      const gap = totals[0] - totals[1];
      const verdict = gap === 0
        ? `no difference, both hold ${totals[0]} ${metric}`
        : `${sides[gap > 0 ? 0 : 1].target.label} has ${Math.abs(gap)} more ${metric} than ${sides[gap > 0 ? 1 : 0].target.label} (${Math.max(...totals)} vs ${Math.min(...totals)})`;
      return `Total ${metric}: ${sidePart}. Difference: ${verdict}.`;
    });
    const unionLabels = [...new Set(sides.flatMap((s) => s.clientIds))]
      .map((id) => labelById.get(id) || id).sort();
    return {
      targetIds: sides.map((s) => s.target.id),
      types: [...new Set(sides.map((s) => s.target.type))],
      clientIds: unionLabels.map((l) => l.split(" ")[0]),
      excludedIds: [],
      unionTargets: true,
      negatedTargetIds: [],
      excludedPersonId: null,
      excludedState: null,
      unknownIds: [],
      notInTargetIds: [],
      state: null,
      text: sentences.join(" ")
    };
  }
  let clientIds = allClientIds.filter((clientId) => orUnion
    ? matchedTargets.some((t) => holdsTarget(clientId, t))
    : matchedTargets.every((t) => holdsTarget(clientId, t)));
  // Exclusion resolves from the marker side only, so the target name
  // itself ("except Seattle" = complement) is never read as a client
  // exclusion, and a named client/person is never read as negation.
  let excluded = [];
  let unknownIds = [];
  let excludedPerson = null;
  if (hasExclusionIntent(tokens)) {
    const side = exclusionSideTokens(tokens, cleanQ);
    const sideIds = explicitIds.filter((id) => side.includes(id.toLowerCase()));
    excluded = resolveExcludedClients(nodes, side, sideIds);
    unknownIds = findUnknownExclusions(nodes, side, sideIds, excluded);
    if (!excluded.length && !unknownIds.length) {
      excludedPerson = resolveExcludedPerson(nodes, edges, side);
      if (excludedPerson) excluded = excludedPerson.clients;
    }
  }
  const clientExclusion = excluded.length > 0 || unknownIds.length > 0;
  // Two-target exclusion scope (English marker form): a target named
  // outside the marker is the base set, a target named on the
  // exclusion side leaves that set ("clients running ARCH-02 except
  // those in Seattle" = ARCH-02 clients minus Seattle, CL-002 +
  // CL-006). Before this both targets ANDed and the whole AND
  // negated, listing 9 clients -- exactly the group asked to leave
  // out, plus everyone else. Hinglish alawa form keeps the old
  // reading (base and excluded both sit before the marker).
  const englishMarker = hasExclusionIntent(tokens)
    && !/\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
  const hinglishMarker = hasExclusionIntent(tokens)
    && /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
  const outsideTokens = englishMarker
    ? exclusionOutsideTokens(tokens, cleanQ) : tokens;
  let baseTargets = englishMarker
    ? matchedTargets.filter((t) =>
      targetTokensOf(t).some((x) => outsideTokens.includes(x)))
    : matchedTargets;
  let excludedTargets = englishMarker
    ? matchedTargets.filter((t) =>
      targetTokensOf(t).some((x) => sideTokens.includes(x)))
    : [];
  // Hinglish two-target scope: base and excluded group both sit
  // before the marker ("ARCH-02 wale clients Seattle walon ke
  // alawa"), the excluded target named last, right before the
  // marker. Before this both targets ANDed and the whole AND
  // negated, listing 9 clients. A single target before the marker
  // ("Seattle walon ke alawa sab clients") stays the plain
  // complement: no base target sits before it.
  // Hinglish roster complement with several targets ("Seattle aur
  // Portland ke alawa sab clients"): "all" after the marker names
  // every client minus the named groups (union), so the last
  // target is not a scoped exclusion from the first.
  const hinglishRosterComplement = hinglishMarker
    && matchedTargets.length > 1
    && tokens.indexOf("all") > tokens.findIndex((t) =>
      ["besides", "except", "without"].includes(t));
  if (hinglishMarker && matchedTargets.length > 1
    && !hinglishRosterComplement) {
    const lastPosOf = (t) => Math.max(...targetTokensOf(t)
      .map((x) => sideTokens.lastIndexOf(x)));
    const excludedAt = Math.max(...matchedTargets.map(lastPosOf));
    const hinglishBase = matchedTargets.filter((t) => lastPosOf(t) < excludedAt);
    if (hinglishBase.length) {
      baseTargets = hinglishBase;
      excludedTargets = matchedTargets.filter((t) => lastPosOf(t) === excludedAt);
    }
  }
  const scopedGroup = baseTargets.length > 0 && excludedTargets.length > 0
    && (englishMarker || hinglishMarker);
  if (scopedGroup) {
    clientIds = allClientIds.filter((clientId) =>
      baseTargets.every((t) => holdsTarget(clientId, t)));
  }
  // Exclusion-side-only targets ("clients except Seattle and
  // Portland", Hinglish "... ke alawa sab clients"): the excluded
  // group is the UNION of the named targets, so the complement
  // below leaves out both. Complementing the AND listed all 10,
  // including the very clients asked to leave out.
  const exceptUnion = (englishMarker && !baseTargets.length
      && excludedTargets.length > 1)
    || hinglishRosterComplement;
  if (exceptUnion) {
    const group = hinglishRosterComplement
      ? matchedTargets : excludedTargets;
    clientIds = allClientIds.filter((clientId) =>
      group.some((t) => holdsTarget(clientId, t)));
  }
  // Person+target roster complement ("clients except those managed
  // by Lucia in Seattle", Hinglish "sab clients Lucia ke Seattle
  // wale clients ke alawa"): the excluded group is that person's
  // clients inside the named target, subtracted from every client.
  // The person path yields this form; without it the answer listed
  // Lucia's non-Seattle clients. "Clients in Seattle except those
  // managed by Lucia" keeps the target-minus-person reading: there
  // the target sits outside the marker.
  let personComplement = null;
  if (excludedPerson && hasExclusionIntent(tokens)) {
    const sideTargets = matchedTargets.filter((t) =>
      targetTokensOf(t).some((x) => sideTokens.includes(x)));
    const outsideTargets = englishMarker ? matchedTargets.filter((t) =>
      targetTokensOf(t).some((x) => outsideTokens.includes(x))) : [];
    const personParts = excludedPerson.label.toLowerCase()
      .split(/[^a-z0-9-]+/).filter(Boolean);
    const personAt = tokens.findIndex((t) => personParts.includes(t));
    const rosterPrefix = personAt > 0 && tokens.slice(0, personAt)
      .some((t) => ["all", "clients", "client"].includes(t));
    if (sideTargets.length && !outsideTargets.length
      && (englishMarker || rosterPrefix)) {
      personComplement = { person: excludedPerson, targets: sideTargets };
      clientIds = nodes
        .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
        .map((n) => n.id);
      excluded = excludedPerson.clients.filter((c) =>
        sideTargets.every((t) => edges.some((e) =>
          e?.type === t.type && e?.source === c.id && e?.target === t.id)));
    }
  }
  // An exclusion marker with no client/person/unknown resolved names
  // the target group itself ("except those in Seattle", "other than
  // those running ARCH-02", Hinglish "Seattle walon ke alawa"), so
  // the answer is the complement, whichever marker word was used.
  // A state group on the side ("in Seattle except stale ones")
  // subtracts inside the base set instead of negating it.
  // Per-target negation ("clients not in Seattle and not running
  // ARCH-02", "in Seattle but not running ARCH-02", "neither in
  // Seattle nor running ARCH-02") filters each target on its own;
  // the old single boolean complemented the whole AND and listed
  // the group asked to leave out. It composes with a named-client
  // or state-group exclusion after it.
  const negIds = (!scopedGroup && !personComplement)
    ? negatedTargetIds(matchedTargets, tokens) : new Set();
  if (negIds.size) {
    clientIds = allClientIds.filter((clientId) =>
      matchedTargets.every((t) => {
        const held = clientEdges.some((e) =>
          e.source === clientId && e.target === t.id);
        return negIds.has(t.id) ? !held : held;
      }));
  }
  // A negated state qualifier ("clients in Seattle not stale",
  // "clients in Metro Vancouver not missing info") negates the
  // state, not the target: complementing the target set listed the
  // non-Seattle stale clients. Only an exclusion marker still
  // complements the target when a negated state is present.
  // Verified/flagged join the target qualifier too ("clients in
  // Seattle verified", "clients in Seattle not verified"): before,
  // verified was dropped from the wording and the not-form
  // complemented the target, listing everyone outside Seattle.
  const stateQualifier = qualifierState(qualifierTokensFor(tokens, cleanQ), true);
  const window = verifiedWindowAsk(tokens);
  const negated = !negIds.size && !clientExclusion && !scopedGroup
    && !stateGroup && !personComplement && !window
    && (hasExclusionIntent(tokens)
      || (!/(^|[&|])not-/.test(stateQualifier || "")
        && has("not", "no", "without", "outside")));
  if (negated) clientIds = allClientIds.filter((id) => !clientIds.includes(id));
  // A well-known compliance standard no client is recorded under
  // beside a named target ("Seattle HIPAA clients", "GDPR
  // clients in Seattle") filters that target list to none, said
  // scoped; before, the standard word was dropped and the whole
  // target list answered as if it matched.
  const unknownComplianceTerm = !negated && !clientExclusion
    && !matchedTargets.some((t) => t.type === "SUBJECT_TO")
    ? (has("soc") ? "SOC 2" : has("iso") ? "ISO 27001"
      : ([["hipaa", "HIPAA"], ["gdpr", "GDPR"], ["nist", "NIST"],
        ["cmmc", "CMMC"], ["fedramp", "FedRAMP"],
        ["hitrust", "HITRUST"], ["ccpa", "CCPA"], ["sox", "SOX"]]
        .find(([token]) => tokens.includes(token)) || [])[1] || null)
    : null;
  const targetCount = clientIds.length;
  if (unknownComplianceTerm) clientIds = [];
  const heldExcluded = excluded.filter((c) => clientIds.includes(c.id));
  const notInTarget = excludedPerson ? []
    : excluded.filter((c) => !clientIds.includes(c.id));
  if (clientExclusion) {
    const excludedIdSet = new Set(excluded.map((c) => c.id));
    clientIds = clientIds.filter((id) => !excludedIdSet.has(id));
  }
  // Group subtractions name the group in prose, never its client
  // IDs (the complement convention): the removed IDs ride in the
  // structured excludedIds only.
  const groupExcludedIds = [];
  if (scopedGroup) {
    // Several excluded groups leave together (union): "running
    // ARCH-02 except those in Seattle and Portland" drops both
    // cities' clients from the base, not only clients in both.
    const removed = clientIds.filter((clientId) =>
      excludedTargets.some((t) => holdsTarget(clientId, t)));
    groupExcludedIds.push(...removed);
    clientIds = clientIds.filter((id) => !removed.includes(id));
  }
  if (stateGroup) {
    const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    const removed = clientIds.filter((id) =>
      clientInStateGroup(stateGroup.state, byId.get(id)));
    groupExcludedIds.push(...removed);
    clientIds = clientIds.filter((id) => !removed.includes(id));
  }
  const state = stateQualifier;
  const totalForTargets = clientIds.length;
  if (state || window) {
    const byId = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
    clientIds = clientIds.filter((id) =>
      (!state || clientInStateGroup(state, byId.get(id)))
      && (!window || inVerifiedWindow(window, byId.get(id))));
  }
  const labels = clientIds
    .map((id) => labelById.get(id) || id)
    .sort();
  const phraseTargets = personComplement
    ? personComplement.targets
    : scopedGroup ? baseTargets : matchedTargets;
  const targetPhrase = (negIds.size && phraseTargets === matchedTargets)
    ? targetPhraseFor(phraseTargets, negIds)
    : phraseTargets
      .map((t) => `${REL_PHRASE[t.type]} ${t.label}`)
      .join(orUnion || exceptUnion ? " or " : " and ");
  const besidesPart = personComplement
    ? ""
    : excludedPerson && heldExcluded.length
      ? ` besides ${excludedPerson.label}'s clients`
      : heldExcluded.length
        ? ` besides ${heldExcluded.map((c) => c.label).join(" and ")}`
        : "";
  const exceptPart = [
    personComplement
      ? `except those ${personComplement.person.role === "managed"
        ? "managed by" : "tech-led by"} ${personComplement.person.label} ${targetPhrase}`
      : "",
    scopedGroup && !personComplement
      ? `except those ${excludedTargets
        .map((t) => `${REL_PHRASE[t.type]} ${t.label}`).join(" and ")}`
      : "",
    stateGroup ? `except ${stateGroup.phrase}` : ""
  ].filter(Boolean).join(" ");
  const stateLabel = stateGroupLabel(state);
  const windowPart = window ? ` ${verifiedWindowLabel(window)}` : "";
  const subject = personComplement
    ? `${state ? `${stateLabel[0].toUpperCase()}${stateLabel.slice(1)} clients` : "Clients"} ${exceptPart}${windowPart}`
    : `${state ? `${stateLabel[0].toUpperCase()}${stateLabel.slice(1)} clients` : "Clients"} ${negated ? "not " : ""}${targetPhrase}${unknownComplianceTerm ? ` subject to ${unknownComplianceTerm}` : ""}${besidesPart}${exceptPart ? ` ${exceptPart}` : ""}${windowPart}`;
  // Percentage ask scoped to this target set ("what percentage
  // of clients in Seattle are stale?"): share of the target list
  // in that state, ahead of the count it came from.
  const countPart = unknownComplianceTerm
    ? `0 of ${targetCount}`
    : (state || window) && bareShareAsk
    ? `${sharePercent(labels.length, totalForTargets)}, ${labels.length} of ${totalForTargets}`
    : !state && !window && !footprintMetrics.length
      && bareShareAsk
      && !heldExcluded.length && !exceptPart
      // Plain target share ("what percentage of clients are in
      // Seattle?"): share of the whole roster, stated up front;
      // before, only the count and list answered.
      ? `${sharePercent(labels.length, allClientIds.length)}, ${labels.length} of ${allClientIds.length}`
    : state || window || heldExcluded.length || exceptPart
      ? `${labels.length} of ${(state || window) ? totalForTargets : targetCount}`
      : `${labels.length}`;
  const notes = [];
  if (unknownIds.length) {
    notes.push(`No client ${unknownIds.join(" or ")} is recorded, so nothing was excluded for that name.`);
  }
  if (notInTarget.length) {
    notes.push(`${notInTarget.map((c) => c.label).join(" and ")} ${notInTarget.length === 1 ? "is" : "are"} not among the clients ${targetPhrase}${heldExcluded.length ? "" : ", so nothing was excluded"}.`);
  }
  if (personComplement && !heldExcluded.length) {
    notes.push(`No clients ${personComplement.person.role === "managed" ? "managed by" : "tech-led by"} ${personComplement.person.label} are ${targetPhrase}, so nothing was excluded.`);
  } else if (exceptPart && !groupExcludedIds.length && !personComplement) {
    notes.push(`No clients ${targetPhrase} are in that excluded group, so nothing was excluded for it.`);
  }
  const listPart = labels.length
    ? `${subject} (${countPart}): ${labels.join("; ")}.`
    : `${subject} (${countPart}): none.`;
  // Footprint figure for this target set: total by default when a
  // metric is named, average/median when asked, and the share of
  // the whole roster's metric on a percentage/share ask with no
  // state qualifier (a state percentage already answered above as
  // the share of this list in that state).
  let footprintPart = "";
  if (footprintMetrics.length) {
    const footprintOf = (clientId) => {
      const node = nodes.find((n) => n?.id === clientId);
      for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
        const m = String(f?.text || f || "")
          .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
        if (m) return {
          users: Number(m[1].replace(/,/g, "")),
          devices: Number(m[2].replace(/,/g, ""))
        };
      }
      return { users: 0, devices: 0 };
    };
    const wantsAverage = has("average", "mean");
    const wantsMedian = has("median");
    // A state qualifier no longer suppresses the metric slice:
    // "Seattle stale devices share" / "healthcare flagged users
    // share" ask for devices/users share, and the count
    // percentage above only says how many of the list sit in
    // that state. Mirror the region and sites forms.
    const wantsShare = wantsPercentageAsk(tokens) || has("share");
    footprintPart = footprintMetrics.map((metric) => {
      const values = clientIds.map((id) => footprintOf(id)[metric]);
      const sum = values.reduce((acc, v) => acc + v, 0);
      const breakdown = clientIds.length
        ? ` (${clientIds.map((id) => `${labelById.get(id) || id} ${footprintOf(id)[metric]}`).join("; ")})`
        : "";
      const parts = [];
      if (wantsShare) {
        const rosterTotal = allClientIds
          .reduce((acc, id) => acc + footprintOf(id)[metric], 0);
        parts.push(` That is ${sharePercent(sum, rosterTotal)} of all ${metric} (${sum} of ${rosterTotal} ${metric} across ${allClientIds.length} clients)${breakdown}.`);
      }
      if (wantsAverage || wantsMedian) {
        if (!clientIds.length) {
          parts.push(` No ${wantsAverage ? "average" : "median"} ${metric} to report across those 0 clients: none in that set.`);
        } else {
          const sorted = [...values].sort((a, b) => a - b);
          const average = (Math.round((sum / clientIds.length) * 10) / 10).toFixed(1);
          const median = clientIds.length % 2
            ? sorted[(clientIds.length - 1) / 2]
            : (sorted[clientIds.length / 2 - 1] + sorted[clientIds.length / 2]) / 2;
          const stat = wantsAverage && wantsMedian
            ? `Average ${metric} across those ${clientIds.length} clients: ${average} per client, median ${median}`
            : wantsAverage
              ? `Average ${metric} across those ${clientIds.length} clients: ${average} per client`
              : `Median ${metric} across those ${clientIds.length} clients: ${median} per client`;
          parts.push(` ${stat} (${sum} ${metric} total${breakdown ? `; ${breakdown.slice(2, -1)}` : ""}).`
            + benchmarkSubsetPart(clientIds.map((id) => ({ label: labelById.get(id) || id, value: footprintOf(id)[metric] })), metric, cleanQ));
        }
      }
      if (!wantsShare && !wantsAverage && !wantsMedian) {
        parts.push(` Total ${metric} across those ${clientIds.length} client${clientIds.length === 1 ? "" : "s"}: ${sum}${breakdown}.`);
      }
      return parts.join("");
    }).join("");
  }
  return {
    targetIds: matchedTargets.map((t) => t.id),
    types: [...new Set(matchedTargets.map((t) => t.type))],
    clientIds: labels.map((l) => l.split(" ")[0]),
    excludedIds: [...new Set([
      ...heldExcluded.map((c) => String(c.label).split(" ")[0]),
      ...groupExcludedIds.map((id) => String(labelById.get(id) || id).split(" ")[0])
    ])].sort(),
    excludedState: stateGroup ? stateGroup.state : null,
    excludedTargetIds: scopedGroup ? excludedTargets.map((t) => t.id) : [],
    unionTargets: Boolean(orUnion || exceptUnion),
    negatedTargetIds: [...negIds],
    excludedPersonId: excludedPerson ? excludedPerson.id : null,
    unknownIds,
    notInTargetIds: notInTarget.map((c) => String(c.label).split(" ")[0]),
    state,
    text: [...notes, `${listPart}${footprintPart}${superlativePartFor(clientIds)}${groupSuffixFor(clientIds)}`].join(" ")
  };
}

// Client asks naming a term no client edge carries used to fall into
// token noise: "which clients have HIPAA?" led with a decision-record
// card, "clients using Microsoft 365" matched nothing but that same
// card. Two honest direct forms: a well-known compliance standard that
// is not recorded answers none + the recorded standards; a product
// named only in a stack pattern's facts answers via the clients
// running that pattern, saying plainly no client record names it.
const KNOWN_COMPLIANCE_TERMS = [
  ["hipaa", "HIPAA"], ["gdpr", "GDPR"], ["nist", "NIST"],
  ["cmmc", "CMMC"], ["fedramp", "FedRAMP"], ["hitrust", "HITRUST"],
  ["ccpa", "CCPA"], ["sox", "SOX"]
];
function buildTermClientsAnswer(graph, cleanQ) {
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  if (!has("clients", "client", "records", "record")) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const clientIdsAll = [...new Set(edges
    .filter((e) => typeof e?.source === "string" && e.source.startsWith("client-"))
    .map((e) => e.source))];
  const recordedStandards = [...new Set(edges
    .filter((e) => e?.type === "SUBJECT_TO")
    .map((e) => labelById.get(e.target) || String(e.target)))].sort();
  let term = null;
  if (has("soc")) term = "SOC 2";
  else if (has("iso")) term = "ISO 27001";
  else {
    const hit = KNOWN_COMPLIANCE_TERMS.find(([token]) => tokens.includes(token));
    if (hit) term = hit[1];
  }
  if (term) {
    const recorded = recordedStandards.some((s) =>
      s.toLowerCase().includes(term.toLowerCase().split(" ")[0]));
    if (recorded) return null;
    return {
      term,
      kind: "compliance",
      clientIds: [],
      nodeIds: [],
      text: `No clients are recorded as subject to ${term} (0 of ${clientIdsAll.length}). Recorded compliance standards: ${recordedStandards.join("; ")}.`
    };
  }
  if ((has("microsoft") && has("365")) || has("m365")) {
    const patterns = nodes.filter((n) =>
      (Array.isArray(n?.facts) ? n.facts : []).some((f) =>
        String(f?.text || f?.label || f || "").includes("Microsoft 365")));
    const runners = [...new Set(edges
      .filter((e) => e?.type === "RUNS_STACK" && patterns.some((p) => p.id === e.target))
      .map((e) => e.source))];
    const labels = runners.map((id) => labelById.get(id) || id).sort();
    const patternPart = patterns.length
      ? ` It is mentioned in ${patterns.map((p) => labelById.get(p.id)).join("; ")}, run by ${labels.length} client${labels.length === 1 ? "" : "s"}${labels.length ? `: ${labels.join("; ")}` : ""}.`
      : " It is not mentioned in any stack pattern either.";
    return {
      term: "Microsoft 365",
      kind: "pattern-fact",
      clientIds: labels.map((l) => l.split(" ")[0]),
      nodeIds: patterns.map((p) => p.id),
      text: `No client record names Microsoft 365 directly.${patternPart}`
    };
  }
  return null;
}

// Sibling asks ("clients sharing a manager with CL-001", "which
// clients share a tech lead with CL-001?", "clients in the same city
// as CL-001", "which clients use the same stack as Rossi?", Hinglish
// "CL-001 ke manager ke aur clients kaun se hain?") want the OTHER
// clients holding the anchor client's relation target. Before this
// they answered only the anchor's own relation and trailed the
// matched-record line, never naming a sibling. A share/same/else
// trigger plus a relation noun plus a resolvable anchor client (by
// explicit ID or name) answers direct and exclusive from the edges;
// a stale/fresh/missing qualifier filters the siblings by evaluated
// state. Plain relation asks ("who manages Rossi?") carry no trigger
// and keep their own path.
// Sibling + exclusion ("which clients share a manager with CL-001
// except CL-005") wants the sibling set MINUS the named client;
// before this the two IDs read as a compare and the sibling list
// never appeared. The anchor ID sits outside the exclusion marker
// side, the excluded ID inside it; an unknown exclusion answers
// honest and lists every sibling.
function buildSiblingClientsAnswer(graph, cleanQ, evaluatedRecords = [], explicitIds = []) {
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  const exclusion = hasExclusionIntent(tokens);
  const side = exclusion ? exclusionSideTokens(tokens, cleanQ) : [];
  // Hinglish puts anchor and exclusion both before the marker
  // ("CL-001 ke manager ke aur clients CL-005 ke alawa", "... stale
  // walon ke alawa"): the first ID is the anchor, later IDs are the
  // exclusion. Reading every pre-marker ID as excluded left no
  // anchor, so the form fell into a two-ID compare or token noise.
  const hinglishMarker = exclusion
    && /\b(alawa|chhod|chhodkar|bina)\b/i.test(cleanQ);
  const excludedSideIds = hinglishMarker
    ? explicitIds.slice(1)
    : explicitIds.filter((id) => side.includes(id.toLowerCase()));
  const anchorIds = hinglishMarker
    ? explicitIds.slice(0, 1)
    : explicitIds.filter((id) => !excludedSideIds.includes(id));
  // State-group exclusion inside the sibling set ("share a manager
  // with CL-001 except stale ones"): that state group leaves the
  // sibling list. Before this the state word was ignored and the
  // stale siblings were listed as the answer.
  const stateGroup = exclusion ? detectStateGroupFor(side, cleanQ) : null;
  const explicitId = anchorIds[0] || null;
  // Hinglish "aur" is both "other" ("CL-001 ke manager ke aur
  // clients") and plain "and" ("CL-001 ka manager aur tech lead kaun
  // hai?"). Only the "aur clients / aur kaun se clients" adjacency is
  // the sibling form; bare "aur" listed sharing clients for a direct
  // manager+tech-lead question.
  const trigger = has("share", "shares", "sharing", "shared", "same", "else",
    "other", "others", "besides", "dusre", "doosre", "wahi")
    || (explicitId && /\baur (clients?|kaun)\b/i.test(cleanQ));
  if (!trigger) return null;
  const intents = [
    { type: "MANAGED_BY", noun: "a manager", when: has("manages", "manage", "managed", "manager") },
    { type: "TECH_LEAD", noun: "a tech lead", when: has("tech", "lead", "leads", "tech-lead") },
    { type: "LOCATED_IN", noun: has("city", "cities") ? "a city" : "a location", when: has("located", "location", "locations", "city", "cities", "where") },
    { type: "RUNS_STACK", noun: "a stack", when: has("stack", "stacks", "runs", "run") },
    { type: "IN_INDUSTRY", noun: "an industry", when: has("industry", "industries") },
    { type: "SERVED_BY", noun: "a provider", when: has("served", "serves", "provider") },
    { type: "SUBJECT_TO", noun: "a compliance standard", when: has("compliance", "standard", "standards", "framework", "frameworks", "subject", "governed") }
  ].filter((i) => i.when);
  if (!intents.length) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  // Target-group exclusion inside the sibling set ("share a manager
  // with CL-001 except those running ARCH-02 / in Seattle"): siblings
  // holding the named place/stack/industry/compliance target leave
  // the list. Before this only named clients and state groups left,
  // so the ARCH-02 sibling was listed as the answer. Hinglish names
  // the excluded group right before the marker, like the state form.
  const excludedTargets = exclusion
    ? matchClientTargets(nodes, edges, hinglishMarker ? side.slice(-4) : side)
    : [];
  const clientNodes = nodes.filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"));
  let anchors = [];
  if (anchorIds.length) {
    anchors = clientNodes
      .filter((n) => anchorIds.some((id) =>
        String(n.label || "").toUpperCase().startsWith(id)))
      .map((n) => ({ id: n.id, label: String(n.label || n.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  } else {
    const generic = new Set([
      "management", "engineering", "clinic", "hotel", "foundation",
      "manufacturing", "property", "medical", "wellness", "chartered",
      "accountants", "machining", "group"
    ]);
    const anchorTokens = tokens.filter((t) => !side.includes(t));
    anchors = clientNodes
      .filter((n) => String(n.label || "").toLowerCase()
        .split(/[^a-z0-9-]+/).filter(Boolean)
        .some((t) => t.length >= 4 && !generic.has(t) && !/^cl-\d+$/.test(t) && anchorTokens.includes(t)))
      .map((n) => ({ id: n.id, label: String(n.label || n.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    if (anchors.length > 3) anchors = [];
  }
  if (!anchors.length) return null;
  let excluded = [];
  let unknownIds = [];
  // Person-group exclusion inside the sibling set ("share a tech
  // lead with CL-001 except Lucia's clients", Hinglish "... Yuki ke
  // clients ke alawa"): that person's clients leave the sibling
  // list. Hinglish names the excluded group right before the
  // marker, so only a person named in the last few side tokens
  // counts there; a person named earlier is context, not exclusion.
  let excludedPerson = null;
  if (exclusion) {
    excluded = resolveExcludedClients(nodes, side, excludedSideIds)
      .filter((c) => !anchors.some((a) => a.id === c.id));
    unknownIds = findUnknownExclusions(nodes, side, excludedSideIds, excluded);
    if (!excluded.length && !unknownIds.length) {
      excludedPerson = resolveExcludedPerson(nodes, edges,
        hinglishMarker ? side.slice(-6) : side);
    }
  }
  const excludedPersonIds = new Set(
    (excludedPerson?.clients || []).map((c) => c.id));
  const state = qualifierState(qualifierTokensFor(tokens, cleanQ));
  const stateLabel = stateGroupLabel(state);
  const inState = (clientId) => {
    if (!state) return true;
    const ev = evaluatedRecords.find((r) => r.clientId === clientId);
    return clientInStateGroup(state, ev);
  };
  const targetIds = [];
  const siblingIds = new Set();
  const heldExcludedIds = new Set();
  const stateExcludedIds = new Set();
  const targetExcludedIds = new Set();
  const personExcludedIds = new Set();
  const sentences = [];
  if (unknownIds.length) {
    sentences.push(`No client ${unknownIds.join(" or ")} is recorded, so nothing was excluded for that name.`);
  }
  for (const anchor of anchors) {
    for (const intent of intents) {
      const targets = edges
        .filter((e) => e?.type === intent.type && e?.source === anchor.id)
        .map((e) => e.target);
      if (!targets.length) {
        sentences.push(`${anchor.label} has no ${intent.noun.replace(/^an? /, "")} recorded, so no clients share one with it.`);
        continue;
      }
      for (const targetId of targets) {
        targetIds.push(targetId);
        const targetLabel = labelById.get(targetId) || String(targetId);
        const allSiblings = [...new Set(edges
          .filter((e) => e?.type === intent.type && e?.target === targetId
            && !anchors.some((a) => a.id === e?.source)
            && typeof e?.source === "string" && e.source.startsWith("client-"))
          .map((e) => e.source))]
          .map((id) => ({ id, label: labelById.get(id) || id }))
          .sort((a, b) => a.label.localeCompare(b.label));
        const heldHere = excluded.filter((c) =>
          allSiblings.some((s) => s.id === c.id));
        for (const c of heldHere) heldExcludedIds.add(c.id);
        const inExcludedState = (s) => {
          if (!stateGroup) return false;
          const ev = evaluatedRecords.find((r) => r.clientId === s.id);
          return clientInStateGroup(stateGroup.state, ev);
        };
        const inExcludedTarget = (s) => excludedTargets.some((t) =>
          edges.some((e) => e?.type === t.type && e?.source === s.id
            && e?.target === t.id));
        for (const s of allSiblings) {
          if (excluded.some((c) => c.id === s.id)) continue;
          if (inExcludedState(s)) stateExcludedIds.add(s.id);
          else if (inExcludedTarget(s)) targetExcludedIds.add(s.id);
          else if (excludedPersonIds.has(s.id)) personExcludedIds.add(s.id);
        }
        const remaining = allSiblings.filter((s) =>
          !excluded.some((c) => c.id === s.id) && !inExcludedState(s)
          && !inExcludedTarget(s) && !excludedPersonIds.has(s.id));
        const siblings = remaining.filter((s) => inState(s.id));
        for (const s of siblings) siblingIds.add(String(s.label).split(" ")[0]);
        const besidesPart = [
          heldHere.length
            ? `besides ${heldHere.map((c) => c.label).join(" and ")}` : "",
          stateGroup ? `except ${stateGroup.phrase}` : "",
          excludedTargets.length
            ? `except those ${excludedTargets
              .map((t) => `${TARGET_REL_PHRASE[t.type]} ${t.label}`).join(" and ")}` : "",
          excludedPerson
            ? `except ${excludedPerson.label}'s clients` : ""
        ].filter(Boolean).join(" ");
        const besidesSuffix = besidesPart ? ` ${besidesPart}` : "";
        const subject = `Clients sharing ${intent.noun} with ${anchor.label} (${targetLabel})${besidesSuffix}`;
        if (!allSiblings.length) {
          sentences.push(`No other clients share ${intent.noun} with ${anchor.label} (${targetLabel}).`);
        } else if (!remaining.length) {
          sentences.push(`${subject} (0 of ${allSiblings.length}): none remain.`);
        } else if (state && !siblings.length) {
          // Percentage ask scoped to the sibling set ("what
          // percentage of clients sharing a manager with CL-001 are
          // complete?"): share of the siblings, not the roster.
          const share = wantsPercentageAsk(tokens)
            ? ` (${sharePercent(0, remaining.length)} of ${remaining.length})` : "";
          sentences.push(`${subject}: ${remaining.length}, none ${stateLabel}${share}.`);
        } else if (state) {
          const share = wantsPercentageAsk(tokens)
            ? ` (${sharePercent(siblings.length, remaining.length)} of ${remaining.length})` : "";
          sentences.push(`${subject}: ${remaining.length}, ${siblings.length} ${stateLabel}${share}: ${siblings.map((s) => s.label).join("; ")}.`);
        } else if (heldHere.length || stateGroup || excludedTargets.length
          || excludedPerson) {
          sentences.push(`${subject} (${siblings.length} of ${allSiblings.length}): ${siblings.map((s) => s.label).join("; ")}.`);
        } else {
          sentences.push(`${subject} (${siblings.length}): ${siblings.map((s) => s.label).join("; ")}.`);
        }
      }
    }
  }
  const heldExcluded = excluded.filter((c) => heldExcludedIds.has(c.id));
  const notSibling = excluded.filter((c) => !heldExcludedIds.has(c.id));
  if (stateGroup && !stateExcludedIds.size) {
    sentences.unshift(`No clients sharing with ${anchors.map((a) => a.label).join(" and ")} are in that excluded group, so nothing was excluded for it.`);
  }
  if (excludedTargets.length && !targetExcludedIds.size) {
    sentences.unshift(`No clients sharing with ${anchors.map((a) => a.label).join(" and ")} are ${excludedTargets.map((t) => `${TARGET_REL_PHRASE[t.type]} ${t.label}`).join(" and ")}, so nothing was excluded for that group.`);
  }
  if (excludedPerson && !personExcludedIds.size) {
    sentences.unshift(`None of ${excludedPerson.label}'s clients are among the clients sharing with ${anchors.map((a) => a.label).join(" and ")}, so nothing was excluded for that group.`);
  }
  if (notSibling.length) {
    sentences.unshift(`${notSibling.map((c) => c.label).join(" and ")} ${notSibling.length === 1 ? "is" : "are"} not among the clients sharing with ${anchors.map((a) => a.label).join(" and ")}${heldExcluded.length ? "" : ", so nothing was excluded"}.`);
  }
  return {
    anchorIds: anchors.map((a) => String(a.label).split(" ")[0]),
    types: intents.map((i) => i.type),
    clientIds: [...siblingIds].sort(),
    excludedIds: [...new Set([
      ...heldExcluded.map((c) => String(c.label).split(" ")[0]),
      ...[...stateExcludedIds, ...targetExcludedIds, ...personExcludedIds]
        .map((id) => String(labelById.get(id) || id).split(" ")[0])
    ])].sort(),
    excludedState: stateGroup ? stateGroup.state : null,
    excludedTargetIds: excludedTargets.map((t) => t.id),
    excludedPersonId: excludedPerson ? excludedPerson.id : null,
    unknownIds,
    notSiblingIds: notSibling.map((c) => String(c.label).split(" ")[0]),
    state,
    nodeIds: [...new Set(targetIds)],
    text: sentences.join(" ")
  };
}

// Two-group compare asks ("how many more devices does tier 2
// have than tier 3?", "compare tier 2 and tier 3 by users and
// devices", "tier 2 vs tier 3 devices", "how many more users
// do BC clients have than Alberta clients?") want both groups'
// totals and the difference stated, not one side's roster or
// the union list. Before this, the tier form answered only the
// first tier (or matched-record noise) and the region
// difference form merged both regions into one total. Region
// bare-compare keeps its aggregate side-by-side path; only
// region difference forms claim here. A region with no clients
// answers honestly as zero, never silently dropped. The same
// shape covers industry vs industry and status vs status
// ("how many more devices do healthcare clients have than
// manufacturing clients?", "compare active and at-risk
// clients by devices"): before, the industry form intersected
// both industries into zero clients and the status form
// answered only the first side. Maturity score vs maturity
// score ("how many more devices do maturity 2 clients have
// than maturity 4 clients?") is the same shape: before, only
// the first score's roster answered. Stack vs stack ("how
// many more devices do ARCH-02 clients have than ARCH-01
// clients?", "compare Appliance Continuity and Harbour
// Standard clients by users") is the same shape: before,
// both stacks intersected into zero clients. Compliance vs
// compliance ("how many more devices do BC PIPA clients have
// than PIPEDA clients?", "compare PCI DSS and cyber
// insurance clients by users") is the same shape: before,
// both labels intersected into zero clients. Manager vs
// manager stays with the existing person-compare path.
function buildGroupCompareAnswer(graph, cleanQ, explicitIds = []) {
  if (explicitIds.length) return null;
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  if (hasExclusionIntent(tokens)) return null;
  const lower = ` ${cleanQ.toLowerCase()} `;
  const compareWord = has("vs", "versus", "compare", "comparing",
    "difference", "gap");
  const differenceWord = has("difference", "gap")
    || (has("more", "fewer", "less", "most", "fewest")
      && has("than", "or", "many"));
  if (!compareWord && !differenceWord) return null;

  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const placeOf = new Map();
  const industryOf = new Map();
  const stackOf = new Map();
  const complianceOf = new Map();
  for (const e of edges) {
    if (e?.type === "LOCATED_IN") placeOf.set(e.source, labelById.get(e.target) || "");
    if (e?.type === "IN_INDUSTRY") industryOf.set(e.source, labelById.get(e.target) || "");
    if (e?.type === "RUNS_STACK") stackOf.set(e.source, labelById.get(e.target) || "");
    if (e?.type === "SUBJECT_TO") {
      const label = labelById.get(e.target) || "";
      if (label) complianceOf.set(e.source,
        [...(complianceOf.get(e.source) || []), label]);
    }
  }
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
    .map((n) => {
      const row = {
        id: n.id, label: String(n.label || n.id),
        place: placeOf.get(n.id) || "",
        industry: industryOf.get(n.id) || "",
        stack: stackOf.get(n.id) || "",
        compliance: complianceOf.get(n.id) || []
      };
      // "Decision Record DR-ARCH-02: Appliance Continuity"
      const stackMatch = row.stack.match(/(ARCH-\d+):\s*(.+)$/i);
      if (stackMatch) {
        row.stackCode = stackMatch[1].toUpperCase();
        row.stackName = stackMatch[2].trim();
      }
      row.shortId = row.label.split(" ")[0].toUpperCase();
      row.region = (row.place.match(/,\s*([A-Z]{2})$/) || [])[1] || "";
      for (const f of Array.isArray(n.facts) ? n.facts : []) {
        const text = String(f?.text || "");
        const tier = text.match(/Tier\s+(\d+)\s*\(([^)]+)\)/);
        if (tier) { row.tier = Number(tier[1]); row.tierName = tier[2]; }
        const status = text.match(/status:\s*([^,]+),\s*maturity score\s+(\d+)\/5/i);
        if (status) { row.status = status[1].trim(); row.maturity = Number(status[2]); }
        const foot = text.match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices across\s+(\d+)\s+site/);
        if (foot) {
          row.users = Number(foot[1].replace(/,/g, ""));
          row.devices = Number(foot[2].replace(/,/g, ""));
          row.sites = Number(foot[3]);
        }
      }
      return row;
    })
    .filter((r) => r.tier !== undefined && r.users !== undefined)
    .sort((a, b) => a.shortId.localeCompare(b.shortId));
  if (!rows.length) return null;

  // Two distinct tier numbers, in the order named.
  const tierNums = [...new Set(
    [...lower.matchAll(/\btier[-\s]?(\d+)\b/g)].map((m) => Number(m[1])))];
  const REGION_DEFS = [
    { words: ["bc"], label: "BC", codes: ["BC"] },
    { words: ["alberta", "ab"], label: "Alberta (AB)", codes: ["AB"] },
    { words: ["ontario", "on"], label: "Ontario (ON)", codes: ["ON"] },
    { words: ["canada", "canadian"], label: "Canada", codes: ["BC", "AB", "ON", "MB", "SK", "QC"] },
    { words: ["usa", "america", "american"], label: "USA", codes: ["WA", "OR", "CA", "NY", "TX"] }
  ];
  const regions = REGION_DEFS
    .map((d) => ({ ...d, at: Math.min(...d.words.map((w) => {
      const i = tokens.indexOf(w);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    })) }))
    .filter((d) => d.at !== Number.MAX_SAFE_INTEGER)
    .sort((a, b) => a.at - b.at);

  // Two distinct maturity scores, in the order named. The
  // second score may be bare ("maturity 2 or 3").
  const maturityNums = [...new Set([
    ...[...lower.matchAll(/\bmaturity(?:\s+score)?\s*[- ]?(\d)(?:\/5)?\b/g)]
      .map((m) => Number(m[1])),
    ...[...lower.matchAll(/\bmaturity(?:\s+score)?\s*[- ]?\d(?:\/5)?\s+(?:vs|versus|or|and|than)\s+(\d)(?:\/5)?\b/g)]
      .map((m) => Number(m[1]))
  ])];

  let sides = null;
  if (maturityNums.length === 2 && !tierNums.length) {
    sides = maturityNums.map((m) => ({
      label: `Maturity ${m}/5 clients`,
      members: rows.filter((r) => r.maturity === m)
    }));
  } else if (tierNums.length === 2) {
    sides = tierNums.map((t) => {
      const members = rows.filter((r) => r.tier === t);
      return {
        label: `Tier ${t}${members[0]?.tierName ? ` (${members[0].tierName})` : ""}`,
        members
      };
    });
  } else if (regions.length === 2 && differenceWord && !tierNums.length) {
    sides = regions.map((d) => ({
      label: d.label,
      members: rows.filter((r) => d.codes.includes(r.region))
    }));
  }
  if (!sides && !tierNums.length && !maturityNums.length) {
    // Stack groups, derived from RUNS_STACK labels. A stack is
    // named by its code ("ARCH-02") or its full name
    // ("Appliance Continuity"), in the order named.
    const stacks = [...new Map(rows.filter((r) => r.stackCode)
      .map((r) => [r.stackCode, r])).values()]
      .map((r) => {
        const codeAt = lower.search(new RegExp(
          `\\b${r.stackCode.replace("-", "[- ]?")}\\b`, "i"));
        const nameAt = lower.indexOf(r.stackName.toLowerCase());
        const at = Math.min(...[codeAt, nameAt]
          .filter((i) => i >= 0), Number.MAX_SAFE_INTEGER);
        return { code: r.stackCode, name: r.stackName, at };
      })
      .filter((s) => s.at !== Number.MAX_SAFE_INTEGER)
      .sort((a, b) => a.at - b.at);
    if (stacks.length === 2) {
      sides = stacks.map((s) => ({
        label: `${s.code} (${s.name}) clients`,
        members: rows.filter((r) => r.stackCode === s.code)
      }));
    }
  }
  if (!sides && !tierNums.length && !maturityNums.length) {
    // Compliance groups, derived from SUBJECT_TO labels. A
    // label is named by its full text, any two-word phrase
    // from it ("BC PIPA", "PCI DSS", "cyber insurance",
    // "health privacy"), or a distinctive head word of 4+
    // letters ("PIPEDA", "cyber") — never a bare short head
    // like "BC", which is a region. A client can sit in both
    // groups; each side still totals its own members.
    const labels = [...new Set(rows.flatMap((r) => r.compliance))];
    const named = labels
      .map((label) => {
        const words = label.toLowerCase().split(/[^a-z0-9-]+/)
          .filter(Boolean);
        const phrases = [label.toLowerCase(),
          ...words.slice(0, -1).map((w, i) => `${w} ${words[i + 1]}`),
          ...(words[0]?.length >= 4 ? [words[0]] : [])];
        const at = Math.min(...phrases.map((p) => {
          const i = lower.search(new RegExp(
            `(?<![a-z0-9-])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9-])`));
          return i < 0 ? Number.MAX_SAFE_INTEGER : i;
        }));
        return { label, at };
      })
      .filter((g) => g.at !== Number.MAX_SAFE_INTEGER)
      .sort((a, b) => a.at - b.at);
    if (named.length === 2) {
      sides = named.map((g) => ({
        label: `${g.label} clients`,
        members: rows.filter((r) => r.compliance.includes(g.label))
      }));
    }
  }
  if (!sides && !tierNums.length) {
    // Industry / status groups, derived from the data so new
    // values need no code change. A group is named when one of
    // its distinctive words (label words minus fillers) appears.
    const FILLER = new Set(["and", "of", "the", "or"]);
    const namedGroups = (key, suffix) => {
      const labels = [...new Set(rows.map((r) => r[key]).filter(Boolean))];
      return labels
        .map((label) => {
          const words = label.toLowerCase().split(/[^a-z0-9-]+/)
            .filter((w) => w && !FILLER.has(w));
          // Industry labels share tail words with client names
          // ("Property Management", "Engineering"), so only the
          // head word names an industry; status words are all
          // distinctive.
          const matchWords = key === "status" ? words : [words[0]];
          const at = Math.min(...matchWords.map((w) => {
            const i = tokens.indexOf(w);
            return i < 0 ? Number.MAX_SAFE_INTEGER : i;
          }));
          return { label: label + suffix, value: label, at };
        })
        .filter((g) => g.at !== Number.MAX_SAFE_INTEGER)
        .sort((a, b) => a.at - b.at);
    };
    // Manager-vs-manager stays with the existing person-compare
    // path; only industry and status groups claim here.
    for (const [key, suffix] of [["industry", " clients"],
      ["status", " clients"]]) {
      const groups = namedGroups(key, suffix);
      if (groups.length === 2) {
        sides = groups.map((g) => ({
          label: g.label,
          members: rows.filter((r) => r[key] === g.value)
        }));
        break;
      }
    }
  }
  if (!sides) return null;

  const totals = sides.map((s) => ({
    label: s.label,
    members: s.members,
    clients: s.members.length,
    users: s.members.reduce((a, r) => a + r.users, 0),
    devices: s.members.reduce((a, r) => a + r.devices, 0),
    sites: s.members.reduce((a, r) => a + r.sites, 0)
  }));
  const ratioAsk = has("per") && has("user", "users", "device", "devices");
  const asked = ["users", "devices", "sites", "clients"]
    .filter((m) => tokens.includes(m) || tokens.includes(m.slice(0, -1)));
  const metrics = ratioAsk ? [] : (asked.length ? asked : ["clients", "users", "devices", "sites"]);
  const [a, b] = totals;
  const parts = [];
  for (const m of metrics) {
    const diff = a[m] - b[m];
    const winner = diff > 0 ? a.label : b.label;
    parts.push(diff === 0
      ? `${a.label} and ${b.label} are tied on ${m} (${a[m]} each).`
      : `${winner} ${winner.endsWith(" clients") ? "have" : "has"} ${Math.abs(diff)} more ${Math.abs(diff) === 1 ? m.slice(0, -1) : m} than ${diff > 0 ? b.label : a.label} (${a.label} ${a[m]} vs ${b.label} ${b[m]}).`);
  }
  if (ratioAsk) {
    const ratioOf = (t) => t.users ? t.devices / t.users : 0;
    const ra = ratioOf(a), rb = ratioOf(b);
    const fmt = (x) => x.toFixed(2);
    parts.push(ra === rb
      ? `${a.label} and ${b.label} are tied on devices per user (${fmt(ra)} each).`
      : `${ra > rb ? a.label : b.label} has more devices per user (${a.label} ${fmt(ra)} = ${a.devices}/${a.users} vs ${b.label} ${fmt(rb)} = ${b.devices}/${b.users}; difference ${fmt(Math.abs(ra - rb))}).`);
  }
  for (const t of totals) {
    parts.push(t.members.length
      ? `${t.label}: ${t.clients} clients, ${t.users} users, ${t.devices} devices, ${t.sites} sites (${t.members.map((r) => r.label).join("; ")}).`
      : `${t.label}: no clients in the synthetic demo (0 clients, 0 users, 0 devices, 0 sites).`);
  }
  return {
    text: parts.join(" "),
    clientIds: totals.flatMap((t) => t.members.map((r) => r.id)),
    nodeIds: totals.flatMap((t) => t.members.map((r) => r.id))
  };
}

// Client-profile asks read the profile facts every client node
// carries (Tier N (name), status, maturity score X/5, footprint
// sites, contract start/end). Before this, "tier 2 clients",
// "maturity score 4 wale clients", "contract expiry sabse pehle
// kiski hai" and "kitne sites hain total" fell into the generic
// matched-record list and never stated the answer. Only explicit
// profile words claim this path; a named person / place /
// industry scopes the roster, and a state qualifier (stale,
// verified, flagged) filters it like the sibling paths.
function buildClientProfileAnswer(graph, cleanQ, evaluatedRecords = [], explicitIds = [], asOf = todayUtcDate()) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
  const rows = nodes
    .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
    .map((n) => {
      const row = { id: n.id, label: String(n.label || n.id) };
      row.shortId = row.label.split(" ")[0].toUpperCase();
      for (const f of Array.isArray(n.facts) ? n.facts : []) {
        const text = String(f?.text || "");
        const tier = text.match(/Tier\s+(\d+)\s*\(([^)]+)\)/);
        if (tier) { row.tier = Number(tier[1]); row.tierName = tier[2]; }
        const status = text.match(/status:\s*([^,]+),\s*maturity score\s+(\d+)\/5/);
        if (status) { row.status = status[1].trim(); row.maturity = Number(status[2]); }
        const foot = text.match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices across\s+(\d+)\s+site/);
        if (foot) {
          row.users = Number(foot[1].replace(/,/g, ""));
          row.devices = Number(foot[2].replace(/,/g, ""));
          row.sites = Number(foot[3]);
        }
        const contract = text.match(/contract\s+(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/);
        if (contract) { row.contractStart = contract[1]; row.contractEnd = contract[2]; }
      }
      return row;
    })
    .filter((r) => r.tier !== undefined)
    .sort((a, b) => a.shortId.localeCompare(b.shortId));
  if (!rows.length || explicitIds.length > 1) return null;

  const lower = ` ${cleanQ.toLowerCase()} `;
  const tokens = normalizeAskTokens(cleanQ);
  const has = (...words) => words.some((w) => tokens.includes(w));
  // Queue, changelog and comparison forms keep their own
  // paths; this builder never ranks a queue.
  if (has("questions", "question", "queue", "changed", "changelog",
    "compare", "versus", "vs", "connections", "relations")) return null;
  // Ranking BY sites ("top 2 Lucia clients by sites", "top 3
  // clients by sites in BC") is a metric ranking inside
  // whatever scope the person/target paths resolve, not the
  // multi-site profile roster; before, this builder claimed
  // it and the ranking ran over its multi-site pool only.
  if (/\b(top|bottom|rank|ranking|ranked)\b/.test(lower)
    && /\bby\s+sites?\b/.test(lower)
    && !has("tier", "tiers", "maturity", "mature", "status",
      "statuses", "contract", "contracts")) return null;
  // Named-client exclusion beside a profile group ("which
  // tier has most clients except CL-007", "clients except
  // CL-007 kis tier mein sabse zyada hain", "tier distribution
  // except Ahmed", "second most clients kis tier mein hain
  // CL-007 ko chhod kar") subtracts that client from the
  // scoped pool before grouping; before, this builder bailed
  // on any exclusion, so the excluded client answered as a
  // matched record (or the roster complement dropped the
  // profile word). Only the exclusion side resolves the
  // client, so a scope name on the other side ("Lucia clients
  // kis tier mein sabse zyada hain CL-001 ko chhod kar") is
  // never mistaken for the exclusion. A state-group or person
  // exclusion resolves to no client here and keeps its own
  // path; an unknown named exclusion is answered honestly
  // instead of falling into matched-record noise.
  let excludedProfileRows = [];
  if (hasExclusionIntent(tokens)) {
    // Sites-only and metric-only exclusions ("BC average
    // sites except CL-007", "average devices except CL-007")
    // keep their own scoped paths; only a profile-group word
    // claims the exclusion here.
    if (!has("tier", "tiers", "maturity", "mature", "status",
      "statuses", "contract", "contracts")) return null;
    const sideTokens = exclusionSideTokens(tokens, cleanQ);
    const sideIds = explicitIds.filter((id) =>
      sideTokens.includes(id.toLowerCase()));
    const excluded = resolveExcludedClients(nodes, sideTokens, sideIds);
    if (!excluded.length) {
      const unknown = findUnknownExclusions(nodes, sideTokens, sideIds, excluded);
      if (unknown.length && has("tier", "tiers", "maturity", "mature",
        "status", "statuses", "contract", "contracts")) {
        return {
          text: `No synthetic MSP client matching "${unknown[0]}" to exclude, so the profile grouping was not changed.`,
          clientIds: [],
          nodeIds: []
        };
      }
      return null;
    }
    const excludedIds = new Set(excluded.map((e) => e.id));
    excludedProfileRows = rows.filter((r) => excludedIds.has(r.id));
    // The excluded ID names what to leave out, not the single
    // target client, so it no longer scopes the answer.
    explicitIds = explicitIds.filter((id) =>
      !excludedProfileRows.some((r) => r.shortId === id));
    if (explicitIds.length > 1) return null;
  }

  // Named-client profile ("Rossi Fabrication tier", "Alder
  // maturity", "MacLeod contract kab khatam hoga"): the name
  // scopes to that one client like an explicit CL-id does;
  // before, the full-name form answered the whole tier
  // distribution and the partial form a matched list. Pure
  // shape only -- name words plus profile/count filler, no
  // tier number and no clients plural (those keep the roster
  // reading) -- and a name word shared by several clients
  // ("Rossi") names none of them silently.
  const PROFILE_NAME_ALLOWED = ["tier", "tiers", "maturity", "mature",
    "contract", "contracts", "expiry", "expire", "expires", "expiring",
    "renewal", "renew", "renews", "sites", "site", "status", "share",
    "percentage", "percent", "proportion", "many", "much", "total",
    "count", "number", "score", "profile", "details", "detail",
    "client", "when", "kab", "khatam", "hoga", "hai", "kya",
    // A freshness state beside the name ("Rossi Fabrication
    // stale tier", "MacLeod verified tier") still names that
    // one client; before, the state word broke the pure shape
    // and the whole fleet tier distribution answered.
    "stale", "fresh", "verified", "unverified", "flagged",
    "attention", "missing", "incomplete", "complete", "info",
    "information", "not", "no",
    // Window words beside the name ("Rossi Fabrication
    // verified last 30 days tier") still name that one
    // client; before, they broke the pure shape and the
    // fleet tier distribution answered, name dropped.
    "last", "days", "day", "recent", "recently", "within",
    "is", "are", "was", "were", "what"];
  const nameTokensOf = (row) => String(row.label).split("·").pop()
    .toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean)
    .filter((t) => !["llc", "inc", "corp", "ltd", "company"].includes(t));
  let namedClient = null;
  if (explicitIds.length !== 1 && !/\btier[-\s]?\d+\b/.test(lower)
    && !has("clients", "records")) {
    const full = rows.filter((row) => {
      const nameTokens = nameTokensOf(row);
      return nameTokens.length > 1
        && nameTokens.every((t) => tokens.includes(t))
        && tokens.every((t) => nameTokens.includes(t)
          || PROFILE_NAME_ALLOWED.includes(t) || /^\d+$/.test(t));
    });
    if (full.length === 1) {
      namedClient = full[0];
    } else if (!full.length) {
      const partial = rows.filter((row) => {
        const nameTokens = nameTokensOf(row);
        return nameTokens.some((t) => t.length >= 4 && tokens.includes(t))
          && tokens.every((t) => nameTokens.includes(t)
            || PROFILE_NAME_ALLOWED.includes(t) || /^\d+$/.test(t));
      });
      if (partial.length === 1) namedClient = partial[0];
    }
  }

  const tierNameAsk = [
    ["foundation care", 1], ["complete care", 2],
    ["advanced care", 3], ["regulated assurance", 4]
  ].find(([phrase]) => lower.includes(phrase));
  // "dusra tier 200 se zyada devices": the number after tier
  // is a threshold value, not a tier number; before, this
  // answered "Tier 200 clients: none".
  const tierNumberMatch = /\btier[-\s]?\d+\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?|clients?)\b/.test(lower)
    ? null
    : lower.match(/\btier[-\s]?(\d+)\b/);
  const tierIntent = has("tier", "tiers") || Boolean(tierNameAsk);
  const maturityIntent = has("maturity", "mature");
  // "legacy contract wala client" names the legacy stack/status,
  // not an expiry ask; only an expiry/year/earliest word beside
  // legacy keeps this path, otherwise the stack answer stands.
  // Joined / oldest / newest client ("which client joined
  // most recently", "sabse purana client kaun hai", "sabse
  // naya client") is the contract-start ranking; before, it
  // fell to fleet totals or a matched-record list. A
  // freshness word beside oldest/newest keeps its own path.
  const joinedAsk = has("joined", "join", "onboarded", "onboarding");
  // Superlative only: plural "kaun se client purane hain"
  // is the oldest-record roster and keeps its own path.
  const ageAsk = has("oldest", "newest")
    && (has("most") || /\b(oldest|newest)\b/.test(lower))
    && has("client", "clients", "contract", "contracts")
    && !has("verified", "stale", "fresh", "record", "records",
      "question", "questions");
  const contractIntent = (has("contract", "contracts", "expiry", "expire",
    "expires", "expiring", "renewal", "renew", "renews")
    || joinedAsk || ageAsk)
    && !(has("legacy") && !has("expiry", "expire", "expires", "expiring",
      "renewal", "earliest", "pehle"));
  const sitesIntent = has("sites", "site", "multi-site", "multisite",
    "single-site", "singlesite");
  const atRiskIntent = lower.includes("at-risk") || lower.includes("at risk")
    || has("remediation")
    // Bare risk beside a client ("kaun sa client sabse zyada
    // risk mein hai", "riskiest client", "khatre wala client")
    // is the same at-risk status roster; before, it fell into
    // a matched-record list and the at-risk client (CL-009)
    // was never named as the answer.
    || ((has("risk", "risky", "riskiest", "khatra", "khatre"))
      && has("client", "clients"));
  // Bare "active clients" / "which clients are active" is
  // the same Active-and-steady status roster; before, it
  // fell to the Aldercrest systems card ("10 active demo
  // clients") and the status ask never answered. "Active
  // Directory" is a stack name, not the status.
  const steadyIntent = lower.includes("active and steady")
    || (has("steady") && has("clients", "client"))
    || (has("active") && has("clients", "client")
      && !has("directory"));
  // Bare status beside a threshold or ordinal+metric
  // ("status with more than 100 devices", "second status
  // with more than 50 devices", "statuses with more than 50
  // devices", Hinglish "dusra status 50 se zyada devices")
  // is the profile-status group ask; before, it never
  // triggered this builder and a client threshold/ordinal
  // (or matched-record noise) hijacked the answer.
  // Bare ordinal or client-count threshold beside status
  // ("second status", "dusra status", "status with more
  // than 1 client") is the same group ask ranked by client
  // count; before, fleet totals answered and the ordinal or
  // threshold was dropped.
  // Superlative by client count, English or Hinglish
  // ("most clients", "sabse zyada clients", "sabse kam
  // clients"); lower is raw, so both spellings are matched.
  const countSuperlative = () => {
    // A state qualifier may sit between the superlative and
    // "clients" ("which tier has most stale clients", "sabse
    // zyada stale clients kis tier mein", "most missing info
    // clients"); before, only the adjacent form counted, so
    // the superlative was dropped (distribution only for
    // tier, highest-score roster for maturity, fleet totals
    // for status, expiry list for contract status).
    // Three state qualifiers may stack ("most stale flagged
    // missing info clients"); before, only two counted, so
    // the superlative was dropped (distribution only for
    // tier, manager roster for status).
    const stateQ = String.raw`(?:(?:stale|fresh|flagged|attention|verified|unverified|incomplete|complete|missing(?:\s+info(?:rmation)?)?)(?:\s+and)?\s+){0,3}`;
    // Hinglish trailing form puts the superlative after the
    // group ("stale clients kis tier mein sabse zyada hain",
    // "clients kis status mein sabse kam hain"); before, it
    // was dropped the same way. A metric word right after
    // the superlative ("sabse zyada devices") keeps its own
    // reading, so it is excluded here.
    // Possessive direction ("kis client ki maturity sabse kam
    // hai", "kis client ka tier sabse zyada hai") ranks the
    // clients by their own maturity/tier value, not groups by
    // client count; before, the trailing form claimed it and
    // the fewest/most-clients-per-score headline answered.
    const possessiveDirection =
      /\bclient\s+(?:ki|ka|ke)\s+(?:maturity|tier)\b[^.]*\bsabse\s+(?:kam|zyada|jyada|adhik)\b/.test(lower);
    const trailing = (word) => !possessiveDirection && new RegExp(
      String.raw`\bclients?\b[^.]*\bsabse\s+${word}\b(?!\s+(?:devices?|users?|sites?|facts?|relations?|questions?)\b)`)
      .test(lower);
    // English trailing form does the same ("clients in which
    // tier are the most", "in which status are clients the
    // fewest"); before, it was dropped (distribution only
    // for tier, highest-score roster for maturity, fleet
    // totals for status, expiry list for contract status).
    const trailingEn = (words) => new RegExp(
      String.raw`(?:\bclients?\b[^.]*\bare\s+the\s+(?:${words})\b|\bare\s+clients?\s+the\s+(?:${words})\b)(?!\s+(?:devices?|users?|sites?|facts?|relations?|questions?)\b)`)
      .test(lower);
    if (new RegExp(String.raw`\b(fewest|least|smallest)\s+${stateQ}clients?\b`).test(lower)
      || new RegExp(String.raw`\bsabse\s+kam\s+${stateQ}clients?\b`).test(lower)
      || trailing("kam")
      || trailingEn("fewest|least|smallest")) {
      return "fewest";
    }
    if (new RegExp(String.raw`\b(most|largest|biggest)\s+${stateQ}clients?\b`).test(lower)
      || new RegExp(String.raw`\bsabse\s+(zyada|jyada|adhik)\s+${stateQ}clients?\b`).test(lower)
      || trailing("(?:zyada|jyada|adhik)")
      || trailingEn("most|largest|biggest")) {
      return "most";
    }
    return null;
  };
  const statusGroupAsk = has("status", "statuses")
    && (// Ratio beside status ("which status has most
      // devices per user", "average devices per user by
      // status") is the same group ask ranked by aggregate
      // ratio; before, fleet totals answered.
      /\b(devices?|users?)\s+per\s+(devices?|users?)\b/.test(lower)
      || /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+\d[\d,]*\s+(users?|devices?|clients?)\b/.test(lower)
      || /\b\d[\d,]*\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?|clients?)\b/.test(lower)
      || /\b(kam se kam|zyada se zyada)\s+\d[\d,]*\s+(users?|devices?|clients?)\b/.test(lower)
      || tokens.some((t) => ordinalLookup()[t])
      || has("top")
      // Superlative by client count ("which status has most
      // clients", "sabse kam clients wala status") is the
      // same group ask; before, fleet totals answered.
      || countSuperlative());
  const statusIntent = atRiskIntent || steadyIntent || statusGroupAsk
    || (has("status", "statuses") && (has("by", "distribution", "wise", "groups", "group",
        "share")
      || wantsPercentageAsk(tokens)
      || explicitIds.length === 1 || namedClient));
  // Yes/no state form beside one named client ("Rossi
  // Fabrication stale hai kya", "MacLeod verified hai kya",
  // "CL-001 stale hai kya") wants that client's freshness
  // stated, not a matched-record list of the whole fleet.
  // "why is CL-001 stale" keeps its matched-record path.
  const namedStateAsk = (namedClient
    || (explicitIds.length === 1 && has("hai", "kya", "what")))
    && has("stale", "fresh", "verified", "unverified", "flagged",
      "attention", "missing", "incomplete", "complete")
    // Sibling/share forms beside an explicit ID ("what
    // percentage of clients who share a manager with CL-001
    // are stale?") keep their own path; the yes/no form is
    // short and names no group, share or roster.
    && !has("why", "how", "kyu", "kyun", "clients", "share",
      "percentage", "percent", "proportion", "manager",
      "managers", "tech", "lead", "who");
  // Device-user gap threshold ("clients with more than 50
  // extra devices than users", "devices exceed users by at
  // least 100", "device user gap below 20") filters by
  // devices minus users; before, the plain devices threshold
  // or node text answered and the gap was dropped.
  const gapIntent = /\bextra\s+devices?\b/.test(lower)
    || /\b(?:devices?|users?)\s+(?:exceed|exceeds|outnumber|outnumbers)\s+(?:users?|devices?)\b/.test(lower)
    || /\b(?:device[-\s]?user|devices?\s+and\s+users?)\s+gap\b/.test(lower)
    || /\bgap\s+between\s+devices?\s+and\s+users?\b/.test(lower)
    // Equal-count asks ("clients with equal users and
    // devices", "users equal devices", "same number of
    // users and devices", Hinglish "users aur devices
    // barabar wale clients") want the users==devices
    // roster; before, industry topic cards or the devices
    // roster answered and equality was dropped.
    || (/\busers?\b/.test(lower) && /\bdevices?\b/.test(lower)
      && (/\bequal\b/.test(lower) || /\bbarabar\b/.test(lower)
        || /\bsame\s+(?:number|count)\b/.test(lower)));
  if (!tierIntent && !maturityIntent && !contractIntent
    && !sitesIntent && !statusIntent && !namedStateAsk
    && !gapIntent) return null;
  // A bare "status" beside a freshness state ("stale status
  // clients") is the state roster, not the profile status.
  if (statusIntent && !atRiskIntent && !steadyIntent && !statusGroupAsk
    && has("stale", "fresh", "missing", "verified", "unverified")
    && explicitIds.length !== 1 && !namedClient) return null;

  // Scope: one named person (manager by default, tech lead when
  // asked) and/or one named place / industry narrow the roster
  // before any profile filter, so "Lucia ke tier 2 clients" and
  // "Seattle tier 3 clients" answer the intersection instead of
  // dropping the profile word.
  let scoped = rows;
  const scopeParts = [];
  const scopeNodeIds = [];
  const people = nodes.filter((n) => n.kind === "person")
    .filter((n) => String(n.label || "").toLowerCase()
      .split(/[^a-z]+/).filter((t) => t.length >= 3)
      .some((t) => tokens.includes(t)));
  if (people.length === 1 && explicitIds.length !== 1) {
    const person = people[0];
    const roleType = has("tech", "lead", "leads") && !has("manager", "managers")
      ? "TECH_LEAD" : "MANAGED_BY";
    const held = new Set(edges
      .filter((e) => e?.type === roleType && e?.target === person.id)
      .map((e) => e.source));
    scoped = scoped.filter((r) => held.has(r.id));
    scopeParts.push(`${person.label} ${roleType === "TECH_LEAD" ? "tech-leads" : "manages"}`);
    scopeNodeIds.push(person.id);
  } else if (people.length > 1) {
    return null;
  }
  const genericTargetWords = new Set(["and", "the", "management",
    "property", "real", "estate", "dental", "distribution"]);
  const targets = nodes
    .filter((n) => n.domain === "places"
      || (typeof n?.id === "string" && n.id.startsWith("topic-ind-")))
    .filter((n) => String(n.label || "").toLowerCase()
      .split(/[^a-z]+/).filter((t) => t.length >= 4 && !genericTargetWords.has(t))
      .some((t) => tokens.includes(t)));
  if (targets.length === 1 && explicitIds.length !== 1) {
    const target = targets[0];
    const edgeType = target.domain === "places" ? "LOCATED_IN" : "IN_INDUSTRY";
    const held = new Set(edges
      .filter((e) => e?.type === edgeType && e?.target === target.id)
      .map((e) => e.source));
    scoped = scoped.filter((r) => held.has(r.id));
    scopeParts.push(edgeType === "LOCATED_IN"
      ? `in ${target.label}` : `in ${target.label}`);
    scopeNodeIds.push(target.id);
  } else if (targets.length > 1) {
    return null;
  }
  // Region scope ("BC maturity share", "Canada tier share",
  // "BC contract expiry"): a province/state/country is the
  // union of its place nodes, like the region roster path;
  // before, no single place target matched "BC" (two letters)
  // or "Canada", so the whole fleet answered and the region
  // word was silently dropped. Only when no named place or
  // industry target matched, so "Seattle maturity" keeps its
  // exact target reading. "not in BC" / "outside BC" scope to
  // the complement; a state negation ("BC not stale") does
  // not, because the "not" must sit beside the region word.
  if (!targets.length && explicitIds.length !== 1) {
    const joinedTokens = ` ${tokens.join(" ")} `;
    const regionDefs = [
      { label: "BC", suffixes: ["BC"], words: ["bc"],
        hit: has("bc") || joinedTokens.includes(" british columbia ") },
      { label: "Alberta (AB)", suffixes: ["AB"], words: ["alberta", "ab"],
        hit: has("alberta", "ab") },
      { label: "Washington (WA)", suffixes: ["WA"], words: ["washington", "wa"],
        hit: has("washington", "wa") },
      { label: "Oregon (OR)", suffixes: ["OR"], words: ["oregon"],
        hit: has("oregon") },
      { label: "Ontario (ON)", suffixes: ["ON"], words: ["ontario"],
        hit: has("ontario") },
      { label: "Manitoba (MB)", suffixes: ["MB"], words: ["manitoba"],
        hit: has("manitoba") },
      { label: "Saskatchewan (SK)", suffixes: ["SK"], words: ["saskatchewan"],
        hit: has("saskatchewan") },
      { label: "Quebec (QC)", suffixes: ["QC"], words: ["quebec"],
        hit: has("quebec") },
      { label: "California (CA)", suffixes: ["CA"], words: ["california"],
        hit: has("california") },
      { label: "Texas (TX)", suffixes: ["TX"], words: ["texas"],
        hit: has("texas") },
      { label: "Canada", suffixes: ["BC", "AB"], words: ["canada", "canadian"],
        hit: has("canada", "canadian") },
      { label: "the US", suffixes: ["WA", "OR"],
        words: ["usa", "america", "american"],
        hit: has("usa", "america", "american")
          || joinedTokens.includes(" united states ") }
    ].filter((r) => r.hit);
    // A country hit absorbs its provinces/states named beside
    // it ("Canada BC maturity" is Canada, said once).
    const regions = regionDefs.filter((r) =>
      !(regionDefs.some((c) => c.label === "Canada")
        && ["BC", "Alberta (AB)"].includes(r.label))
      && !(regionDefs.some((c) => c.label === "the US")
        && ["Washington (WA)", "Oregon (OR)"].includes(r.label)));
    if (regions.length) {
      const suffixes = new Set(regions.flatMap((r) => r.suffixes));
      const placeIds = new Set(nodes
        .filter((n) => n.domain === "places"
          && suffixes.has(String(n.label || "").split(", ").pop().trim()))
        .map((n) => n.id));
      const held = new Set(edges
        .filter((e) => e?.type === "LOCATED_IN" && placeIds.has(e.target))
        .map((e) => e.source));
      const regionWordIdx = regions.flatMap((r) => r.words)
        .map((w) => tokens.indexOf(w)).filter((i) => i >= 0);
      const negated = has("outside")
        || regionWordIdx.some((i) =>
          tokens[i - 1] === "not" || tokens[i - 2] === "not");
      scoped = scoped.filter((r) => negated ? !held.has(r.id) : held.has(r.id));
      scopeParts.push(`${negated ? "not " : ""}in ${regions.map((r) => r.label).join(" and ")}`);
      scopeNodeIds.push(...placeIds);
    }
  }
  if (excludedProfileRows.length) {
    const excludedIds = new Set(excludedProfileRows.map((r) => r.id));
    scoped = scoped.filter((r) => !excludedIds.has(r.id));
    scopeParts.push(`excluding ${excludedProfileRows.map((r) => r.label).join(", ")}`);
  }
  const scopeSuffix = scopeParts.length ? ` (${scopeParts.join(", ")})` : "";

  // State qualifier filters the scoped roster; the tier-name
  // phrases are stripped first so "complete care" is not read as
  // the complete state.
  const stateTokens = tokens.filter((t, i) =>
    !(t === "complete" && tokens[i + 1] === "care")
    && !(t === "care" && tokens[i - 1] === "complete"));
  const state = qualifierState(stateTokens, true);
  const evById = new Map(evaluatedRecords.map((r) => [r.clientId, r]));
  const applyState = (list) => state
    ? list.filter((r) => clientInStateGroup(state, evById.get(r.id)))
    : list;
  const statePart = state ? `${stateGroupLabel(state)} ` : "";
  const wantsShare = has("share") || wantsPercentageAsk(tokens);
  const listOf = (list) => list.length
    ? list.map((r) => r.label).join("; ") : "none";
  // Average/median beside a profile group ("clients by tier
  // median devices", "tier 2 average devices", "clients by
  // maturity average devices", "clients by status median
  // users") states the per-client figure for each group,
  // mirroring the region/sites forms; before, the distribution
  // stated only counts/totals and the average/median asked for
  // never appeared (the maturity form even answered the
  // average maturity score instead).
  const profileMetric = has("devices", "device") ? "devices"
    : has("users", "user") ? "users" : null;
  const wantsProfileAverage = has("average", "mean", "avg");
  const wantsProfileMedian = has("median");
  const profileStatPart = (list) => {
    if (!profileMetric || (!wantsProfileAverage && !wantsProfileMedian)) return "";
    if (!list.length) {
      return `, no ${wantsProfileAverage ? "average" : "median"} ${profileMetric} to report`;
    }
    const values = list.map((r) => r[profileMetric]).sort((a, b) => a - b);
    const average = (Math.round(
      (values.reduce((sum, v) => sum + v, 0) / list.length) * 10) / 10).toFixed(1);
    const median = list.length % 2
      ? values[(list.length - 1) / 2]
      : (values[list.length / 2 - 1] + values[list.length / 2]) / 2;
    return wantsProfileAverage && wantsProfileMedian
      ? `, average ${average} ${profileMetric} per client, median ${median}`
      : wantsProfileAverage
        ? `, average ${average} ${profileMetric} per client`
        : `, median ${median} ${profileMetric} per client`;
  };
  const profileMetricSentence = (list) => {
    if (!profileMetric) return "";
    const stat = profileStatPart(list);
    const statSentence = stat
      ? ` ${stat.slice(2, 3).toUpperCase()}${stat.slice(3)}.` : "";
    return ` Total ${profileMetric} across those ${list.length} clients: `
      + `${list.reduce((sum, r) => sum + r[profileMetric], 0)} of `
      + `${scoped.reduce((sum, r) => sum + r[profileMetric], 0)} ${profileMetric} `
      + `(${sharePercent(
        list.reduce((sum, r) => sum + r[profileMetric], 0),
        scoped.reduce((sum, r) => sum + r[profileMetric], 0))}).`
      + statSentence;
  };
  // Bare ordinal / client-count threshold beside a profile
  // group ("second maturity", "dusri maturity", "top tier",
  // "tier with more than 2 clients", "maturity 2 se zyada
  // clients") ranks the groups by client count, mirroring
  // the metric forms above; before, only the distribution
  // answered (or fleet totals / the expiry list) and the
  // ordinal or threshold was dropped. Rows: {name, clients}.
  const countGroupHeadline = (groupRows, noun, plural) => {
    if (!groupRows.length || has("average", "avg", "mean", "median")) {
      return "";
    }
    const thresholdEn = lower.match(
      /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+clients?\b/);
    const thresholdHi = thresholdEn ? null
      : lower.match(/\b(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+clients?\b/)
        || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+clients?\b/);
    const threshold = thresholdEn
      ? { phrase: thresholdEn[1], value: thresholdEn[2] }
      : thresholdHi
        ? (/^\d/.test(thresholdHi[1])
          ? { phrase: thresholdHi[2] === "kam" ? "fewer than" : "more than",
              value: thresholdHi[1] }
          : { phrase: thresholdHi[1] === "kam se kam" ? "at least" : "at most",
              value: thresholdHi[2] })
        : null;
    const filter = threshold ? (() => {
      const n = Number(threshold.value.replace(/,/g, ""));
      const passes = (v) => threshold.phrase === "exactly" ? v === n
        : ["more than", "greater than", "over", "above"].includes(threshold.phrase)
          ? v > n
          : threshold.phrase === "at least" ? v >= n
          : threshold.phrase === "at most" ? v <= n : v < n;
      return { phrase: threshold.phrase, n,
        pool: groupRows.filter((r) => passes(r.clients)) };
    })() : null;
    const COUNT_ORDINALS = ordinalLookup();
    const ordWord = tokens.find((t) => COUNT_ORDINALS[t]);
    const ord = ordWord ? COUNT_ORDINALS[ordWord]
      : has("top") ? 1 : null;
    // Superlative by client count ("which tier has most
    // clients", "kis tier mein sabse zyada clients hain",
    // "maturity with fewest clients") ranks the groups by
    // count like the ordinal form; before, only the
    // distribution answered (fleet totals for status, the
    // expiry list for contract status, highest-score roster
    // for maturity) and the superlative was dropped. The
    // superlative must sit beside "clients" so value forms
    // ("highest maturity clients") keep their reading.
    const superlative = countSuperlative();
    if (superlative && !ordWord && !has("top")) {
      const ascending = superlative === "fewest";
      const rows = filter ? filter.pool : groupRows;
      const label = `${ascending ? "Fewest" : "Most"} clients per ${noun}`
        + (filter ? ` with ${filter.phrase} ${filter.n} client${filter.n === 1 ? "" : "s"}` : "");
      if (!rows.length) return `${label}: none. `;
      const edge = ascending
        ? Math.min(...rows.map((r) => r.clients))
        : Math.max(...rows.map((r) => r.clients));
      const picks = rows.filter((r) => r.clients === edge);
      return `${label}: ${picks.map((r) => r.name).join(" and ")} (${edge} client${edge === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}). `;
    }
    if (filter && !(ord && ord > 1)) {
      const shown = [...filter.pool].sort((a, b) => b.clients - a.clients);
      return `${plural} with ${filter.phrase} ${filter.n} client${filter.n === 1 ? "" : "s"} (${shown.length} of ${groupRows.length}): ${shown.length ? shown.map((r) => `${r.name} ${r.clients} client${r.clients === 1 ? "" : "s"}`).join("; ") : "none"}. `;
    }
    if (!ord) return "";
    const rows = filter ? filter.pool : groupRows;
    const ascending = has("fewest", "least", "lowest", "smallest", "kam")
      && !has("most", "highest", "largest", "biggest", "sabse");
    const levels = [...new Set(rows.map((r) => r.clients))]
      .sort((a, b) => ascending ? a - b : b - a);
    const word = ordWord
      ? ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)))
      : "top";
    const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
    if (ord <= levels.length) {
      const level = levels[ord - 1];
      const picks = rows.filter((r) => r.clients === level);
      const topNames = rows.filter((r) => r.clients === levels[0])
        .map((r) => r.name);
      return `${capWord} distinct level by client count per ${noun}: ${picks.map((r) => r.name).join(" and ")} (${level} client${level === 1 ? "" : "s"}${picks.length > 1 ? " each" : ""}; ${ascending ? "bottom" : "top"} level ${levels[0]} held by ${topNames.join(" and ")}). `;
    }
    return `${capWord} distinct level by client count per ${noun}${filter ? ` with ${filter.phrase} ${filter.n} clients` : ""}: none, there ${levels.length === 1 ? "is" : "are"} only ${levels.length} distinct level${levels.length === 1 ? "" : "s"} (${levels.join(", ")})${filter ? ` among ${plural.toLowerCase()} with ${filter.phrase} ${filter.n} clients` : ""}. `;
  };
  // Group ratio beside a profile distribution ("which
  // maturity/status/contract status has most devices per
  // user", Hinglish "kis maturity mein sabse zyada devices
  // per user hain", "second status by devices per user",
  // "average devices per user by status") ranks the groups
  // by their AGGREGATE ratio, like the tier form; before,
  // maturity/contract-status named a client inside the
  // whole pool and status fell to fleet totals.
  // Rows: {name, clients, list}.
  const profileRatioMatch = lower
    .match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
  const profileRatio = profileRatioMatch
    && profileRatioMatch[1][0] !== profileRatioMatch[2][0]
    ? { num: profileRatioMatch[1].startsWith("device") ? "devices" : "users",
        den: profileRatioMatch[2].startsWith("device") ? "devices" : "users" }
    : null;
  const profileRatioLabel = profileRatio
    ? `${profileRatio.num} per ${profileRatio.den === "users" ? "user" : "device"}`
    : "";
  const groupRatioPart = (list) => {
    if (!profileRatio || !list.length) return null;
    const numTotal = list.reduce((sum, r) => sum + r[profileRatio.num], 0);
    const denTotal = list.reduce((sum, r) => sum + r[profileRatio.den], 0);
    if (!denTotal) return null;
    const fmt = (Math.round((numTotal / denTotal) * 100) / 100).toFixed(2);
    return `, ${numTotal} ${profileRatio.num}, ${denTotal} ${profileRatio.den}, ${fmt} ${profileRatioLabel}`;
  };
  const groupRatioHeadline = (groupRows, noun, plural) => {
    if (!profileRatio || !groupRows.length) return "";
    const rows = groupRows.map((r) => {
      const numTotal = r.list.reduce((sum, x) => sum + x[profileRatio.num], 0);
      const denTotal = r.list.reduce((sum, x) => sum + x[profileRatio.den], 0);
      return { ...r, numTotal, denTotal,
        ratio: denTotal > 0 ? numTotal / denTotal : null };
    }).filter((r) => r.ratio !== null);
    if (!rows.length) return "";
    const fmt = (r) => (Math.round(r.ratio * 100) / 100).toFixed(2);
    const GROUP_RATIO_ORDINALS = ordinalLookup();
    const ordWord = tokens.find((t) => GROUP_RATIO_ORDINALS[t]);
    const ord = ordWord ? GROUP_RATIO_ORDINALS[ordWord]
      : has("top") ? 1 : null;
    const fewest = /\bkam\b/i.test(lower)
      || (has("fewest", "least", "lowest", "smallest")
        && !has("most", "highest", "largest", "biggest"));
    const levels = [...new Set(rows.map((r) =>
      Math.round(r.ratio * 1e9) / 1e9))]
      .sort((a, b) => fewest ? a - b : b - a);
    const ranked = [...rows].sort((a, b) =>
      (fewest ? a.ratio - b.ratio : b.ratio - a.ratio)
      || a.name.localeCompare(b.name));
    const rankingPart = `${plural} by ${profileRatioLabel} ratio: ${ranked.map((r) => `${r.name} ${fmt(r)} (${r.numTotal} ${profileRatio.num}, ${r.denTotal} ${profileRatio.den}, ${r.clients} client${r.clients === 1 ? "" : "s"})`).join("; ")}. `;
    if (ord && ord > 1) {
      const word = ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
        ordinalWordFor(parseInt(d, 10)));
      const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
      if (ord <= levels.length) {
        const level = levels[ord - 1];
        const picks = rows.filter((r) => Math.abs(r.ratio - level) < 1e-9);
        const topNames = rows.filter((r) =>
          Math.abs(r.ratio - levels[0]) < 1e-9).map((r) => r.name);
        return `${capWord} distinct level by ${profileRatioLabel} per ${noun}: ${picks.map((r) => r.name).join(" and ")} (${fmt(picks[0])} ${profileRatioLabel}, ${picks[0].numTotal} ${profileRatio.num} / ${picks[0].denTotal} ${profileRatio.den} across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}; ${fewest ? "bottom" : "top"} level ${(Math.round(levels[0] * 100) / 100).toFixed(2)} held by ${topNames.join(" and ")}). ${rankingPart}`;
      }
      return `${capWord} distinct level by ${profileRatioLabel} per ${noun}: none, there ${levels.length === 1 ? "is" : "are"} only ${levels.length} distinct level${levels.length === 1 ? "" : "s"} (${levels.map((l) => (Math.round(l * 100) / 100).toFixed(2)).join(", ")}). ${rankingPart}`;
    }
    if (has("most", "highest", "largest", "biggest", "sabse",
      "fewest", "least", "lowest", "smallest", "kam", "top")) {
      const leaders = rows.filter((r) => Math.abs(r.ratio - levels[0]) < 1e-9);
      return `${fewest ? "Fewest" : "Most"} ${profileRatioLabel} by ${noun}: ${leaders.map((r) => r.name).join(" and ")} (${fmt(leaders[0])} ${profileRatioLabel}${leaders.length > 1 ? " each" : `, ${leaders[0].numTotal} ${profileRatio.num} / ${leaders[0].denTotal} ${profileRatio.den} across ${leaders[0].clients} client${leaders[0].clients === 1 ? "" : "s"}`}). ${rankingPart}`;
    }
    return rankingPart;
  };
  const finish = (text, shown) => ({
    text,
    clientIds: shown.map((r) => r.shortId),
    nodeIds: [...new Set([...scopeNodeIds, ...shown.map((r) => r.id)])]
  });

  // Single named client: the whole profile in one line, asked
  // part included, instead of a matched-record trail.
  if (explicitIds.length === 1 || namedClient) {
    const row = namedClient
      || rows.find((r) => r.shortId === explicitIds[0]);
    if (!row) return null;
    // A named state is answered for this client, not dropped:
    // "Rossi Fabrication stale tier" states whether it is
    // stale beside the profile.
    const ev = evById.get(row.id);
    const stateLabel = state ? stateGroupLabel(state) : "";
    const stateClause = state
      ? ` Freshness: ${clientInStateGroup(state, ev)
        ? stateLabel
        : stateLabel.startsWith("not ")
          ? stateLabel.slice(4)
          : `not ${stateLabel}`}`
        + `${ev && ev.ageDays !== null && ev.lastVerified
          ? ` (${ev.ageDays}d since ${ev.lastVerified})` : ""}.`
      : "";
    // Share beside the named tier ("Rossi Fabrication tier
    // share") wants that tier's slice of the fleet stated,
    // not only the client's own tier name.
    const tierShareClause = wantsShare && tierIntent
      ? ` Tier ${row.tier} holds ${rows.filter((r) => r.tier === row.tier).length} of ${rows.length} clients (${sharePercent(rows.filter((r) => r.tier === row.tier).length, rows.length)}).`
      : "";
    // Same for maturity ("Rossi Fabrication maturity share"):
    // that maturity score's slice of the fleet, not only the
    // client's own score in the profile line.
    const maturityShareClause = wantsShare && maturityIntent
      ? ` Maturity ${row.maturity}/5 holds ${rows.filter((r) => r.maturity === row.maturity).length} of ${rows.length} clients (${sharePercent(rows.filter((r) => r.maturity === row.maturity).length, rows.length)}).`
      : "";
    // Same for contract ("Rossi Fabrication contract share"):
    // the contract-status slice of the fleet, not only this
    // client's own contract dates in the profile line.
    const contractShareClause = wantsShare && contractIntent
      ? ` Contract status "${row.status}" holds ${rows.filter((r) => r.status === row.status).length} of ${rows.length} clients (${sharePercent(rows.filter((r) => r.status === row.status).length, rows.length)}).`
      : "";
    // Same for status ("Rossi Fabrication status share"):
    // that status slice of the fleet beside the profile.
    const statusShareClause = wantsShare && statusIntent && !contractIntent
      ? ` Status "${row.status}" holds ${rows.filter((r) => r.status === row.status).length} of ${rows.length} clients (${sharePercent(rows.filter((r) => r.status === row.status).length, rows.length)}).`
      : "";
    // Same for sites ("Rossi Fabrication sites share", "CL-007
    // sites share"): this client's sites as a slice of all
    // sites, mirroring the devices/users share form; before,
    // the share word was dropped and only the profile line
    // answered.
    const fleetSites = rows.reduce((sum, r) => sum + (r.sites || 0), 0);
    const sitesShareClause = wantsShare && sitesIntent
      ? ` Its ${row.sites} site${row.sites === 1 ? "" : "s"} ${row.sites === 1 ? "is" : "are"} ${sharePercent(row.sites, fleetSites)} of all sites (${row.sites} of ${fleetSites} sites across ${rows.length} clients).`
      : "";
    // Window beside the name ("Rossi Fabrication verified
    // last 30 days tier") states inside/outside that window
    // for this client; a bare recent/recently uses the
    // record's freshness window.
    const windowDaysAsk = lower.match(/\blast\s+(\d+)\s+days?\b/)
      || lower.match(/\bwithin\s+(?:the\s+)?(\d+)\s+days?\b/);
    const windowClause = ev && ev.ageDays !== null
      && (windowDaysAsk || has("recent", "recently"))
      ? (() => {
          const days = windowDaysAsk ? Number(windowDaysAsk[1])
            : (ev.windowDays ?? DEFAULT_WINDOW_DAYS);
          return ev.ageDays <= days
            ? ` Verified in the last ${days} days (${ev.ageDays}d since ${ev.lastVerified}).`
            : ` Not verified in the last ${days} days (${ev.ageDays}d since ${ev.lastVerified}).`;
        })()
      : "";
    return finish(
      `${row.label}: Tier ${row.tier} (${row.tierName}), status ${row.status}, `
      + `maturity ${row.maturity}/5, ${row.sites} site${row.sites === 1 ? "" : "s"}, `
      + `${row.users} users, ${row.devices} devices, `
      + `contract ${row.contractStart} to ${row.contractEnd}.${stateClause}${windowClause}${tierShareClause}${maturityShareClause}${contractShareClause}${statusShareClause}${sitesShareClause}`,
      [row]);
  }

  const roleList = (list) => {
    const roleType = has("tech", "lead", "leads") && !has("manager", "managers")
      ? "TECH_LEAD" : "MANAGED_BY";
    const noun = roleType === "TECH_LEAD" ? "tech lead" : "manager";
    return list.map((r) => {
      const edge = edges.find((e) => e?.type === roleType && e?.source === r.id);
      return `${r.label} — ${noun} ${edge ? labelById.get(edge.target) || edge.target : "not recorded"}`;
    }).join("; ");
  };
  const wantsRole = has("manager", "managers", "tech", "lead", "leads")
    && !people.length;

  if (gapIntent) {
    const gapEn = lower.match(
      /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+extra\s+devices?\b/)
      || lower.match(/\bby\s+(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\b/)
      || lower.match(/\bgap\s+(?:between\s+devices?\s+and\s+users?\s+)?(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\b/);
    const gapHi = gapEn ? null
      : lower.match(/(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+extra\s+devices?\b/)
        || lower.match(/\bgap\s+(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\b/);
    const gapThreshold = gapEn
      ? { phrase: gapEn[1], n: Number(gapEn[2].replace(/,/g, "")) }
      : gapHi
        ? { phrase: gapHi[2] === "kam" ? "fewer than" : "more than",
            n: Number(gapHi[1].replace(/,/g, "")) }
        : null;
    if (gapThreshold) {
      const { phrase, n } = gapThreshold;
      const gapOf = (r) => r.devices - r.users;
      const passes = ["more than", "greater than", "over", "above"].includes(phrase)
        ? (r) => gapOf(r) > n
        : phrase === "at least" ? (r) => gapOf(r) >= n
        : phrase === "at most" ? (r) => gapOf(r) <= n
        : phrase === "exactly" ? (r) => gapOf(r) === n
        : (r) => gapOf(r) < n;
      const shown = applyState(scoped.filter(passes))
        .sort((a, b) => gapOf(b) - gapOf(a)
          || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Clients with a device-user gap ${phrase} ${n}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} gap ${gapOf(r)} (${r.devices} devices, ${r.users} users)`).join("; ") : "none"}.`,
        shown);
    }
    // Bare exceed/outnumber ("clients where users exceed
    // devices", "devices outnumber users") wants that
    // direction's roster; before, the most-devices headline
    // answered a users-over-devices ask.
    const exceedMatch = lower.match(
      /\b(devices?|users?)\s+(?:exceed|exceeds|outnumber|outnumbers)\s+(users?|devices?)\b/);
    if (exceedMatch && exceedMatch[1][0] !== exceedMatch[2][0]) {
      const usersLead = exceedMatch[1].startsWith("user");
      const shown = applyState(scoped.filter((r) =>
        usersLead ? r.users > r.devices : r.devices > r.users))
        .sort((a, b) => Math.abs(b.devices - b.users)
          - Math.abs(a.devices - a.users)
          || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Clients with more ${usersLead ? "users than devices" : "devices than users"}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} (${r.users} users, ${r.devices} devices)`).join("; ") : "none"}.`,
        shown);
    }
    // Equal-count roster (users == devices); when none
    // match, name the closest-to-equal clients so the
    // empty answer still carries the nearest evidence.
    if (/\busers?\b/.test(lower) && /\bdevices?\b/.test(lower)
      && (/\bequal\b/.test(lower) || /\bbarabar\b/.test(lower)
        || /\bsame\s+(?:number|count)\b/.test(lower))) {
      const shown = applyState(scoped.filter((r) => r.users === r.devices))
        .sort((a, b) => a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      let closestPart = "";
      if (!shown.length && scoped.length) {
        const minGap = Math.min(...scoped.map((r) =>
          Math.abs(r.devices - r.users)));
        const closest = scoped.filter((r) =>
          Math.abs(r.devices - r.users) === minGap)
          .sort((a, b) => a.shortId.localeCompare(b.shortId));
        closestPart = ` Closest to equal: ${closest.map((r) =>
          `${r.label} (${r.users} users, ${r.devices} devices, gap ${minGap})`).join("; ")}.`;
      }
      return finish(
        `Clients with equal users and devices${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} (${r.users} users, ${r.devices} devices)`).join("; ") : "none"}.`
        + closestPart,
        shown);
    }
  }

  // Sites grouped by tier ("which tier has the most sites?",
  // "sites by tier", "tiers with more than 3 sites") fall
  // through to the sites grouping below; before, this tier
  // distribution answered and the sites word was dropped, so
  // a sites question got client counts per tier. A named
  // tier ("tier 2 sites") keeps this branch and states its
  // sites total beside the roster.
  if (tierIntent && !(sitesIntent && !tierNumberMatch && !tierNameAsk)) {
    // Tier-number threshold ("clients with tier at least 2",
    // "tier at most 2 clients", Hinglish "tier 2 ya usse upar
    // wale clients", "tier 3 se kam wale clients") filters
    // clients by tier number, mirroring the maturity score
    // threshold; before, the distribution, the exact-tier
    // roster, or the group client-count threshold ("at most 2
    // clients" read as tiers with at most 2 clients) answered
    // and the threshold was dropped or inverted. The group
    // form "tiers with more than 2 clients" keeps its reading
    // (phrase not beside "tier").
    // Tier range ("clients with tier between 2 and 3",
    // Hinglish "tier 2 se 3 ke beech wale clients") filters
    // by tier number inclusive; before, the whole tier
    // distribution answered and the range was dropped.
    const tierRange = lower.match(/\btier\s+between\s+(\d)\s+and\s+(\d)\b/)
      || lower.match(/\btier\s+(\d)\s+se\s+(\d)\s+ke\s+beech\b/);
    if (tierRange) {
      const lo = Math.min(Number(tierRange[1]), Number(tierRange[2]));
      const hi = Math.max(Number(tierRange[1]), Number(tierRange[2]));
      const shown = applyState(scoped.filter((r) => r.tier >= lo && r.tier <= hi))
        .sort((a, b) => b.tier - a.tier
          || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Clients with tier between ${lo} and ${hi}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} Tier ${r.tier} (${r.tierName})`).join("; ") : "none"}.`
        + profileMetricSentence(shown),
        shown);
    }
    const tierThresholdEn = lower.match(
      /\btier\s+(at least|at most|more than|greater than|over|above|below|under|less than|fewer than)\s+(\d)\b/);
    const tierThresholdHi = tierThresholdEn ? null
      : lower.match(/\btier\s+(\d)\s+ya\s+usse\s+(zyada|kam|upar|neeche)\b/)
        || lower.match(/\btier\s+(\d)\s+se\s+(kam|zyada|jyada|adhik|upar|neeche)\s+wale\b/)
        || lower.match(/\btier\s+(kam se kam|zyada se zyada)\s+(\d)\b/);
    const tierThreshold = tierThresholdEn
      ? { phrase: tierThresholdEn[1], n: Number(tierThresholdEn[2]) }
      : tierThresholdHi
        ? (/^\d$/.test(tierThresholdHi[1])
          ? { phrase: ["kam", "neeche"].includes(tierThresholdHi[2])
              ? (/\bya\s+usse\s+(kam|neeche)\b/.test(lower)
                ? "at most" : "below")
              : (/\bya\s+usse\s+(zyada|upar)\b/.test(lower)
                ? "at least" : "more than"),
              n: Number(tierThresholdHi[1]) }
          : { phrase: tierThresholdHi[1] === "kam se kam"
              ? "at least" : "at most",
              n: Number(tierThresholdHi[2]) })
        : null;
    if (tierThreshold) {
      const { phrase, n } = tierThreshold;
      const passes = phrase === "at least" ? (r) => r.tier >= n
        : phrase === "at most" ? (r) => r.tier <= n
        : ["more than", "greater than", "over", "above"].includes(phrase)
          ? (r) => r.tier > n
          : (r) => r.tier < n;
      const shown = applyState(scoped.filter(passes))
        .sort((a, b) => b.tier - a.tier
          || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Clients with tier ${phrase} ${n}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} Tier ${r.tier} (${r.tierName})`).join("; ") : "none"}.`
        + profileMetricSentence(shown),
        shown);
    }
    const wanted = tierNumberMatch ? Number(tierNumberMatch[1])
      : tierNameAsk ? tierNameAsk[1] : null;
    if (wanted !== null) {
      const inTier = scoped.filter((r) => r.tier === wanted);
      const shown = applyState(inTier);
      const tierName = inTier[0]?.tierName
        || rows.find((r) => r.tier === wanted)?.tierName;
      const subject = tierName
        ? `Tier ${wanted} (${tierName}) ${statePart}clients${scopeSuffix}`
        : `Tier ${wanted} ${statePart}clients${scopeSuffix}`;
      if (!tierName && !inTier.length) {
        const present = [...new Set(rows.map((r) => r.tier))].sort((a, b) => a - b);
        return finish(
          `${subject} (0 of ${scoped.length}): none. Tiers present: ${present.join(", ")}.`,
          []);
      }
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      const body = wantsRole && shown.length ? roleList(shown) : listOf(shown);
      // A metric word beside the tier ("tier 2 clients total
      // users", "Tier 2 share of users", Hinglish "Tier 2
      // clients ka user share kitna hai") wants that tier's
      // summed footprint and its share of the scoped total,
      // not just the client-count share; before, the count
      // answered and the server doc fallback then replaced it.
      const metricSentence = profileMetricSentence(shown);
      const sitesSentence = sitesIntent
        ? ` Total sites across those ${shown.length} clients: `
          + `${shown.reduce((sum, r) => sum + r.sites, 0)} of `
          + `${scoped.reduce((sum, r) => sum + r.sites, 0)} sites `
          + `(${sharePercent(
            shown.reduce((sum, r) => sum + r.sites, 0),
            scoped.reduce((sum, r) => sum + r.sites, 0))}).`
        : "";
      return finish(`${subject} (${count}): ${body}.${metricSentence}${sitesSentence}`, shown);
    }
    // Tier direction ("which client is on the lowest tier",
    // "kis client ka tier sabse kam hai", "highest tier
    // clients") names the clients on the extreme tier,
    // mirroring the maturity direction form; before, only the
    // distribution answered and the direction was dropped. A
    // metric/ratio or client-count superlative keeps its own
    // reading below.
    const tierDirectionLow = has("lowest", "least", "kam", "fewest",
      "minimum");
    const tierDirectionHigh = has("highest", "most", "sabse", "maximum")
      && !tierDirectionLow;
    if ((tierDirectionLow || tierDirectionHigh)
      && !(has("maturity")
        && has("average", "avg", "mean", "median"))
      && !has("devices", "device", "users", "user")
      && !/\b(devices?|users?)\s+per\s+(devices?|users?)\b/.test(lower)
      && !countSuperlative()
      && !/\b(more than|fewer than|less than|at least|at most|over|under|above|below)\s+\d|\d+\s+se\s+(zyada|jyada|adhik|kam)\b/.test(lower)) {
      const pool = applyState(scoped);
      if (pool.length) {
        const extreme = tierDirectionLow
          ? Math.min(...pool.map((r) => r.tier))
          : Math.max(...pool.map((r) => r.tier));
        const shown = pool.filter((r) => r.tier === extreme);
        const tierName = shown[0]?.tierName
          || rows.find((r) => r.tier === extreme)?.tierName || "";
        return finish(
          `${tierDirectionLow ? "Lowest" : "Highest"} tier${scopeSuffix}: `
          + `Tier ${extreme}${tierName ? ` (${tierName})` : ""} `
          + `(${shown.length} of ${pool.length}): ${listOf(shown)}.`,
          shown);
      }
    }
    // Distribution: every tier with its clients; a metric word
    // adds that metric's total per tier. A ratio phrase
    // ("which tier has most devices per user", Hinglish "kis
    // tier mein sabse zyada devices per user hain") ranks the
    // tiers by their AGGREGATE ratio, like the manager and
    // industry forms; before, the ratio was dropped and raw
    // device totals answered, naming Tier 2 (700 devices,
    // 1.52 per user) over Tier 3 (94 devices, 1.57 per user).
    const tierRatioMatch = lower
      .match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
    const tierRatio = tierRatioMatch
      && tierRatioMatch[1][0] !== tierRatioMatch[2][0]
      ? { num: tierRatioMatch[1].startsWith("device") ? "devices" : "users",
          den: tierRatioMatch[2].startsWith("device") ? "devices" : "users" }
      : null;
    const tierRatioLabel = tierRatio
      ? `${tierRatio.num} per ${tierRatio.den === "users" ? "user" : "device"}`
      : "";
    const metric = has("devices", "device") ? "devices"
      : has("users", "user") ? "users" : null;
    const tiers = [...new Set(scoped.map((r) => r.tier))].sort((a, b) => a - b);
    const tierRatioRows = tierRatio ? tiers.map((tier) => {
      const inTier = applyState(scoped.filter((r) => r.tier === tier));
      const numTotal = inTier.reduce((sum, r) => sum + r[tierRatio.num], 0);
      const denTotal = inTier.reduce((sum, r) => sum + r[tierRatio.den], 0);
      return { tier, name: rows.find((r) => r.tier === tier)?.tierName || "",
        clients: inTier.length, numTotal, denTotal,
        ratio: denTotal > 0 ? numTotal / denTotal : null };
    }).filter((r) => r.ratio !== null) : [];
    const fmtTierRatio = (r) =>
      (Math.round(r.ratio * 100) / 100).toFixed(2);
    // Both metrics named ("users and devices per tier") states
    // both totals; before, only devices (the first metric
    // checked) appeared and the users total was dropped. A
    // "share of total users/devices" ask shares that metric's
    // total, labelled; before, the client-count share answered
    // unlabeled, reading as the users share asked for.
    const bothTierMetrics = !tierRatio && has("devices", "device")
      && has("users", "user");
    const shareMetric = wantsShare
      ? (/\bshare of (?:total )?users\b/.test(lower) ? "users"
        : /\bshare of (?:total )?devices\b/.test(lower) ? "devices"
        : null)
      : null;
    const shareMetricTotal = shareMetric
      ? applyState(scoped).reduce((sum, r) => sum + r[shareMetric], 0)
      : 0;
    // "average/median maturity by tier" states that score
    // figure per tier; before, only client counts answered
    // and the maturity figure asked for was dropped (and
    // "highest average maturity tier" named the highest tier
    // number instead of ranking the averages).
    const tierMaturityStat = (list) => {
      if (!has("maturity") || metric || tierRatio || !list.length
        || !has("average", "avg", "mean", "median")) return "";
      const scores = list.map((r) => r.maturity).sort((a, b) => a - b);
      const avg = Math.round((scores.reduce((sum, v) => sum + v, 0)
        / scores.length) * 100) / 100;
      const mid = Math.floor(scores.length / 2);
      const median = scores.length % 2
        ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
      const wantsAvg = has("average", "avg", "mean");
      const wantsMedian = has("median");
      return wantsAvg && wantsMedian
        ? `, average maturity ${avg}/5, median maturity ${median}/5`
        : wantsAvg ? `, average maturity ${avg}/5`
        : `, median maturity ${median}/5`;
    };
    const parts = tiers.map((tier) => {
      const inTier = applyState(scoped.filter((r) => r.tier === tier));
      const name = rows.find((r) => r.tier === tier)?.tierName || "";
      const ratioRow = tierRatioRows.find((r) => r.tier === tier);
      const metricPart = tierRatio
        ? (ratioRow
          ? `, ${ratioRow.numTotal} ${tierRatio.num}, ${ratioRow.denTotal} ${tierRatio.den}, ${fmtTierRatio(ratioRow)} ${tierRatioLabel}`
          : "")
        : bothTierMetrics
        ? `, ${inTier.reduce((sum, r) => sum + r.users, 0)} users, ${inTier.reduce((sum, r) => sum + r.devices, 0)} devices${profileStatPart(inTier)}`
        : metric
        ? `, ${inTier.reduce((sum, r) => sum + r[metric], 0)} ${metric}${profileStatPart(inTier)}` : "";
      const sharePart = shareMetric
        ? `, ${sharePercent(inTier.reduce((sum, r) => sum + r[shareMetric], 0), shareMetricTotal)} of total ${shareMetric}`
        : wantsShare
        ? `, ${sharePercent(inTier.length, scoped.length)}` : "";
      return `Tier ${tier} (${name}) ${inTier.length}${sharePart}${metricPart}${tierMaturityStat(inTier)} (${listOf(inTier)})`;
    });
    // Metric winner / threshold / ordinal beside the
    // distribution ("which tier has the most users?", "tiers
    // with more than 100 users", Hinglish "100 se zyada users
    // wale tiers", "second tier by users", "dusra tier users
    // ke hisaab se") names the winning, passing, or ranked
    // tiers first, like the sites-by-tier form; before, only
    // the distribution answered and the superlative,
    // threshold, or ordinal was dropped.
    let tierHeadline = "";
    if (tierRatio && tierRatioRows.length) {
      const TIER_RATIO_ORDINALS = ordinalLookup();
      const ordWord = tokens.find((t) => TIER_RATIO_ORDINALS[t]);
      const ord = ordWord ? TIER_RATIO_ORDINALS[ordWord]
        : has("top") ? 1 : null;
      // Hinglish "sabse kam" is fewest; "sabse" alone only
      // intensifies, the raw "kam" carries the direction.
      const fewest = /\bkam\b/i.test(lower)
        || (has("fewest", "least", "lowest", "smallest")
          && !has("most", "highest", "largest", "biggest"));
      const levels = [...new Set(tierRatioRows.map((r) =>
        Math.round(r.ratio * 1e9) / 1e9))]
        .sort((a, b) => fewest ? a - b : b - a);
      const ranked = [...tierRatioRows].sort((a, b) =>
        (fewest ? a.ratio - b.ratio : b.ratio - a.ratio)
        || a.tier - b.tier);
      const rankingPart = `Tiers by ${tierRatioLabel} ratio: ${ranked.map((r) => `Tier ${r.tier} (${r.name}) ${fmtTierRatio(r)} (${r.numTotal} ${tierRatio.num}, ${r.denTotal} ${tierRatio.den}, ${r.clients} client${r.clients === 1 ? "" : "s"})`).join("; ")}. `;
      if (ord && ord > 1) {
        const word = ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (ord <= levels.length) {
          const level = levels[ord - 1];
          const picks = tierRatioRows.filter((r) =>
            Math.abs(r.ratio - level) < 1e-9);
          const topNames = tierRatioRows.filter((r) =>
            Math.abs(r.ratio - levels[0]) < 1e-9)
            .map((r) => `Tier ${r.tier} (${r.name})`);
          tierHeadline = `${capWord} distinct level by ${tierRatioLabel} per tier: ${picks.map((r) => `Tier ${r.tier} (${r.name})`).join(" and ")} (${fmtTierRatio(picks[0])} ${tierRatioLabel}, ${picks[0].numTotal} ${tierRatio.num} / ${picks[0].denTotal} ${tierRatio.den} across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}; ${fewest ? "bottom" : "top"} level ${(Math.round(levels[0] * 100) / 100).toFixed(2)} held by ${topNames.join(" and ")}). ${rankingPart}`;
        } else {
          tierHeadline = `${capWord} distinct level by ${tierRatioLabel} per tier: none, there ${levels.length === 1 ? "is" : "are"} only ${levels.length} distinct level${levels.length === 1 ? "" : "s"} (${levels.map((l) => (Math.round(l * 100) / 100).toFixed(2)).join(", ")}). ${rankingPart}`;
        }
      } else if (has("most", "highest", "largest", "biggest", "sabse",
        "fewest", "least", "lowest", "smallest", "kam", "top")) {
        const edge = levels[0];
        const leaders = tierRatioRows.filter((r) =>
          Math.abs(r.ratio - edge) < 1e-9);
        tierHeadline = `${fewest ? "Fewest" : "Most"} ${tierRatioLabel} by tier: ${leaders.map((r) => `Tier ${r.tier} (${r.name})`).join(" and ")} (${fmtTierRatio(leaders[0])} ${tierRatioLabel}${leaders.length > 1 ? " each" : `, ${leaders[0].numTotal} ${tierRatio.num} / ${leaders[0].denTotal} ${tierRatio.den} across ${leaders[0].clients} client${leaders[0].clients === 1 ? "" : "s"}`}). ${rankingPart}`;
      } else {
        // Bare ratio distribution ("tiers by devices per
        // user", "average devices per user by tier"): the
        // aggregate ratio per tier is the answer; before,
        // average devices per client answered instead.
        tierHeadline = rankingPart;
      }
    } else if (metric && !has("average", "avg", "mean", "median")) {
      const tierRows = tiers.map((tier) => {
        const inTier = applyState(scoped.filter((r) => r.tier === tier));
        return { tier, name: rows.find((r) => r.tier === tier)?.tierName || "",
          clients: inTier.length,
          sum: inTier.reduce((sum, r) => sum + r[metric], 0) };
      });
      const tierThresholdEn = lower.match(
        /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
      const tierThresholdHi = tierThresholdEn ? null
        : lower.match(
          /(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/)
          || lower.match(
            /\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
      const tierThreshold = tierThresholdEn
        ? { phrase: tierThresholdEn[1], value: tierThresholdEn[2],
            metricWord: tierThresholdEn[3] }
        : tierThresholdHi
          ? (/^\d/.test(tierThresholdHi[1])
            ? { phrase: tierThresholdHi[2] === "kam" ? "fewer than" : "more than",
                value: tierThresholdHi[1], metricWord: tierThresholdHi[3] }
            : { phrase: tierThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                value: tierThresholdHi[2], metricWord: tierThresholdHi[3] })
          : null;
      const TIER_ORDINALS = ordinalLookup();
      const tierOrdinalWord = tokens.find((t) => TIER_ORDINALS[t]);
      const tierOrdinal = tierOrdinalWord ? TIER_ORDINALS[tierOrdinalWord] : null;
      // Ordinal beside threshold ("second tier with more
      // than 200 devices", Hinglish "dusra tier 200 se zyada
      // devices") ranks within the passing tiers, mirroring
      // maturity/status; before, the threshold headline
      // answered and the ordinal was dropped.
      const tierFilter = tierThreshold
        && tierThreshold.metricWord.startsWith(metric.slice(0, -1))
        ? (() => {
            const phrase = tierThreshold.phrase;
            const n = Number(tierThreshold.value.replace(/,/g, ""));
            const passes = (v) => phrase === "exactly" ? v === n
              : ["more than", "greater than", "over", "above"].includes(phrase) ? v > n
              : phrase === "at least" ? v >= n
              : phrase === "at most" ? v <= n : v < n;
            return { phrase, n, pool: tierRows.filter((r) => passes(r.sum)) };
          })()
        : null;
      if (tierFilter && !(tierOrdinal && tierOrdinal > 1)) {
        const shown = [...tierFilter.pool].sort((a, b) => b.sum - a.sum);
        tierHeadline = `Tiers with ${tierFilter.phrase} ${tierFilter.n} ${metric} (${shown.length} of ${tierRows.length}): ${shown.length ? shown.map((r) => `Tier ${r.tier} (${r.name}) ${r.sum} ${metric} across ${r.clients} client${r.clients === 1 ? "" : "s"}`).join("; ") : "none"}. `;
      } else if (tierOrdinal && tierOrdinal > 1) {
        // Ordinal ranks distinct metric levels, ties named
        // together, like the group ordinal branch; "first
        // tier" keeps the winner reading below.
        const rows = tierFilter ? tierFilter.pool : tierRows;
        const ascending = has("fewest", "least", "lowest", "smallest", "kam")
          && !has("most", "highest", "largest", "biggest", "sabse");
        const levels = [...new Set(rows.map((r) => r.sum))]
          .sort((a, b) => ascending ? a - b : b - a);
        const word = tierOrdinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (tierOrdinal <= levels.length) {
          const level = levels[tierOrdinal - 1];
          const picks = rows.filter((r) => r.sum === level);
          const topNames = rows.filter((r) => r.sum === levels[0])
            .map((r) => `Tier ${r.tier} (${r.name})`);
          tierHeadline = `${capWord} distinct level by total ${metric} per tier: ${picks.map((r) => `Tier ${r.tier} (${r.name})`).join(" and ")} (${level} ${metric} total${picks.length > 1 ? " each" : ` across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}`}; ${ascending ? "bottom" : "top"} level ${levels[0]} held by ${topNames.join(" and ")}). `;
        } else {
          tierHeadline = `${capWord} distinct level by total ${metric} per tier${tierFilter ? ` with ${tierFilter.phrase} ${tierFilter.n} ${metric}` : ""}: none, there ${levels.length === 1 ? "is" : "are"} only ${levels.length} distinct level${levels.length === 1 ? "" : "s"} (${levels.join(", ")})${tierFilter ? ` among tiers with ${tierFilter.phrase} ${tierFilter.n} ${metric}` : ""}. `;
        }
      } else if (has("most", "highest", "largest", "biggest", "sabse")
        || has("fewest", "least", "lowest", "smallest", "kam")) {
        const fewest = has("fewest", "least", "lowest", "smallest", "kam")
          && !has("most", "highest", "largest", "biggest", "sabse");
        const edge = fewest
          ? Math.min(...tierRows.map((r) => r.sum))
          : Math.max(...tierRows.map((r) => r.sum));
        const leaders = tierRows.filter((r) => r.sum === edge);
        tierHeadline = `${fewest ? "Fewest" : "Most"} ${metric} by tier: ${leaders.map((r) => `Tier ${r.tier} (${r.name})`).join(" and ")} (${edge} ${metric} total${leaders.length > 1 ? " each" : ` across ${leaders[0].clients} client${leaders[0].clients === 1 ? "" : "s"}`}). `;
      }
    }
    if (!metric) {
      tierHeadline = countGroupHeadline(tiers.map((tier) => ({
        name: `Tier ${tier} (${rows.find((r) => r.tier === tier)?.tierName || ""})`,
        clients: applyState(scoped.filter((r) => r.tier === tier)).length
      })), "tier", "Tiers");
      // Superlative beside the per-tier maturity figure ranks
      // the tiers by that figure, ties named together.
      if (has("maturity") && has("average", "avg", "mean", "median")
        && has("most", "highest", "largest", "biggest", "sabse",
          "fewest", "least", "lowest", "smallest", "kam")) {
        const useMedian = has("median")
          && !has("average", "avg", "mean");
        const statOf = (list) => {
          const scores = list.map((r) => r.maturity)
            .sort((a, b) => a - b);
          if (!scores.length) return null;
          if (!useMedian) {
            return Math.round((scores.reduce((sum, v) => sum + v, 0)
              / scores.length) * 100) / 100;
          }
          const mid = Math.floor(scores.length / 2);
          return scores.length % 2
            ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
        };
        const statRows = tiers.map((tier) => {
          const inTier = applyState(
            scoped.filter((r) => r.tier === tier));
          return { tier,
            name: rows.find((r) => r.tier === tier)?.tierName || "",
            clients: inTier.length, stat: statOf(inTier) };
        }).filter((r) => r.stat !== null);
        if (statRows.length) {
          const fewest = has("fewest", "least", "lowest",
            "smallest", "kam")
            && !has("most", "highest", "largest", "biggest", "sabse");
          const edge = fewest
            ? Math.min(...statRows.map((r) => r.stat))
            : Math.max(...statRows.map((r) => r.stat));
          const leaders = statRows.filter((r) => r.stat === edge);
          tierHeadline = `${fewest ? "Lowest" : "Highest"} `
            + `${useMedian ? "median" : "average"} maturity by tier: `
            + `${leaders.map((r) => `Tier ${r.tier} (${r.name})`).join(" and ")} `
            + `(${edge}/5${leaders.length > 1 ? " each" : ` across ${leaders[0].clients} client${leaders[0].clients === 1 ? "" : "s"}`}). `;
        }
      }
    }
    return finish(
      `${tierHeadline}${statePart ? statePart[0].toUpperCase() + statePart.slice(1) : ""}Clients by tier${scopeSuffix}: ${parts.join("; ")}.`,
      applyState(scoped));
  }

  if (maturityIntent) {
    // Score threshold ("clients with maturity at least 3",
    // "how many clients have maturity below 3", "maturity at
    // most 2 clients", Hinglish "maturity 3 ya usse zyada wale
    // clients", "maturity 4 se kam wale clients", "maturity kam
    // se kam 3 wale clients") filters clients by score; before,
    // the distribution, the exact-score roster, the top-N slice
    // ("at most 2 clients" read as most-2), or the lowest level
    // answered and the threshold was dropped or inverted. The
    // group forms keep their reading: "maturity with more than
    // 2 clients" (phrase not beside maturity) and "maturity 2
    // se zyada clients" (no "wale") are client-count thresholds.
    // Maturity range ("clients with maturity between 3 and
    // 4", "maturity score between 2 and 3", Hinglish
    // "maturity 3 se 4 ke beech wale clients") filters by
    // score inclusive; before, the whole maturity
    // distribution answered and the range was dropped.
    const maturityRange = lower.match(
      /\bmaturity(?:\s+score)?\s+between\s+(\d)\s+and\s+(\d)\b/)
      || lower.match(/\bmaturity\s+(\d)\s+se\s+(\d)\s+ke\s+beech\b/);
    if (maturityRange) {
      const lo = Math.min(Number(maturityRange[1]), Number(maturityRange[2]));
      const hi = Math.max(Number(maturityRange[1]), Number(maturityRange[2]));
      const shown = applyState(scoped.filter(
        (r) => r.maturity >= lo && r.maturity <= hi))
        .sort((a, b) => b.maturity - a.maturity
          || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Clients with maturity between ${lo}/5 and ${hi}/5${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${r.maturity}/5`).join("; ") : "none"}.`
        + profileMetricSentence(shown),
        shown);
    }
    const maturityThresholdEn = lower.match(
      /\bmaturity(?:\s+score)?\s+(at least|at most|more than|greater than|over|above|below|under|less than|fewer than)\s+(\d)\b/);
    const maturityThresholdHi = maturityThresholdEn ? null
      : lower.match(/\bmaturity\s+(\d)\s+ya\s+usse\s+(zyada|kam)\b/)
        || lower.match(/\bmaturity\s+(\d)\s+se\s+(kam|zyada|jyada|adhik)\s+wale\b/)
        || lower.match(/\bmaturity\s+(kam se kam|zyada se zyada)\s+(\d)\b/);
    const maturityThreshold = maturityThresholdEn
      ? { phrase: maturityThresholdEn[1], n: Number(maturityThresholdEn[2]) }
      : maturityThresholdHi
        ? (/^\d$/.test(maturityThresholdHi[1])
          ? { phrase: maturityThresholdHi[2] === "kam"
              ? (lower.includes("ya usse kam") ? "at most" : "below")
              : (lower.includes("ya usse zyada") ? "at least" : "more than"),
              n: Number(maturityThresholdHi[1]) }
          : { phrase: maturityThresholdHi[1] === "kam se kam"
              ? "at least" : "at most",
              n: Number(maturityThresholdHi[2]) })
        : null;
    if (maturityThreshold) {
      const { phrase, n } = maturityThreshold;
      const passes = phrase === "at least" ? (r) => r.maturity >= n
        : phrase === "at most" ? (r) => r.maturity <= n
        : ["more than", "greater than", "over", "above"].includes(phrase)
          ? (r) => r.maturity > n
          : (r) => r.maturity < n;
      const shown = applyState(scoped.filter(passes))
        .sort((a, b) => b.maturity - a.maturity
          || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Clients with maturity ${phrase} ${n}/5${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${r.maturity}/5`).join("; ") : "none"}.`
        + profileMetricSentence(shown),
        shown);
    }
    // "maturity 2 se zyada clients": the number is a
    // client-count threshold, not a maturity score; before,
    // the maturity 2/5 roster answered.
    const scoreMatch = /\bmaturity(?:\s+score)?\s+\d+\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?|clients?)\b/.test(lower)
      ? null
      : lower.match(/maturity(?:\s+score)?\s+(\d)\b/)
        || lower.match(/\b(\d)\s*\/\s*5\b/);
    if (scoreMatch) {
      const score = Number(scoreMatch[1]);
      const shown = applyState(scoped.filter((r) => r.maturity === score));
      const count = wantsShare
        ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
        : `${shown.length} of ${scoped.length}`;
      return finish(
        `Maturity ${score}/5 ${statePart}clients${scopeSuffix} (${count}): ${listOf(shown)}.${profileMetricSentence(shown)}`,
        shown);
    }
    const pool = applyState(scoped);
    // "average/median maturity by region/status" states that
    // score figure per group, mirroring the by-tier form;
    // before, only the fleet average/median answered and the
    // grouping asked for was dropped ("which region has
    // highest average maturity" named no region at all).
    // Manager/tech-lead groupings are the same shape over
    // MANAGED_BY/TECH_LEAD edges ("which manager has the
    // highest average maturity" named no manager at all).
    // Industry/stack groupings ride IN_INDUSTRY/RUNS_STACK
    // the same way ("average maturity by industry" and
    // "median maturity by tech stack" answered only the
    // fleet figure, grouping dropped).
    const maturityGroupWord = has("region", "regions", "city", "cities")
      ? "region"
      : has("manager", "managers") ? "manager"
      : has("tech") && has("lead", "leads") ? "tech lead"
      : has("industry", "industries") ? "industry"
      : has("stack", "stacks", "archetype", "archetypes") ? "stack"
      : has("status", "statuses") ? "status" : null;
    if (maturityGroupWord && !profileMetric && !profileRatio
      && has("average", "avg", "mean", "median")
      && pool.length) {
      const edgeType = maturityGroupWord === "region" ? "LOCATED_IN"
        : maturityGroupWord === "manager" ? "MANAGED_BY"
        : maturityGroupWord === "tech lead" ? "TECH_LEAD"
        : maturityGroupWord === "industry" ? "IN_INDUSTRY"
        : maturityGroupWord === "stack" ? "RUNS_STACK" : null;
      const edgeGroupOf = edgeType ? new Map(edges
        .filter((e) => e?.type === edgeType)
        .map((e) => [e.source, labelById.get(e.target) || e.target]))
        : null;
      const groupOf = (r) => edgeGroupOf
        ? (edgeGroupOf.get(r.id) || `Unknown ${maturityGroupWord}`)
        : r.status;
      const groups = [...new Set(pool.map(groupOf))];
      const statOf = (list, useMedian) => {
        const scores = list.map((r) => r.maturity)
          .sort((a, b) => a - b);
        if (!useMedian) {
          return Math.round((scores.reduce((sum, v) => sum + v, 0)
            / scores.length) * 100) / 100;
        }
        const mid = Math.floor(scores.length / 2);
        return scores.length % 2
          ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
      };
      const wantsAvg = has("average", "avg", "mean");
      const wantsMedian = has("median");
      const groupRows = groups.map((name) => {
        const list = pool.filter((r) => groupOf(r) === name);
        return { name, list,
          avg: statOf(list, false), median: statOf(list, true) };
      });
      const parts = groupRows.map((g) => `${g.name} ${g.list.length}`
        + (wantsAvg && wantsMedian
          ? `, average maturity ${g.avg}/5, median maturity ${g.median}/5`
          : wantsAvg ? `, average maturity ${g.avg}/5`
          : `, median maturity ${g.median}/5`)
        + ` (${listOf(g.list)})`);
      let headline = "";
      if (has("most", "highest", "largest", "biggest", "sabse",
        "fewest", "least", "lowest", "smallest", "kam")) {
        const useMedian = wantsMedian && !wantsAvg;
        const fewest = has("fewest", "least", "lowest",
          "smallest", "kam")
          && !has("most", "highest", "largest", "biggest", "sabse");
        const valueOf = (g) => useMedian ? g.median : g.avg;
        const edge = fewest
          ? Math.min(...groupRows.map(valueOf))
          : Math.max(...groupRows.map(valueOf));
        const leaders = groupRows.filter((g) => valueOf(g) === edge);
        headline = `${fewest ? "Lowest" : "Highest"} `
          + `${useMedian ? "median" : "average"} maturity by ${maturityGroupWord}: `
          + `${leaders.map((g) => g.name).join(" and ")} `
          + `(${edge}/5${leaders.length > 1 ? " each" : ` across ${leaders[0].list.length} client${leaders[0].list.length === 1 ? "" : "s"}`}). `;
      }
      return finish(
        `${headline}Clients by ${maturityGroupWord}${scopeSuffix}: ${parts.join("; ")}.`,
        pool);
    }
    // "clients by maturity average devices" wants the average
    // devices per maturity group, not the average maturity
    // score; the score form keeps its reading only when no
    // devices/users metric is named.
    if (has("average", "avg", "mean") && !profileMetric && !profileRatio) {
      const avg = pool.length
        ? Math.round((pool.reduce((sum, r) => sum + r.maturity, 0) / pool.length) * 100) / 100
        : 0;
      // "which/how many clients are above/below/at the
      // average maturity" names that side of the average too,
      // mirroring the median form; before, only the average
      // score answered and the roster asked for was dropped.
      const sidePart = (word, list) => has(word)
        ? ` Clients ${word} the average (${list.length}): ${list.length ? list.map((r) => `${r.label} ${r.maturity}/5`).join("; ") : "none"}.`
        : "";
      const atPart = /\bat (?:the )?(?:average|mean)\b/.test(lower)
        ? sidePart("at", pool.filter((r) => r.maturity === avg))
        : "";
      return finish(
        `Average maturity${scopeSuffix}: ${avg}/5 across ${pool.length} clients.`
        + sidePart("above", pool.filter((r) => r.maturity > avg))
        + sidePart("below", pool.filter((r) => r.maturity < avg))
        + atPart,
        pool);
    }
    // "median maturity score" wants the median score itself;
    // before, only the distribution roster answered and the
    // median was never named (average already had its branch).
    if (has("median") && !profileMetric && !profileRatio && pool.length) {
      const scores = pool.map((r) => r.maturity).sort((a, b) => a - b);
      const mid = Math.floor(scores.length / 2);
      const median = scores.length % 2
        ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
      const avg = Math.round((scores.reduce((sum, v) => sum + v, 0)
        / scores.length) * 100) / 100;
      // "which clients are above/below the median" names that
      // side of the median too; before, only the median score
      // answered and the roster asked for was dropped.
      const sidePart = (word, list) => has(word)
        ? ` Clients ${word} the median (${list.length}): ${list.length ? list.map((r) => `${r.label} ${r.maturity}/5`).join("; ") : "none"}.`
        : "";
      const atPart = /\bat (?:the )?median\b/.test(lower)
        ? sidePart("at", pool.filter((r) => r.maturity === median))
        : "";
      return finish(
        `Median maturity${scopeSuffix}: ${median}/5 across ${pool.length} clients (average ${avg}/5).`
        + sidePart("above", pool.filter((r) => r.maturity > median))
        + sidePart("below", pool.filter((r) => r.maturity < median))
        + atPart,
        pool);
    }
    // Top/bottom-N slice by score ("top 3 clients by maturity",
    // "bottom 3 clients by maturity", Hinglish "sabse kam
    // maturity wale 3 clients") wants that slice of clients,
    // ties at the cutoff shown; before, the score distribution
    // or the single extreme level answered and the N was dropped.
    const maturitySlice = !profileMetric && !profileRatio
      ? (lower.match(/\b(top|bottom|last|first)\s+(\d+)\b/)
        || lower.match(/\b(lowest|highest|fewest|most|kam|zyada)\b[^?]*?\b(\d+)\s+clients?\b/)
        || lower.match(/\b(\d+)\s+clients?\b[^?]*?\b(lowest|highest|fewest|most)\b/))
      : null;
    if (maturitySlice && pool.length) {
      const dirWord = maturitySlice[1];
      const sliceN = Number(maturitySlice[2]);
      const ascending = ["bottom", "last", "lowest", "fewest", "kam"]
        .includes(dirWord);
      if (sliceN >= 1) {
        const ranked = [...pool].sort((a, b) =>
          (ascending ? a.maturity - b.maturity : b.maturity - a.maturity)
          || a.shortId.localeCompare(b.shortId));
        const shown = ranked.length <= sliceN ? ranked
          : ranked.filter((r, i) =>
            i < sliceN || r.maturity === ranked[sliceN - 1].maturity);
        const tieNote = shown.length > sliceN
          ? ` (${shown.length} shown: tie at the cutoff)` : "";
        return finish(
          `${ascending ? "Bottom" : "Top"} ${sliceN} clients by maturity${scopeSuffix}${tieNote}: `
          + `${shown.map((r) => `${r.label} ${r.maturity}/5`).join("; ")}.`,
          shown);
      }
    }
    // Hinglish superlatives normalize before this builder runs:
    // sabse/zyada arrive as "most", kam as "fewest".
    const lowest = has("lowest", "least", "kam", "fewest", "minimum");
    const highest = has("highest", "most", "sabse") && !lowest;
    if ((highest || lowest) && pool.length && !profileRatio
      // "which maturity has most clients" ranks scores by
      // client count, not by score value; the count headline
      // below answers it.
      && !countSuperlative()
      && !/\b(more than|fewer than|less than|at least|at most|over|under|above|below)\s+\d|\d+\s+se\s+(zyada|jyada|adhik|kam)\b/.test(lower)) {
      const extreme = lowest
        ? Math.min(...pool.map((r) => r.maturity))
        : Math.max(...pool.map((r) => r.maturity));
      const shown = pool.filter((r) => r.maturity === extreme);
      return finish(
        `${lowest ? "Lowest" : "Highest"} maturity${scopeSuffix}: ${extreme}/5 (${shown.length} of ${pool.length}): ${listOf(shown)}.`,
        shown);
    }
    if (!pool.length) {
      return finish(`Clients by maturity${scopeSuffix}: none.`, pool);
    }
    const scores = [...new Set(pool.map((r) => r.maturity))].sort((a, b) => b - a);
    // Ordinal beside maturity + metric ("second maturity by
    // users", "dusri maturity users ke hisaab se") ranks the
    // distinct metric levels across scores, ties named, like
    // the tier form; before, only the distribution answered
    // and the ordinal was dropped. "First" keeps the winner
    // reading above.
    let maturityHeadline = "";
    if (profileRatio) {
      maturityHeadline = groupRatioHeadline(scores.map((score) => {
        const atScore = pool.filter((r) => r.maturity === score);
        return { name: `maturity ${score}/5`, clients: atScore.length, list: atScore };
      }), "maturity score", "Maturity scores");
    } else if (profileMetric && !has("average", "avg", "mean", "median")) {
      const MATURITY_ORDINALS = ordinalLookup();
      const ordWord = tokens.find((t) => MATURITY_ORDINALS[t]);
      const ord = ordWord ? MATURITY_ORDINALS[ordWord] : null;
      // Threshold beside maturity ("maturity with more than
      // 150 users", "150 se zyada users wali maturity") names
      // the passing scores, mirroring the tier form; combined
      // with an ordinal it ranks within the passing scores.
      // Before, only the distribution answered.
      const matThresholdEn = lower.match(
        /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
      const matThresholdHi = matThresholdEn ? null
        : lower.match(/(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/)
          || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
      const matThreshold = matThresholdEn
        ? { phrase: matThresholdEn[1], value: matThresholdEn[2], metricWord: matThresholdEn[3] }
        : matThresholdHi
          ? (/^\d/.test(matThresholdHi[1])
            ? { phrase: matThresholdHi[2] === "kam" ? "fewer than" : "more than",
                value: matThresholdHi[1], metricWord: matThresholdHi[3] }
            : { phrase: matThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                value: matThresholdHi[2], metricWord: matThresholdHi[3] })
          : null;
      const matRowsAll = scores.map((score) => {
        const atScore = pool.filter((r) => r.maturity === score);
        return { score, clients: atScore.length,
          sum: atScore.reduce((sum, r) => sum + r[profileMetric], 0) };
      });
      const matFilter = matThreshold
        && matThreshold.metricWord.startsWith(profileMetric.slice(0, -1))
        ? (() => {
            const phrase = matThreshold.phrase;
            const n = Number(matThreshold.value.replace(/,/g, ""));
            const passes = (v) => phrase === "exactly" ? v === n
              : ["more than", "greater than", "over", "above"].includes(phrase) ? v > n
              : phrase === "at least" ? v >= n
              : phrase === "at most" ? v <= n : v < n;
            return { phrase, n, pool: matRowsAll.filter((r) => passes(r.sum)) };
          })()
        : null;
      if (matFilter && !(ord && ord > 1)) {
        const shown = [...matFilter.pool].sort((a, b) => b.sum - a.sum);
        maturityHeadline = `Maturity scores with ${matFilter.phrase} ${matFilter.n} ${profileMetric} (${shown.length} of ${matRowsAll.length}): ${shown.length ? shown.map((r) => `maturity ${r.score}/5 ${r.sum} ${profileMetric} across ${r.clients} client${r.clients === 1 ? "" : "s"}`).join("; ") : "none"}. `;
      } else if (ord && ord > 1) {
        const rows = matFilter ? matFilter.pool : matRowsAll;
        const ascending = has("fewest", "least", "lowest", "smallest", "kam")
          && !has("most", "highest", "largest", "biggest", "sabse");
        const levels = [...new Set(rows.map((r) => r.sum))]
          .sort((a, b) => ascending ? a - b : b - a);
        const word = ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
          ordinalWordFor(parseInt(d, 10)));
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (ord <= levels.length) {
          const level = levels[ord - 1];
          const picks = rows.filter((r) => r.sum === level);
          const topNames = rows.filter((r) => r.sum === levels[0])
            .map((r) => `maturity ${r.score}/5`);
          maturityHeadline = `${capWord} distinct level by total ${profileMetric} per maturity score: ${picks.map((r) => `maturity ${r.score}/5`).join(" and ")} (${level} ${profileMetric} total${picks.length > 1 ? " each" : ` across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}`}; ${ascending ? "bottom" : "top"} level ${levels[0]} held by ${topNames.join(" and ")}). `;
        } else {
          maturityHeadline = `${capWord} distinct level by total ${profileMetric} per maturity score${matFilter ? ` with ${matFilter.phrase} ${matFilter.n} ${profileMetric}` : ""}: none, there are only ${levels.length} distinct levels (${levels.join(", ")})${matFilter ? ` among maturity scores with ${matFilter.phrase} ${matFilter.n} ${profileMetric}` : ""}. `;
        }
      }
    }
    if (!profileMetric) {
      maturityHeadline = countGroupHeadline(scores.map((score) => ({
        name: `maturity ${score}/5`,
        clients: pool.filter((r) => r.maturity === score).length
      })), "maturity score", "Maturity scores");
    }
    const parts = scores.map((score) => {
      const atScore = pool.filter((r) => r.maturity === score);
      // Share beside the distribution ("maturity share kitna
      // hai") states each score's slice, mirroring the tier
      // distribution; before, counts only, no percentage.
      const sharePart = wantsShare
        ? `, ${sharePercent(atScore.length, scoped.length)}` : "";
      const metricPart = groupRatioPart(atScore) ?? (profileMetric
        ? `, ${atScore.reduce((sum, r) => sum + r[profileMetric], 0)} ${profileMetric}${profileStatPart(atScore)}` : "");
      return `${score}/5 ${atScore.length}${sharePart}${metricPart} (${listOf(atScore)})`;
    });
    return finish(`${maturityHeadline}Clients by maturity${scopeSuffix}: ${parts.join("; ")}.`, pool);
  }

  if (contractIntent) {
    const pool = applyState(scoped).filter((r) => r.contractEnd);
    // Relative year ("agle saal kitne contracts expire honge",
    // "next year contracts expiring", "is saal", "this year",
    // "pichle saal", "last year") resolves against asOf like
    // an explicit year; before, the full expiry list (or the
    // earliest expiry for "next") answered and the year was
    // dropped.
    const relativeYear = /\b(agle|agla|next)\s+(saal|year)\b/.test(lower) ? 1
      : /\b(pichle|pichla|last|previous)\s+(saal|year)\b/.test(lower) ? -1
      : /\b(is\s+saal|this\s+year|current\s+year)\b/.test(lower) ? 0
      : null;
    const yearMatch = lower.match(/\b(20\d{2})\b/)
      || (relativeYear !== null
        ? [null, String(Number(String(asOf).slice(0, 4)) + relativeYear)]
        : null);
    const startAsk = has("start", "starts", "starting", "started", "shuru",
      "began", "begin", "oldest", "newest", "joined", "join",
      "onboarded", "onboarding");
    const dateOf = (r) => startAsk ? r.contractStart : r.contractEnd;
    const ordered = [...pool].sort((a, b) =>
      dateOf(a).localeCompare(dateOf(b)) || a.shortId.localeCompare(b.shortId));
    // Expiry / joined window ("contracts expiring within 1
    // year", "expiring in the next 12 months", "expire within
    // 365 days", Hinglish "agle 1 saal mein expire hone wale
    // contracts"; "clients joined in the last 2 years",
    // "pichle 3 saal mein joined clients") filters by date
    // distance from asOf; before, the full expiry list, the
    // earliest expiry, or the most-recently-joined headline
    // answered and the window was dropped. A bare relative
    // year ("next year", "last year") keeps its exact-year
    // reading below; only a numbered window lands here.
    const windowEn = lower.match(
      /\b(?:within|in the next|in next|next|coming|last|past)\s+(\d+)\s+(days?|months?|years?)\b/);
    const windowHi = windowEn ? null
      : lower.match(/\b(?:agle|agla|aane wale|pichle|pichla)\s+(\d+)\s+(din|mahine|saal)\b/)
        || lower.match(/\b(\d+)\s+(din|mahine|saal)\s+mein\s+(?:expire|joined)\b/);
    const windowMatch = windowEn
      ? { n: Number(windowEn[1]), unit: windowEn[2],
          past: /\b(?:last|past)\s+\d/.test(lower) }
      : windowHi
        ? { n: Number(windowHi[1]),
            unit: windowHi[2] === "din" ? "days"
              : windowHi[2] === "mahine" ? "months" : "years",
            past: /\bpichl/.test(lower) }
        : null;
    if (windowMatch && pool.length && !has("longest", "shortest")) {
      const { n, unit, past } = windowMatch;
      const base = new Date(`${String(asOf).slice(0, 10)}T00:00:00Z`);
      const shifted = new Date(base);
      if (unit.startsWith("day")) shifted.setUTCDate(shifted.getUTCDate() + (past ? -n : n));
      else if (unit.startsWith("month")) shifted.setUTCMonth(shifted.getUTCMonth() + (past ? -n : n));
      else shifted.setUTCFullYear(shifted.getUTCFullYear() + (past ? -n : n));
      const bound = shifted.toISOString().slice(0, 10);
      const asOfDate = String(asOf).slice(0, 10);
      const shown = past
        ? ordered.filter((r) => dateOf(r) >= bound && dateOf(r) <= asOfDate)
        : ordered.filter((r) => dateOf(r) >= asOfDate && dateOf(r) <= bound);
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      const unitWord = n === 1 ? unit.replace(/s$/, "") : unit;
      const subject = past
        ? `${joinedAsk ? "Clients joined" : "Contracts starting"} in the last ${n} ${unitWord}`
        : `Contracts expiring within ${n} ${unitWord} of ${asOfDate}`;
      return finish(
        `${subject}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${dateOf(r)}`).join("; ") : "none"}.`,
        shown);
    }
    // Contract-duration threshold ("contract longer than 7
    // years", "contract duration at least 8 years", "shorter
    // than 6 years", "exactly 7 years contract", Hinglish
    // "7 saal se lamba contract", "kam se kam 8 saal ka
    // contract") filters by end minus start on the calendar
    // anniversary, so identical whole-year contracts never
    // split on leap days; before, the expiry list or the
    // longest-contract headline answered and the threshold
    // was dropped. "Joined more than N years ago" is an age
    // ask, not a duration, and keeps its own path.
    const durationThresholdEn = /\bago\b/.test(lower) ? null
      : lower.match(/\b(longer than|shorter than|more than|less than|fewer than|at least|at most|over|under|above|below|exactly)\s+(\d+(?:\.\d+)?)\s*(?:years?|yrs?)\b/);
    const durationThresholdHi = durationThresholdEn ? null
      : lower.match(/\b(\d+(?:\.\d+)?)\s+saal\s+se\s+(lamba|lambi|zyada|jyada|kam|chhota|chhoti)\b/)
        || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d+(?:\.\d+)?)\s+saal\b/);
    const durationThreshold = durationThresholdEn
        && /\b(contract|contracts|duration|longer|shorter)\b/.test(lower)
      ? { phrase: durationThresholdEn[1], n: Number(durationThresholdEn[2]) }
      : durationThresholdHi
        ? (/^\d/.test(durationThresholdHi[1])
          ? { phrase: ["kam", "chhota", "chhoti"].includes(durationThresholdHi[2])
              ? "shorter than" : "longer than",
              n: Number(durationThresholdHi[1]) }
          : { phrase: durationThresholdHi[1] === "kam se kam"
              ? "at least" : "at most",
              n: Number(durationThresholdHi[2]) })
        : null;
    if (durationThreshold && pool.length) {
      const { phrase, n } = durationThreshold;
      const daysOf = (r) => Math.round(
        (Date.parse(r.contractEnd) - Date.parse(r.contractStart)) / 86400000);
      const cmpDuration = (r) => {
        if (Number.isInteger(n)) {
          const anniversary = `${Number(r.contractStart.slice(0, 4)) + n}${r.contractStart.slice(4)}`;
          return r.contractEnd < anniversary ? -1
            : r.contractEnd > anniversary ? 1 : 0;
        }
        const years = daysOf(r) / 365.25;
        return years < n ? -1 : years > n ? 1 : 0;
      };
      const passes = ["longer than", "more than", "over", "above"].includes(phrase)
        ? (r) => cmpDuration(r) > 0
        : phrase === "at least" ? (r) => cmpDuration(r) >= 0
        : phrase === "at most" ? (r) => cmpDuration(r) <= 0
        : phrase === "exactly" ? (r) => cmpDuration(r) === 0
        : (r) => cmpDuration(r) < 0;
      const ascending = ["shorter than", "less than", "fewer than", "under", "below", "at most"].includes(phrase);
      const shown = pool.filter(passes)
        .sort((a, b) => (ascending ? daysOf(a) - daysOf(b) : daysOf(b) - daysOf(a))
          || a.shortId.localeCompare(b.shortId));
      const yearsOf = (r) => {
        const cal = Number(r.contractEnd.slice(0, 4)) - Number(r.contractStart.slice(0, 4))
          - (r.contractEnd.slice(4) < r.contractStart.slice(4) ? 1 : 0);
        return r.contractEnd.slice(4) === r.contractStart.slice(4)
          ? `${cal} years` : `${(daysOf(r) / 365.25).toFixed(1)} years`;
      };
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      return finish(
        `Clients with contract ${phrase} ${n} years${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${yearsOf(r)} (${r.contractStart} to ${r.contractEnd})`).join("; ") : "none"}.`,
        shown);
    }
    // Duration superlative ("longest contract", "contract
    // duration sabse lambi kiski hai", "shortest contract",
    // "contract sabse chhota kiska hai") ranks end minus
    // start; before, the expiry list answered and the
    // duration word was dropped.
    const durationAsk = /\b(duration|longest|shortest|lambi|lamba|lambe)\b/.test(lower)
      || (has("smallest") && has("contract", "contracts"));
    // Average/median duration ("average contract duration",
    // "median contract length", "how long is the average
    // contract", "contract ki ausat duration kitni hai") wants
    // the stat itself; before, the longest-contract headline
    // or the expiry roster answered and the stat word was
    // dropped. A named metric/status keeps its own reading.
    const durationStat = has("median") ? "Median"
      : has("average", "avg", "mean") ? "Average" : null;
    if (durationStat && pool.length && !profileMetric && !profileRatio
      && !has("status", "statuses", "longest", "shortest", "expiry",
        "expire", "expires", "expiring", "renewal")
      && /\b(duration|length|long|lambi|lamba|lambe|contract|contracts)\b/.test(lower)) {
      const daysOf = (r) => Math.round(
        (Date.parse(r.contractEnd) - Date.parse(r.contractStart)) / 86400000);
      const allDays = pool.map(daysOf).sort((a, b) => a - b);
      const avgDays = allDays.reduce((sum, v) => sum + v, 0) / allDays.length;
      const mid = Math.floor(allDays.length / 2);
      const medDays = allDays.length % 2
        ? allDays[mid] : (allDays[mid - 1] + allDays[mid]) / 2;
      const fmtDays = (v) => v.toLocaleString("en-US",
        { maximumFractionDigits: 1 });
      const statDays = durationStat === "Median" ? medDays : avgDays;
      const otherDays = durationStat === "Median" ? avgDays : medDays;
      const otherWord = durationStat === "Median" ? "average" : "median";
      return finish(
        `${durationStat} contract duration${scopeSuffix}: `
        + `${fmtDays(statDays)} days (about ${(statDays / 365.25).toFixed(1)} years) `
        + `across ${pool.length} clients (${otherWord} ${fmtDays(otherDays)} days, `
        + `about ${(otherDays / 365.25).toFixed(1)} years).`,
        pool);
    }
    if (durationAsk && pool.length) {
      const daysOf = (r) => Math.round(
        (Date.parse(r.contractEnd) - Date.parse(r.contractStart)) / 86400000);
      const shortest = /\b(shortest|chhota|chhoti|chhote)\b/.test(lower)
        || has("smallest");
      const ranked = [...pool].sort((a, b) =>
        (shortest ? daysOf(a) - daysOf(b) : daysOf(b) - daysOf(a))
        || a.shortId.localeCompare(b.shortId));
      const topDays = daysOf(ranked[0]);
      const tied = ranked.filter((r) => daysOf(r) === topDays);
      const years = (topDays / 365.25).toFixed(1);
      return finish(
        `${shortest ? "Shortest" : "Longest"} contract duration${scopeSuffix}: `
        + `${tied.map((r) => `${r.label} (contract ${r.contractStart} to ${r.contractEnd})`).join(" and ")}`
        + ` — ${topDays.toLocaleString("en-US")} days (about ${years} years${tied.length > 1 ? " each" : ""}).`,
        tied);
    }
    // Year threshold ("contracts ending before 2028",
    // "contracts expiring after 2027", "expiring by 2027",
    // "how many clients joined before 2024", "joined since
    // 2025", Hinglish "2028 se pehle expire hone wale
    // contracts", "2024 se pehle joined clients") filters by
    // contract year against the boundary, mirroring the tier
    // and maturity thresholds; before, the exact-year roster
    // (or the first-joined headline) answered and the
    // before/after direction was dropped, naming the wrong
    // year entirely. "before YYYY" is year < YYYY, "after
    // YYYY" is year > YYYY, "by/until/tak YYYY" and "in or
    // before YYYY" are year <= YYYY, "since YYYY" and "in or
    // after YYYY" are year >= YYYY.
    const yearThresholdEn = lower.match(
      /\b(in or before|in or after|on or before|on or after|before|after|by|until|since)\s+(20\d{2})\b/);
    const yearThresholdHi = yearThresholdEn ? null
      : lower.match(/\b(20\d{2})\s+se\s+(pehle|baad)\b/)
        || lower.match(/\b(20\d{2})\s+ke\s+(baad)\b/)
        || lower.match(/\b(20\d{2})\s+(tak)\b/);
    const yearThreshold = yearThresholdEn
      ? { phrase: yearThresholdEn[1], year: Number(yearThresholdEn[2]) }
      : yearThresholdHi
        ? { phrase: yearThresholdHi[2] === "pehle" ? "before"
            : yearThresholdHi[2] === "tak" ? "by" : "after",
            year: Number(yearThresholdHi[1]) }
        : null;
    if (yearThreshold && pool.length) {
      const { phrase, year } = yearThreshold;
      const passesYear = (y) => phrase === "before" ? y < year
        : phrase === "after" ? y > year
        : ["by", "until", "in or before", "on or before"].includes(phrase)
          ? y <= year
          : y >= year;
      const shown = ordered.filter((r) =>
        passesYear(Number(dateOf(r).slice(0, 4))));
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      const subject = startAsk
        ? `${joinedAsk ? "Clients joined" : "Contracts starting"} ${phrase} ${year}`
        : `Contracts expiring ${phrase} ${year}`;
      return finish(
        `${subject}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${dateOf(r)}`).join("; ") : "none"}.`,
        shown);
    }
    if (yearMatch && !startAsk) {
      const year = yearMatch[1];
      const shown = ordered.filter((r) => r.contractEnd.startsWith(year));
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      return finish(
        `Contracts expiring in ${year}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${r.contractEnd}`).join("; ") : "none"}.`,
        shown);
    }
    // Joined/started in a year ("how many clients joined in
    // 2024", "clients that joined in 2023", "contracts
    // starting in 2021") filters by contract start year,
    // mirroring the expiring-in-year form; before, the
    // most-recently-joined headline answered and the year
    // was dropped. A superlative keeps its own reading.
    // A relative year ("pichle saal joined") normalizes to
    // "last", which is the year word here, not a superlative.
    if (yearMatch && startAsk && (relativeYear !== null
      || !has("oldest", "newest", "earliest",
        "latest", "first", "last", "pehle", "baad"))) {
      const year = yearMatch[1];
      const shown = ordered.filter((r) => r.contractStart.startsWith(year));
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      return finish(
        `${joinedAsk ? "Clients joined" : "Contracts starting"} in ${year}${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${r.contractStart}`).join("; ") : "none"}.`,
        shown);
    }
    // Bare share ("contract share kitna hai") wants the
    // contract-status distribution with each slice stated,
    // mirroring tier/maturity share; before, the expiry list
    // answered and the share word was dropped.
    // Threshold/ordinal beside contract status ("contract
    // status with more than 100 devices", "second contract
    // status with more than 50 devices") is the same
    // profile-status group ask, labelled contract status;
    // before, the expiry list answered and both the status
    // word and the threshold/ordinal were dropped.
    // Bare ordinal / client-count threshold beside contract
    // status ("dusra contract status", "contract status
    // with more than 1 client") is the same group ask ranked
    // by client count; before, the expiry list answered.
    const contractStatusGroupAsk = has("status", "statuses")
      && (profileRatio
        || (profileMetric
        && (/\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+\d[\d,]*\s+(users?|devices?)\b/.test(lower)
          || /\b\d[\d,]*\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/.test(lower)
          || /\b(kam se kam|zyada se zyada)\s+\d[\d,]*\s+(users?|devices?)\b/.test(lower)
          || tokens.some((t) => ordinalLookup()[t])))
        || /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+\d[\d,]*\s+clients?\b/.test(lower)
        || /\b\d[\d,]*\s+se\s+(zyada|jyada|adhik|kam)\s+clients?\b/.test(lower)
        || /\b(kam se kam|zyada se zyada)\s+\d[\d,]*\s+clients?\b/.test(lower)
        || (!profileMetric
          && (tokens.some((t) => ordinalLookup()[t]) || has("top")
            // Superlative by client count ("which contract
            // status has most clients") is the same group
            // ask; before, the expiry list answered.
            || countSuperlative())));
    if ((wantsShare || (has("by") && profileMetric)
      || contractStatusGroupAsk) && !startAsk
      && !has("earliest", "pehle", "soonest", "jaldi", "next",
        "latest", "last", "baad", "furthest")
      && !(has("first") && !contractStatusGroupAsk)) {
      const statuses = [...new Set(pool.map((r) => r.status))];
      const parts = statuses.map((status) => {
        const atStatus = pool.filter((r) => r.status === status);
        const metricPart = groupRatioPart(atStatus) ?? (profileMetric
          ? `, ${atStatus.reduce((sum, r) => sum + r[profileMetric], 0)} ${profileMetric}${profileStatPart(atStatus)}` : "");
        return `${status} ${atStatus.length}, ${sharePercent(atStatus.length, pool.length)}${metricPart} (${listOf(atStatus)})`;
      });
      let contractHeadline = "";
      if (profileRatio && pool.length) {
        contractHeadline = groupRatioHeadline(statuses.map((status) => {
          const atStatus = pool.filter((r) => r.status === status);
          return { name: status, clients: atStatus.length, list: atStatus };
        }), "contract status", "Contract statuses");
      } else if (contractStatusGroupAsk && !profileMetric && pool.length) {
        contractHeadline = countGroupHeadline(statuses.map((status) => ({
          name: status,
          clients: pool.filter((r) => r.status === status).length
        })), "contract status", "Contract statuses");
      } else if (contractStatusGroupAsk && pool.length
        && !has("average", "avg", "mean", "median")) {
        const CONTRACT_ORDINALS = ordinalLookup();
        const ordWord = tokens.find((t) => CONTRACT_ORDINALS[t]);
        const ord = ordWord ? CONTRACT_ORDINALS[ordWord] : null;
        const cThresholdEn = lower.match(
          /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
        const cThresholdHi = cThresholdEn ? null
          : lower.match(/(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/)
            || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
        const cThreshold = cThresholdEn
          ? { phrase: cThresholdEn[1], value: cThresholdEn[2], metricWord: cThresholdEn[3] }
          : cThresholdHi
            ? (/^\d/.test(cThresholdHi[1])
              ? { phrase: cThresholdHi[2] === "kam" ? "fewer than" : "more than",
                  value: cThresholdHi[1], metricWord: cThresholdHi[3] }
              : { phrase: cThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                  value: cThresholdHi[2], metricWord: cThresholdHi[3] })
            : null;
        const cRowsAll = statuses.map((status) => {
          const atStatus = pool.filter((r) => r.status === status);
          return { status, clients: atStatus.length,
            sum: atStatus.reduce((sum, r) => sum + r[profileMetric], 0) };
        });
        const cFilter = cThreshold
          && cThreshold.metricWord.startsWith(profileMetric.slice(0, -1))
          ? (() => {
              const phrase = cThreshold.phrase;
              const n = Number(cThreshold.value.replace(/,/g, ""));
              const passes = (v) => phrase === "exactly" ? v === n
                : ["more than", "greater than", "over", "above"].includes(phrase) ? v > n
                : phrase === "at least" ? v >= n
                : phrase === "at most" ? v <= n : v < n;
              return { phrase, n, pool: cRowsAll.filter((r) => passes(r.sum)) };
            })()
          : null;
        if (cFilter && !(ord && ord > 1)) {
          const shown = [...cFilter.pool].sort((a, b) => b.sum - a.sum);
          contractHeadline = `Contract statuses with ${cFilter.phrase} ${cFilter.n} ${profileMetric} (${shown.length} of ${cRowsAll.length}): ${shown.length ? shown.map((r) => `${r.status} ${r.sum} ${profileMetric} across ${r.clients} client${r.clients === 1 ? "" : "s"}`).join("; ") : "none"}. `;
        } else if (ord && ord > 1) {
          const rows = cFilter ? cFilter.pool : cRowsAll;
          const ascending = has("fewest", "least", "lowest", "smallest", "kam")
            && !has("most", "highest", "largest", "biggest", "sabse");
          const levels = [...new Set(rows.map((r) => r.sum))]
            .sort((a, b) => ascending ? a - b : b - a);
          const word = ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
            ordinalWordFor(parseInt(d, 10)));
          const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
          if (ord <= levels.length) {
            const level = levels[ord - 1];
            const picks = rows.filter((r) => r.sum === level);
            const topNames = rows.filter((r) => r.sum === levels[0])
              .map((r) => r.status);
            contractHeadline = `${capWord} distinct level by total ${profileMetric} per contract status: ${picks.map((r) => r.status).join(" and ")} (${level} ${profileMetric} total${picks.length > 1 ? " each" : ` across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}`}; ${ascending ? "bottom" : "top"} level ${levels[0]} held by ${topNames.join(" and ")}). `;
          } else {
            contractHeadline = `${capWord} distinct level by total ${profileMetric} per contract status${cFilter ? ` with ${cFilter.phrase} ${cFilter.n} ${profileMetric}` : ""}: none, there ${levels.length === 1 ? "is" : "are"} only ${levels.length} distinct level${levels.length === 1 ? "" : "s"} (${levels.join(", ")})${cFilter ? ` among contract statuses with ${cFilter.phrase} ${cFilter.n} ${profileMetric}` : ""}. `;
          }
        }
      }
      return finish(
        `${contractHeadline}Clients by contract status${scopeSuffix}: ${parts.length ? parts.join("; ") : "none"}.`,
        pool);
    }
    const earliest = has("earliest", "first", "pehle", "soonest", "jaldi", "next",
      "oldest");
    const latest = has("latest", "last", "baad", "furthest", "newest")
      || (joinedAsk && !earliest);
    if ((earliest || latest) && ordered.length) {
      const pick = latest ? ordered[ordered.length - 1] : ordered[0];
      const headline = joinedAsk
        ? (latest ? "Most recently joined" : "First joined")
        : `${latest ? "Latest" : "Earliest"} contract ${startAsk ? "start" : "expiry"}`;
      return finish(
        `${headline}${scopeSuffix}: `
        + `${pick.label} ${dateOf(pick)} (contract ${pick.contractStart} to ${pick.contractEnd}).`,
        [pick]);
    }
    return finish(
      `Contract ${startAsk ? "starts, earliest first" : "expiries, earliest first"}${scopeSuffix} (${ordered.length}): `
      + `${ordered.map((r) => `${r.label} ${dateOf(r)}`).join("; ")}.`,
      ordered);
  }

  if (sitesIntent) {
    const pool = applyState(scoped);
    const totalSites = pool.reduce((sum, r) => sum + r.sites, 0);
    // Share beside sites ("BC sites share", "Lucia sites
    // share") states the scoped sites as a slice of all
    // sites, mirroring devices/users share; before, the
    // share word was dropped in every scope and only the
    // per-client list answered.
    const fleetSites = rows.reduce((sum, r) => sum + (r.sites || 0), 0);
    const sitesSharePart = wantsShare
      ? ` That is ${sharePercent(totalSites, fleetSites)} of all sites (${totalSites} of ${fleetSites} sites across ${rows.length} clients).`
      : "";
    // A state qualifier beside sites ("BC stale sites share",
    // "missing info sites share") filters the pool like the
    // sibling paths, but the answer never named the state, so
    // a filtered list read exactly like the whole scope; an
    // empty pool also printed a bare ": .". Name the state in
    // every sites form and say "none" when the pool is empty.
    const stateLabel = state
      ? `${stateGroupLabel(state)[0].toUpperCase()}${stateGroupLabel(state).slice(1)} `
      : "";
    // Ordinal / fewest / threshold beside sites ("second
    // largest client by sites", "fewest sites", "clients with
    // more than 3 sites", "at most 1 site"): rank or filter the
    // pool itself. Before, the ordinal fell into the most-sites
    // branch and named the top client, and threshold/fewest
    // asks got the whole unfiltered per-client list. Role-group
    // forms ("second manager by sites") keep their path below.
    const sitesRoleAsk = has("manager", "managers")
      || (has("tech") && has("lead", "leads"))
      || has("city", "cities", "location", "locations")
      || has("industry", "industries")
      || has("stack", "stacks", "archetype", "archetypes")
      || has("tier", "tiers");
    // Ratio beside sites ("devices per site by tier",
    // "which tier has the most devices per site", "users per
    // site by manager") ranks aggregate metric/sites per
    // group, or per client when no group word is present;
    // before, the sites list answered and the metric word
    // was dropped, so a devices-per-site ask got site counts.
    const perSiteMatch = lower.match(/\b(devices?|users?)\s+per\s+sites?\b/);
    if (perSiteMatch) {
      const metric = perSiteMatch[1].startsWith("device") ? "devices" : "users";
      const ratioOf = (list) => {
        const sites = list.reduce((sum, r) => sum + r.sites, 0);
        const total = list.reduce((sum, r) => sum + r[metric], 0);
        return { sites, total, ratio: sites ? total / sites : 0 };
      };
      const fmt = (v) => (Math.round(v * 100) / 100).toFixed(2);
      const ascending = has("fewest", "least", "lowest", "smallest", "kam")
        && !has("most", "highest", "largest", "biggest", "sabse");
      const PER_SITE_ORDINALS = ordinalLookup();
      const ordWord = tokens.find((t) => PER_SITE_ORDINALS[t]);
      const ord = ordWord ? PER_SITE_ORDINALS[ordWord]
        : has("top") ? 1 : null;
      const group = has("manager", "managers")
        ? { type: "MANAGED_BY", noun: "manager" }
        : has("tech") && has("lead", "leads")
          ? { type: "TECH_LEAD", noun: "tech lead" }
          : has("city", "cities", "location", "locations")
            ? { type: "LOCATED_IN", noun: "city" }
            : has("industry", "industries")
              ? { type: "IN_INDUSTRY", noun: "industry" }
              : has("stack", "stacks", "archetype", "archetypes")
                ? { type: "RUNS_STACK", noun: "stack" }
                : has("tier", "tiers")
                  ? { type: null, noun: "tier" }
                  : null;
      if (!pool.length) {
        return finish(
          `${stateLabel}${metric[0].toUpperCase()}${metric.slice(1)} per site${scopeSuffix}: none (0 ${metric} across 0 sites, 0 clients).`,
          []);
      }
      if (group) {
        const poolIds = new Set(pool.map((r) => r.id));
        const byHolder = new Map();
        if (group.type) {
          for (const e of edges) {
            if (e?.type !== group.type || !poolIds.has(e.source)) continue;
            const holder = labelById.get(e.target) || String(e.target);
            if (!byHolder.has(holder)) byHolder.set(holder, []);
            byHolder.get(holder).push(pool.find((r) => r.id === e.source));
          }
        } else {
          for (const r of pool) {
            const holder = `Tier ${r.tier} (${r.tierName})`;
            if (!byHolder.has(holder)) byHolder.set(holder, []);
            byHolder.get(holder).push(r);
          }
        }
        const holders = [...byHolder.entries()].map(([holder, list]) =>
          ({ holder, list, ...ratioOf(list) }))
          .sort((a, b) => (ascending ? a.ratio - b.ratio : b.ratio - a.ratio)
            || a.holder.localeCompare(b.holder));
        const parts = holders.map((h) =>
          `${h.holder} ${fmt(h.ratio)} ${metric} per site (${h.total} ${metric} / ${h.sites} sites across ${h.list.length} client${h.list.length === 1 ? "" : "s"})`);
        let headline = "";
        if (ord && ord <= holders.length) {
          const pick = holders[ord - 1];
          const word = ordWord || "top";
          headline = `${word[0].toUpperCase()}${word.slice(1)} ${group.noun} by ${metric} per site: ${pick.holder} (${fmt(pick.ratio)} ${metric} per site). `;
        } else if (has("most", "highest", "largest", "biggest", "sabse",
          "fewest", "least", "lowest", "smallest", "kam")) {
          const pick = holders[0];
          headline = `${ascending ? "Fewest" : "Most"} ${metric} per site per ${group.noun}: ${pick.holder} (${fmt(pick.ratio)} ${metric} per site). `;
        }
        return finish(
          `${stateLabel}${headline}${metric[0].toUpperCase()}${metric.slice(1)} per site by ${group.noun}${scopeSuffix}: ${parts.join("; ")}.`,
          pool);
      }
      const ranked = pool.map((r) => ({ r, ...ratioOf([r]) }))
        .sort((a, b) => (ascending ? a.ratio - b.ratio : b.ratio - a.ratio)
          || a.r.shortId.localeCompare(b.r.shortId));
      // Per-site threshold ("users per site more than 50",
      // "more than 50 users per site", Hinglish "50 se zyada
      // users per site wale clients") filters the ranked
      // clients; before, the whole unfiltered list answered
      // and the threshold was dropped.
      const perSiteThresholdEn = lower.match(
        /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d+(?:\.\d+)?)\b/);
      const perSiteThresholdHi = perSiteThresholdEn ? null
        : lower.match(/\b(\d+(?:\.\d+)?)\s+se\s+(zyada|jyada|adhik|kam)\b/)
          || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d+(?:\.\d+)?)\b/);
      const perSiteThreshold = perSiteThresholdEn
        ? { phrase: perSiteThresholdEn[1], n: Number(perSiteThresholdEn[2]) }
        : perSiteThresholdHi
          ? (/^\d/.test(perSiteThresholdHi[1])
            ? { phrase: perSiteThresholdHi[2] === "kam" ? "fewer than" : "more than",
                n: Number(perSiteThresholdHi[1]) }
            : { phrase: perSiteThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                n: Number(perSiteThresholdHi[2]) })
          : null;
      if (perSiteThreshold) {
        const { phrase, n } = perSiteThreshold;
        const passes = ["more than", "greater than", "over", "above"].includes(phrase)
          ? (x) => x.ratio > n
          : phrase === "at least" ? (x) => x.ratio >= n
          : phrase === "at most" ? (x) => x.ratio <= n
          : phrase === "exactly" ? (x) => x.ratio === n
          : (x) => x.ratio < n;
        const shown = ranked.filter(passes);
        const count = wantsShare
          ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
          : `${shown.length} of ${pool.length}`;
        return finish(
          `${stateLabel}${metric[0].toUpperCase()}${metric.slice(1)} per site ${phrase} ${n}${scopeSuffix} (${count}): `
          + `${shown.length ? shown.map((x) => `${x.r.label} ${fmt(x.ratio)} (${x.total} ${metric} / ${x.sites} sites)`).join("; ") : "none"}.`,
          shown.map((x) => x.r));
      }
      const fleet = ratioOf(pool);
      let headline = "";
      if (ord && ord <= ranked.length) {
        const pick = ranked[ord - 1];
        const word = ordWord || "top";
        headline = `${word[0].toUpperCase()}${word.slice(1)} client by ${metric} per site: ${pick.r.label} (${fmt(pick.ratio)} ${metric} per site). `;
      } else if (has("most", "highest", "largest", "biggest", "sabse",
        "fewest", "least", "lowest", "smallest", "kam")) {
        const pick = ranked[0];
        headline = `${ascending ? "Fewest" : "Most"} ${metric} per site: ${pick.r.label} (${fmt(pick.ratio)} ${metric} per site). `;
      }
      return finish(
        `${stateLabel}${headline}${metric[0].toUpperCase()}${metric.slice(1)} per site${scopeSuffix}: `
        + `${ranked.map((x) => `${x.r.label} ${fmt(x.ratio)} (${x.total} ${metric} / ${x.sites} sites)`).join("; ")}. `
        + `Fleet average ${fmt(fleet.ratio)} ${metric} per site (${fleet.total} ${metric} / ${fleet.sites} sites across ${pool.length} clients).`,
        ranked.map((x) => x.r));
    }
    if (!sitesRoleAsk) {
      // Sites between-range ("clients with sites between 2
      // and 5", "between 2 and 5 sites", Hinglish "2 se 5
      // sites wale clients", "2-5 sites") filters the
      // inclusive band like users/devices/maturity/tier;
      // before, the whole per-client roster answered, and
      // the Hinglish form was hijacked by the exact-count
      // threshold below ("5 sites wale" = exactly 5).
      const sitesRange = lower.match(
        /\b(?:sites?\s+)?between\s+(\d+)\s+and\s+(\d+)(?:\s+sites?)?\b/)
        || lower.match(/\b(\d+)\s+(?:se|aur|and|to)\s+(\d+)\s+(?:sites?\s+)?(?:ke\s+)?beech\b/)
        || lower.match(/\b(\d+)\s+se\s+(\d+)\s+sites?\s+wale\b/)
        || lower.match(/\b(\d+)\s*[-–]\s*(\d+)\s+sites?\b/);
      if (sitesRange) {
        const lo = Math.min(Number(sitesRange[1]), Number(sitesRange[2]));
        const hi = Math.max(Number(sitesRange[1]), Number(sitesRange[2]));
        const shown = pool.filter((r) => r.sites >= lo && r.sites <= hi)
          .sort((a, b) => b.sites - a.sites
            || a.shortId.localeCompare(b.shortId));
        const count = wantsShare
          ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
          : `${shown.length} of ${pool.length}`;
        return finish(
          `${stateLabel}Clients with sites between ${lo} and ${hi}${scopeSuffix} (${count}): `
          + `${shown.length ? shown.map((r) => `${r.label} ${r.sites} sites`).join("; ") : "none"}.`
          + profileMetricSentence(shown),
          shown);
      }
      // Hinglish threshold beside sites ("2 sites wale
      // clients" exact, "2 se zyada sites wale clients",
      // "3 se kam sites wale clients") filters the same way;
      // before, the whole per-client roster or the most-sites
      // headline answered and the count was dropped.
      const thresholdEn = lower.match(
        /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d+)\s+sites?\b/)
        // Metric-in-the-middle word order ("more sites
        // than 2", "fewer sites than 2") is the same
        // threshold; before, the most-sites headline and
        // whole roster answered.
        || (() => {
          const m = lower.match(
            /\b(more|greater|fewer|less)\s+sites?\s+than\s+(\d+)\b/);
          return m ? [m[0],
            m[1] === "more" || m[1] === "greater"
              ? "more than" : "fewer than", m[2]] : null;
        })();
      const thresholdHi = thresholdEn ? null
        : lower.match(/\b(\d+)\s+se\s+(zyada|jyada|adhik|kam)\s+sites?\b/)
          || lower.match(/\b(\d+)\s+sites?\s+wale\b/);
      const threshold = thresholdEn
        ? { kind: thresholdEn[1], n: Number(thresholdEn[2]) }
        : thresholdHi
          ? { kind: thresholdHi[2] === undefined ? "exactly"
              : thresholdHi[2] === "kam" ? "fewer than" : "more than",
              n: Number(thresholdHi[1]) }
          : null;
      if (threshold) {
        const n = threshold.n;
        const kind = threshold.kind;
        const test = ["more than", "greater than", "over", "above"].includes(kind)
          ? (r) => r.sites > n
          : kind === "at least" ? (r) => r.sites >= n
          : ["fewer than", "less than", "under", "below"].includes(kind)
            ? (r) => r.sites < n
            : kind === "at most" ? (r) => r.sites <= n
            : (r) => r.sites === n;
        const shown = pool.filter(test)
          .sort((a, b) => b.sites - a.sites || a.shortId.localeCompare(b.shortId));
        return finish(
          `${stateLabel}Clients with ${kind} ${n} site${n === 1 ? "" : "s"}${scopeSuffix} (${shown.length} of ${pool.length}): `
          + `${shown.length ? shown.map((r) => `${r.label} ${r.sites} sites`).join("; ") : "none"}.`
          + profileMetricSentence(shown),
          shown);
      }
      if (has("fewest", "smallest", "lowest", "least")) {
        if (!pool.length) {
          return finish(
            `${stateLabel}Fewest sites${scopeSuffix}: none (0 sites across 0 clients).${sitesSharePart}`,
            []);
        }
        const min = Math.min(...pool.map((r) => r.sites));
        const shown = pool.filter((r) => r.sites === min);
        return finish(
          `${stateLabel}Fewest sites${scopeSuffix}: ${shown.map((r) => r.label).join("; ")} (${min} site${min === 1 ? "" : "s"} each, ${totalSites} sites across ${pool.length} clients).`,
          shown);
      }
      const CLIENT_ORDINALS = ordinalLookup();
      const ordinalWord = tokens.find((t) => CLIENT_ORDINALS[t]);
      const ordinal = ordinalWord ? CLIENT_ORDINALS[ordinalWord]
        : has("top") ? 1 : null;
      if (ordinal) {
        const levels = [...new Set(pool.map((r) => r.sites))]
          .sort((a, b) => b - a);
        const word = ordinalWord
          ? ordinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
            ordinalWordFor(parseInt(d, 10)))
          : "top";
        const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
        if (!pool.length || ordinal > levels.length) {
          return finish(
            `${stateLabel}${capWord} distinct level by sites${scopeSuffix}: none, there ${levels.length === 1 ? "is only 1 distinct level" : `are only ${levels.length} distinct levels`} (${levels.join(", ") || "none"}).`,
            []);
        }
        const level = levels[ordinal - 1];
        const shown = pool.filter((r) => r.sites === level);
        const topNames = pool.filter((r) => r.sites === levels[0])
          .map((r) => r.label).join("; ");
        return finish(
          `${stateLabel}${capWord} distinct level by sites${scopeSuffix}: ${shown.map((r) => r.label).join("; ")} (${level} sites${shown.length > 1 ? " each" : ""}; top level ${levels[0]} sites held by ${topNames}; ${totalSites} sites across ${pool.length} clients).`,
          shown);
      }
    }
    // Single-site mirror of multi-site below ("single-site
    // clients", "how many clients have only one site", Hinglish
    // "ek site wale clients kitne hain"): before, the per-client
    // sites roster answered without the count, and the bare
    // single-site form fell to a decision record. "More than one
    // site" keeps the multi-site reading.
    if (has("single-site", "singlesite")
      || (/\b(only|just|ek|single)\s+(one\s+|1\s+)?sites?\b/.test(lower)
        && !/\b(more|multiple|over|above)\b/.test(lower))) {
      const shown = pool.filter((r) => r.sites === 1)
        .sort((a, b) => a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      return finish(
        // A metric beside the roster ("single-site clients ke
        // total users") states that total too; before, only
        // the site roster answered and the metric was dropped.
        `${stateLabel}Single-site clients${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} 1 site`).join("; ") : "none"}.`
        + profileMetricSentence(shown),
        shown);
    }
    if (has("multi-site", "multisite") || (has("multiple") && has("sites", "site"))) {
      const shown = pool.filter((r) => r.sites > 1)
        .sort((a, b) => b.sites - a.sites || a.shortId.localeCompare(b.shortId));
      const count = wantsShare
        ? `${sharePercent(shown.length, pool.length)}, ${shown.length} of ${pool.length}`
        : `${shown.length} of ${pool.length}`;
      return finish(
        `${stateLabel}Multi-site clients${scopeSuffix} (${count}): `
        + `${shown.length ? shown.map((r) => `${r.label} ${r.sites} sites`).join("; ") : "none"}.`
        + profileMetricSentence(shown),
        shown);
    }
    if (!sitesRoleAsk && has("most", "sabse", "highest", "largest", "biggest")) {
      if (!pool.length) {
        return finish(
          `${stateLabel}Most sites${scopeSuffix}: none (0 sites across 0 clients).${sitesSharePart}`,
          []);
      }
      const max = Math.max(...pool.map((r) => r.sites));
      const shown = pool.filter((r) => r.sites === max);
      const mostSharePart = wantsShare
        ? ` That is ${sharePercent(max * shown.length, fleetSites)} of all sites (${max * shown.length} of ${fleetSites} sites across ${rows.length} clients).`
        : "";
      return finish(
        `${stateLabel}Most sites${scopeSuffix}: ${shown.map((r) => r.label).join("; ")} (${max} sites, ${totalSites} sites across ${pool.length} clients).${mostSharePart}`,
        shown);
    }
    const ordered = [...pool].sort((a, b) =>
      b.sites - a.sites || a.shortId.localeCompare(b.shortId));
    // Grouping beside sites ("clients by sites count",
    // "sites distribution") wants the buckets, not only the
    // per-client list: how many clients sit at each site count.
    const distributionPart = has("by", "count", "distribution",
      "grouped", "wise")
      ? ` Distribution: ${[...new Set(pool.map((r) => r.sites))]
          .sort((a, b) => a - b)
          .map((n) => {
            const at = pool.filter((r) => r.sites === n).length;
            return `${n} site${n === 1 ? "" : "s"}: ${at} client${at === 1 ? "" : "s"}`;
          }).join("; ")}.`
      : "";
    // Average/median beside sites ("average sites per
    // client", "BC median sites", "Lucia average sites")
    // states the per-client figure over the scoped pool,
    // mirroring devices/users average; before, the sites
    // list answered in every scope and the average asked
    // for never appeared. An empty pool says there is no
    // average to report.
    const wantsSitesAverage = has("average", "mean", "avg");
    const wantsSitesMedian = has("median");
    let sitesStatPart = "";
    if (wantsSitesAverage || wantsSitesMedian) {
      if (!pool.length) {
        sitesStatPart = ` No ${wantsSitesAverage ? "average" : "median"} sites to report across those 0 clients: none in that set.`;
      } else {
        const values = pool.map((r) => r.sites).sort((a, b) => a - b);
        const average = (Math.round((totalSites / pool.length) * 10) / 10).toFixed(1);
        const median = pool.length % 2
          ? values[(pool.length - 1) / 2]
          : (values[pool.length / 2 - 1] + values[pool.length / 2]) / 2;
        sitesStatPart = wantsSitesAverage && wantsSitesMedian
          ? ` Average sites across those ${pool.length} clients: ${average} per client, median ${median}.`
          : wantsSitesAverage
            ? ` Average sites across those ${pool.length} clients: ${average} per client.`
            : ` Median sites across those ${pool.length} clients: ${median} per client.`;
      }
    }
    // Role-group sites ("clients by manager average sites",
    // "clients by tech lead median sites") groups the pool by
    // holder like the devices/users role form; before, the
    // fleet per-client list answered and the grouping word was
    // dropped. A named person scope ("Lucia average sites")
    // has no role word and keeps the scoped list above.
    // City/location groups the same way over LOCATED_IN
    // ("which city has the most sites?", "sites by city",
    // "second city by average sites"): before, the city word
    // was dropped and the client-level most/ordinal/list
    // answered a question about cities with a client name.
    // Industry groups over IN_INDUSTRY the same way ("which
    // industry has the most sites?", "sites by industry",
    // "industries with more than 3 sites"): before, the
    // industry word was dropped and the client-level forms
    // answered an industry question with a client name.
    // Stack groups over RUNS_STACK and tier over the profile
    // fact the same way ("which stack / tier has the most
    // sites?", "sites by stack / tier"): before, stack fell
    // into the client-level forms and tier answered client
    // counts per tier, sites dropped in both.
    const roleGroup = has("manager", "managers")
      ? { type: "MANAGED_BY", noun: "manager", plural: "Managers" }
      : has("tech") && has("lead", "leads")
        ? { type: "TECH_LEAD", noun: "tech lead", plural: "Tech leads" }
        : has("city", "cities", "location", "locations")
          ? { type: "LOCATED_IN", noun: "city", plural: "Cities" }
          : has("industry", "industries")
            ? { type: "IN_INDUSTRY", noun: "industry", plural: "Industries" }
            : has("stack", "stacks", "archetype", "archetypes")
              ? { type: "RUNS_STACK", noun: "stack", plural: "Stacks" }
              : has("tier", "tiers")
                ? { type: null, noun: "tier", plural: "Tiers" }
                : null;
    if (roleGroup && pool.length) {
      const poolIds = new Set(pool.map((r) => r.id));
      const byHolder = new Map();
      if (roleGroup.type) {
        for (const e of edges) {
          if (e?.type !== roleGroup.type || !poolIds.has(e.source)) continue;
          const holder = labelById.get(e.target) || String(e.target);
          if (!byHolder.has(holder)) byHolder.set(holder, []);
          byHolder.get(holder).push(pool.find((r) => r.id === e.source));
        }
      } else {
        for (const r of pool) {
          const holder = `Tier ${r.tier} (${r.tierName})`;
          if (!byHolder.has(holder)) byHolder.set(holder, []);
          byHolder.get(holder).push(r);
        }
      }
      if (byHolder.size) {
        // Rank by the stat asked for, like the devices/users
        // role form: an average/median ask lists holders in
        // that stat's order, not total order, and an ordinal
        // ask ("second manager by median sites", "top tech
        // lead by average sites") singles out that distinct
        // level, ties named together. Before, the ordinal was
        // dropped and total order answered every stat form.
        const rankStat = wantsSitesMedian && !wantsSitesAverage
          ? "median" : wantsSitesAverage ? "average" : "total";
        const holders = [...byHolder.entries()].map(([holder, list]) => {
          const total = list.reduce((sum, r) => sum + r.sites, 0);
          const values = list.map((r) => r.sites).sort((a, b) => a - b);
          const average = (Math.round((total / list.length) * 10) / 10).toFixed(1);
          const median = list.length % 2
            ? values[(list.length - 1) / 2]
            : (values[list.length / 2 - 1] + values[list.length / 2]) / 2;
          const stat = wantsSitesAverage && wantsSitesMedian
            ? `, average ${average} sites per client, median ${median}`
            : wantsSitesAverage ? `, average ${average} sites per client`
            : wantsSitesMedian ? `, median ${median} sites per client` : "";
          const rankValue = rankStat === "median" ? median
            : rankStat === "average" ? Number(average) : total;
          return { holder, list, total, stat, rankValue };
        }).sort((a, b) => (b.rankValue - a.rankValue)
          || (b.total - a.total)
          || a.holder.localeCompare(b.holder));
        const SITES_ORDINALS = ordinalLookup();
        const ordinalWord = tokens.find((t) => SITES_ORDINALS[t]);
        const ordinal = ordinalWord ? SITES_ORDINALS[ordinalWord]
          : has("top") ? 1 : null;
        let ordinalPart = "";
        if (ordinal) {
          const levels = [...new Set(holders.map((h) => h.rankValue))];
          const word = ordinalWord
            ? ordinalWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
              ordinalWordFor(parseInt(d, 10)))
            : "top";
          const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
          const unit = rankStat === "total"
            ? "total sites" : `${rankStat} sites per client`;
          if (ordinal > levels.length) {
            ordinalPart = `${capWord} distinct level by ${unit} per ${roleGroup.noun}: none, there ${levels.length === 1 ? "is only 1 distinct level" : `are only ${levels.length} distinct levels`} (${levels.join(", ")}). `;
          } else {
            const level = levels[ordinal - 1];
            const picks = holders.filter((h) => h.rankValue === level);
            const topNames = holders
              .filter((h) => h.rankValue === levels[0])
              .map((h) => h.holder).join(" and ");
            ordinalPart = `${capWord} distinct level by ${unit} per ${roleGroup.noun}: ${picks.map((h) => h.holder).join(" and ")} (${level} ${rankStat === "total" ? "sites total" : "sites per client"}${picks.length > 1 ? " each" : ""}; top level ${levels[0]} held by ${topNames}). `;
          }
        }
        // Threshold / fewest / most beside a group noun
        // ("managers with more than 4 sites", "which city
        // has the fewest sites?", "which manager has the
        // most sites?") rank or filter the holders like the
        // client forms; before, threshold and fewest got
        // the whole unfiltered group list and most named
        // the top client instead of the top holder.
        // Hinglish forms parse on the raw question like the
        // footprint threshold ("3 se zyada sites wale sheher",
        // "2 se kam sites wale managers", "kam se kam 3 sites
        // wale sheher"); before, zyada/kam normalized to a
        // most/fewest headline and the threshold was dropped.
        const groupThresholdEn = lower.match(
          /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d+)\s+sites?\b/);
        const groupThresholdHi = groupThresholdEn ? null
          : lower.match(/\b(\d+)\s+se\s+(zyada|jyada|adhik|kam)\s+sites?\b/)
            || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d+)\s+sites?\b/);
        const groupThreshold = groupThresholdEn
          ? { kind: groupThresholdEn[1], value: groupThresholdEn[2] }
          : groupThresholdHi
            ? (/^\d/.test(groupThresholdHi[1])
              ? { kind: groupThresholdHi[2] === "kam" ? "fewer than" : "more than",
                  value: groupThresholdHi[1] }
              : { kind: groupThresholdHi[1] === "kam se kam" ? "at least" : "at most",
                  value: groupThresholdHi[2] })
            : null;
        if (groupThreshold && !ordinal) {
          const n = Number(groupThreshold.value);
          const kind = groupThreshold.kind;
          const test = ["more than", "greater than", "over", "above"].includes(kind)
            ? (h) => h.total > n
            : kind === "at least" ? (h) => h.total >= n
            : ["fewer than", "less than", "under", "below"].includes(kind)
              ? (h) => h.total < n
              : kind === "at most" ? (h) => h.total <= n
              : (h) => h.total === n;
          const shown = holders.filter(test);
          return finish(
            `${stateLabel}${roleGroup.plural} with ${kind} ${n} site${n === 1 ? "" : "s"}${scopeSuffix} (${shown.length} of ${holders.length}): `
            + `${shown.length ? shown.map((h) => `${h.holder} ${h.total} sites across ${h.list.length} client${h.list.length === 1 ? "" : "s"}`).join("; ") : "none"}.`,
            pool);
        }
        let extremePart = "";
        if (!ordinal && has("fewest", "smallest", "lowest", "least")) {
          const min = Math.min(...holders.map((h) => h.rankValue));
          const picks = holders.filter((h) => h.rankValue === min);
          extremePart = `Fewest ${rankStat === "total" ? "sites" : `${rankStat} sites per client`} per ${roleGroup.noun}: ${picks.map((h) => h.holder).join(" and ")} (${min} ${rankStat === "total" ? "sites total" : "sites per client"}${picks.length > 1 ? " each" : ""}). `;
        } else if (!ordinal && has("most", "sabse", "highest", "largest", "biggest")) {
          const max = Math.max(...holders.map((h) => h.rankValue));
          const picks = holders.filter((h) => h.rankValue === max);
          extremePart = `Most ${rankStat === "total" ? "sites" : `${rankStat} sites per client`} per ${roleGroup.noun}: ${picks.map((h) => h.holder).join(" and ")} (${max} ${rankStat === "total" ? "sites total" : "sites per client"}${picks.length > 1 ? " each" : ""}). `;
        }
        return finish(
          `${ordinalPart}${extremePart}${stateLabel}Sites by ${roleGroup.noun}${scopeSuffix}: `
          + `${holders.map((h) => `${h.holder} ${h.total} sites across ${h.list.length} client${h.list.length === 1 ? "" : "s"}${h.stat} (${h.list.map((r) => `${r.label} ${r.sites}`).join("; ")})`).join("; ")}.`,
          pool);
      }
    }
    // Above/below benchmark beside sites ("clients above
    // average sites", "BC clients below median sites") names
    // the subset like the devices/users form; before, only
    // the pool average/median stated and the subset asked for
    // never appeared.
    const benchmarkPart = benchmarkSubsetPart(
      pool.map((r) => ({ label: r.label, value: r.sites })), "sites", cleanQ);
    return finish(
      `${stateLabel}Sites per client${scopeSuffix}: ${totalSites} sites across ${pool.length} clients: `
      + `${ordered.length ? ordered.map((r) => `${r.label} ${r.sites}`).join("; ") : "none"}.${distributionPart}${sitesSharePart}${sitesStatPart}${benchmarkPart}`,
      ordered);
  }

  // Status groups from the profile fact.
  const pool = applyState(scoped);
  if (atRiskIntent || steadyIntent) {
    const wanted = atRiskIntent ? "At-risk or remediation" : "Active and steady";
    const shown = pool.filter((r) => r.status === wanted);
    const count = wantsShare
      ? `${sharePercent(shown.length, scoped.length)}, ${shown.length} of ${scoped.length}`
      : `${shown.length} of ${scoped.length}`;
    return finish(`${wanted} clients${scopeSuffix} (${count}): ${listOf(shown)}.${profileMetricSentence(shown)}`, shown);
  }
  const statuses = [...new Set(pool.map((r) => r.status))];
  const parts = statuses.map((status) => {
    const inStatus = pool.filter((r) => r.status === status);
    // Share beside the distribution ("BC status share",
    // "status share kitna hai") states each status slice,
    // mirroring tier/maturity/contract share; before, the
    // share word never triggered this builder at all and a
    // plain roster or fleet totals answered instead.
    const sharePart = wantsShare
      ? `, ${sharePercent(inStatus.length, pool.length)}` : "";
    const metricPart = groupRatioPart(inStatus) ?? (profileMetric
      ? `, ${inStatus.reduce((sum, r) => sum + r[profileMetric], 0)} ${profileMetric}${profileStatPart(inStatus)}` : "");
    return `${status} ${inStatus.length}${sharePart}${metricPart} (${listOf(inStatus)})`;
  });
  // Ordinal beside status + metric ("second status by
  // devices") ranks distinct metric levels across statuses,
  // ties named, like the tier/maturity forms; before, only
  // the distribution answered and the ordinal was dropped.
  let statusHeadline = "";
  if (profileRatio && pool.length) {
    statusHeadline = groupRatioHeadline(statuses.map((status) => {
      const inStatus = pool.filter((r) => r.status === status);
      return { name: status, clients: inStatus.length, list: inStatus };
    }), "status", "Statuses");
  } else if (profileMetric && pool.length
    && !has("average", "avg", "mean", "median")) {
    const STATUS_ORDINALS = ordinalLookup();
    const ordWord = tokens.find((t) => STATUS_ORDINALS[t]);
    const ord = ordWord ? STATUS_ORDINALS[ordWord] : null;
    // Threshold beside status ("clients by status with more
    // than 100 devices") names the passing statuses,
    // mirroring tier/maturity; combined with an ordinal it
    // ranks within the passing statuses. Before, only the
    // distribution answered (or a client threshold hijacked
    // the bare form).
    const statusThresholdEn = lower.match(
      /\b(more than|greater than|over|above|at least|fewer than|less than|under|below|at most|exactly)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
    const statusThresholdHi = statusThresholdEn ? null
      : lower.match(/(?<![\d.])(\d[\d,]*)\s+se\s+(zyada|jyada|adhik|kam)\s+(users?|devices?)\b/)
        || lower.match(/\b(kam se kam|zyada se zyada)\s+(\d[\d,]*)\s+(users?|devices?)\b/);
    const statusThreshold = statusThresholdEn
      ? { phrase: statusThresholdEn[1], value: statusThresholdEn[2], metricWord: statusThresholdEn[3] }
      : statusThresholdHi
        ? (/^\d/.test(statusThresholdHi[1])
          ? { phrase: statusThresholdHi[2] === "kam" ? "fewer than" : "more than",
              value: statusThresholdHi[1], metricWord: statusThresholdHi[3] }
          : { phrase: statusThresholdHi[1] === "kam se kam" ? "at least" : "at most",
              value: statusThresholdHi[2], metricWord: statusThresholdHi[3] })
        : null;
    const statusRowsAll = statuses.map((status) => {
      const inStatus = pool.filter((r) => r.status === status);
      return { status, clients: inStatus.length,
        sum: inStatus.reduce((sum, r) => sum + r[profileMetric], 0) };
    });
    const statusFilter = statusThreshold
      && statusThreshold.metricWord.startsWith(profileMetric.slice(0, -1))
      ? (() => {
          const phrase = statusThreshold.phrase;
          const n = Number(statusThreshold.value.replace(/,/g, ""));
          const passes = (v) => phrase === "exactly" ? v === n
            : ["more than", "greater than", "over", "above"].includes(phrase) ? v > n
            : phrase === "at least" ? v >= n
            : phrase === "at most" ? v <= n : v < n;
          return { phrase, n, pool: statusRowsAll.filter((r) => passes(r.sum)) };
        })()
      : null;
    if (statusFilter && !(ord && ord > 1)) {
      const shown = [...statusFilter.pool].sort((a, b) => b.sum - a.sum);
      statusHeadline = `Statuses with ${statusFilter.phrase} ${statusFilter.n} ${profileMetric} (${shown.length} of ${statusRowsAll.length}): ${shown.length ? shown.map((r) => `${r.status} ${r.sum} ${profileMetric} across ${r.clients} client${r.clients === 1 ? "" : "s"}`).join("; ") : "none"}. `;
    } else if (ord && ord > 1) {
      const rows = statusFilter ? statusFilter.pool : statusRowsAll;
      const ascending = has("fewest", "least", "lowest", "smallest", "kam")
        && !has("most", "highest", "largest", "biggest", "sabse");
      const levels = [...new Set(rows.map((r) => r.sum))]
        .sort((a, b) => ascending ? a - b : b - a);
      const word = ordWord.replace(/^\d+(?:st|nd|rd|th)?/, (d) =>
        ordinalWordFor(parseInt(d, 10)));
      const capWord = `${word[0].toUpperCase()}${word.slice(1)}`;
      if (ord <= levels.length) {
        const level = levels[ord - 1];
        const picks = rows.filter((r) => r.sum === level);
        const topNames = rows.filter((r) => r.sum === levels[0])
          .map((r) => r.status);
        statusHeadline = `${capWord} distinct level by total ${profileMetric} per status: ${picks.map((r) => r.status).join(" and ")} (${level} ${profileMetric} total${picks.length > 1 ? " each" : ` across ${picks[0].clients} client${picks[0].clients === 1 ? "" : "s"}`}; ${ascending ? "bottom" : "top"} level ${levels[0]} held by ${topNames.join(" and ")}). `;
      } else {
        statusHeadline = `${capWord} distinct level by total ${profileMetric} per status${statusFilter ? ` with ${statusFilter.phrase} ${statusFilter.n} ${profileMetric}` : ""}: none, there are only ${levels.length} distinct levels (${levels.join(", ")})${statusFilter ? ` among statuses with ${statusFilter.phrase} ${statusFilter.n} ${profileMetric}` : ""}. `;
      }
    }
  }
  if (!profileMetric && pool.length) {
    statusHeadline = countGroupHeadline(statuses.map((status) => ({
      name: status,
      clients: pool.filter((r) => r.status === status).length
    })), "status", "Statuses");
  }
  return finish(`${statusHeadline}Clients by status${scopeSuffix}: ${parts.length ? parts.join("; ") : "none"}.`, pool);
}

export function askSyntheticRecords({
  graph,
  stateFile,
  q,
  limit = 5,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  let cap = 5;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 20" };
    }
    cap = n;
  }

  const search = searchSyntheticRecords({ graph, stateFile, q, limit: cap, windowDays, asOf });
  if (!search.ok) return search;

  let matches = search.results;
  const nodeSearch = searchGraphNodes(graph, search.q, cap);
  let nodeMatches = nodeSearch.results;
  // An explicit client ID scopes the answer to that record: "why is
  // CL-001 stale?" must not list every stale record the word matched.
  // Two or more distinct IDs ("compare CL-001 vs CL-002", "CL-001 aur
  // CL-002 compare karo") scope to exactly those records and answer
  // side by side; before this only the first ID was kept and the
  // second client silently vanished from the answer.
  let explicitIds = [...new Set(
    [...search.q.matchAll(/\bCL-\d{3}\b/gi)].map((m) => m[0].toUpperCase())
  )];
  // Named-client forms of the ID asks ("Ahmed Medical Clinic vs
  // Rossi Fabrication", "how many more users does Ahmed Medical
  // Clinic have than Rossi Fabrication?", "what percentage of
  // total users does Ahmed Medical Clinic account for?") resolve
  // the full client name to its ID so the compare, pair-difference
  // and footprint-share paths answer them; before, only the CL-id
  // form worked and the name form fell into matched-record noise.
  // Full name only (every name word present), ordered by where the
  // name first appears, and only beside a compare/difference word
  // (pair) or a share word (single) -- a bare name in a roster ask
  // keeps its own reading, and an exclusion names what to leave
  // out, never a compare side.
  let shortNameAmbiguity = null;
  if (explicitIds.length < 2
    && !hasExclusionIntent(normalizeAskTokens(search.q))) {
    const qTokens = normalizeAskTokens(search.q);
    const qLower = search.q.toLowerCase();
    const clientNames = (graph?.nodes || [])
      .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
      .map((n) => {
        const label = String(n.label || n.id);
        const nameTokens = label.split("·").pop().toLowerCase()
          .split(/[^a-z0-9-]+/).filter(Boolean)
          .filter((t) => !["llc", "inc", "corp", "ltd", "company"].includes(t));
        return {
          label,
          shortId: label.split(" ")[0].toUpperCase(),
          nameTokens,
          at: nameTokens.length
            ? Math.min(...nameTokens.map((t) => {
              const i = qLower.indexOf(t);
              return i < 0 ? Number.MAX_SAFE_INTEGER : i;
            }))
            : Number.MAX_SAFE_INTEGER
        };
      })
      .filter((r) => r.nameTokens.length > 1
        && !explicitIds.includes(r.shortId));
    const named = clientNames
      .filter((r) => r.nameTokens.every((t) => qTokens.includes(t)))
      .sort((a, b) => a.at - b.at);
    const hasWord = (...words) => words.some((w) => qTokens.includes(w));
    const compareIntent = hasWord("vs", "versus", "compare", "comparing",
        "difference", "gap", "farak", "antar")
      || (hasWord("more", "fewer", "less")
        && hasWord("than", "or")
        && hasWord("users", "user", "devices", "device", "sites", "site",
          "people"))
      // Superlative over named sides ("which of Ahmed Medical
      // Clinic, Rossi Fabrication and Alder Manufacturing has
      // most devices per user?") is the same compare; before,
      // the industry scope claimed it and named a client that
      // was never asked about.
      // people is the normalized log/people metric ("Ahmed aur
      // Alder mein zyada log kiske hain" -> most+people+which):
      // without it no compare claimed and matched noise answered.
      || (hasWord("most", "fewest", "least", "highest", "lowest",
          "largest", "smallest")
        && hasWord("users", "user", "devices", "device", "sites", "site",
          "people"))
      // Bigger-client pair verdict ("Ahmed aur Alder mein bada
      // client kaun hai", "who is the bigger client, Ahmed or
      // Alder") names no metric; before, the Aldercrest node
      // card hijacked it and neither client was compared.
      || (hasWord("biggest", "bigger", "smaller")
        && hasWord("which", "who", "or", "client", "clients"))
      // Maturity/tier pair verdict ("Ahmed aur Alder mein
      // maturity kiska zyada hai", "which has higher maturity,
      // Ahmed or Alder", "what tier are Ahmed and Alder"):
      // before, the fleet tier/maturity grouping answered and
      // the two named clients were never compared.
      || (hasWord("maturity", "mature", "tier", "tiers")
        && hasWord("kiska", "kiski", "which", "most", "fewest",
          "higher", "lower", "more", "less", "biggest",
          "who", "what", "give", "list", "show", "or"))
      // Status pair verdict ("Ahmed aur Alder ka status kya
      // hai", "what is the status of Ahmed and Alder"): before,
      // no compare claimed and matched-record noise answered.
      || (hasWord("status")
        && hasWord("what", "which", "who", "give", "list",
          "show", "or"))
      // Contract expiry over named sides ("which contract
      // ends first Ahmed or Alder", "Ahmed aur Alder mein
      // contract pehle kiska khatam hoga"): before, the
      // named clients were dropped and the fleet earliest
      // expiry (CL-003) answered instead.
      || (hasWord("contract", "contracts", "expiry", "expire",
          "expires", "expiring", "renewal", "renew", "renews")
        && hasWord("which", "who", "first", "last", "earliest",
          "latest", "pehle", "baad", "khatam", "kiska",
          "kiski", "kab", "or", "started", "start", "shuru",
          "joined", "join", "longer", "longest", "lamba",
          "lambi", "shorter", "shortest", "chhota", "chhoti",
          "duration", "vs"))
      // Contract start over named sides without the contract
      // word ("who joined first, Ahmed or Alder", "Ahmed aur
      // Alder mein pehle kisne shuru kiya"): before, no compare
      // claimed and the fleet earliest start answered instead.
      || (hasWord("joined", "join", "started", "shuru")
        && hasWord("which", "who", "first", "last", "pehle",
          "kisne", "or"))
      // Oldest/newest over named sides ("sabse purana client
      // Ahmed ya Alder", "sabse naya client Ahmed ya Alder"):
      // before, no compare claimed and the fleet earliest
      // start (CL-001) answered instead of the named pair.
      || (hasWord("oldest", "newest")
        && hasWord("client", "clients", "contract", "contracts")
        && hasWord("or", "which", "who"));
    if (compareIntent && explicitIds.length === 0) {
      // Short head-name sides ("Ahmed vs Alder devices per
      // user", "Ahmed vs Rossi Fabrication") resolve like the
      // full name when the head word names one client; before,
      // only full names claimed and the short form fell into
      // matched-record noise. A head word shared by several
      // clients ("Rossi": CL-001 Fabrication, CL-003
      // Foundation) is never picked silently -- the ambiguity
      // is stated and the full name or CL-id asked for. A full
      // name already present resolves its own head word.
      const fullIds = new Set(named.map((r) => r.shortId));
      const sides = [...named];
      const ambiguous = [];
      const heads = [...new Set(clientNames.map((r) => r.nameTokens[0]))]
        .filter((h) => h.length >= 4 && qTokens.includes(h));
      for (const head of heads) {
        const owners = clientNames.filter((r) => r.nameTokens[0] === head);
        if (owners.some((o) => fullIds.has(o.shortId))) continue;
        if (owners.length === 1) {
          sides.push({ ...owners[0], at: qLower.indexOf(head) });
        } else {
          ambiguous.push({ head, owners });
        }
      }
      sides.sort((a, b) => a.at - b.at);
      if (ambiguous.length && sides.length >= 1) {
        const a = ambiguous[0];
        shortNameAmbiguity = `"${a.head[0].toUpperCase()}${a.head.slice(1)}" matches ${a.owners.length} synthetic MSP clients: ${a.owners.map((o) => o.label).join(" and ")}. Say which one (full name or CL-id) to compare with ${sides.map((x) => x.label).join(" and ")}.`;
      } else if (sides.length >= 2) {
        explicitIds = sides.map((r) => r.shortId);
      }
    } else if (named.length === 1 && explicitIds.length === 0
      && hasWord("percentage", "percent", "share", "proportion",
        "pratishat", "hissa")
      // Sites share beside the full name ("what share of
      // total sites does Ahmed Medical Clinic have?") is the
      // same footprint share; before, only users/devices
      // claimed, so the fleet roster answered "100%".
      && hasWord("users", "user", "devices", "device",
        "sites", "site")) {
      explicitIds = [named[0].shortId];
    }
  }
  const explicitId = explicitIds[0] || null;
  let compare = null;
  if (explicitIds.length > 1) {
    const scoped = explicitIds
      .map((id) => matches.find((m) => String(m.label).toUpperCase().startsWith(id)))
      .filter(Boolean);
    if (scoped.length > 1) {
      matches = scoped;
      nodeMatches = [];
      compare = { clientIds: scoped.map((m) => String(m.label).split(" ")[0]) };
    }
  }
  if (!compare && explicitId) {
    const scoped = matches.filter((m) => String(m.label).toUpperCase().startsWith(explicitId));
    if (scoped.length) {
      matches = scoped;
      nodeMatches = [];
    }
  }
  // Person-scoped client lists answer from the role edges alone: the
  // token-search matches (every record the word "clients" hit) must not
  // trail behind as citations naming clients this person does not hold.
  const evaluatedRecords = runStalenessCheck({
    graph, stateFile, windowDays: search.windowDays, asOf: search.asOf
  }).records;
  // Person + exclusion ("show Lucia's clients except CL-001",
  // "excluding CL-001 and CL-003") is more specific than both the
  // sibling reading of "besides" and the two-ID compare: the IDs name
  // what to leave out, not what to show.
  // Client-profile asks (tier / maturity / contract / sites /
  // status) claim before the person and target paths, which
  // would otherwise answer the named scope and drop the profile
  // word ("Lucia ke tier 2 clients" listed all four of hers).
  const profileClients = (compare || shortNameAmbiguity) ? null
    : buildGroupCompareAnswer(graph, search.q, explicitIds)
      || buildClientProfileAnswer(graph, search.q, evaluatedRecords, explicitIds, search.asOf);
  if (profileClients) {
    matches = [];
    nodeMatches = nodeMatches.filter((n) => profileClients.nodeIds.includes(n.id));
  }
  const personClients = (profileClients || shortNameAmbiguity) ? null
    : buildPersonClientsAnswer(graph, search.q, evaluatedRecords, explicitIds);
  if (personClients) {
    if (personClients.excludedIds.length) compare = null;
    matches = [];
    nodeMatches = nodeMatches.filter((n) =>
      n.id === personClients.personId
      || (personClients.personIds || []).includes(n.id)
      || (personClients.targetIds || []).includes(n.id));
  }
  // Sibling and target-filter forms are more specific than the roster
  // exclusion: "clients in Seattle except CL-001" is the Seattle set
  // minus CL-001, not every other client, and "share a manager with
  // CL-001 except CL-005" is the sibling set minus CL-005, not a
  // two-ID compare. With an exclusion marker the IDs name what to
  // leave out, so those forms may override the compare; without one
  // the compare keeps its own path.
  const exclusionIntent = hasExclusionIntent(normalizeAskTokens(search.q));
  const siblingClients = (profileClients || personClients || shortNameAmbiguity || (compare && !exclusionIntent)) ? null
    : buildSiblingClientsAnswer(graph, search.q, evaluatedRecords, explicitIds);
  if (siblingClients) {
    if (siblingClients.excludedIds.length || siblingClients.unknownIds.length
      || siblingClients.notSiblingIds.length
      || siblingClients.excludedTargetIds.length
      || siblingClients.excludedPersonId) compare = null;
    matches = [];
    nodeMatches = nodeMatches.filter((n) => siblingClients.nodeIds.includes(n.id));
  }
  // Named target filters are more specific than the aggregate roster:
  // "list clients in Seattle" must not return every client. An
  // explicit ID only blocks this path when it scopes the answer to
  // that record; with an exclusion marker it names what to leave out.
  // Region-compare asks ("average users in BC vs Alberta") belong
  // to the aggregate side-by-side, not the target union list.
  const regionCompareIntent = (() => {
    const t = normalizeAskTokens(search.q);
    const regions = t.filter((x) => ["bc", "alberta", "canada",
      "canadian", "usa", "america", "american"].includes(x));
    return regions.length >= 2 && t.some((x) => ["vs", "versus",
      "compare", "comparing", "average", "total"].includes(x));
  })();
  const targetFilter = (profileClients || personClients || siblingClients || regionCompareIntent
    || shortNameAmbiguity || (compare && !exclusionIntent) || (explicitId && !exclusionIntent)) ? null
    : buildTargetClientsAnswer(graph, search.q, evaluatedRecords, explicitIds);
  if (targetFilter) {
    if (targetFilter.excludedIds.length || targetFilter.unknownIds.length
      || targetFilter.notInTargetIds.length) compare = null;
    matches = [];
    nodeMatches = nodeMatches.filter((n) => targetFilter.targetIds.includes(n.id));
  }
  // Roster exclusion ("list all clients except CL-001") is the same
  // inversion without a person or target: the IDs name what to leave
  // out. A person named as the exclusion ("except Lucia") excludes
  // that person's clients.
  const rosterExclusion = (profileClients || personClients || siblingClients || targetFilter || shortNameAmbiguity) ? null
    : buildRosterExclusionAnswer(graph, search.q, evaluatedRecords, explicitIds);
  if (rosterExclusion) {
    if (rosterExclusion.excludedIds.length) compare = null;
    matches = [];
    nodeMatches = [];
  }
  // State/exclusion-scoped metric superlative claims only when
  // no earlier builder did, so person/target/profile winners
  // keep their own scoped answers.
  let metricSuperlative = (profileClients || personClients
    || siblingClients || targetFilter || rosterExclusion || compare || shortNameAmbiguity)
    ? null
    : buildThresholdScopedSuperlativeAnswer(graph, search.q, explicitIds)
      || buildScopedMetricRankAnswer(graph, search.q, null, "")
      || buildMetricSuperlativeAnswer(graph, search.q, evaluatedRecords, explicitIds);
  // A ratio superlative inside a scope an earlier builder
  // resolved re-ranks that builder's client set by the ratio
  // instead of its raw-metric winner.
  if (!metricSuperlative && !compare && !rosterExclusion) {
    const claimed = profileClients || personClients
      || siblingClients || targetFilter;
    if (claimed?.clientIds?.length) {
      const labelById = new Map((graph?.nodes || [])
        .map((n) => [n.id, String(n.label || n.id)]));
      const scopeLabel = personClients
        ? `${labelById.get(personClients.personId) || "that person"}'s clients`
        : targetFilter
          ? (targetFilter.targetIds || [])
            .map((id) => labelById.get(id) || id).join(" and ")
          : profileClients
            ? (search.q.match(/\btier\s*\d+/i)?.[0]
              || (/\bat[-\s]risk\b|\bremediation\b/i.test(search.q)
                ? "at-risk clients"
                : /\bactive\b|\bsteady\b/i.test(search.q)
                  ? "active and steady clients"
                  : "that profile group"))
              .replace(/\s+/, " ")
            : "those sibling clients";
      metricSuperlative = buildScopedRatioSuperlativeAnswer(
        graph, search.q, claimed.clientIds, scopeLabel)
        || buildScopedMetricRankAnswer(
          graph, search.q, claimed.clientIds, scopeLabel)
        || buildScopedMetricExtremeAnswer(
          graph, search.q, claimed.clientIds, scopeLabel,
          claimed.text || "")
        || buildScopedMetricThresholdAnswer(
          graph, search.q, claimed.clientIds, scopeLabel);
    }
  }
  if (metricSuperlative) {
    matches = [];
    nodeMatches = [];
  }
  // Compare + exclusion ("compare CL-001 and CL-002 except stale
  // ones", "compare CL-001, CL-002 and CL-003 except CL-003",
  // "compare CL-001 and CL-003 except those in Seattle") subtracts
  // the named client / state group / target group from the compared
  // set before comparing. Before this the exclusion was ignored and
  // the excluded clients were compared anyway. Fewer than two
  // remaining answers honest instead of a one-sided compare.
  if (compare && exclusionIntent) {
    const tokens = normalizeAskTokens(search.q);
    const side = exclusionSideTokens(tokens, search.q);
    const hinglishMarker = /\b(alawa|chhod|chhodkar|bina)\b/i.test(search.q);
    const stateGroup = detectStateGroupFor(side, search.q);
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const edges = Array.isArray(graph?.edges) ? graph.edges : [];
    const excludedTargets = matchClientTargets(nodes, edges,
      hinglishMarker ? side.slice(-4) : side);
    // Hinglish compare exclusion names the excluded client right
    // before the marker ("CL-001 aur CL-002 aur CL-003 compare karo
    // CL-003 ke alawa"); before this every named ID was compared,
    // including the one asked to leave out. A state/target group
    // there ("stale walon ke alawa") leaves no ID at the end.
    const lastSide = side[side.length - 1] || "";
    const namedIds = hinglishMarker
      ? (/^cl-\d+$/.test(lastSide) ? [lastSide.toUpperCase()] : [])
      : explicitIds.filter((id) => side.includes(id.toLowerCase()));
    // Person-group exclusion ("compare CL-001 and CL-002 and CL-003
    // except Lucia's clients") subtracts that person's clients from
    // the compared set; the person path yields this form above.
    const excludedPerson = (!namedIds.length && !stateGroup
      && !excludedTargets.length)
      ? resolveExcludedPerson(nodes, edges,
        hinglishMarker ? side.slice(-6) : side)
      : null;
    const excludedPersonIds = new Set(
      (excludedPerson?.clients || []).map((c) => c.id));
    const isExcluded = (m) => {
      const shortId = String(m.label).split(" ")[0].toUpperCase();
      if (namedIds.includes(shortId)) return true;
      if (excludedPersonIds.has(m.clientId)) return true;
      if (stateGroup) {
        const ev = evaluatedRecords.find((r) => r.clientId === m.clientId);
        if (clientInStateGroup(stateGroup.state, ev)) return true;
      }
      return excludedTargets.some((t) => edges.some((e) =>
        e?.type === t.type && e?.source === m.clientId && e?.target === t.id));
    };
    const excludedMatches = matches.filter(isExcluded);
    if (excludedMatches.length || stateGroup || excludedTargets.length
      || namedIds.length || excludedPerson) {
      // A client named only as the exclusion ("compare CL-001 and
      // CL-003 except CL-002", Hinglish "... CL-002 ke alawa") was
      // never in the compared set: it leaves silently with a
      // nothing-excluded note, not an "Excluded CL-002" claim. A
      // client named in the list and again as the exclusion was
      // compared-then-removed and reports as excluded.
      const mentions = (id) =>
        [...search.q.matchAll(new RegExp(`\\b${id}\\b`, "gi"))].length;
      const reportedExcluded = excludedMatches.filter((m) => {
        const shortId = String(m.label).split(" ")[0].toUpperCase();
        return !namedIds.includes(shortId) || mentions(shortId) > 1;
      });
      compare.excludedIds = reportedExcluded
        .map((m) => String(m.label).split(" ")[0]).sort();
      compare.excludedLabels = reportedExcluded.map((m) => m.label);
      if (excludedPerson) compare.excludedPersonId = excludedPerson.id;
      compare.exclusionPhrase = [
        stateGroup ? stateGroup.phrase : "",
        ...excludedTargets.map((t) => `those ${TARGET_REL_PHRASE[t.type]} ${t.label}`),
        excludedPerson ? `${excludedPerson.label}'s clients` : "",
        ...namedIds.filter((id) => !compare.excludedIds.includes(id))
      ].filter(Boolean).join(" and ");
      matches = matches.filter((m) => !isExcluded(m));
      compare.clientIds = matches.map((m) => String(m.label).split(" ")[0]);
    }
  }
  // Compare + state qualifier ("compare CL-001 and CL-006 not
  // missing info", "compare CL-001 and CL-002 not stale") filters
  // the compared set to that state, negated or not, like every
  // other qualifier path. Before this the qualifier was ignored
  // and clients outside the named state were compared anyway.
  // Fewer than two remaining answers honest instead of comparing.
  if (compare) {
    const tokens = normalizeAskTokens(search.q);
    const compareState = qualifierState(qualifierTokensFor(tokens, search.q));
    if (compareState) {
      const inCompareState = (m) => clientInStateGroup(compareState,
        evaluatedRecords.find((r) => r.clientId === m.clientId));
      const kept = matches.filter(inCompareState);
      if (wantsPercentageAsk(tokens)) {
        // Percentage ask over the named set ("what percentage of
        // CL-001 and CL-002 are stale?"): the share is of ALL the
        // compared clients, so the set is not state-filtered away
        // before the share is taken; the compare lines stay whole.
        compare.percentage = {
          state: compareState,
          count: kept.length,
          total: matches.length,
          percent: sharePercent(kept.length, matches.length)
        };
      } else if (kept.length < matches.length) {
        compare.state = compareState;
        compare.stateFilteredFrom = matches.length;
        matches = kept;
        compare.clientIds = matches.map((m) => String(m.label).split(" ")[0]);
      }
    }
  }
  // A relation question scoped to a client ("who manages CL-001?",
  // "where is Rossi located?", "Rossi ka manager kaun hai?", "what
  // compliance standard is Birchfieldline subject to?") wants the
  // relation target itself from the graph edges. Only the explicit-ID
  // form answered direct before; the named form fell into token noise
  // ("where is Rossi located?" matched 10 records and never named a
  // place), and compliance (SUBJECT_TO) had no direct intent at all.
  // A shared name answers for every client it matches (Rossi = CL-001
  // + CL-003); a client with no edge of the asked type gets an honest
  // no-record line instead of silence. Named form is exclusive: the
  // token-search trail must not follow the direct answer.
  let clientRelation = null;
  if (!compare && !profileClients && !personClients && !rosterExclusion && !siblingClients && !targetFilter) {
    const qTokens = normalizeAskTokens(search.q);
    const has = (...words) => words.some((w) => qTokens.includes(w));
    const intents = [
      { type: "MANAGED_BY", noun: "manager", when: has("manages", "manage", "managed", "manager"), phrase: "is managed by" },
      { type: "TECH_LEAD", noun: "tech lead", when: has("tech", "lead", "leads", "tech-lead"), phrase: "tech lead is" },
      { type: "LOCATED_IN", noun: "location", when: has("located", "location", "where"), phrase: "is located in" },
      { type: "RUNS_STACK", noun: "stack", when: has("stack", "stacks", "runs", "run"), phrase: "runs stack" },
      { type: "IN_INDUSTRY", noun: "industry", when: has("industry", "industries"), phrase: "is in industry" },
      { type: "SERVED_BY", noun: "provider", when: has("served", "serves", "provider"), phrase: "is served by" },
      { type: "SUBJECT_TO", noun: "compliance standard", when: has("compliance", "standard", "standards", "framework", "frameworks", "subject", "governed"), phrase: null }
    ].filter((i) => i.when);
    if (intents.length) {
      const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
      const edges = Array.isArray(graph?.edges) ? graph.edges : [];
      const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
      let clients = [];
      if (explicitId && matches.length === 1) {
        clients = [{ id: matches[0].clientId, label: matches[0].label }];
      } else if (!explicitId) {
        const generic = new Set([
          "management", "engineering", "clinic", "hotel", "foundation",
          "manufacturing", "property", "medical", "wellness", "chartered",
          "accountants", "machining", "group"
        ]);
        clients = nodes
          .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
          .filter((n) => String(n.label || "").toLowerCase()
            .split(/[^a-z0-9-]+/).filter(Boolean)
            .some((t) => t.length >= 4 && !generic.has(t) && !/^cl-\d+$/.test(t) && qTokens.includes(t)))
          .map((n) => ({ id: n.id, label: String(n.label || n.id) }))
          .sort((a, b) => a.label.localeCompare(b.label));
        // Full-name narrowing ("Rossi Fabrication ka manager"):
        // the generic second word is exactly what disambiguates
        // Fabrication from Foundation, so when the query carries
        // more of one client's name than another's, keep only
        // the best-matching name(s). Bare "Rossi" scores both
        // equally and still answers for both.
        if (clients.length > 1) {
          const nameScore = (c) => c.label.toLowerCase()
            .split(/[^a-z0-9-]+/).filter(Boolean)
            .filter((t) => !/^cl-\d+$/.test(t) && qTokens.includes(t))
            .length;
          const best = Math.max(...clients.map(nameScore));
          if (best > 1) clients = clients.filter((c) =>
            nameScore(c) === best);
        }
        if (clients.length > 3) clients = [];
      }
      if (clients.length) {
        const targetIds = [];
        const sentences = [];
        for (const client of clients) {
          for (const intent of intents) {
            const targets = edges
              .filter((e) => e?.type === intent.type && e?.source === client.id)
              .map((e) => {
                targetIds.push(e.target);
                return labelById.get(e.target) || String(e.target);
              });
            if (!targets.length) {
              sentences.push(`${client.label} has no ${intent.noun} recorded.`);
            } else if (intent.type === "SUBJECT_TO") {
              sentences.push(`${client.label} is subject to compliance standard${targets.length === 1 ? "" : "s"} ${targets.join("; ")}.`);
            } else {
              sentences.push(`${client.label} ${intent.phrase} ${targets.join("; ")}.`);
            }
          }
        }
        clientRelation = {
          clientIds: clients.map((c) => String(c.label).split(" ")[0]),
          types: intents.map((i) => i.type),
          text: sentences.join(" ")
        };
        if (!explicitId) {
          const clientIds = new Set(clients.map((c) => c.id));
          matches = matches.filter((m) => clientIds.has(m.clientId));
          nodeMatches = nodeMatches.filter((n) => targetIds.includes(n.id));
        }
      }
    }
  }
  // A connections ask ("what is connected to CL-001?", "show
  // connections for Rossi Fabrication", "CL-001 ke connections
  // dikhao") wants every graph edge touching that client, not the
  // token-search record line it fell into before. A shared name
  // answers for every client it matches (Rossi = CL-001 + CL-003),
  // same scoping as the named relation asks above. Exclusive: the
  // edge list stands alone, no "Matched N record(s)" trail.
  let connections = null;
  if (!compare && !profileClients && !personClients && !rosterExclusion && !siblingClients && !targetFilter) {
    const qTokens = normalizeAskTokens(search.q);
    const wantsConnections = qTokens.some((t) =>
      ["connected", "connection", "connections", "related", "linked", "links",
       "neighbours", "neighbors", "neighbour", "neighbor"].includes(t));
    if (wantsConnections) {
      const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
      const edges = Array.isArray(graph?.edges) ? graph.edges : [];
      const labelById = new Map(nodes.map((n) => [n.id, String(n.label || n.id)]));
      let clients = [];
      if (explicitId && matches.length === 1) {
        clients = [{ id: matches[0].clientId, label: matches[0].label }];
      } else if (!explicitId) {
        const generic = new Set([
          "management", "engineering", "clinic", "hotel", "foundation",
          "manufacturing", "property", "medical", "wellness", "chartered",
          "accountants", "machining", "group"
        ]);
        clients = nodes
          .filter((n) => typeof n?.id === "string" && n.id.startsWith("client-"))
          .filter((n) => String(n.label || "").toLowerCase()
            .split(/[^a-z0-9-]+/).filter(Boolean)
            .some((t) => t.length >= 4 && !generic.has(t) && !/^cl-\d+$/.test(t) && qTokens.includes(t)))
          .map((n) => ({ id: n.id, label: String(n.label || n.id) }))
          .sort((a, b) => a.label.localeCompare(b.label));
        if (clients.length > 3) clients = [];
      }
      if (clients.length) {
        const targetIds = [];
        let edgeCount = 0;
        const sentences = clients.map((client) => {
          const parts = [];
          for (const e of edges) {
            if (e?.source === client.id) {
              targetIds.push(e.target);
              parts.push(`${e.type} ${labelById.get(e.target) || String(e.target)}`);
            } else if (e?.target === client.id) {
              targetIds.push(e.source);
              parts.push(`${e.type} from ${labelById.get(e.source) || String(e.source)}`);
            }
          }
          edgeCount += parts.length;
          return parts.length
            ? `${client.label} connections (${parts.length}): ${parts.join("; ")}.`
            : `${client.label} has no connections recorded.`;
        });
        connections = {
          clientIds: clients.map((c) => String(c.label).split(" ")[0]),
          edgeCount,
          text: sentences.join(" ")
        };
        matches = [];
        nodeMatches = nodeMatches.filter((n) => targetIds.includes(n.id));
      }
    }
  }
  // Unknown-term client asks (HIPAA, Microsoft 365) answer honest and
  // exclusive instead of leading with a stray decision-record card.
  const termFilter = (!compare && !profileClients && !personClients && !rosterExclusion && !siblingClients && !clientRelation && !connections && !targetFilter && !explicitId)
    ? buildTermClientsAnswer(graph, search.q)
    : null;
  if (termFilter) {
    matches = [];
    nodeMatches = nodeMatches.filter((n) => termFilter.nodeIds.includes(n.id));
  }
  const staleSummary = {
    total: matches.length,
    fresh: matches.filter((m) => m.state === "fresh").length,
    stale: matches.filter((m) => m.state === "stale").length,
    missingInfo: matches.filter((m) => m.hasMissingInfo).length
  };

  const openQuestions = matches
    .filter((m) => m.openQuestion)
    .map((m) => ({
      questionId: m.openQuestionId,
      clientId: m.clientId,
      label: m.label,
      field: m.openQuestionField,
      ageDays: m.ageDays,
      question: m.openQuestion
    }));

  const nodeAnswer = nodeMatches.slice(0, 3).map((n) => {
    const factPart = n.facts.length ? ` ${n.facts.slice(0, 2).join(" ")}` : "";
    // Card relations cap at 8; a hub node (Aldercrest, 27
    // relations) silently dropped the rest with no sign more
    // exist. Name the remainder instead of truncating quiet.
    const relShown = n.relations.slice(0, 8);
    const relMore = (n.relationsTotal ?? n.relations.length) - relShown.length;
    const relPart = n.relations.length
      ? ` Relations: ${relShown.join("; ")}${relMore > 0 ? `; +${relMore} more` : ""}.`
      : "";
    return `${n.label} (${n.domain || n.kind || "node"}):${factPart}${relPart}`;
  }).join(" ");

  // Explicit-ID relation asks keep the matched-record line after the
  // direct answer; named-client relation asks answer exclusive above.
  const directRelation = explicitId && clientRelation ? `${clientRelation.text} ` : "";

  const aggregate = buildAggregateAnswer(
    graph,
    getSyntheticSummary({ graph, stateFile, windowDays: search.windowDays, asOf: search.asOf }),
    search.q,
    evaluatedRecords,
    search.asOf
  );

  // Single-client footprint asks ("how many users does CL-001
  // have?", "devices per user for CL-001", "what percentage of all
  // devices does CL-001 have?") answer direct from the footprint
  // fact; before, only the matched-record line came back and the
  // number asked for was never stated. Relation/state words keep
  // their own paths above.
  let clientFootprintDirect = null;
  if (!compare && !profileClients && explicitId && explicitIds.length === 1 && !personClients
    && !siblingClients && !rosterExclusion && !connections && !clientRelation) {
    const rawLower = search.q.toLowerCase();
    const ratioAsk = rawLower.match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
    // Hinglish "hissa" is the share word ("CL-001 ka hissa
    // kitna hai kul devices mein"); without it the ID form
    // answered the combined count, while the name form
    // already read hissa as share through normalization.
    const shareAsk = /\b(percentage|percent|share|pratishat|hissa)\b/.test(rawLower)
      || rawLower.includes("हिस्सा");
    const countAsk = /\b(users?|devices?|footprint)\b/.test(rawLower);
    // queue/call keep the flagged-queue position path: "what
    // position is CL-007 in the call queue?" is a queue place,
    // not a users rank.
    const otherIntent = /\b(manager|manages|tech|lead|location|located|city|stack|industry|stale|fresh|missing|question|attention|changed|connections?|relations?|facts?|queue|call)\b/.test(rawLower);
    const rankAsk = /\b(rank|ranked|ranking|position)\b/.test(rawLower);
    // A superlative/ordinal beside an exclusion ("most
    // devices per user except CL-008") ranks the remaining
    // pool in the metric-superlative builder; the named ID
    // is what leaves out, never this client's own card.
    const rankingIntent = /\b(except|excluding|alawa|chhod|chhodkar|most|fewest|least|highest|lowest|sabse|second|third|fourth|fifth)\b/.test(rawLower);
    if ((ratioAsk || shareAsk || countAsk || rankAsk) && !otherIntent && !rankingIntent) {
      const rows = (graph?.nodes || [])
        .filter((n) => String(n?.id || "").startsWith("client-"))
        .map((n) => {
          let users = null;
          let devices = null;
          for (const f of Array.isArray(n.facts) ? n.facts : []) {
            const m = String(f?.text || "").match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices/);
            if (m) {
              users = Number(m[1].replace(/,/g, ""));
              devices = Number(m[2].replace(/,/g, ""));
              break;
            }
          }
          return { label: String(n.label || n.id), users, devices };
        })
        .filter((r) => r.users !== null && r.devices !== null);
      const row = rows.find((r) => r.label.toUpperCase().startsWith(explicitId));
      if (row) {
        const totalUsers = rows.reduce((sum, r) => sum + r.users, 0);
        const totalDevices = rows.reduce((sum, r) => sum + r.devices, 0);
        const pct = (part, whole) => (Math.round((part / whole) * 1000) / 10).toFixed(1);
        if (ratioAsk && ratioAsk[1][0] !== ratioAsk[2][0]) {
          const num = ratioAsk[1].startsWith("device") ? "devices" : "users";
          const den = ratioAsk[2].startsWith("device") ? "devices" : "users";
          const unit = `${num} per ${den === "users" ? "user" : "device"}`;
          clientFootprintDirect = row[den] > 0
            ? `${row.label}: ${(Math.round((row[num] / row[den]) * 100) / 100).toFixed(2)} ${unit} (${row.devices} devices, ${row.users} users).`
            : `${row.label}: no ${unit} ratio can be computed (${row.devices} devices, ${row.users} users).`;
        } else if (rankAsk) {
          const metric = /\bdevices?\b/.test(rawLower) ? "devices"
            : /\bfootprint\b/.test(rawLower) ? "combined" : "users";
          const valueOf = (r) => metric === "combined"
            ? r.users + r.devices : r[metric];
          const rank = 1 + rows.filter((r) => valueOf(r) > valueOf(row)).length;
          const suffix = rank % 100 >= 11 && rank % 100 <= 13 ? "th"
            : ["th", "st", "nd", "rd"][rank % 10] || "th";
          clientFootprintDirect = `${row.label} ranks ${rank}${suffix} of ${rows.length} clients by ${metric} (${valueOf(row)} ${metric}).`;
        } else if (shareAsk) {
          const wantsDevices = /\bdevices?\b/.test(rawLower);
          const wantsUsers = /\busers?\b/.test(rawLower);
          const pieces = [];
          if (wantsDevices || !wantsUsers) {
            pieces.push(`${row.devices} devices, which is ${pct(row.devices, totalDevices)}% of all devices (${row.devices} of ${totalDevices} devices across ${rows.length} clients)`);
          }
          if (wantsUsers) {
            pieces.push(`${row.users} users, which is ${pct(row.users, totalUsers)}% of all users (${row.users} of ${totalUsers} users across ${rows.length} clients)`);
          }
          clientFootprintDirect = `${row.label} has ${pieces.join("; ")}.`;
        } else {
          clientFootprintDirect = `${row.label}: ${row.users} users, ${row.devices} devices (${row.users + row.devices} combined).`;
        }
      }
    }
  }

  // Side-by-side compare text: state, age, open question, and the role
  // relations (manager / tech lead / location / stack) for each named
  // client, straight from the graph edges.
  let compareAnswer = "";
  if (compare) {
    const labelById = new Map((graph?.nodes || []).map((n) => [n.id, String(n.label || n.id)]));
    const relOf = (clientId, type) => {
      const edge = (graph?.edges || []).find((e) => e?.type === type && e?.source === clientId);
      return edge ? (labelById.get(edge.target) || edge.target) : null;
    };
    const lines = matches.map((m) => {
      const agePart = m.ageDays === null ? "unverified" : `${m.ageDays}d since ${m.lastVerified}`;
      const qPart = m.openQuestionField ? `open question on ${m.openQuestionField}` : "all checks clear";
      const rels = [
        ["manager", relOf(m.clientId, "MANAGED_BY")],
        ["tech lead", relOf(m.clientId, "TECH_LEAD")],
        ["located in", relOf(m.clientId, "LOCATED_IN")],
        ["stack", relOf(m.clientId, "RUNS_STACK")]
      ].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("; ");
      return `${m.label} [${m.state}, ${agePart}, ${qPart}${rels ? `; ${rels}` : ""}].`;
    });
    if (compare.excludedIds) {
      const leftOut = compare.excludedLabels.length
        ? `Excluded ${compare.excludedLabels.join(" and ")}${compare.exclusionPhrase ? ` (${compare.exclusionPhrase})` : ""}.`
        : `Nothing was excluded${compare.exclusionPhrase ? ` for ${compare.exclusionPhrase}` : ""}: none of the compared clients are in that group.`;
      compareAnswer = matches.length > 1
        ? `Comparing ${compare.clientIds.join(" vs ")}: ${lines.join(" ")} ${leftOut}`
        : matches.length === 1
          ? `${leftOut} Only ${matches[0].label} remains, so there is nothing to compare it with. ${lines.join(" ")}`
          : `${leftOut} No clients remain to compare.`;
    } else {
      compareAnswer = `Comparing ${compare.clientIds.join(" vs ")}: ${lines.join(" ")}`;
    }
    if (compare.state) {
      const label = stateGroupLabel(compare.state);
      const from = compare.stateFilteredFrom;
      compareAnswer = matches.length > 1
        ? `Comparing ${compare.clientIds.join(" vs ")} (${label} only, ${matches.length} of ${from}): ${lines.join(" ")}`
        : matches.length === 1
          ? `Only ${matches[0].label} remains (${label}, 1 of ${from}), so there is nothing to compare it with. ${lines.join(" ")}`
          : `No clients remain to compare: none of the ${from} compared clients are ${label}.`;
    }
    if (compare.percentage) {
      const p = compare.percentage;
      const label = stateGroupLabel(p.state);
      compareAnswer = `${label[0].toUpperCase()}${label.slice(1)}: ${p.percent} (${p.count} of ${p.total}). ${compareAnswer}`;
    }
    // Commonality asks ("what do CL-001 and CL-003 have in common?",
    // "do CL-001 and CL-002 share a manager?", "CL-001 aur CL-003
    // mein kya common hai?", "dono ka manager ek hi hai kya?") want
    // the intersection of the two clients' relations answered
    // direct, not only the side-by-side lines to eyeball. A named
    // relation gets a plain Yes/No with each client's value; the
    // general form lists every shared relation target.
    const rawTokens = search.q.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    // Connected / path asks ("are CL-001 and CL-005 connected?",
    // "path between CL-001 and CL-002") want a yes/no plus the
    // shared neighbours that link them; the side-by-side compare
    // alone never answered it.
    const connectedIntent = matches.length === 2
      && rawTokens.some((t) => ["connected", "path", "linked"].includes(t));
    if (connectedIntent) {
      const [a, b] = matches;
      const neighboursOf = (clientId) => {
        const map = new Map();
        for (const e of (graph?.edges || [])) {
          if (e?.source === clientId) map.set(e.target, e.type);
          else if (e?.target === clientId) map.set(e.source, e.type);
        }
        return map;
      };
      const aN = neighboursOf(a.clientId);
      const bN = neighboursOf(b.clientId);
      const direct = aN.has(b.clientId);
      const shared = [...aN.keys()].filter((id) => bN.has(id));
      const ids = compare.clientIds.join(" and ");
      const lead = direct
        ? `Yes — ${ids} are directly connected (${aN.get(b.clientId)}).`
        : shared.length
          ? `No direct edge between ${ids}, but they connect through ${shared.length} shared neighbour${shared.length === 1 ? "" : "s"}: ${shared.map((id) => labelById.get(id) || id).join(", ")}.`
          : `No — ${ids} are not connected: no direct edge and no shared neighbours in the synthetic graph.`;
      compare.connected = direct;
      compare.sharedNeighbourIds = shared;
      compareAnswer = `${lead} ${compareAnswer}`;
    }
    const commonIntent = !connectedIntent && matches.length > 1 && (rawTokens.some((t) => ["common", "share", "shared", "sharing", "same", "dono", "alike", "similar"].includes(t))
      || (rawTokens.includes("ek") && rawTokens.includes("hi")));
    if (commonIntent) {
      const relLabels = [
        ["MANAGED_BY", "manager"], ["TECH_LEAD", "tech lead"],
        ["LOCATED_IN", "location"], ["RUNS_STACK", "stack"],
        ["IN_INDUSTRY", "industry"], ["SERVED_BY", "provider"],
        ["SUBJECT_TO", "compliance standard"], ["GOVERNED_BY", "governed by"]
      ];
      const targetsOf = (clientId, type) => (graph?.edges || [])
        .filter((e) => e?.type === type && e?.source === clientId)
        .map((e) => e.target);
      const sharedByType = relLabels.map(([type, label]) => {
        const sets = matches.map((m) => new Set(targetsOf(m.clientId, type)));
        const shared = [...(sets[0] || [])].filter((id) => sets.every((s) => s.has(id)));
        return { type, label, shared };
      });
      const asked = [
        ["MANAGED_BY", ["manager", "manages", "managed"]],
        ["TECH_LEAD", ["tech", "lead"]],
        ["LOCATED_IN", ["city", "located", "location", "sheher"]],
        ["RUNS_STACK", ["stack"]],
        ["IN_INDUSTRY", ["industry"]],
        ["SERVED_BY", ["provider", "served"]],
        ["SUBJECT_TO", ["compliance", "standard"]]
      ].find(([, words]) => words.some((w) => rawTokens.includes(w)));
      const ids = compare.clientIds.join(" and ");
      let lead;
      if (asked) {
        const { label, shared } = sharedByType.find((s) => s.type === asked[0]);
        if (shared.length) {
          lead = `Yes — ${ids} share the same ${label}: ${shared.map((id) => labelById.get(id) || id).join(", ")}.`;
        } else {
          const each = matches.map((m) => {
            const vals = targetsOf(m.clientId, asked[0]).map((id) => labelById.get(id) || id);
            return `${String(m.label).split(" ")[0]}: ${vals.length ? vals.join(", ") : `no ${label} recorded`}`;
          }).join("; ");
          lead = `No — ${ids} do not share a ${label} (${each}).`;
        }
      } else {
        const parts = sharedByType.filter((s) => s.shared.length)
          .map((s) => `${s.label} ${s.shared.map((id) => labelById.get(id) || id).join(", ")}`);
        lead = parts.length
          ? `${ids} share: ${parts.join("; ")}.`
          : `${ids} share no recorded relations in the synthetic graph.`;
      }
      compare.sharedRelations = sharedByType.filter((s) => s.shared.length)
        .map((s) => ({ type: s.type, targetIds: s.shared }));
      compareAnswer = `${lead} ${compareAnswer}`;
    }
    // Pair-difference asks ("how many more users does CL-007 have
    // than CL-002?", Hinglish "CL-007 ke paas CL-002 se kitne
    // zyada users hain?", "difference in devices between CL-007
    // and CL-002") want the numeric gap answered direct, not only
    // the side-by-side lines to subtract by eye.
    // Staff vocabulary is the users metric in plain words here
    // too ("Ahmed aur Alder mein zyada staff kiske hain",
    // "Ahmed vs Alder employees", "how many more staff does
    // Ahmed have than Alder"): before, only the side-by-side
    // lines answered and the winner was never stated.
    const pairMetrics = [
      ...(rawTokens.some((t) => ["users", "user", "staff",
        "employees", "employee", "headcount", "workforce",
        "people", "log"].includes(t)) ? ["users"] : []),
      ...(rawTokens.some((t) => ["devices", "device"].includes(t)) ? ["devices"] : []),
      ...(rawTokens.some((t) => ["sites", "site"].includes(t)) ? ["sites"] : [])
    ];
    // Ratio verdict beside the pair ("which has more devices
    // per user, Ahmed Medical Clinic or Rossi Fabrication?",
    // bare "Ahmed Medical Clinic vs Rossi Fabrication devices
    // per user") wants the ratio winner stated; before, only
    // the raw user/device gaps answered and the ratio asked
    // for was never computed.
    const pairRatioAsk = search.q.toLowerCase()
      .match(/\b(devices?|users?)\s+per\s+(devices?|users?)\b/);
    const pairDifferenceIntent = matches.length === 2 && !commonIntent
      && pairMetrics.length
      && ((rawTokens.some((t) => ["more", "fewer", "less"].includes(t))
          && (rawTokens.includes("than") || rawTokens.includes("or")))
        // Bare vs/compare beside a metric ("Alder vs Ahmed
        // devices") wants the gap stated; the side-by-side
        // lines carry no footprint numbers to read it from.
        || rawTokens.some((t) => ["vs", "versus", "compare", "comparing",
          "most", "fewest", "least", "highest", "lowest", "largest",
          "smallest"].includes(t))
        || rawTokens.some((t) => ["difference", "farak", "antar", "gap"].includes(t))
        || (rawTokens.includes("kitne")
          && rawTokens.some((t) => ["zyada", "jyada", "kam"].includes(t)))
        // Hinglish pair verdict without kitne ("Ahmed aur Alder
        // mein zyada devices kiske hain?", "kiske zyada devices
        // hain Ahmed ya Alder", kam form likewise) wants the
        // same gap lead; before, only the side-by-side lines
        // answered and the winner was never stated.
        || (rawTokens.some((t) => ["zyada", "jyada", "kam"].includes(t))
          && rawTokens.some((t) => ["kiske", "kis", "kaun", "ya"].includes(t)))
        || (pairRatioAsk && pairRatioAsk[1][0] !== pairRatioAsk[2][0]));
    // Bigger-client and maturity/tier pair verdicts carry no
    // users/devices/sites metric word, so they claim the same
    // lead block on their own intent (see compareIntent).
    const biggerIntent = matches.length >= 2 && !commonIntent
      && rawTokens.some((t) => ["bada", "badi", "bade", "chhota",
        "chhoti", "bigger", "smaller", "biggest",
        "smallest"].includes(t))
      && !rawTokens.some((t) => ["maturity", "mature", "tier",
        "tiers", "contract", "contracts"].includes(t));
    const profileIntent = matches.length >= 2 && !commonIntent
      && rawTokens.some((t) => ["maturity", "mature", "tier",
        "tiers", "status", "contract", "contracts", "expiry",
        "expire", "expires", "expiring", "renewal", "renew",
        "renews", "joined", "join", "started", "shuru",
        "purana", "purani", "naya", "nayi", "oldest",
        "newest"].includes(t));
    // Lowest-direction profile verdict ("maturity sabse kam
    // kiska hai", "which has the lowest tier"): before, the
    // direction word was dropped and the highest led anyway.
    const profileLowest = rawTokens.some((t) => ["lowest",
      "least", "fewest", "lower", "kam"].includes(t));
    // Latest-direction contract verdict ("which contract ends
    // last ..."); first/earliest/pehle is the default lead.
    const contractLatest = rawTokens.some((t) => ["last",
      "latest", "baad"].includes(t));
    // Named contract start/duration verdict ("which contract
    // started first Ahmed or Alder", "contract lamba kiska
    // hai Ahmed ya Alder", "sabse purana client Ahmed ya
    // Alder"): before, the start/duration word was dropped
    // and the ends-first lead answered a question nobody
    // asked (Ahmed started earlier and runs longer, yet
    // Alder "ends first" led).
    const contractDurationAsk = rawTokens.some((t) =>
      ["duration", "longer", "longest", "shorter", "shortest",
        "lamba", "lambi", "lambe"].includes(t))
      || (rawTokens.some((t) => ["chhota", "chhoti", "chhote"]
          .includes(t))
        && rawTokens.some((t) => ["contract", "contracts"]
          .includes(t)));
    const contractShortest = rawTokens.some((t) =>
      ["shorter", "shortest", "chhota", "chhoti", "chhote"]
        .includes(t));
    const contractStartAsk = !contractDurationAsk
      && rawTokens.some((t) => ["started", "start", "shuru",
        "began", "begin", "joined", "join", "purana", "purani",
        "naya", "nayi", "oldest", "newest"].includes(t));
    const contractStartLatest = contractLatest
      || rawTokens.some((t) => ["naya", "nayi", "newest",
        "recently", "recent"].includes(t));
    const contractDaysOf = (profile) => Math.round(
      (Date.parse(profile.contractEnd)
        - Date.parse(profile.contractStart)) / 86400000);
    const contractYearsOf = (days) =>
      `about ${(days / 365.25).toFixed(1)} years`;
    const pairBiggerIntent = matches.length === 2 && biggerIntent;
    const pairProfileIntent = matches.length === 2 && profileIntent;
    if (matches.length >= 2 && !commonIntent
      && ((pairMetrics.length
        && (pairDifferenceIntent || matches.length > 2))
        || biggerIntent || profileIntent)) {
      const footprintOf = (clientId) => {
        const node = (graph?.nodes || []).find((n) => n?.id === clientId);
        for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
          const m = String(f?.text || f || "")
            .match(/(\d[\d,]*)\s+users,\s+(\d[\d,]*)\s+devices(?:\s+across\s+(\d[\d,]*)\s+site)?/);
          if (m) return {
            users: Number(m[1].replace(/,/g, "")),
            devices: Number(m[2].replace(/,/g, "")),
            sites: m[3] ? Number(m[3].replace(/,/g, "")) : null
          };
        }
        return null;
      };
      const profileOf = (clientId) => {
        const node = (graph?.nodes || [])
          .find((n) => n?.id === clientId);
        // Tier/maturity/status sit in one fact, the contract
        // dates in the footprint fact, so scan every fact and
        // accumulate instead of returning on the first hit.
        const profile = { tier: null, tierName: null,
          maturity: null, status: null,
          contractStart: null, contractEnd: null };
        for (const f of (Array.isArray(node?.facts) ? node.facts : [])) {
          const text = String(f?.text || f || "");
          const tier = text.match(/Tier\s+(\d+)\s*\(([^)]+)\)/i);
          if (tier) {
            profile.tier = Number(tier[1]);
            profile.tierName = tier[2];
          }
          const maturity = text.match(/maturity score\s+(\d+)\/5/i);
          if (maturity) profile.maturity = Number(maturity[1]);
          const status = text.match(/status:\s*([^,]+),/i);
          if (status) profile.status = status[1].trim();
          const contract = text.match(
            /contract\s+(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/i);
          if (contract) {
            profile.contractStart = contract[1];
            profile.contractEnd = contract[2];
          }
        }
        return (profile.tier !== null || profile.maturity !== null
          || profile.status || profile.contractEnd) ? profile : null;
      };
      const ordered = explicitIds
        .map((id) => matches.find((m) =>
          String(m.label).toUpperCase().startsWith(id)))
        .filter(Boolean);
      const group = ordered.length === matches.length ? ordered : matches;
      let leads = [];
      if (matches.length === 2) {
        const pair = group;
        if (pairBiggerIntent) {
          // No single "bigger" number exists, so state the
          // split honestly per footprint metric; a sweep on
          // all three is the only outright bigger verdict.
          const [a, b] = pair.map((p) => ({
            label: p.label, fp: footprintOf(p.clientId)
          }));
          if (a.fp && b.fp) {
            const parts = ["users", "devices", "sites"].map((metric) => {
              const gap = a.fp[metric] - b.fp[metric];
              const winner = gap > 0 ? a.label : gap < 0 ? b.label : null;
              return { metric, gap, winner,
                text: `${metric} ${a.fp[metric]} vs ${b.fp[metric]}${winner ? ` (${winner} leads)` : " (tied)"}` };
            });
            const sweeps = [a, b].find((side) =>
              parts.every((p) => p.winner === side.label));
            leads.push(sweeps
              ? `${sweeps.label} is the bigger client (${parts.map((p) => p.text).join("; ")}).`
              : `Neither is bigger on everything: ${a.label} vs ${b.label} — ${parts.map((p) => p.text).join("; ")}.`);
          }
        }
        if (pairProfileIntent) {
          const [a, b] = pair.map((p) => ({
            label: p.label, profile: profileOf(p.clientId)
          }));
          if (a.profile && b.profile) {
            if (rawTokens.some((t) => ["maturity", "mature"].includes(t))
              && a.profile.maturity !== null
              && b.profile.maturity !== null) {
              const gap = a.profile.maturity - b.profile.maturity;
              leads.push(gap === 0
                ? `Maturity: ${a.label} and ${b.label} are tied at ${a.profile.maturity}/5.`
                : profileLowest
                  ? `Maturity: ${gap < 0 ? a.label : b.label} is lowest (${a.label} ${a.profile.maturity}/5 vs ${b.label} ${b.profile.maturity}/5, ${Math.abs(gap)} point${Math.abs(gap) === 1 ? "" : "s"} lower).`
                  : `Maturity: ${gap > 0 ? a.label : b.label} leads (${a.label} ${a.profile.maturity}/5 vs ${b.label} ${b.profile.maturity}/5, ${Math.abs(gap)} point${Math.abs(gap) === 1 ? "" : "s"} ahead).`);
            }
            if (rawTokens.some((t) => ["tier", "tiers"].includes(t))
              && a.profile.tier !== null && b.profile.tier !== null) {
              const gap = a.profile.tier - b.profile.tier;
              leads.push(gap === 0
                ? `Tier: ${a.label} and ${b.label} are both Tier ${a.profile.tier} (${a.profile.tierName}) — tied.`
                : profileLowest
                  ? `Tier: ${gap < 0 ? a.label : b.label} is on the lower tier (${a.label} Tier ${a.profile.tier} (${a.profile.tierName}) vs ${b.label} Tier ${b.profile.tier} (${b.profile.tierName})).`
                  : `Tier: ${gap > 0 ? a.label : b.label} is on the higher tier (${a.label} Tier ${a.profile.tier} (${a.profile.tierName}) vs ${b.label} Tier ${b.profile.tier} (${b.profile.tierName})).`);
            }
            if (rawTokens.includes("status")
              && a.profile.status && b.profile.status) {
              leads.push(a.profile.status === b.profile.status
                ? `Status: ${a.label} and ${b.label} are both "${a.profile.status}".`
                : `Status: ${a.label} is "${a.profile.status}"; ${b.label} is "${b.profile.status}".`);
            }
            if ((rawTokens.some((t) => ["contract", "contracts",
                "expiry", "expire", "expires", "expiring",
                "renewal", "renew", "renews"].includes(t))
              || contractDurationAsk || contractStartAsk)
              && a.profile.contractEnd && b.profile.contractEnd) {
              const side = (x) =>
                `${x.label} ends ${x.profile.contractEnd} (contract ${x.profile.contractStart} to ${x.profile.contractEnd})`;
              if (contractDurationAsk) {
                const daysA = contractDaysOf(a.profile);
                const daysB = contractDaysOf(b.profile);
                if (daysA === daysB) {
                  leads.push(`Contract: ${a.label} and ${b.label} have the same contract duration — ${daysA.toLocaleString("en-US")} days (${contractYearsOf(daysA)} each; ${side(a)}; ${side(b)}).`);
                } else {
                  const longer = daysA > daysB ? a : b;
                  const shorter = longer === a ? b : a;
                  const winner = contractShortest ? shorter : longer;
                  const loser = winner === a ? b : a;
                  const winnerDays = contractDaysOf(winner.profile);
                  const loserDays = contractDaysOf(loser.profile);
                  leads.push(`Contract: ${winner.label} has the ${contractShortest ? "shorter" : "longer"} contract — ${winnerDays.toLocaleString("en-US")} days (${contractYearsOf(winnerDays)}) vs ${loser.label} ${loserDays.toLocaleString("en-US")} days (${contractYearsOf(loserDays)}; ${side(a)}; ${side(b)}).`);
                }
              } else if (contractStartAsk) {
                if (a.profile.contractStart === b.profile.contractStart) {
                  leads.push(`Contract: ${a.label} and ${b.label} both started ${a.profile.contractStart} — tied (${side(a)}; ${side(b)}).`);
                } else {
                  const earlier = a.profile.contractStart < b.profile.contractStart ? a : b;
                  const later = earlier === a ? b : a;
                  const winner = contractStartLatest ? later : earlier;
                  const loser = winner === a ? b : a;
                  leads.push(`Contract: ${winner.label} started ${contractStartLatest ? "last" : "first"} — ${winner.profile.contractStart} vs ${loser.label} ${loser.profile.contractStart} (${side(a)}; ${side(b)}).`);
                }
              } else if (a.profile.contractEnd === b.profile.contractEnd) {
                leads.push(`Contract: ${a.label} and ${b.label} both end ${a.profile.contractEnd} — tied (${side(a)}; ${side(b)}).`);
              } else {
                const earlier = a.profile.contractEnd < b.profile.contractEnd ? a : b;
                const later = earlier === a ? b : a;
                leads.push(contractLatest
                  ? `Contract: ${later.label} ends last (${side(a)}; ${side(b)}).`
                  : `Contract: ${earlier.label} ends first (${side(a)}; ${side(b)}).`);
              }
            }
          }
        }
        if (pairRatioAsk && pairRatioAsk[1][0] !== pairRatioAsk[2][0]) {
          const num = pairRatioAsk[1].startsWith("device") ? "devices" : "users";
          const den = pairRatioAsk[2].startsWith("device") ? "devices" : "users";
          const unit = `${num} per ${den === "users" ? "user" : "device"}`;
          const rows = pair.map((p) => ({ label: p.label, fp: footprintOf(p.clientId) }));
          if (rows.every((r) => r.fp && r.fp[den] > 0)) {
            const ratioOf = (r) => r.fp[num] / r.fp[den];
            const fmt = (r) => (Math.round(ratioOf(r) * 100) / 100).toFixed(2);
            const [a, b] = rows;
            const hi = ratioOf(a) >= ratioOf(b) ? a : b;
            const lo = hi === a ? b : a;
            const fewerRatio = rawTokens.some((t) => ["fewer", "less",
              "fewest", "least", "lowest", "kam"].includes(t));
            leads.push(Math.abs(ratioOf(a) - ratioOf(b)) < 1e-9
              ? `${a.label} and ${b.label} have the same ${unit} (${fmt(a)} each; ${a.fp.devices} devices, ${a.fp.users} users vs ${b.fp.devices} devices, ${b.fp.users} users).`
              : fewerRatio
                ? `${lo.label} has fewer ${unit} than ${hi.label} (${fmt(lo)} vs ${fmt(hi)} ${unit}; ${lo.label} ${lo.fp.devices} devices, ${lo.fp.users} users vs ${hi.label} ${hi.fp.devices} devices, ${hi.fp.users} users).`
                : `${hi.label} has more ${unit} than ${lo.label} (${fmt(hi)} vs ${fmt(lo)} ${unit}; ${hi.label} ${hi.fp.devices} devices, ${hi.fp.users} users vs ${lo.label} ${lo.fp.devices} devices, ${lo.fp.users} users).`);
          }
        }
        // Sites gap leads like users/devices ("how many more
        // sites does Ahmed Medical Clinic have than Rossi
        // Fabrication?"); before, sites was filtered out of
        // the lead and only the side-by-side lines answered.
        leads.push(...pairMetrics
          .map((metric) => {
            const a = footprintOf(pair[0].clientId);
            const b = footprintOf(pair[1].clientId);
            if (!a || !b) return null;
            const gap = a[metric] - b[metric];
            return gap === 0
              ? `${pair[0].label} and ${pair[1].label} have the same number of ${metric} (${a[metric]} each).`
              : `${pair[0].label} has ${Math.abs(gap)} ${gap > 0 ? "more" : "fewer"} ${Math.abs(gap) === 1 ? metric.slice(0, -1) : metric} than ${pair[1].label} (${a[metric]} vs ${b[metric]} ${metric}).`;
          }).filter(Boolean));
      } else {
        // Three or more named clients ("compare Ahmed Medical
        // Clinic, Rossi Fabrication and Alder Manufacturing
        // by users") want the leader per asked metric stated,
        // not only side-by-side lines to rank by eye. A ratio
        // ask ("...by devices per user") ranks by the ratio;
        // before, it led with the raw users/devices leaders
        // and the ratio asked for was never computed.
        let ratioLead = null;
        if (pairRatioAsk && pairRatioAsk[1][0] !== pairRatioAsk[2][0]) {
          const num = pairRatioAsk[1].startsWith("device") ? "devices" : "users";
          const den = pairRatioAsk[2].startsWith("device") ? "devices" : "users";
          const unit = `${num} per ${den === "users" ? "user" : "device"}`;
          const fewerRatio = rawTokens.some((t) => ["fewer", "less",
            "fewest", "least", "lowest", "kam"].includes(t));
          const rows = group
            .map((p) => ({ label: p.label, fp: footprintOf(p.clientId) }))
            .filter((r) => r.fp && r.fp[den] > 0)
            .map((r) => ({ ...r, ratio: r.fp[num] / r.fp[den] }))
            .sort((x, y) => fewerRatio ? x.ratio - y.ratio : y.ratio - x.ratio);
          if (rows.length >= 2) {
            const fmt = (r) => (Math.round(r.ratio * 100) / 100).toFixed(2);
            const top = rows.filter((r) => Math.abs(r.ratio - rows[0].ratio) < 1e-9);
            const ranking = rows.map((r) => `${r.label} ${fmt(r)}`).join("; ");
            ratioLead = top.length > 1
              ? `${top.map((r) => r.label).join(" and ")} tie for ${fewerRatio ? "fewest" : "most"} ${unit} (${fmt(rows[0])} each; ${ranking} ${unit}).`
              : fewerRatio
                ? `${rows[0].label} has fewest ${unit} (${ranking} ${unit}).`
                : `${rows[0].label} leads by ${unit} (${ranking} ${unit}).`;
          }
        }
        // Three-plus maturity/tier/status and biggest-client
        // asks ("Ahmed, Alder, Rossi Fabrication mein maturity
        // sabse zyada kiska hai", "teenon mein sabse bada client
        // kaun hai") want the leader stated like the pair form;
        // before, only side-by-side lines answered and the
        // winner was never named.
        const extraLeads = [];
        if (profileIntent) {
          const rows = group.map((p) => ({
            label: p.label, profile: profileOf(p.clientId)
          })).filter((r) => r.profile);
          if (rawTokens.some((t) => ["maturity", "mature"].includes(t))) {
            const ranked = rows.filter((r) => r.profile.maturity !== null)
              .sort((x, y) => profileLowest
                ? x.profile.maturity - y.profile.maturity
                : y.profile.maturity - x.profile.maturity);
            if (ranked.length >= 2) {
              const top = ranked.filter((r) =>
                r.profile.maturity === ranked[0].profile.maturity);
              const ranking = ranked.map((r) =>
                `${r.label} ${r.profile.maturity}/5`).join("; ");
              extraLeads.push(top.length > 1
                ? `Maturity: ${top.map((r) => r.label).join(" and ")} tie for ${profileLowest ? "lowest" : "highest"} (${ranked[0].profile.maturity}/5 each; ${ranking}).`
                : profileLowest
                  ? `Maturity: ${ranked[0].label} is lowest (${ranking}).`
                  : `Maturity: ${ranked[0].label} leads (${ranking}).`);
            }
          }
          if (rawTokens.some((t) => ["tier", "tiers"].includes(t))) {
            const ranked = rows.filter((r) => r.profile.tier !== null)
              .sort((x, y) => profileLowest
                ? x.profile.tier - y.profile.tier
                : y.profile.tier - x.profile.tier);
            if (ranked.length >= 2) {
              const top = ranked.filter((r) =>
                r.profile.tier === ranked[0].profile.tier);
              const ranking = ranked.map((r) =>
                `${r.label} Tier ${r.profile.tier} (${r.profile.tierName})`).join("; ");
              extraLeads.push(top.length > 1
                ? `Tier: ${top.map((r) => r.label).join(" and ")} tie on the ${profileLowest ? "lowest" : "highest"} tier (Tier ${ranked[0].profile.tier}; ${ranking}).`
                : profileLowest
                  ? `Tier: ${ranked[0].label} is on the lowest tier (${ranking}).`
                  : `Tier: ${ranked[0].label} is on the highest tier (${ranking}).`);
            }
          }
          if (rawTokens.some((t) => ["contract", "contracts",
              "expiry", "expire", "expires", "expiring",
              "renewal", "renew", "renews"].includes(t))
            || contractDurationAsk || contractStartAsk) {
            const withContract = rows.filter((r) =>
              r.profile.contractEnd && r.profile.contractStart);
            if (contractDurationAsk && withContract.length >= 2) {
              const ranked = [...withContract].sort((x, y) =>
                (contractShortest
                  ? contractDaysOf(x.profile) - contractDaysOf(y.profile)
                  : contractDaysOf(y.profile) - contractDaysOf(x.profile))
                || x.label.localeCompare(y.label));
              const topDays = contractDaysOf(ranked[0].profile);
              const top = ranked.filter((r) =>
                contractDaysOf(r.profile) === topDays);
              const ranking = ranked.map((r) =>
                `${r.label} ${contractDaysOf(r.profile).toLocaleString("en-US")} days (${contractYearsOf(contractDaysOf(r.profile))}, contract ${r.profile.contractStart} to ${r.profile.contractEnd})`).join("; ");
              extraLeads.push(top.length > 1
                ? `Contract: ${top.map((r) => r.label).join(" and ")} tie for ${contractShortest ? "shortest" : "longest"} contract — ${topDays.toLocaleString("en-US")} days (${contractYearsOf(topDays)} each; ${ranking}).`
                : `Contract: ${ranked[0].label} has the ${contractShortest ? "shortest" : "longest"} contract — ${topDays.toLocaleString("en-US")} days (${contractYearsOf(topDays)}; ${ranking}).`);
            } else if (contractStartAsk && withContract.length >= 2) {
              const ranked = [...withContract].sort((x, y) =>
                (contractStartLatest
                  ? y.profile.contractStart.localeCompare(x.profile.contractStart)
                  : x.profile.contractStart.localeCompare(y.profile.contractStart))
                || x.label.localeCompare(y.label));
              const top = ranked.filter((r) =>
                r.profile.contractStart === ranked[0].profile.contractStart);
              const ranking = ranked.map((r) =>
                `${r.label} started ${r.profile.contractStart} (contract ${r.profile.contractStart} to ${r.profile.contractEnd})`).join("; ");
              extraLeads.push(top.length > 1
                ? `Contract: ${top.map((r) => r.label).join(" and ")} tie, starting ${contractStartLatest ? "last" : "first"} on ${ranked[0].profile.contractStart} (${ranking}).`
                : `Contract: ${ranked[0].label} started ${contractStartLatest ? "last" : "first"} (${ranking}).`);
            } else {
              const ranked = withContract
                .sort((x, y) => contractLatest
                  ? y.profile.contractEnd.localeCompare(x.profile.contractEnd)
                  : x.profile.contractEnd.localeCompare(y.profile.contractEnd));
              if (ranked.length >= 2) {
                const top = ranked.filter((r) =>
                  r.profile.contractEnd === ranked[0].profile.contractEnd);
                const ranking = ranked.map((r) =>
                  `${r.label} ends ${r.profile.contractEnd} (contract ${r.profile.contractStart} to ${r.profile.contractEnd})`).join("; ");
                extraLeads.push(top.length > 1
                  ? `Contract: ${top.map((r) => r.label).join(" and ")} tie, ending ${contractLatest ? "last" : "first"} on ${ranked[0].profile.contractEnd} (${ranking}).`
                  : `Contract: ${ranked[0].label} ends ${contractLatest ? "last" : "first"} (${ranking}).`);
              }
            }
          }
          if (rawTokens.includes("status")) {
            const stated = rows.filter((r) => r.profile.status);
            if (stated.length >= 2) {
              const distinct = [...new Set(stated.map((r) => r.profile.status))];
              extraLeads.push(distinct.length === 1
                ? `Status: all ${stated.length} are "${distinct[0]}" (${stated.map((r) => r.label).join("; ")}).`
                : `Status: ${stated.map((r) => `${r.label} is "${r.profile.status}"`).join("; ")}.`);
            }
          }
        }
        if (biggerIntent) {
          const parts = ["users", "devices", "sites"].map((metric) => {
            const ranked = group.map((p) => ({
              label: p.label, value: footprintOf(p.clientId)?.[metric]
            })).filter((r) => r.value !== null && r.value !== undefined)
              .sort((x, y) => y.value - x.value);
            if (ranked.length < 2) return null;
            const top = ranked.filter((r) => r.value === ranked[0].value);
            return { metric, top,
              text: `${metric} led by ${top.map((r) => r.label).join(" and ")} (${ranked[0].value})` };
          }).filter(Boolean);
          if (parts.length) {
            const sweep = parts.every((part) => part.top.length === 1
              && part.top[0].label === parts[0].top[0].label)
              ? parts[0].top[0].label : null;
            extraLeads.push(sweep
              ? `${sweep} is the biggest client (${parts.map((part) => part.text).join("; ")}).`
              : `No single biggest on everything: ${parts.map((part) => part.text).join("; ")}.`);
          }
        }
        const leadMetrics = ratioLead
          ? pairMetrics.filter((metric) => metric === "sites")
          : pairMetrics;
        leads = [...extraLeads, ...(ratioLead ? [ratioLead] : []),
          ...leadMetrics.map((metric) => {
          const rows = group
            .map((p) => ({ label: p.label, value: footprintOf(p.clientId)?.[metric] }))
            .filter((r) => r.value !== null && r.value !== undefined)
            .sort((x, y) => y.value - x.value);
          if (rows.length < 2) return null;
          const top = rows.filter((r) => r.value === rows[0].value);
          const ranking = rows.map((r) => `${r.label} ${r.value}`).join("; ");
          return top.length > 1
            ? `${top.map((r) => r.label).join(" and ")} tie for most ${metric} (${rows[0].value} each; ${ranking} ${metric}).`
            : `${rows[0].label} leads by ${metric} (${ranking} ${metric}).`;
          }).filter(Boolean)];
      }
      if (leads.length) compareAnswer = `${leads.join(" ")} ${compareAnswer}`;
    }
  }

  let answer;
  if (shortNameAmbiguity) {
    answer = shortNameAmbiguity;
  } else if (compare) {
    answer = compareAnswer;
  } else if (metricSuperlative) {
    answer = metricSuperlative.text;
  } else if (profileClients) {
    answer = profileClients.text;
  } else if (siblingClients) {
    answer = siblingClients.text;
  } else if (personClients) {
    answer = personClients.text;
  } else if (rosterExclusion) {
    answer = rosterExclusion.text;
  } else if (connections) {
    answer = connections.text;
  } else if (clientRelation && !explicitId) {
    answer = clientRelation.text;
  } else if (targetFilter) {
    answer = targetFilter.text;
  } else if (termFilter) {
    answer = termFilter.text;
  } else if (clientFootprintDirect) {
    answer = clientFootprintDirect;
  } else if (aggregate?.exclusive) {
    answer = aggregate.text;
  } else if (aggregate && matches.length === 0 && nodeMatches.length === 0) {
    answer = aggregate.text;
  } else if (matches.length === 0 && nodeMatches.length === 0) {
    answer = `No synthetic MSP records matched "${search.q}", and no graph node matched either. Try a client name, client ID (e.g. CL-001), a person or place in the graph, stack archetype (ARCH-08), region, or compliance framework.`;
  } else if (matches.length === 0) {
    answer = nodeAnswer;
  } else {
    const header = `Matched ${explicitId && matches.length !== search.totalMatches ? matches.length : search.totalMatches} synthetic MSP record(s) for "${search.q}" (showing ${matches.length}: ${staleSummary.fresh} fresh, ${staleSummary.stale} stale, ${staleSummary.missingInfo} missing-info).`;
    const details = matches.map((m) => {
      const agePart = m.ageDays === null ? "unverified" : `${m.ageDays}d since ${m.lastVerified}`;
      const qPart = m.openQuestionField ? `open question on ${m.openQuestionField}` : "all checks clear";
      const notePart = m.notes ? ` note: ${m.notes}` : "";
      return `${m.label} [${m.state}, ${agePart}, ${qPart}; matched: ${m.matchedFields.join(", ")}]${notePart}.`;
    });
    answer = `${directRelation}${aggregate ? aggregate.text + " " : ""}${nodeAnswer ? nodeAnswer + " " : ""}${header} ${details.join(" ")}`;
  }

  // Exclusive aggregate answers stand alone: token-search matches must
  // not trail as citations under them (a total-users answer cited
  // Fraser Valley and two decision records it never mentioned).
  if ((aggregate?.exclusive || clientFootprintDirect || metricSuperlative) && !compare && !profileClients && !personClients && !rosterExclusion && !siblingClients && !clientRelation && !connections && !targetFilter && !termFilter) {
    matches = [];
    nodeMatches = [];
  }

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    mode: "deterministic-no-llm",
    q: search.q,
    windowDays: search.windowDays,
    asOf: search.asOf,
    totalMatches: search.totalMatches,
    matchedCount: matches.length,
    totalNodeMatches: nodeSearch.total,
    matchedNodeCount: nodeMatches.length,
    staleSummary,
    openQuestions,
    aggregate,
    compare,
    clientRelation: clientRelation
      ? { clientIds: clientRelation.clientIds, types: clientRelation.types }
      : null,
    connections: connections
      ? { clientIds: connections.clientIds, edgeCount: connections.edgeCount }
      : null,
    targetFilter: targetFilter
      ? {
        targetIds: targetFilter.targetIds,
        types: targetFilter.types,
        clientIds: targetFilter.clientIds,
        excludedIds: targetFilter.excludedIds,
        ...(targetFilter.unionTargets
          ? { unionTargets: true } : {}),
        ...(targetFilter.negatedTargetIds.length
          && targetFilter.targetIds.length > 1
          ? { negatedTargetIds: targetFilter.negatedTargetIds } : {}),
        excludedPersonId: targetFilter.excludedPersonId,
        ...(targetFilter.excludedState
          ? { excludedState: targetFilter.excludedState } : {}),
        unknownIds: targetFilter.unknownIds,
        notInTargetIds: targetFilter.notInTargetIds,
        state: targetFilter.state
      }
      : null,
    termFilter: termFilter
      ? { term: termFilter.term, kind: termFilter.kind, clientIds: termFilter.clientIds }
      : null,
    profileFilter: profileClients
      ? { clientIds: profileClients.clientIds }
      : null,
    siblingClients: siblingClients
      ? {
        anchorIds: siblingClients.anchorIds,
        types: siblingClients.types,
        clientIds: siblingClients.clientIds,
        excludedIds: siblingClients.excludedIds,
        ...(siblingClients.excludedTargetIds.length
          ? { excludedTargetIds: siblingClients.excludedTargetIds } : {}),
        ...(siblingClients.excludedPersonId
          ? { excludedPersonId: siblingClients.excludedPersonId } : {}),
        unknownIds: siblingClients.unknownIds,
        notSiblingIds: siblingClients.notSiblingIds,
        state: siblingClients.state
      }
      : null,
    personClients: personClients
      ? {
        personId: personClients.personId,
        excludedIds: personClients.excludedIds,
        unknownIds: personClients.unknownIds,
        notHeldIds: personClients.notHeldIds,
        targetIds: personClients.targetIds,
        targetTypes: personClients.targetTypes,
        ...(personClients.unionTargets
          ? { unionTargets: true } : {}),
        ...(personClients.unionPeople
          ? { unionPeople: true, personIds: personClients.personIds } : {}),
        targetNegated: personClients.targetNegated,
        ...(personClients.negatedTargetIds.length
          && personClients.targetIds.length > 1
          ? { negatedTargetIds: personClients.negatedTargetIds } : {}),
        notInTargetIds: personClients.notInTargetIds,
        ...(personClients.excludedState
          ? { excludedState: personClients.excludedState } : {}),
        clientIds: personClients.clientIds,
        state: personClients.state
      }
      : null,
    rosterExclusion: rosterExclusion
      ? {
        excludedIds: rosterExclusion.excludedIds,
        ...(rosterExclusion.excludedState
          ? { excludedState: rosterExclusion.excludedState } : {}),
        excludedPersonId: rosterExclusion.excludedPersonId,
        unknownIds: rosterExclusion.unknownIds,
        clientIds: rosterExclusion.clientIds,
        state: rosterExclusion.state
      }
      : null,
    // Exposed so the server's structured-answer check sees
    // this builder claimed the ask; without it a bare
    // "most users except Alder" computed the right winner
    // here, then the documentation fallback replaced it
    // because matches were cleared and no flag survived.
    metricSuperlative: metricSuperlative
      ? { clientIds: metricSuperlative.clientIds }
      : null,
    // Same structured-flag duty as metricSuperlative above:
    // a single-client footprint answer ("how many users does
    // CL-001 have?") clears matches and exposed no flag, so
    // the server documentation fallback replaced the computed
    // answer live with doc hits.
    clientFootprint: clientFootprintDirect
      ? { clientId: explicitId }
      : null,
    matches,
    nodeMatches,
    answer
  };
}

export function createSyntheticRecord({
  graph,
  stateFile,
  changelogFile,
  body,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "body must be a JSON object" };
  }

  const keys = Object.keys(body);
  const unknown = keys.filter((k) => !CREATE_ALLOWED_FIELDS.includes(k));
  if (unknown.length > 0) {
    return { ok: false, status: 400, error: "unknown_field", fields: unknown, allowedFields: CREATE_ALLOWED_FIELDS };
  }

  if (typeof body.name !== "string") {
    return { ok: false, status: 400, error: "invalid_type", field: "name", expected: "string" };
  }
  const cleanName = body.name.trim();
  if (!cleanName) {
    return { ok: false, status: 400, error: "empty_name", field: "name" };
  }
  if (cleanName.length > 120) {
    return { ok: false, status: 400, error: "name_too_long", field: "name", maxLength: 120 };
  }
  const namePriv = scanPrivacy(cleanName);
  if (!namePriv.clean) {
    return { ok: false, status: 422, error: "privacy_refused", field: "name", patterns: namePriv.patterns };
  }

  let domain = "projects";
  if (body.domain !== undefined) {
    if (typeof body.domain !== "string") {
      return { ok: false, status: 400, error: "invalid_type", field: "domain", expected: "string" };
    }
    const dom = body.domain.trim().toLowerCase();
    if (!ALLOWED_DOMAINS.has(dom)) {
      return { ok: false, status: 400, error: "invalid_value", field: "domain", allowedValues: Array.from(ALLOWED_DOMAINS) };
    }
    domain = dom;
  }

  let relations = [];
  if (body.relations !== undefined) {
    if (!Array.isArray(body.relations) || body.relations.length > 10) {
      return { ok: false, status: 400, error: "invalid_relations", field: "relations", expected: "array of up to 10 strings" };
    }
    for (let i = 0; i < body.relations.length; i++) {
      const rel = body.relations[i];
      if (typeof rel !== "string" || !rel.trim() || rel.trim().length > 120) {
        return { ok: false, status: 400, error: "invalid_relation_item", field: "relations", index: i };
      }
      const rPriv = scanPrivacy(rel);
      if (!rPriv.clean) {
        return { ok: false, status: 422, error: "privacy_refused", field: "relations", index: i, patterns: rPriv.patterns };
      }
      relations.push(rel.trim());
    }
  }

  let notes = null;
  if (body.notes !== undefined) {
    if (typeof body.notes !== "string") {
      return { ok: false, status: 400, error: "invalid_type", field: "notes", expected: "string" };
    }
    const trimmed = body.notes.trim();
    if (!trimmed) {
      return { ok: false, status: 400, error: "empty_value", field: "notes" };
    }
    if (trimmed.length > MAX_PATCH_NOTES_LEN) {
      return { ok: false, status: 400, error: "oversized_notes", field: "notes", maxLength: MAX_PATCH_NOTES_LEN, actualLength: trimmed.length };
    }
    const nPriv = scanPrivacy(trimmed);
    if (!nPriv.clean) {
      return { ok: false, status: 422, error: "privacy_refused", field: "notes", patterns: nPriv.patterns };
    }
    notes = trimmed;
  }

  let status = "active";
  if (body.status !== undefined) {
    if (typeof body.status !== "string") {
      return { ok: false, status: 400, error: "invalid_type", field: "status", expected: "string" };
    }
    const s = body.status.trim().toLowerCase();
    if (!ALLOWED_STATUS_VALUES.has(s)) {
      return { ok: false, status: 400, error: "invalid_value", field: "status", allowedValues: Array.from(ALLOWED_STATUS_VALUES) };
    }
    status = s;
  }

  let lastVerified = d;
  if (body.lastVerified !== undefined) {
    if (typeof body.lastVerified !== "string") {
      return { ok: false, status: 400, error: "invalid_type", field: "lastVerified", expected: "YYYY-MM-DD" };
    }
    const lv = body.lastVerified.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lv) || Number.isNaN(Date.parse(lv + "T00:00:00Z"))) {
      return { ok: false, status: 400, error: "invalid_date", field: "lastVerified", expected: "YYYY-MM-DD" };
    }
    lastVerified = lv;
  }

  const state = loadSyntheticState({ graph, stateFile });
  const nameLower = cleanName.toLowerCase();
  const dup = state.records.find((r) => String(r.label || "").trim().toLowerCase() === nameLower);
  if (dup) {
    return { ok: false, status: 409, error: "duplicate_record_name", existingId: dup.clientId };
  }

  // Deterministic slug id with collision suffix (-2, -3, ...)
  const rawSlug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "record";
  const baseId = `client-${rawSlug}`;
  const existingIds = new Set(state.records.map((r) => r.clientId.toLowerCase()));
  let clientId = baseId;
  let suffix = 2;
  while (existingIds.has(clientId.toLowerCase())) {
    clientId = `${baseId}-${suffix++}`;
  }

  const at = new Date().toISOString();
  const newRec = {
    clientId,
    label: cleanName,
    domain,
    relations,
    status,
    lastVerified,
    factCount: notes ? 1 : 0,
    hasCompliance: false,
    hasOperationalNote: Boolean(notes),
    isLegacyStack: relations.some((r) => /\bARCH-08\b/i.test(r)),
    complianceReviewed: true,
    ...(notes ? { notes } : {}),
    updates: [{ at, asOf: d, action: "create" }]
  };

  state.records.push(newRec);
  if (stateFile) {
    writeJsonAtomic(stateFile, state);
  }

  const ev = evaluateRecordStaleness(newRec, { windowDays: w, asOf: d });
  const detail = formatRecordDetail(newRec, ev, w);
  const logEntry = {
    at,
    source: "synthetic-msp-copy",
    action: "create",
    clientId,
    label: cleanName,
    domain,
    after: { status: ev.status, flagged: ev.flagged, ageDays: ev.ageDays, reasons: ev.reasons }
  };

  if (changelogFile) {
    fs.mkdirSync(path.dirname(changelogFile), { recursive: true });
    fs.appendFileSync(changelogFile, JSON.stringify(logEntry) + "\n", "utf8");
  }

  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  return {
    ok: true,
    status: 201,
    source: "synthetic-msp-copy",
    clientId,
    record: detail,
    summary,
    logEntry
  };
}

const MAX_DUMP_TEXT_LEN = 4000;
const MAX_DUMP_TITLE_LEN = 120;

export function readSyntheticDumps({ dumpsFile, limit = 25 } = {}) {
  let cap = 25;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 100" };
    }
    cap = n;
  }
  if (!dumpsFile || !fs.existsSync(dumpsFile)) {
    return { ok: true, status: 200, source: "synthetic-msp-copy", total: 0, count: 0, limit: cap, dumps: [] };
  }
  const raw = fs.readFileSync(dumpsFile, "utf8");
  const all = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === "object") {
        all.push({
          dumpId: obj.dumpId,
          at: obj.at,
          source: "synthetic-msp-copy",
          title: obj.title || null,
          text: obj.text,
          clientId: obj.clientId || null,
          linkedClients: Array.isArray(obj.linkedClients) ? obj.linkedClients : []
        });
      }
    } catch {}
  }
  const newestFirst = all.reverse();
  const dumps = newestFirst.slice(0, cap);
  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    total: newestFirst.length,
    count: dumps.length,
    limit: cap,
    dumps
  };
}

export function searchSyntheticDumps({ dumpsFile, q, limit = 5 } = {}) {
  const query = typeof q === "string" ? q.trim() : "";
  if (!query || !dumpsFile || !fs.existsSync(dumpsFile)) {
    return { ok: true, query, total: 0, results: [] };
  }
  const qLower = query.toLowerCase();
  const allTokens = qLower.split(/[^a-z0-9-]+/).filter((t) => t.length >= 2);
  const meaningful = allTokens.filter((t) => !ASK_STOPWORDS.has(t));
  const tokens = meaningful.length ? meaningful : allTokens;
  if (tokens.length === 0) return { ok: true, query, total: 0, results: [] };

  const dumps = readSyntheticDumps({ dumpsFile, limit: 100 }).dumps || [];
  const scored = [];
  for (const d of dumps) {
    const hay = `${d.title || ""} ${d.text || ""} ${d.clientId || ""} ${(d.linkedClients || []).join(" ")}`.toLowerCase();
    let score = 0;
    const matchedTokens = [];
    if (qLower.length >= 4 && hay.includes(qLower)) score += 6;
    for (const tok of tokens) {
      if (hay.includes(tok)) {
        score += 2;
        matchedTokens.push(tok);
      }
    }
    if (score > 0) {
      scored.push({
        dumpId: d.dumpId,
        at: d.at,
        title: d.title || null,
        text: d.text,
        clientId: d.clientId || null,
        linkedClients: d.linkedClients || [],
        matchedTokens,
        score
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)));
  const cap = Math.max(1, Math.min(20, Number(limit) || 5));
  return { ok: true, query, total: scored.length, results: scored.slice(0, cap) };
}

export function submitSyntheticDump({
  graph,
  stateFile,
  changelogFile,
  dumpsFile,
  body,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "dump body must be a JSON object" };
  }
  const allowedKeys = new Set(["text", "title", "clientId", "windowDays", "asOf"]);
  const unknown = Object.keys(body).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0) {
    return { ok: false, status: 400, error: "unknown_field", fields: unknown };
  }
  if (typeof body.text !== "string" || !body.text.trim()) {
    return { ok: false, status: 400, error: "text must be a non-empty string" };
  }
  const cleanText = body.text.trim();
  if (cleanText.length > MAX_DUMP_TEXT_LEN) {
    return { ok: false, status: 413, error: `text exceeds ${MAX_DUMP_TEXT_LEN} character limit`, maxLength: MAX_DUMP_TEXT_LEN };
  }
  const textPriv = scanPrivacy(cleanText);
  if (!textPriv.clean) {
    return { ok: false, status: 422, error: "privacy_refused", field: "text", patterns: textPriv.patterns };
  }

  let cleanTitle = null;
  if (body.title !== undefined && body.title !== null && body.title !== "") {
    if (typeof body.title !== "string") return { ok: false, status: 400, error: "title must be a string" };
    cleanTitle = body.title.trim();
    if (cleanTitle.length > MAX_DUMP_TITLE_LEN) {
      return { ok: false, status: 400, error: `title exceeds ${MAX_DUMP_TITLE_LEN} characters` };
    }
    const titlePriv = scanPrivacy(cleanTitle);
    if (!titlePriv.clean) {
      return { ok: false, status: 422, error: "privacy_refused", field: "title", patterns: titlePriv.patterns };
    }
  }

  const state = loadSyntheticState({ graph, stateFile });
  let targetRec = null;
  if (body.clientId !== undefined && body.clientId !== null && body.clientId !== "") {
    if (typeof body.clientId !== "string") return { ok: false, status: 400, error: "clientId must be a string" };
    const cid = body.clientId.trim();
    targetRec = state.records.find((r) => r.clientId.toLowerCase() === cid.toLowerCase());
    if (!targetRec) return { ok: false, status: 404, error: `synthetic record not found: ${cid}` };
  }

  // Deterministically detect any synthetic client mentioned in the dump text
  const textLower = cleanText.toLowerCase();
  const linkedSet = new Set();
  if (targetRec) linkedSet.add(targetRec.clientId);
  for (const r of state.records) {
    const shortCode = r.clientId.replace(/^client-/, "");
    const labelCore = String(r.label || "").replace(/^CL-\d+\s*·\s*/i, "").trim().toLowerCase();
    if (
      textLower.includes(r.clientId.toLowerCase()) ||
      textLower.includes(shortCode.toLowerCase()) ||
      (labelCore.length >= 4 && textLower.includes(labelCore))
    ) {
      linkedSet.add(r.clientId);
    }
  }
  const linkedClients = Array.from(linkedSet).sort();

  const at = new Date().toISOString();
  const dumpId = `DUMP-${createHash("sha256").update(`${at}|${cleanText}`).digest("hex").slice(0, 10)}`;

  const updatedClients = [];
  const targetsToUpdate = targetRec
    ? [targetRec]
    : linkedClients.map((cid) => state.records.find((r) => r.clientId === cid)).filter(Boolean);
  for (const rec of targetsToUpdate) {
    rec.notes = cleanText.slice(0, MAX_PATCH_NOTES_LEN);
    rec.hasOperationalNote = true;
    rec.factCount = (rec.factCount || 0) + 1;
    if (!Array.isArray(rec.updates)) rec.updates = [];
    rec.updates.push({ at, asOf: d, action: "dump", dumpId });
    updatedClients.push(rec.clientId);
  }
  if (targetsToUpdate.length > 0 && stateFile) {
    writeJsonAtomic(stateFile, state);
  }

  const dumpRecord = {
    dumpId,
    at,
    source: "synthetic-msp-copy",
    ingested: true,
    title: cleanTitle,
    text: cleanText,
    clientId: targetRec ? targetRec.clientId : (updatedClients[0] || null),
    linkedClients,
    updatedClients
  };

  if (dumpsFile) {
    fs.mkdirSync(path.dirname(dumpsFile), { recursive: true });
    fs.appendFileSync(dumpsFile, JSON.stringify(dumpRecord) + "\n", "utf8");
  }

  const logEntry = {
    at,
    source: "synthetic-msp-copy",
    action: "dump",
    dumpId,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(targetRec ? { clientId: targetRec.clientId } : {}),
    linkedClients
  };

  if (changelogFile) {
    fs.mkdirSync(path.dirname(changelogFile), { recursive: true });
    fs.appendFileSync(changelogFile, JSON.stringify(logEntry) + "\n", "utf8");
  }

  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  return {
    ok: true,
    status: 201,
    source: "synthetic-msp-copy",
    ingested: true,
    dumpId,
    dump: dumpRecord,
    linkedClients,
    updatedClients,
    summary,
    logEntry
  };
}

export function runSyntheticSync({
  graph,
  stateFile,
  changelogFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  const syncedAt = new Date().toISOString();
  const questions = generateMissingInfoQuestions({ graph, stateFile, windowDays: w, asOf: d, limit: 1 });
  const logEntry = {
    at: syncedAt,
    source: "synthetic-msp-copy",
    action: "sync",
    syncedAt
  };
  if (changelogFile) {
    fs.mkdirSync(path.dirname(changelogFile), { recursive: true });
    fs.appendFileSync(changelogFile, JSON.stringify(logEntry) + "\n", "utf8");
  }

  const counts = computeSyntheticCounts({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  const summary = { source: "synthetic-msp-copy", windowDays: w, asOf: d, ...counts };

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    windowDays: w,
    asOf: d,
    syncedAt,
    counts,
    summary,
    openQuestionsCount: questions.total,
    nextQuestion: questions.questions[0] || null,
    logEntry
  };
}

export function getSyntheticUpdates({
  graph,
  stateFile,
  changelogFile,
  dumpsFile = null,
  limit = 20,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = todayUtcDate()
}) {
  const checked = validateWindowAndAsOf({ windowDays, asOf });
  if (!checked.ok) return checked;
  const { windowDays: w, asOf: d } = checked;

  const changelog = readChangelog({ changelogFile, limit });
  if (!changelog.ok) return changelog;

  const counts = computeSyntheticCounts({ graph, stateFile, changelogFile, windowDays: w, asOf: d });
  const summary = { source: "synthetic-msp-copy", windowDays: w, asOf: d, ...counts };
  const questions = generateMissingInfoQuestions({ graph, stateFile, windowDays: w, asOf: d, limit: Math.min(changelog.limit, 20) });
  const dumps = readSyntheticDumps({ dumpsFile, limit: Math.min(changelog.limit, 20) });

  return {
    ok: true,
    status: 200,
    source: "synthetic-msp-copy",
    windowDays: w,
    asOf: d,
    triage: counts,
    counts,
    summary,
    recentChangesTotal: changelog.total,
    recentChangesCount: changelog.count,
    recentChanges: changelog.entries,
    openQuestions: questions.questions,
    recentDumps: dumps.ok ? dumps.dumps : []
  };
}
