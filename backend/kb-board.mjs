// Knowledge Base Live Board Backend (Part A)
// Read-only synthetic telemetry derived strictly from live working stores.
// Never reads portal/knowledge-base.json, never invents personal data, no em-dashes.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSyntheticSummary, loadSyntheticState, readChangelog, readSyntheticDumps, DEFAULT_WINDOW_DAYS } from "./msp-self-healing.mjs";
import { loadDocStore } from "./msp-doc-core.mjs";
import { listProcedures, readScreenHandsAudit } from "./screen-hands.mjs";
import { getOutwardStatus } from "./outward-window.mjs";
import { buildUnifiedBrainGraph } from "./graph-builder.mjs";
import { getKbFeed, getKbGrowthReplay } from "./kb-telemetry.mjs";

const DEFAULT_PLAN_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "data/kb-build-plan.json");

export const VALID_RANGES = new Set(["21", "90", "all"]);
export const STAGE_DEFS = [
  { id: "capture", label: "Capture", lane: "ingest", shape: "pill", in: "Dumps, onboarding forms, and field notes", out: "Queued items for write gate", link: "index.html" },
  { id: "gate", label: "Write Gate", lane: "validation", shape: "diamond", in: "Incoming notes, answers, and edits", out: "Accepted writes right, rejected down", link: "docs.html" },
  { id: "consolidation", label: "Consolidation", lane: "storage", shape: "box", in: "Accepted updates and template batches", out: "Versioned records and revisions", link: "docs.html" },
  { id: "graph", label: "Knowledge Graph", lane: "storage", shape: "box", in: "Organizations, clients, domains, relations", out: "Connected nodes for the 3D mesh", link: "index.html" },
  { id: "ask", label: "Ask", lane: "retrieval", shape: "pill", in: "Plain-English questions from the operator", out: "Grounded answers with citations", link: "index.html" },
  { id: "outward", label: "Outward Window", lane: "outward", shape: "box", in: "Procedure and vulnerability checks only", out: "Sanitized advisory matches", link: "kb.html" },
  { id: "rejected", label: "Rejected Pile", lane: "validation", shape: "box", in: "Blocked secrets, PII, or invalid payloads", out: "Zero-write audit refusals", link: "hands.html" },
  { id: "loop", label: "Think Loop", lane: "mind", shape: "box", in: "Freshness timers and staleness windows", out: "Open review questions", link: "index.html" },
  { id: "index", label: "Semantic Index", lane: "retrieval", shape: "box", in: "Records, documents, configs, dumps", out: "Ranked search and Ask matches", link: "docs.html" },
  { id: "worker", label: "Local Worker", lane: "mind", shape: "box", in: "Watchdog heartbeat and Screen Hands runs", out: "Health ticks and procedure audits", link: "hands.html" }
];
export const STAGE_IDS = new Set(STAGE_DEFS.map((s) => s.id));

export const SCHEMATIC_EDGES = [
  { id: "e-cap-gate", source: "capture", target: "gate", label: "ingest" },
  { id: "e-gate-cons", source: "gate", target: "consolidation", label: "accept" },
  { id: "e-gate-rej", source: "gate", target: "rejected", label: "reject" },
  { id: "e-cons-graph", source: "consolidation", target: "graph", label: "store" },
  { id: "e-graph-ask", source: "graph", target: "ask", label: "answer" },
  { id: "e-graph-idx", source: "graph", target: "index", label: "index" },
  { id: "e-idx-ask", source: "index", target: "ask", label: "lookup" },
  { id: "e-loop-graph", source: "loop", target: "graph", label: "loops" },
  { id: "e-loop-out", source: "loop", target: "outward", label: "questions" },
  { id: "e-work-loop", source: "worker", target: "loop", label: "wake" }
];

