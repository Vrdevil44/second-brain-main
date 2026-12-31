// KB Telemetry Service — synthetic-only metrics, log feed, growth series, and process health.
// Never reads or exposes portal/knowledge-base.json, raw filesystem paths, or secrets.

import fs from "node:fs";
import { getSyntheticSummary, readChangelog, readSyntheticDumps, DEFAULT_WINDOW_DAYS } from "./msp-self-healing.mjs";
import { loadDocStore } from "./msp-doc-core.mjs";
import { listProcedures, readScreenHandsAudit } from "./screen-hands.mjs";

function parseJsonlTail(filePath, maxLines = 500) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const lines = fs.readFileSync(filePath, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    const slice = lines.slice(-maxLines);
    const out = [];
    for (const l of slice) {
      try {
        const obj = JSON.parse(l);
        if (obj && typeof obj === "object") out.push(obj);
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

export function getKbMetrics({
  graph,
  stateFile,
  changelogFile,
  dumpsFile,
  docStoreFile,
  proceduresFile,
  auditFile,
  v2Counts = null,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const mspSummary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays, asOf });
  const mspCounts = {
    total: Number(mspSummary.totalRecords ?? mspSummary.total) || 0,
    fresh: Number(mspSummary.fresh) || 0,
    stale: Number(mspSummary.stale) || 0,
    missingInfo: Number(mspSummary.missingInfo) || 0,
    openQuestions: Number(mspSummary.openQuestions) || 0
  };
  const docStore = loadDocStore(docStoreFile);
  const procs = listProcedures({ storeFile: proceduresFile });
  const changelog = readChangelog({ changelogFile, limit: 200 });
  const dumps = readSyntheticDumps({ dumpsFile, limit: 200 });
  const handsAudit = readScreenHandsAudit({ auditFile, limit: 200 });

  const docsVerified = docStore.documents.filter((d) => d.status === "verified").length;
  const docsReviewed = docStore.documents.filter((d) => d.status === "reviewed").length;
  const docsDraft = docStore.documents.filter((d) => d.status === "draft").length;
  const docsStale = docStore.documents.filter((d) => d.status === "stale").length;
  const docsTotal = docStore.documents.length;
  const verifiedPct = docsTotal > 0 ? Math.round((docsVerified / docsTotal) * 100) : 0;
  const layerEntities = mspCounts.total + docStore.organizations.length + docsTotal + docStore.configurations.length + docStore.passwords.length;
  const canonical = v2Counts && typeof v2Counts === "object"
    ? {
        source: "v2-event-store",
        things: Number(v2Counts.things) || 0,
        relations: Number(v2Counts.relations) || 0,
        facts: Number(v2Counts.facts) || 0,
        openAsks: Number(v2Counts.openAsks) || 0,
        openHeals: Number(v2Counts.openHeals) || 0,
        as_of: v2Counts.as_of || null,
        last_seq: Number(v2Counts.last_seq) || 0
      }
    : null;
  const totalEntities = canonical ? canonical.things : layerEntities;

  return {
    ok: true,
    status: 200,
    source: "kb-telemetry",
    generatedAt: new Date().toISOString(),
    ...(canonical ? { canonical } : {}),
    msp: mspCounts,
    documentation: {
      organizations: docStore.organizations.length,
      documents: docsTotal,
      verifiedDocs: docsVerified,
      reviewedDocs: docsReviewed,
      draftDocs: docsDraft,
      staleDocs: docsStale,
      verifiedPct,
      revisions: docStore.revisions.length,
      passwords: docStore.passwords.length,
      configurations: docStore.configurations.length,
      templates: docStore.templates.length
    },
    screenHands: {
      procedures: procs.count || 0,
      auditEntries: handsAudit.total || 0
    },
    activity: {
      changelogEntries: changelog.total || 0,
      dumpsIngested: dumps.total || 0
    },
    totals: {
      entities: totalEntities,
      layerEntities,
      ...(canonical ? { things: canonical.things, relations: canonical.relations, facts: canonical.facts, openAsks: canonical.openAsks } : {}),
      verifiedPct,
      freshnessPct: mspCounts.total > 0 ? Math.round((mspCounts.fresh / mspCounts.total) * 100) : 100
    }
  };
}

export function getKbFeed({
  changelogFile,
  dumpsFile,
  docStoreFile,
  auditFile,
  limit = 40
} = {}) {
  let cap = 40;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 200" };
    }
    cap = n;
  }

  const events = [];
  for (const e of parseJsonlTail(changelogFile, 200)) {
    events.push({
      at: e.at || "",
      stream: "msp",
      action: e.action || "update",
      entityId: e.clientId || e.dumpId || "",
      summary: e.field ? `Updated ${e.field} on ${e.clientId || "record"}` : `${e.action || "event"} ${e.clientId || e.dumpId || ""}`.trim()
    });
  }
  for (const d of parseJsonlTail(dumpsFile, 100)) {
    events.push({
      at: d.at || "",
      stream: "dump",
      action: "dump_ingested",
      entityId: d.dumpId || "",
      summary: d.title ? `Dump "${d.title}" (${(d.linkedClients || []).length} linked)` : `Dump ${d.dumpId || ""} ingested`
    });
  }
  const docStore = loadDocStore(docStoreFile);
  for (const rev of docStore.revisions.slice(-100)) {
    events.push({
      at: rev.at || "",
      stream: "doc-core",
      action: `doc_v${rev.version}`,
      entityId: rev.docId || "",
      summary: `${rev.title || rev.docId} (v${rev.version} · ${rev.reason || "update"})`
    });
  }
  const audit = readScreenHandsAudit({ auditFile, limit: 100 });
  for (const a of audit.entries || []) {
    events.push({
      at: a.at || "",
      stream: "screen-hands",
      action: a.action || "run",
      entityId: a.procedureId || a.op || "",
      summary: `Screen Hands ${a.action}${a.procedureId ? ` (${a.procedureId})` : ""} · ok=${a.ok}`
    });
  }

  events.sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && tb !== ta) return tb - ta;
    return String(b.at).localeCompare(String(a.at));
  });

  return {
    ok: true,
    status: 200,
    source: "kb-telemetry",
    order: "newest-first",
    total: events.length,
    count: Math.min(events.length, cap),
    limit: cap,
    entries: events.slice(0, cap)
  };
}