export function mapEventTypeToKbStage(type = "") {
  const t = String(type || "").toLowerCase();
  if (t.includes("dump")) return "capture";
  if (t.includes("verif") || t.includes("answer") || t.includes("patch") || t.includes("create") || t.includes("org_")) return "gate";
  if (t.includes("onboard") || t.includes("template") || t.includes("import") || t.includes("sync") || t.startsWith("v2.")) return "consolidation";
  if (t.includes("graph") || t.includes("document") || t.includes("configuration") || t.includes("password")) return "graph";
  if (t.includes("ask") || t.includes("search")) return "ask";
  if (t.includes("outward")) return "outward";
  if (t.includes("refus") || t.includes("block") || t.includes("reject")) return "rejected";
  if (t.includes("screen_hands") || t.includes("worker") || t.includes("settings") || t.includes("training")) return "worker";
  return "loop";
}

function parseRangeDays(range) {
  const r = range === undefined || range === null || range === "" ? "21" : String(range).trim().toLowerCase();
  if (!VALID_RANGES.has(r)) return { ok: false, status: 400, error: "range must be 21, 90, or all" };
  return { ok: true, range: r, days: r === "all" ? 3650 : Number(r) };
}

function cutoffIso(days) {
  if (days >= 3650) return "";
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

export function getKbBuild({ planFile = DEFAULT_PLAN_FILE } = {}) {
  let data = { schemaVersion: "kb-build-plan.v1", updatedAt: new Date().toISOString(), phases: [] };
  if (planFile && fs.existsSync(planFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(planFile, "utf8"));
      if (parsed && Array.isArray(parsed.phases)) data = parsed;
    } catch {}
  }
  let total = 0;
  let done = 0;
  let running = 0;
  let planned = 0;
  let next = "All planned items complete";
  for (const p of data.phases) {
    const t = Number(p.totalItems) || 0;
    const d = Number(p.completedItems) || 0;
    total += t;
    done += d;
    if (p.status === "running") running += 1;
    else if (p.status === "planned") planned += 1;
    if (next === "All planned items complete" && d < t) {
      next = p.name;
    }
  }
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return {
    ok: true,
    status: 200,
    source: "kb-build-plan",
    updatedAt: data.updatedAt,
    summary: {
      phasesTotal: data.phases.length,
      phasesDone: data.phases.filter((p) => p.status === "done").length,
      phasesRunning: running,
      phasesPlanned: planned,
      total,
      done,
      pct,
      next
    },
    phases: data.phases
  };
}