export function getKbGrowth({
  changelogFile,
  dumpsFile,
  docStoreFile,
  days = 14
} = {}) {
  let span = 14;
  if (days !== undefined && days !== null && days !== "") {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 90) {
      return { ok: false, status: 400, error: "days must be an integer between 1 and 90" };
    }
    span = n;
  }

  const byDay = new Map();
  const bump = (iso, key) => {
    const day = typeof iso === "string" && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null;
    if (!day) return;
    if (!byDay.has(day)) byDay.set(day, { date: day, mspUpdates: 0, dumps: 0, docRevisions: 0, total: 0 });
    const row = byDay.get(day);
    row[key] += 1;
    row.total += 1;
  };

  for (const e of parseJsonlTail(changelogFile, 500)) bump(e.at, "mspUpdates");
  for (const d of parseJsonlTail(dumpsFile, 300)) bump(d.at, "dumps");
  const docStore = loadDocStore(docStoreFile);
  for (const r of docStore.revisions) bump(r.at, "docRevisions");

  const series = Array.from(byDay.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-span);

  let cumulative = 0;
  const points = series.map((pt) => {
    cumulative += pt.total;
    return { ...pt, cumulative };
  });

  const replay = getKbGrowthReplay({ changelogFile, dumpsFile, docStoreFile, limit: 100 });

  return {
    ok: true,
    status: 200,
    source: "kb-telemetry",
    days: span,
    count: points.length,
    totalEvents: cumulative,
    points,
    beatCount: replay.count,
    totalBeats: replay.totalBeats,
    beats: replay.beats
  };
}