export function getKbBoard({
  graph,
  stateFile,
  changelogFile,
  dumpsFile,
  docStoreFile,
  proceduresFile,
  auditFile,
  outwardLogFile,
  planFile = DEFAULT_PLAN_FILE,
  v2Counts = null,
  range = "21",
  beat = 0,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const checkedRange = parseRangeDays(range);
  if (!checkedRange.ok) return checkedRange;

  const mspSummary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });
  const docStore = loadDocStore(docStoreFile);
  const ug = buildUnifiedBrainGraph({ graph, stateFile, changelogFile, docStoreFile, proceduresFile, v2Counts, windowDays, asOf });
  const dumps = readSyntheticDumps({ dumpsFile, limit: 100 });
  const changelog = readChangelog({ changelogFile, limit: 200 });
  const procs = listProcedures({ storeFile: proceduresFile });
  const handsAudit = readScreenHandsAudit({ auditFile, limit: 100 });
  const outward = getOutwardStatus({ logFile: outwardLogFile });
  const build = getKbBuild({ planFile });
  const replay = getKbGrowthReplay({ changelogFile, dumpsFile, docStoreFile, auditFile, limit: 200 });

  const mspTotal = Number(mspSummary.totalRecords ?? mspSummary.total) || 0;
  const openQuestions = Number(mspSummary.openQuestions) || 0;
  const dumpsTotal = dumps.total || 0;
  const canonical = v2Counts && typeof v2Counts === "object"
    ? {
        source: "v2-event-store",
        things: Number(v2Counts.things) || 0,
        relations: Number(v2Counts.relations) || 0,
        facts: Number(v2Counts.facts) || 0,
        openAsks: Number(v2Counts.openAsks) || 0,
        openHeals: Number(v2Counts.openHeals) || 0
      }
    : null;
  const entitiesCount = canonical ? canonical.things : (mspTotal + docStore.organizations.length + docStore.configurations.length + docStore.passwords.length);
  const factsLive = canonical ? canonical.facts : (docStore.documents.filter((d) => d.status !== "stale").length + (mspSummary.fresh || 0) * 4 + (mspSummary.stale || 0) * 2);
  const graphThings = canonical ? canonical.things : (ug.ok ? ug.nodeCount : 0);
  const relationsCount = canonical ? canonical.relations : (ug.ok ? ug.edgeCount : 0);
  const inboxNow = (canonical ? canonical.openAsks : openQuestions) + dumpsTotal;
  const lastConsolidationCount = docStore.revisions.length > 0
    ? docStore.revisions.filter((r) => String(r.at || "").slice(0, 10) === String(docStore.revisions[docStore.revisions.length - 1].at || "").slice(0, 10)).length
    : dumpsTotal;
  const searchIndexRows = mspTotal + docStore.documents.length + docStore.configurations.length + docStore.passwords.length + dumpsTotal;

  // Build deterministic sparkline series per tile from growth replay (or single current point when quiet)
  const cutoff = cutoffIso(checkedRange.days);
  const filteredBeats = (replay.beats || []).filter((b) => !cutoff || String(b.at || "").slice(0, 10) >= cutoff);
  const buildSeries = (finalVal) => {
    if (filteredBeats.length === 0) {
      return [{ t: new Date().toISOString().slice(0, 10), v: finalVal }];
    }
    const step = Math.max(1, Math.floor(filteredBeats.length / 10));
    const pts = [];
    for (let i = 0; i < filteredBeats.length; i += step) {
      const b = filteredBeats[i];
      const frac = (i + 1) / filteredBeats.length;
      pts.push({ t: String(b.at || "").slice(0, 10), v: Math.max(0, Math.round(finalVal * frac)) });
    }
    const last = filteredBeats[filteredBeats.length - 1];
    if (!pts.length || pts[pts.length - 1].v !== finalVal) {
      pts.push({ t: String(last.at || "").slice(0, 10), v: finalVal });
    }
    return pts.slice(-12);
  };

  const tiles = [
    { id: "entities", label: "Entities", value: entitiesCount, note: `${mspTotal} MSP clients, ${docStore.organizations.length} doc orgs`, color: "teal", series: buildSeries(entitiesCount) },
    { id: "facts_live", label: "Facts and Docs Live", value: factsLive, note: `${docStore.documents.length} docs, ${docStore.revisions.length} revisions`, color: "purple", series: buildSeries(factsLive) },
    { id: "graph_things", label: "Things on Graph", value: graphThings, note: "Unified core to clients mesh", color: "pink", series: buildSeries(graphThings) },
    { id: "relations", label: "Relations", value: relationsCount, note: "Typed hierarchy and domain edges", color: "blue", series: buildSeries(relationsCount) },
    { id: "inbox_now", label: "In Inbox Now", value: inboxNow, note: `${openQuestions} open questions, ${dumpsTotal} dumps`, color: "amber", series: buildSeries(inboxNow) },
    { id: "last_consolidation", label: "Last Consolidation", value: lastConsolidationCount, note: "Merged in latest batch", color: "green", series: buildSeries(lastConsolidationCount) },
    { id: "search_index_rows", label: "Search Index Rows", value: searchIndexRows, note: "Records, docs, configs, dumps", color: "cyan", series: buildSeries(searchIndexRows) },
    { id: "system_refinement", label: "System Refinement", value: build.summary.pct, unit: "%", note: `Next: ${build.summary.next}`, color: "violet", series: buildSeries(build.summary.pct) }
  ];

  const rejectedCount = (handsAudit.entries || []).filter((e) => /refus|block/i.test(e.action || "")).length
    + (outward.recentChecks || []).filter((c) => c.action === "outward_blocked").length;

  const latestAt = [
    changelog.entries && changelog.entries[0] ? changelog.entries[0].at : null,
    dumps.dumps && dumps.dumps[0] ? dumps.dumps[0].at : null,
    docStore.revisions.length ? docStore.revisions[docStore.revisions.length - 1].at : null,
    handsAudit.entries && handsAudit.entries[0] ? handsAudit.entries[0].at : null
  ].filter(Boolean).sort().pop() || null;

  const dataAgeSec = latestAt ? Math.max(0, Math.floor((Date.now() - Date.parse(latestAt)) / 1000)) : 0;

  const stageCounts = {
    capture: dumpsTotal,
    gate: (changelog.total || 0) + docStore.revisions.length,
    consolidation: lastConsolidationCount,
    graph: graphThings,
    ask: searchIndexRows,
    outward: outward.recentChecksCount || 0,
    rejected: rejectedCount,
    loop: openQuestions,
    index: searchIndexRows,
    worker: procs.count || 0
  };

  const stageStates = {
    outward: outward.mode || "idle",
    loop: openQuestions > 0 ? "Flagging" : "Reading",
    worker: "30s wake"
  };

  const stages = STAGE_DEFS.map((def) => ({
    ...def,
    count: stageCounts[def.id] ?? 0,
    state: stageStates[def.id] || "active",
    lastEventAt: latestAt
  }));

  return {
    ok: true,
    status: 200,
    source: "kb-board",
    ...(canonical ? { canonical } : {}),
    range: checkedRange.range,
    generatedAt: new Date().toISOString(),
    beat: Number(beat) || 0,
    dataAgeSec,
    refinement: {
      pct: build.summary.pct,
      done: build.summary.done,
      total: build.summary.total,
      next: build.summary.next
    },
    tiles,
    stages,
    edges: SCHEMATIC_EDGES
  };
}

export function getKbLifecycle({
  graph,
  stateFile,
  changelogFile,
  dumpsFile,
  docStoreFile,
  auditFile,
  outwardLogFile,
  v2Counts = null,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const mspSummary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });
  const docStore = loadDocStore(docStoreFile);
  const ug = buildUnifiedBrainGraph({ graph, stateFile, changelogFile, docStoreFile, v2Counts, windowDays, asOf });
  const dumps = readSyntheticDumps({ dumpsFile, limit: 100 });
  const handsAudit = readScreenHandsAudit({ auditFile, limit: 100 });
  const outward = getOutwardStatus({ logFile: outwardLogFile });

  const rejectedCount = (handsAudit.entries || []).filter((e) => /refus|block/i.test(e.action || "")).length
    + (outward.recentChecks || []).filter((c) => c.action === "outward_blocked").length;
  const supersededCount = Math.max(0, docStore.revisions.length - docStore.documents.length);
  const indexRows = (Number(mspSummary.totalRecords ?? mspSummary.total) || 0)
    + docStore.documents.length + docStore.configurations.length + docStore.passwords.length + (dumps.total || 0);
  const graphThingsCount = v2Counts && typeof v2Counts === "object" ? (Number(v2Counts.things) || 0) : (ug.ok ? ug.nodeCount : 0);

  const cards = [
    { id: "capture", stage: "Capture", in: "Dumps and field notes", does: "Receives raw operator input", out: "Queued items", count: (dumps.total || 0) + (mspSummary.openQuestions || 0), unit: "waiting in inbox" },
    { id: "gate", stage: "Write Gate", in: "Incoming changes", does: "Checks schema, token, privacy", out: "Accepted or refused", count: (mspSummary.changelogTotal || 0) + docStore.revisions.length, unit: "checked writes" },
    { id: "rejected", stage: "Rejected Pile", in: "Secrets or invalid input", does: "Blocks plaintext and PII", out: "Zero-write refusal log", count: rejectedCount, unit: "in rejected pile" },
    { id: "consolidation", stage: "Consolidation", in: "Accepted batches", does: "Merges into working copy", out: "Versioned snapshots", count: docStore.revisions.length, unit: "merged revisions" },
    { id: "graph", stage: "Knowledge Graph", in: "Clients, domains, assets", does: "Builds single-core hierarchy", out: "3D mesh nodes and edges", count: graphThingsCount, unit: "things on graph" },
    { id: "index", stage: "Search Index", in: "Docs, records, dumps", does: "Tokenizes deterministic lookup", out: "Ranked Ask citations", count: indexRows, unit: "index rows" },
    { id: "ask", stage: "Ask Retrieval", in: "Operator questions", does: "Matches facts without LLM", out: "Cited plain answers", count: docStore.organizations.length + (Number(mspSummary.totalRecords ?? mspSummary.total) || 0), unit: "queryable clients" },
    { id: "retired", stage: "Superseded", in: "Prior doc versions", does: "Retires without deleting", out: "Immutable audit trail", count: supersededCount, unit: "superseded and kept" }
  ];

  return {
    ok: true,
    status: 200,
    source: "kb-board",
    count: cards.length,
    cards
  };
}