export function getKbGrowthReplay({
  changelogFile,
  dumpsFile,
  docStoreFile,
  auditFile = null,
  limit = 100,
  sinceBeat = 0
} = {}) {
  let cap = 100;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 500) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 500" };
    }
    cap = n;
  }
  const startBeat = Math.max(0, Number.isInteger(Number(sinceBeat)) ? Number(sinceBeat) : 0);

  const raw = [];
  for (const e of parseJsonlTail(changelogFile, 500)) {
    raw.push({
      at: e.at || "",
      stream: "msp",
      action: e.action || "update",
      entityId: e.clientId || e.dumpId || "",
      summary: e.field ? `Updated ${e.field} on ${e.clientId || "record"}` : `${e.action || "update"} ${e.clientId || e.dumpId || ""}`.trim()
    });
  }
  for (const d of parseJsonlTail(dumpsFile, 300)) {
    raw.push({
      at: d.at || "",
      stream: "dump",
      action: "dump_ingested",
      entityId: d.dumpId || "",
      summary: d.title ? `Dump "${d.title}"` : `Dump ${d.dumpId || ""} ingested`
    });
  }
  const docStore = loadDocStore(docStoreFile);
  for (const r of docStore.revisions) {
    raw.push({
      at: r.at || "",
      stream: "doc-core",
      action: `doc_v${r.version}`,
      entityId: r.docId || "",
      summary: `${r.title || r.docId} (v${r.version})`
    });
  }
  if (auditFile) {
    const audit = readScreenHandsAudit({ auditFile, limit: 200 });
    for (const a of audit.entries || []) {
      raw.push({
        at: a.at || "",
        stream: "screen-hands",
        action: a.action || "run",
        entityId: a.procedureId || a.op || "",
        summary: `Screen Hands ${a.action}`
      });
    }
  }

  // Chronological oldest-first so each beat replays 1 growth step forward
  raw.sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return String(a.at).localeCompare(String(b.at));
  });

  const beats = raw.map((ev, i) => ({
    beat: i + 1,
    at: ev.at,
    stream: ev.stream,
    action: ev.action,
    entityId: ev.entityId,
    summary: ev.summary,
    cumulativeEvents: i + 1
  }));

  const sliced = beats.filter((b) => b.beat > startBeat).slice(0, cap);
  return {
    ok: true,
    status: 200,
    source: "kb-telemetry",
    order: "oldest-first-1-beat",
    totalBeats: beats.length,
    sinceBeat: startBeat,
    count: sliced.length,
    limit: cap,
    beats: sliced
  };
}

export function getKbProcesses({
  startedAtMs = Date.now(),
  watchdogLogFile = null,
  commit = "unknown",
  sseClients = 0
} = {}) {
  let watchdogStatus = "unknown";
  let recentRestarts = 0;
  let lastLogAt = null;
  if (watchdogLogFile && fs.existsSync(watchdogLogFile)) {
    try {
      const lines = fs.readFileSync(watchdogLogFile, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).slice(-80);
      watchdogStatus = "active";
      for (const l of lines) {
        if (/restarting|recovered/i.test(l)) recentRestarts++;
        const m = l.match(/\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]/);
        if (m) lastLogAt = m[1];
      }
    } catch {
      watchdogStatus = "unreadable";
    }
  }

  return {
    ok: true,
    status: 200,
    source: "kb-telemetry",
    commit,
    uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
    processes: [
      { id: "backend-api", label: "Backend API (127.0.0.1:3000)", status: "running", sseClients },
      { id: "portal-main", label: "Portal Main (127.0.0.1:4173)", status: "running" },
      { id: "orb-secondary", label: "Orb Reference (127.0.0.1:4174)", status: "running" },
      { id: "watchdog", label: "dev-all Watchdog Supervisor", status: watchdogStatus, recentRestarts, lastLogAt }
    ]
  };
}