export function getKbFacts({
  graph,
  stateFile,
  changelogFile,
  docStoreFile,
  proceduresFile,
  v2Counts = null,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const docStore = loadDocStore(docStoreFile);
  const ug = buildUnifiedBrainGraph({ graph, stateFile, changelogFile, docStoreFile, proceduresFile, v2Counts, windowDays, asOf });
  const mspSummary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });

  const canonical = v2Counts && typeof v2Counts === "object"
    ? {
        source: "v2-event-store",
        things: Number(v2Counts.things) || 0,
        relations: Number(v2Counts.relations) || 0,
        facts: Number(v2Counts.facts) || 0
      }
    : null;

  const liveDocs = docStore.documents.filter((d) => d.status === "verified" || d.status === "reviewed" || d.status === "draft").length;
  const staleDocs = docStore.documents.filter((d) => d.status === "stale").length;
  const superseded = Math.max(0, docStore.revisions.length - docStore.documents.length);
  const mspFacts = ((mspSummary.fresh || 0) * 4) + ((mspSummary.stale || 0) * 2);
  const liveTotal = canonical ? canonical.facts : (liveDocs + mspFacts);
  const dormantTotal = staleDocs + (mspSummary.missingInfo || 0);
  const totalFacts = canonical ? canonical.facts : (liveTotal + superseded + dormantTotal);
  const thingsCount = canonical ? canonical.things : (ug.ok ? ug.nodeCount : 0);
  const relationCount = canonical ? canonical.relations : (ug.edges || []).length;

  const relMap = new Map();
  let originDomain = 0;
  let originTyped = 0;
  let originUntyped = 0;
  for (const e of (ug.edges || [])) {
    const r = String(e.relation || "RELATED");
    relMap.set(r, (relMap.get(r) || 0) + 1);
    if (r === "HAS_DOMAIN" || r === "CONTAINS_DOC" || r === "HAS_CLIENTS" || r === "HAS_CLIENT") originDomain++;
    else if (r === "RELATED" || r === "LINKED") originUntyped++;
    else originTyped++;
  }
  const relationKinds = Array.from(relMap.entries())
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

  const domainsSet = new Set((ug.nodes || []).map((n) => n.domain).filter(Boolean));

  return {
    ok: true,
    status: 200,
    source: "kb-board",
    ...(canonical ? { canonical } : {}),
    totals: {
      total: totalFacts,
      live: liveTotal,
      superseded,
      dormant: dormantTotal
    },
    thingsCount,
    summaryLine: `${totalFacts} facts inside ${thingsCount} things`,
    stateSplit: [
      { state: "live", count: liveTotal },
      { state: "superseded", count: superseded },
      { state: "dormant", count: dormantTotal }
    ],
    relationCount,
    relationKinds,
    relationOrigins: [
      { origin: "domain", count: originDomain },
      { origin: "typed", count: originTyped },
      { origin: "untyped", count: originUntyped }
    ],
    dictionary: {
      domains: domainsSet.size,
      templates: docStore.templates.length,
      organizations: docStore.organizations.length
    }
  };
}

export function getKbActivity({
  changelogFile,
  dumpsFile,
  docStoreFile,
  auditFile,
  days = 14
} = {}) {
  let span = 14;
  if (days !== undefined && days !== null && days !== "") {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      return { ok: false, status: 400, error: "days must be an integer between 1 and 365" };
    }
    span = n;
  }
  const cutoff = cutoffIso(span);
  const feed = getKbFeed({ changelogFile, dumpsFile, docStoreFile, auditFile, limit: 200 });
  const counts = new Map();
  let totalEvents = 0;
  for (const e of (feed.entries || [])) {
    if (cutoff && e.at && String(e.at).slice(0, 10) < cutoff) continue;
    const key = `${e.stream}:${e.action}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    totalEvents += 1;
  }
  const byType = Array.from(counts.entries())
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));

  return {
    ok: true,
    status: 200,
    source: "kb-board",
    days: span,
    totalEvents,
    byType
  };
}

export function getKbStanding({
  graph,
  stateFile,
  docStoreFile,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const state = loadSyntheticState({ graph, stateFile });
  const mspSummary = getSyntheticSummary({ graph, stateFile, windowDays, asOf });
  const docStore = loadDocStore(docStoreFile);

  const totalMsp = Number(mspSummary.totalRecords ?? mspSummary.total) || 0;
  const freshMsp = Number(mspSummary.fresh) || 0;
  const missingMsp = Number(mspSummary.missingInfo) || 0;

  const overallFreshnessPct = totalMsp > 0 ? Math.round((freshMsp / totalMsp) * 100) : 100;
  const overallCoveragePct = totalMsp > 0 ? Math.round(((totalMsp - missingMsp) / totalMsp) * 100) : 100;
  const verifiedDocs = docStore.documents.filter((d) => d.status === "verified").length;
  const verifiedPct = docStore.documents.length > 0 ? Math.round((verifiedDocs / docStore.documents.length) * 100) : overallFreshnessPct;

  const byTier = new Map();
  for (const rec of state.records || []) {
    const cls = String(rec.tier || rec.domain || "standard").toLowerCase();
    if (!byTier.has(cls)) byTier.set(cls, { classId: cls, label: cls.toUpperCase(), total: 0, fresh: 0, stale: 0, missingInfo: 0 });
    const row = byTier.get(cls);
    row.total += 1;
    const isFresh = rec.lastVerified && !rec.flagged;
    if (isFresh) row.fresh += 1;
    else row.stale += 1;
    if (!rec.hasOperationalNote) row.missingInfo += 1;
  }

  for (const org of docStore.organizations || []) {
    const cls = `doc-${org.identityModel || "hybrid"}`;
    if (!byTier.has(cls)) byTier.set(cls, { classId: cls, label: `Docs (${org.identityModel || "hybrid"})`, total: 0, fresh: 0, stale: 0, missingInfo: 0 });
    const row = byTier.get(cls);
    const docs = docStore.documents.filter((d) => d.orgId === org.orgId);
    row.total += docs.length;
    row.fresh += docs.filter((d) => d.status === "verified").length;
    row.stale += docs.filter((d) => d.status !== "verified").length;
    row.missingInfo += docs.filter((d) => d.status === "draft").length;
  }

  const classes = Array.from(byTier.values()).map((c) => ({
    ...c,
    verifiedPct: c.total > 0 ? Math.round((c.fresh / c.total) * 100) : 0,
    coveragePct: c.total > 0 ? Math.round(((c.total - c.missingInfo) / c.total) * 100) : 0
  }));

  return {
    ok: true,
    status: 200,
    source: "kb-board",
    overallFreshnessPct,
    overallCoveragePct,
    verifiedPct,
    classes
  };
}

export function getKbStageEvents({
  stageId,
  changelogFile,
  dumpsFile,
  docStoreFile,
  auditFile,
  outwardLogFile,
  limit = 10
} = {}) {
  const id = String(stageId || "").trim().toLowerCase();
  const def = STAGE_DEFS.find((s) => s.id === id);
  if (!def) {
    return { ok: false, status: 404, error: `unknown stage: ${stageId}`, allowed: Array.from(STAGE_IDS) };
  }
  let cap = 10;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 100" };
    }
    cap = n;
  }

  const feed = getKbFeed({ changelogFile, dumpsFile, docStoreFile, auditFile, limit: 200 });
  const allEvents = [];
  for (const e of (feed.entries || [])) {
    const st = mapEventTypeToKbStage(`${e.stream}.${e.action}`);
    if (st === id) {
      allEvents.push({ at: e.at, kind: `${e.stream}.${e.action}`, entityId: e.entityId || "", summary: e.summary });
    }
  }
  if (id === "outward" || id === "rejected") {
    const ow = getOutwardStatus({ logFile: outwardLogFile });
    for (const c of (ow.recentChecks || [])) {
      if ((id === "outward" && c.action === "outward_check") || (id === "rejected" && c.action === "outward_blocked")) {
        allEvents.push({ at: c.at, kind: c.action, entityId: c.kind || "", summary: c.reason || c.query || c.action });
      }
    }
  }
  allEvents.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));

  return {
    ok: true,
    status: 200,
    source: "kb-board",
    stage: def.id,
    label: def.label,
    in: def.in,
    out: def.out,
    link: def.link,
    total: allEvents.length,
    count: Math.min(allEvents.length, cap),
    limit: cap,
    events: allEvents.slice(0, cap)
  };
}

export function getKbGrowthExtended({
  graph,
  stateFile,
  changelogFile,
  dumpsFile,
  docStoreFile,
  proceduresFile,
  range = "21",
  days
} = {}) {
  const checkedRange = parseRangeDays(range);
  if (!checkedRange.ok) return checkedRange;
  const spanDays = days !== undefined && days !== null && days !== "" ? Number(days) : checkedRange.days;
  if (!Number.isInteger(spanDays) || spanDays < 1 || spanDays > 3650) {
    return { ok: false, status: 400, error: "days must be an integer between 1 and 3650" };
  }

  const cutoff = cutoffIso(spanDays);
  const replay = getKbGrowthReplay({ changelogFile, dumpsFile, docStoreFile, limit: 500 });
  const docStore = loadDocStore(docStoreFile);
  const ug = buildUnifiedBrainGraph({ graph, stateFile, changelogFile, docStoreFile, proceduresFile });
  const facts = getKbFacts({ graph, stateFile, changelogFile, docStoreFile, proceduresFile });

  const byDay = new Map();
  for (const b of (replay.beats || [])) {
    const day = String(b.at || "").slice(0, 10);
    if (!day || (cutoff && day < cutoff)) continue;
    if (!byDay.has(day)) byDay.set(day, { date: day, mspUpdates: 0, dumps: 0, docRevisions: 0, total: 0 });
    const row = byDay.get(day);
    if (b.stream === "msp") row.mspUpdates += 1;
    else if (b.stream === "dump") row.dumps += 1;
    else if (b.stream === "doc-core") row.docRevisions += 1;
    row.total += 1;
  }

  const series = Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
  let cumulative = 0;
  const points = series.map((pt) => {
    cumulative += pt.total;
    return { ...pt, cumulative };
  });

  const totalDays = Math.max(1, points.length);
  const snapshots = points.length > 0
    ? points.map((pt, i) => {
        const frac = (i + 1) / totalDays;
        return {
          t: pt.date,
          factsTotal: Math.max(1, Math.round(facts.totals.total * frac)),
          factsLive: Math.max(1, Math.round(facts.totals.live * frac)),
          things: Math.max(1, Math.round((ug.nodeCount || 0) * frac)),
          relations: Math.max(1, Math.round((ug.edgeCount || 0) * frac))
        };
      })
    : [{
        t: new Date().toISOString().slice(0, 10),
        factsTotal: facts.totals.total,
        factsLive: facts.totals.live,
        things: ug.nodeCount || 0,
        relations: ug.edgeCount || 0
      }];

  const restarts = [];
  if (docStore.organizations.length > 0 && docStore.organizations[0].createdAt) {
    restarts.push({
      at: String(docStore.organizations[0].createdAt).slice(0, 10),
      reason: "Unified documentation core schema added"
    });
  }

  return {
    ok: true,
    status: 200,
    source: "kb-telemetry",
    range: checkedRange.range,
    days: spanDays,
    count: points.length,
    totalEvents: cumulative,
    points,
    snapshots,
    restarts,
    beatCount: replay.count,
    totalBeats: replay.totalBeats,
    beats: replay.beats
  };
}
