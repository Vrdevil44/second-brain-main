import http from "node:http";
import fs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import { parseRunsTail, parseMergeRevs, mergeEvent, trainingEvent, parseAddedLog, pageIdFromFrontmatter, factIdsFromPageBody, buildEventStream, parseWatchdogOk, parseGhRuns, parseSystemctl, healthSig, parseAskEvents, parseActivityLog } from "./process-events.mjs";
import { liveFacts } from "./counts.mjs";
import { validateThreadRecord, mergeThreadRecords, readThreadFile, writeThreadFile } from "./thread-store.mjs";
import { buildWindowBlock } from "./window-block.mjs";
import { syncWindowOwnerOff, windowOwnerOffPath } from "./window-owner.mjs";
import { buildMergeBlock, buildLearnBlock, buildGateBlock, buildSemanticBlock, parseAskLog, buildProcessesBlock, buildTrainingBlock, extractFactIds } from "./kb-feed.mjs";
import { validateOpInput, stageOp, deriveOpState } from "./thread-ops.mjs";
import { verifyBundleManifest } from "./bundle-check.mjs";
const THREAD_FILE = process.env.BRAIN_THREAD_FILE || "/root/brain/runtime/god-thread.json";
const OPS_PROPOSALS_DIR = process.env.BRAIN_OPS_PROPOSALS_DIR || "/root/brain/inbox/proposals";
const OPS_LEDGER_FILE = process.env.BRAIN_OPS_LEDGER_FILE || "/root/brain/runtime/god-thread-ops.json";
const OP_GAP_MS = 2000;
const opLast = new Map();
// The full served graph (facts included), parsed fresh; null when unavailable.
function loadOpsGraph() {
  return showMaster("portal/graph.json").then((buf) => {
    try { const g = buf ? JSON.parse(buf.toString("utf8")) : null; return g && Array.isArray(g.nodes) ? g : null; } catch (e) { return null; }
  });
}
import { verifyPassword, issueToken, verifyToken, issueDeviceToken, issueWindowToken, verifyDeviceToken, validateAskBody, validateAuthBody } from "./portal-auth.mjs";
import { handleAskConfirm } from "./ask-stub.mjs";
import { planAskAction } from "./ask-actions.mjs";
import { handleAskHttp, handleAsk, boxConfig, buildAskLogPayload, indexInfo } from "./ask-stub.mjs";
import { DEFAULT_WINDOW_DAYS, DEFAULT_CHANGELOG_LIMIT, DEFAULT_QUESTIONS_LIMIT, runStalenessCheck, generateMissingInfoQuestions, applyConversationalUpdate, readChangelog, getSyntheticSummary, buildSyntheticOrbGraph, getSyntheticRecord, patchSyntheticRecord, listSyntheticRecords, getSyntheticHealth, verifyMspWriteToken, createWriteRateLimiter, makeRequestId, mspSecurityHeaders, formatMspAccessLog, exportSyntheticSnapshot, importSyntheticSnapshot, getSyntheticMeta, searchSyntheticRecords, askSyntheticRecords, createSyntheticRecord, submitSyntheticDump, readSyntheticDumps, searchSyntheticDumps, runSyntheticSync, getSyntheticUpdates } from "./msp-self-healing.mjs";
import { ONBOARDING_QUESTIONS, loadDocStore, listTemplates, createTemplate, listOrganizations, createOrganization, getOrganization, patchOrganization, listDocuments, createDocument, getDocument, patchDocument, verifyDocument, getDocVerificationSummary, listDocumentRevisions, listPasswords, createPasswordPointer, patchPasswordPointer, listConfigurations, createConfiguration, patchConfiguration, previewOnboardClient, onboardClient, applyTemplatesToOrg, getOrganizationMenu, buildDocBrainGraph, askDocCore } from "./msp-doc-core.mjs";
import { listProcedures, getProcedure, saveProcedure, inspectAccessibilityTree, snapshotAccessibilityTree, replayProcedure, runInstantCommand, readScreenHandsAudit, listRecordingSessions, startRecordingSession, appendSessionStep, promoteSessionToProcedure } from "./screen-hands.mjs";
import { probeBoxHealth, runBoxSyntheticRoundTrip } from "./box-bridge.mjs";
import { MspEventBus } from "./msp-sse-bus.mjs";
import { getKbMetrics, getKbFeed, getKbGrowth, getKbGrowthReplay, getKbProcesses } from "./kb-telemetry.mjs";
import { getKbBoard, getKbLifecycle, getKbFacts, getKbActivity, getKbStanding, getKbStageEvents, getKbBuild, getKbGrowthExtended, mapEventTypeToKbStage } from "./kb-board.mjs";
import { EventsStore } from "./events-store.mjs";
import { listTrainingChunks, getTrainingStatus, recordTrainingRun, runTrainingGate, rollbackTrainingAdapter } from "./training-lane.mjs";
import { getSettings, patchSettings, loadSettings } from "./settings-store.mjs";
import { buildUnifiedBrainGraph } from "./graph-builder.mjs";
import { listTotpEntries, registerTotpEntry, generateTotpCode, deleteTotpEntry } from "./totp-vault.mjs";
import { getOutwardStatus, runOutwardCheck } from "./outward-window.mjs";

let kbBeatCounter = 0;
const mspWriteLimiter = createWriteRateLimiter();
const mspEventBus = new MspEventBus({
  maxBuffer: 200,
  onEmit: (evt) => {
    kbBeatCounter += 1;
    // Bridge every doc.* / msp.* / graph.* write to /api/stream SSE clients so the live portal and KB board update in place.
    if (typeof clients === "undefined" || !clients || clients.size === 0) return;
    const graphFrame = `event: graph\ndata: ${JSON.stringify(evt)}\n\n`;
    const kbEvt = {
      stage: mapEventTypeToKbStage(evt.type),
      kind: evt.type,
      at: evt.at,
      count: kbBeatCounter,
      beat: kbBeatCounter,
      ...(evt.entityId ? { entityId: evt.entityId } : {})
    };
    const kbFrame = `event: kb\ndata: ${JSON.stringify(kbEvt)}\n\n`;
    for (const c of [...clients]) {
      try {
        c.write(graphFrame);
        c.write(kbFrame);
      } catch {
        clients.delete(c);
      }
    }
  }
});

const SYNTHETIC_PORTAL_DIR = process.env.BRAIN_SYNTHETIC_DIR || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../portal");
const SYNTHETIC_STATE_FILE = process.env.BRAIN_SYNTHETIC_STATE_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/synthetic-msp-state.json");
const SYNTHETIC_CHANGELOG_FILE = process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/synthetic-msp-changelog.jsonl");
const SYNTHETIC_DUMPS_FILE = process.env.BRAIN_SYNTHETIC_DUMPS_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/synthetic-msp-dumps.jsonl");
const DOC_STORE_FILE = process.env.BRAIN_DOC_STORE_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/msp-doc-store.json");
const SCREEN_HANDS_PROCEDURES_FILE = process.env.BRAIN_SCREEN_HANDS_PROCEDURES_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/screen-hands-procedures.json");
const SCREEN_HANDS_AUDIT_FILE = process.env.BRAIN_SCREEN_HANDS_AUDIT_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/screen-hands-audit.jsonl");
const SCREEN_HANDS_SESSIONS_FILE = process.env.BRAIN_SCREEN_HANDS_SESSIONS_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/screen-hands-sessions.json");
const TOTP_VAULT_FILE = process.env.BRAIN_TOTP_VAULT_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/totp-vault.local.json");
const OUTWARD_LOG_FILE = process.env.BRAIN_OUTWARD_LOG_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/outward-window.jsonl");
const WATCHDOG_LOG_FILE = process.env.BRAIN_WATCHDOG_LOG_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/dev-all.log");
const V2_EVENTS_FILE = process.env.BRAIN_V2_EVENTS_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/v2-events.jsonl");
const TRAINING_STATE_FILE = process.env.BRAIN_TRAINING_STATE_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/training-lane-state.json");
const SETTINGS_FILE = process.env.BRAIN_SETTINGS_FILE || nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../.brain/settings.json");
const v2Store = new EventsStore({ eventsFile: V2_EVENTS_FILE });
const SERVER_BOOT_MS = Date.now();
const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../package.json"), "utf8")).version || null; } catch (e) { return null; }
})();
let APP_COMMIT = null;
execFile("git", ["rev-parse", "--short", "HEAD"], { cwd: nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), ".."), timeout: 2000 }, (err, out) => {
  if (!err && out) APP_COMMIT = String(out).trim() || null;
});
// Explicit synthetic allowlist — NEVER loads or serves portal/knowledge-base.json or private setup docs.
const SYNTHETIC_ALLOWED = new Set([
  "portal/graph.json",
  "portal/census.json",
  "portal/live-state.json",
  "portal/sync-status.json",
  "portal/dev-progress.json",
  "portal/graph-history.jsonl"
]);
function readSyntheticFile(file) {
  if (!SYNTHETIC_ALLOWED.has(file)) return null;
  const rel = file.replace(/^portal\//, "");
  try { return fs.readFileSync(nodePath.join(SYNTHETIC_PORTAL_DIR, rel)); } catch (e) { return null; }
}

const BEAT_FILE = "/root/brain/runtime/offline-beat.json";
const AWAKE_FILE = "/root/brain/runtime/awake-cycle.count";
const ACTIVITY = "/root/brain/repo/.brain/activity.jsonl";
const LOG = "/root/brain/logs/backend.log";
const QUEUE = "/root/brain/runtime/work-queue.jsonl";
const SKILLS = "/root/brain/repo/.brain/skills";
const REQ = "/root/brain/repo/.brain/requirements.md";
const CORE_MD = "/root/brain/repo/.brain/core.md";
const CONF_JSON = "/root/brain/repo/.brain/confidence.json";
const PROMO_MD = "/root/brain/repo/.brain/promotions.md";
const CONV_MD = "/root/brain/runtime/conversations.md";
const Q_MD = "/root/brain/repo/.brain/questions.md";
const DQ_MD = "/root/brain/repo/.brain/devhouse-questions.md";
const AUTH_CACHE = "/root/brain/runtime/claude-auth.cache";
const ROOM_HTML = "/root/brain/backend/brain-room.html";
const INBOX_DIR = "/root/brain/repo/inbox";

// S3 controls: outward-window permission flag. Flag path overridable via
// BRAIN_WINDOW_FLAG (test (p)). No flag file -> { enabled: false } (default
// OFF). Stored under /root/brain/runtime — never /root/brain/consolidate,
// whose nightly run refuses a dirty tree. Writes are atomic (temp + rename).
const WINDOW_FLAG = process.env.BRAIN_WINDOW_FLAG || "/root/brain/runtime/window-flag.json";
// Owner-off marker the window auto-open module reads. Overridable via
// BRAIN_WINDOW_OWNER_OFF, mirroring BRAIN_WINDOW_FLAG; the default is the
// .brain of the tree core-think runs in on the box.
const WINDOW_OWNER_OFF = windowOwnerOffPath();
function readWindowFlag() {
  try {
    const d = JSON.parse(fs.readFileSync(WINDOW_FLAG, "utf8"));
    return d.enabled === true;
  } catch (e) {
    return false; // no flag file (or unreadable) -> default OFF
  }
}
function writeWindowFlag(enabled, remote) {
  const at = new Date().toISOString();
  const tmp = WINDOW_FLAG + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ enabled: !!enabled, at }));
  fs.renameSync(tmp, WINDOW_FLAG);
  log("window " + JSON.stringify({ at, enabled: !!enabled, remote: String(remote || "") }));
  const marker = syncWindowOwnerOff({ markerPath: WINDOW_OWNER_OFF, enabled: !!enabled, at });
  log("window-owner-off " + JSON.stringify({ at, marker }));
}
// Born in sync: the marker starts out matching the flag the owner
// already set by hand, so the auto module never reads a stale
// absence of the marker as consent to open.
try { syncWindowOwnerOff({ markerPath: WINDOW_OWNER_OFF, enabled: readWindowFlag(), at: new Date().toISOString() }); } catch (e) {}

// S3 controls: gate queue — read-only, derived from the same inbox that the
// st.inbox count comes from. Titles + plain-words status only; file contents
// are never read here (portal HARD PRIVACY RULE).
function readGateQueue() {
  const items = [];
  try {
    const files = fs.readdirSync(INBOX_DIR).filter(f => f.endsWith(".md")).sort().reverse();
    for (const f of files.slice(0, 12)) {
      const title = f.replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, "").replace(/-/g, " ").trim() || f;
      items.push({ title: title.slice(0, 120), status: "waiting to be filed" });
    }
  } catch (e) {}
  return { items };
}

function log(msg) {
  const line = new Date().toISOString() + " " + msg + "\n";
  try { fs.appendFileSync(LOG, line); } catch (e) {}
}

// Startup bundle-manifest guard (Phase 2): verify the ask bundle against its
// manifest. A mismatch is logged + filed as a Finding but NEVER stops startup.
const ASK_BUNDLE_DIR = process.env.BRAIN_ASK_BUNDLE_DIR || "/root/brain/local-max/ask/v1";
const FINDINGS_FILE = process.env.BRAIN_FINDINGS_FILE || "/root/brain/runtime/findings.jsonl";
let bundleCheck = { ok: false, checked_at: null, mismatches: [] };
try {
  const res = verifyBundleManifest(ASK_BUNDLE_DIR, ASK_BUNDLE_DIR + "/ask-manifest.json");
  const bad = res.results.filter((r) => r.actual !== r.expected);
  bundleCheck = { ok: res.ok, checked_at: new Date().toISOString(), mismatches: bad.map((r) => r.file) };
  if (res.ok) {
    log("bundle-manifest check ok (" + res.results.length + " files)");
  } else {
    for (const r of bad) {
      const actual = r.actual || "missing";
      log("BUILD FAILURE bundle-manifest-mismatch " + r.file + " expected=" + r.expected + " actual=" + actual);
      try {
        fs.mkdirSync(FINDINGS_FILE.replace(/[\/][^\/]*$/, ""), { recursive: true });
        fs.appendFileSync(FINDINGS_FILE, JSON.stringify({
          at: new Date().toISOString(), class: "deployment-drift", source: "backend-startup",
          key: "bundle-manifest:" + r.file, detail: "expected " + r.expected + " actual " + actual
        }) + "\n");
      } catch (e) {
        log("BUILD FAILURE bundle-manifest-finding-append-failed " + r.file + ": " + e.message);
      }
    }
  }
} catch (e) {
  bundleCheck = { ok: false, checked_at: new Date().toISOString(), mismatches: [] };
  log("BUILD FAILURE bundle-manifest-check-error " + e.message);
}

function readBeat() {
  try { return JSON.parse(fs.readFileSync(BEAT_FILE, "utf8")).beat | 0; }
  catch (e) { return 0; }
}

function readAwakeCycle() {
  try { return parseInt(fs.readFileSync(AWAKE_FILE, "utf8"), 10) | 0; }
  catch (e) { return 0; }
}

function readSync() {
  // Sync state for the portal dial, computed from the relay's last-sync
  // stamp (the only fresh sync signal on the box). Fields are limited to
  // what the stamp proves: freshness and age. No invented counters.
  let at = null, ageSec = null;
  try {
    const raw = fs.readFileSync("/root/brain/runtime/bridge-last-sync", "utf8").trim();
    const t = Date.parse(raw);
    if (!Number.isNaN(t)) { at = new Date(t).toISOString(); ageSec = Math.max(0, (Date.now() - t) / 1000); }
  } catch (e) { /* no relay contact yet */ }
  if (ageSec === null) {
    const synBuf = readSyntheticFile("portal/sync-status.json");
    if (synBuf) {
      try { return JSON.parse(synBuf.toString("utf8")); } catch (e) {}
    }
    return { v: 2, at: null, state: "waiting", words: "Sync waiting \u2014 no relay contact yet", dial: { percent: 0, label: "waiting" } };
  }
  if (ageSec <= 900) {
    return { v: 2, at, state: "idle", step: "idle", words: "All synced \u2014 watching for new arrivals", dial: { percent: 100, label: "synced" } };
  }
  const pct = Math.max(0, Math.min(100, Math.round(100 - (ageSec - 900) / 27)));
  const mins = Math.max(1, Math.round(ageSec / 60));
  return { v: 2, at, state: "waiting", words: "Sync waiting \u2014 last relay " + mins + " min ago", dial: { percent: pct, label: "waiting" } };
}

function readActivity() {
  // scan back for the last beat line: activity now carries council/promotion
  // events too (the thunder), and the portal must survive them.
  try {
    const lines = fs.readFileSync(ACTIVITY, "utf8").trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const last = JSON.parse(lines[i]);
      const m = /beat \d+ — (\d+) facts, inbox (\d+)/.exec(last.label || "");
      if (m) return { beat: last.beat | 0, facts: +m[1], inbox: +m[2], ts: last.t || null };
    }
    return { beat: 0, facts: 0, inbox: 0, ts: null };
  } catch (e) { return { beat: 0, facts: 0, inbox: 0, ts: null }; }
}

function readDemands() {
  try {
    const lines = fs.readFileSync(REQ, "utf8").split("\n");
    const open = lines.filter(l => l.startsWith("- [ ]")).map(l => l.slice(6).trim());
    return { open: open.length, top: open.slice(0, 3) };
  } catch (e) { return { open: 0, top: [] }; }
}

function readThroughput() {
  // items processed in the last 60 minutes, from the per-cycle throughput log
  try {
    const lines = fs.readFileSync("/root/brain/runtime/throughput.jsonl", "utf8").trim().split("\n").filter(Boolean);
    const cutoff = Date.now() - 3600 * 1000;
    let n = 0, lastDepth = 0, lastWorkers = 0;
    for (const l of lines.slice(-200)) {
      try {
        const e = JSON.parse(l);
        if (new Date(e.ts).getTime() >= cutoff) n += (e.processed | 0);
        lastDepth = e.queue_depth | 0; lastWorkers = e.workers | 0;
      } catch (e) {}
    }
    return { throughput_1h: n, queue_depth_live: lastDepth, workers_live: lastWorkers };
  } catch (e) { return { throughput_1h: 0, queue_depth_live: 0, workers_live: 0 }; }
}

function readQueue() {
  try {
    const lines = fs.readFileSync(QUEUE, "utf8").trim().split("\n").filter(Boolean);
    const queued = lines.filter(l => { try { return JSON.parse(l).status === "queued"; } catch (e) { return false; } });
    return { depth: queued.length };
  } catch (e) { return { depth: 0 }; }
}

function readSkills() {
  try {
    const files = fs.readdirSync(SKILLS).filter(f => f.endsWith(".md"));
    let perm = 0;
    for (const f of files) {
      const c = fs.readFileSync(SKILLS + "/" + f, "utf8");
      const m = /^status:\s*(\w+)/m.exec(c);
      if (m && m[1] === "permanent") perm++;
    }
    return { permanent: perm, total: files.length };
  } catch (e) { return { permanent: 0, total: 0 }; }
}

function readCore() {
  try {
    const lines = fs.readFileSync(CORE_MD, "utf8").split("\n");
    const core_size = lines.filter(l => l.startsWith("- [CORE-") || /^## CORE-\d+/.test(l)).length;
    const conf = JSON.parse(fs.readFileSync(CONF_JSON, "utf8"));
    const nodes = conf.nodes || {};
    const ids = Object.keys(nodes);
    const avg = ids.length ? ids.reduce((s, k) => s + (nodes[k].score || 0), 0) / ids.length : 0;
    let promotions = 0, pending = 0;
    try {
      const alines = fs.readFileSync(ACTIVITY, "utf8").trim().split("\n");
      promotions = alines.filter(l => l.indexOf('"kind":"promotion"') !== -1).length;
    } catch (e) {}
    try {
      const ptext = fs.readFileSync(PROMO_MD, "utf8");
      pending = ptext.split("## PROP-").filter(b => /status: AWAITING-VERDICTS/.test(b)).length;
    } catch (e) {}
    return { core_size, promotions_total: promotions, promotions_pending: pending,
             avg_confidence: Math.round(avg * 100) / 100 };
  } catch (e) { return { core_size: 0, promotions_total: 0, promotions_pending: 0, avg_confidence: 0 }; }
}


function readQuestions() {
  const out = [];
  try {
    const text = fs.readFileSync(DQ_MD, "utf8");
    const blocks = text.split(/^## /m).slice(1);
    for (const b of blocks) {
      const id = (b.split("\n")[0] || "").trim();
      const get = (k) => { const m = b.match(new RegExp("^" + k + ":\\s*(.+)$", "m")); return m ? m[1].trim() : ""; };
      const q = get("question");
      if (!q) continue;
      out.push({ id, q: q.slice(0, 220), status: get("status") || "queued",
                 answer: get("answer").slice(0, 500), answered_by: get("answered_by"), source: get("source").slice(0, 200) });
    }
  } catch (e) {}
  return out;
}
function readConfidenceNodes() {
  const out = [];
  try {
    const conf = JSON.parse(fs.readFileSync(CONF_JSON, "utf8"));
    const nodes = conf.nodes || {};
    for (const id of Object.keys(nodes)) {
      const nd = nodes[id];
      out.push({ id, confidence: nd.score || 0, label: (nd.essence || id).slice(0, 80) });
    }
    out.sort((a, b) => b.confidence - a.confidence);
  } catch (e) {}
  return out;
}
function readConsolidation() {
  try {
    const d = JSON.parse(fs.readFileSync("/root/brain/runtime/consolidate.last", "utf8"));
    const today = new Date().toISOString().slice(0, 10);
    const mins = (d.ts || "").slice(0, 10) === today ? (d.window_min | 0) : 0;
    return { today_min: mins, last_ts: d.ts || null };
  } catch (e) { return { today_min: 0, last_ts: null }; }
}
const WATCHDOG_LOG = "/mnt/c/brain-office/watchdog.log";
function readHealth() {
  const r2 = (x) => Math.round(x * 100) / 100;
  const box = { load1: r2(os.loadavg()[0]), mem_total_mb: Math.round(os.totalmem() / 1048576), mem_free_mb: Math.round(os.freemem() / 1048576) };
  try {
    const s = fs.statfsSync("/root/brain");
    box.disk_total_gb = r2((s.blocks * s.bsize) / 1073741824);
    box.disk_free_gb = r2((s.bavail * s.bsize) / 1073741824);
  } catch (e) { /* omit disk keys */ }
  let ageS = null;
  try { ageS = Math.max(0, Math.round((Date.now() - fs.statSync(BEAT_FILE).mtimeMs) / 1000)); } catch (e) {}
  const h = { at: new Date().toISOString(), box, backend_uptime_s: Math.floor(process.uptime()), heartbeat: { beat: readBeat(), age_s: ageS }, services: probeCache.services };
  try {
    const st = fs.statSync(WATCHDOG_LOG);
    const age = Math.max(0, Math.round((Date.now() - st.mtimeMs) / 1000));
    const len = Math.min(4000, st.size);
    const fd = fs.openSync(WATCHDOG_LOG, "r");
    let tail = "";
    try { const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); tail = buf.toString("utf8"); } finally { fs.closeSync(fd); }
    if (parseWatchdogOk(tail) && age <= 7200) h.tailscale = { ok: true, age_s: age };
  } catch (e) { /* no watchdog log: omit */ }
  if (probeCache.ci) h.ci = probeCache.ci;
  const tr = readRunsTail();
  if (tr) h.training = { stamp: tr.stamp, gate: tr.gate, wired: tr.wired, at: tr.dateISO };
  const at = readSync().at;
  h.sync_age_s = at ? Math.max(0, Math.round((Date.now() - Date.parse(at)) / 1000)) : null;
  // KB feed (design section 7): each block attaches only when its artefact
  // lands — a missing artefact means an absent key, never a placeholder.
  const mergeRaw = readLastMergeRaw();
  const merge = buildMergeBlock(mergeRaw);
  if (merge) h.merge = merge;
  const gate = buildGateBlock({ mergeRaw, pile: readRejectedPile() });
  if (gate) h.gate = gate;
  const learn = buildLearnBlock(readHealthLearnRaw());
  if (learn) h.learn = learn;
  if (kbSemanticCache.block) h.semantic = kbSemanticCache.block;
  const ask = parseAskLog(readAskLogTail(), Date.now());
  if (ask) h.ask = ask;
  if (eventsCache.ready) { const p = buildProcessesBlock(eventsCache.events); if (p) h.processes = p; }
  return h;
}
function readTimeVotes() {
  try {
    const t = fs.readFileSync("/root/brain/runtime/time-votes.jsonl", "utf8").trim();
    return t ? t.split("\n").filter(l => l.trim()).length : 0;
  } catch (e) { return 0; }
}
// `facts` is the canonical census, never the activity writer's number: liveFacts() over the origin/master
// graph.json + census.json pair (git show, never the working tree). Refreshed async; liveState() reads the cache.
let liveFactsCache = { facts: null, source: "none", key: null };
let liveFactsInflight = null;
// Master reads prefer the bare mirror (refs/heads/master, kept fresh by fetchMaster); the consolidate
// clone's origin/master is the fallback.
const MIRROR_GIT = "/root/brain/mirror.git";
function showMaster(file) {
  if (process.env.BRAIN_SYNTHETIC_ONLY === "1" || file === "portal/graph.json") {
    const localBuf = readSyntheticFile(file);
    if (localBuf) return Promise.resolve(localBuf);
  }
  if (!fs.existsSync(MIRROR_GIT)) {
    return Promise.resolve(readSyntheticFile(file));
  }
  const run = (args) => new Promise((resolve) => {
    execFile("git", args, { timeout: 5000, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
  return run(["--git-dir=" + MIRROR_GIT, "show", "master:" + file])
    .then((buf) => buf || run(["-C", "/root/brain/consolidate", "show", "origin/master:" + file]));
}

// Fetch isolation: single in-flight, 1 fetch per 10s, 30s backoff after a failure. A mirror clone's
// `fetch origin master` only moves FETCH_HEAD, so the explicit +refs/heads/master:refs/heads/master refspec is required.
const FETCH_MIN_GAP_MS = 10000;
const FETCH_BACKOFF_MS = 30000;
let fetchInflight = null;
let fetchLastStart = 0;
let fetchFailedAt = 0;
function fetchMaster() {
  if (fetchInflight) return fetchInflight;
  const now = Date.now();
  if (now - fetchLastStart < FETCH_MIN_GAP_MS) return Promise.resolve();
  if (fetchFailedAt && now - fetchFailedAt < FETCH_BACKOFF_MS) return Promise.resolve();
  try { if (!fs.existsSync(MIRROR_GIT)) return Promise.resolve(); } catch (e) { return Promise.resolve(); }
  fetchLastStart = now;
  fetchInflight = (async () => {
    const ok = await new Promise((resolve) => {
      execFile("git", ["--git-dir=" + MIRROR_GIT, "fetch", "origin", "+refs/heads/master:refs/heads/master"],
        { timeout: 20000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err) => resolve(!err));
    });
    if (!ok) { fetchFailedAt = Date.now(); log("master-fetch failed"); return; }
    fetchFailedAt = 0;
    await refreshLiveFacts();
    await refreshGraph();
    await refreshEvents();
    await refreshSemantic();
    await refreshTraining();
    log("master-fetch ok graph=" + (graphHashNow() || "-").slice(0, 12));
    scheduleRecompose();
  })().catch(() => {}).finally(() => { fetchInflight = null; });
  return fetchInflight;
}

// Graph snapshots (newest last, max 8) so /api/graph-delta can serve cumulative diffs.
const GRAPH_SNAP_MAX = 8;
const NODE_FIELDS = ["id", "label", "domain", "node", "status", "date", "size", "gravity", "type"];
const graphSnapshots = [];
let lastDelta = null;
let graphInflight = null;
const edgeKey = (e) => e.source + "|" + e.target + "|" + e.type;
function sanitisedNode(n) {
  const o = {};
  for (const k of NODE_FIELDS) if (n && Object.prototype.hasOwnProperty.call(n, k)) o[k] = n[k];
  return o;
}
function buildSnapshot(hash, graph) {
  const nodes = new Map();
  for (const n of Array.isArray(graph.nodes) ? graph.nodes : []) if (n && n.id !== undefined) nodes.set(n.id, sanitisedNode(n));
  const edges = new Map();
  for (const e of Array.isArray(graph.edges) ? graph.edges : []) if (e && typeof e === "object") edges.set(edgeKey(e), e);
  return { hash, nodes, edges };
}
function diffGraph(baseSnap, curSnap) {
  const added_nodes = [], updated_nodes = [], removed_ids = [], added_edges = [], removed_edge_keys = [];
  for (const [id, n] of curSnap.nodes) {
    const b = baseSnap.nodes.get(id);
    if (!b) added_nodes.push(n);
    else if (JSON.stringify(b) !== JSON.stringify(n)) updated_nodes.push(n);
  }
  for (const id of baseSnap.nodes.keys()) if (!curSnap.nodes.has(id)) removed_ids.push(id);
  for (const [k, e] of curSnap.edges) {
    if (baseSnap.edges.has(k)) continue;
    if (!curSnap.nodes.has(e.source) || !curSnap.nodes.has(e.target)) continue;
    added_edges.push(e);
  }
  for (const k of baseSnap.edges.keys()) if (!curSnap.edges.has(k)) removed_edge_keys.push(k);
  return { added_nodes, updated_nodes, removed_ids, added_edges, removed_edge_keys };
}
function graphHashNow() {
  return graphSnapshots.length ? graphSnapshots[graphSnapshots.length - 1].hash : null;
}
function refreshGraph() {
  if (graphInflight) return graphInflight;
  graphInflight = (async () => {
    const buf = await showMaster("portal/graph.json");
    if (!buf) return;
    const hash = createHash("sha256").update(buf).digest("hex");
    if (hash === graphHashNow()) return;
    let graph;
    try { graph = JSON.parse(buf.toString("utf8")); } catch (e) { return; }
    if (!graph || typeof graph !== "object") return;
    const snap = buildSnapshot(hash, graph);
    const prev = graphSnapshots.length ? graphSnapshots[graphSnapshots.length - 1] : null;
    graphSnapshots.push(snap);
    while (graphSnapshots.length > GRAPH_SNAP_MAX) graphSnapshots.shift();
    if (!prev) { log("graph baseline hash=" + hash.slice(0, 12) + " nodes=" + snap.nodes.size + " edges=" + snap.edges.size); return; }
    const diff = diffGraph(prev, snap);
    lastDelta = { base_hash: prev.hash, hash, ...diff };
    const summary = { hash, base_hash: prev.hash, added: diff.added_nodes.length, updated: diff.updated_nodes.length, removed: diff.removed_ids.length };
    sseBroadcast("graph", summary);
    log("graph delta " + hash.slice(0, 12) + " from " + prev.hash.slice(0, 12) + " +" + summary.added + " ~" + summary.updated + " -" + summary.removed
      + " edges +" + diff.added_edges.length + " -" + diff.removed_edge_keys.length + " clients=" + clients.size);
  })().catch(() => {}).finally(() => { graphInflight = null; });
  return graphInflight;
}

function refreshLiveFacts() {
  if (liveFactsInflight) return liveFactsInflight;
  liveFactsInflight = (async () => {
    const graphBuf = await showMaster("portal/graph.json");
    const censusBuf = await showMaster("portal/census.json");
    const key = [graphBuf, censusBuf].map((b) => (b ? createHash("sha256").update(b).digest("hex") : "-")).join(":");
    if (liveFactsCache.key === key) return;
    const parse = (b) => { try { return b ? JSON.parse(b.toString("utf8")) : null; } catch (e) { return null; } };
    const r = liveFacts({ censusJson: parse(censusBuf), graphJson: parse(graphBuf), graphHash: graphBuf ? createHash("sha256").update(graphBuf).digest("hex") : null });
    liveFactsCache = { ...r, key };
  })().catch(() => {}).finally(() => { liveFactsInflight = null; });
  return liveFactsInflight;
}
refreshLiveFacts();

// Process-event stream: real artefacts only (merge payloads, the training registry row, git-recorded adds).
// Async cache like liveFactsCache; liveState() reads it. Any failing source is simply empty.
const RUNS_FILE = "/root/brain/models/RUNS.md";
let eventsCache = { ready: false, events: [] };
let eventsInflight = null;
function gitMirror(args) {
  return new Promise((resolve) => {
    execFile("git", ["--git-dir=" + MIRROR_GIT, "-c", "core.quotepath=false", ...args],
      { timeout: 8000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" }, (err, stdout) => resolve(err ? null : stdout));
  });
}
const newestAdded = (entries, n) => entries.slice().sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, n);
function readRunsTail() {
  try { return parseRunsTail(fs.readFileSync(RUNS_FILE, "utf8")); } catch (e) { return null; }
}
function refreshEvents() {
  if (eventsInflight) return eventsInflight;
  eventsInflight = (async () => {
    const addedIn = async (dir) => parseAddedLog(await gitMirror(["log", "master", "--diff-filter=A", "--no-renames", "--format=%cI%x1f%H%x1e", "--name-only", "-40", "--", dir]) || "");
    const merges = [];
    const revs = parseMergeRevs(await gitMirror(["log", "master", "--format=%cI%x1f%H%x1e", "-4", "--", ".brain/last-merge.json"]) || "");
    for (const rev of revs) {
      const body = await gitMirror(["show", rev.sha + ":.brain/last-merge.json"]);
      try { if (body) merges.push(JSON.parse(body)); } catch (e) { /* skip rev */ }
    }
    const arrivals = newestAdded((await addedIn("inbox/")).filter((e) => e.path.endsWith(".md")), 5);
    const births = newestAdded((await addedIn("knowledge/")).filter((e) => e.path.endsWith(".md")), 5);
    for (const b of births) {
      const body = await gitMirror(["show", b.sha + ":" + b.path]);
      b.pageId = body ? pageIdFromFrontmatter(body) : null;
      b.factIds = body ? factIdsFromPageBody(body) : [];
    }
    const pipeline = newestAdded((await addedIn("reports/")).filter((e) => /^reports\/reuse-gate-shadow-[\d-]+\.md$/.test(e.path)), 2);
    let asks = [];
    try { asks = parseAskEvents(readAskLogTail()); } catch (e) { /* no ask log yet: no ask events */ }
    let activityLog = [];
    try { activityLog = parseActivityLog(readActivityTail()); } catch (e) { /* no activity log yet: no council/promotion events */ }
    const events = buildEventStream({ merges, training: readRunsTail(), arrivals, births, pipeline, asks, activityLog, demands: readDemandRows(), research: readWindowPulls() }, 50);
    if (JSON.stringify(events) === JSON.stringify(eventsCache.events) && eventsCache.ready) return;
    eventsCache = { ready: true, events };
    scheduleRecompose();
  })().catch(() => {}).finally(() => { eventsInflight = null; });
  return eventsInflight;
}

// Probes for the health fields fs cannot give (service state, CI). Async cache; null until proven.
const PROBE_SERVICES = ["brain-backend", "brain-awake", "brain-preview"];
let probeCache = { ready: false, services: null, ci: null };
let probeInflight = null;
function refreshProbes() {
  if (probeInflight) return probeInflight;
  probeInflight = (async () => {
    const run = (cmd, args, timeout) => new Promise((resolve) => {
      execFile(cmd, args, { timeout, encoding: "utf8" }, (err, stdout) => resolve(stdout || ""));
    });
    // systemctl is-active exits non-zero when any unit is down but still prints one word per unit.
    const services = parseSystemctl(await run("systemctl", ["is-active", ...PROBE_SERVICES], 4000), PROBE_SERVICES);
    const ci = parseGhRuns(await run("gh", ["run", "list", "--repo", "Vrdevil44/second-brain-main", "--limit", "1", "--json", "status,conclusion,createdAt,workflowName"], 8000));
    const changed = JSON.stringify({ services, ci }) !== JSON.stringify({ services: probeCache.services, ci: probeCache.ci });
    probeCache = { ready: true, services, ci };
    if (changed) scheduleRecompose();
  })().catch(() => {}).finally(() => { probeInflight = null; });
  return probeInflight;
}
// KB feed caches: the semantic-prod census (the ask module's indexInfo probe over the live corpus)
// and the refresh-trigger set difference (mirror master knowledge/ ids minus the semantic-prod
// snapshot's knowledge/ ids — the snapshot is the refresh baseline; its id set was verified
// identical to the driver's recorded baseline commit). Async like eventsCache; liveState() and
// readHealth() read the caches, and a block is simply absent until its first refresh lands.
const SEMANTIC_ROOT = process.env.LOCAL_MAX_FACTS_ROOT || "/root/brain/semantic-prod";
let kbSemanticCache = { sig: null, block: null };
let kbSemanticInflight = null;
function refreshSemantic() {
  if (kbSemanticInflight) return kbSemanticInflight;
  kbSemanticInflight = (async () => {
    let info = null;
    try { info = indexInfo(SEMANTIC_ROOT); } catch (e) { info = null; }
    if (!info || info.refusal || !info.index_path) { kbSemanticCache = { sig: null, block: null }; return; }
    let mtimeMs = null;
    try { mtimeMs = fs.statSync(info.index_path).mtimeMs; } catch (e) {}
    const sig = info.index_path + ":" + (mtimeMs || 0) + ":" + info.index_rows + ":" + info.index_model;
    if (sig === kbSemanticCache.sig) return;
    kbSemanticCache = { sig, block: buildSemanticBlock({ indexRows: info.index_rows, corpusFacts: info.facts, model: info.index_model, mtimeMs }) };
    scheduleRecompose();
  })().catch(() => {}).finally(() => { kbSemanticInflight = null; });
  return kbSemanticInflight;
}
let kbTrainingCache = { key: null, currentIds: null, baselineIds: null };
let kbTrainingInflight = null;
function refreshTraining() {
  if (kbTrainingInflight) return kbTrainingInflight;
  kbTrainingInflight = (async () => {
    const key = (graphHashNow() || "-") + ":" + (kbSemanticCache.sig || "-");
    if (key === kbTrainingCache.key && kbTrainingCache.currentIds) return;
    const grepOut = await gitMirror(["grep", "-h", "-o", "-E", "F-[0-9]{3,}", "master", "--", "knowledge/"]);
    if (!grepOut) return;
    const currentIds = new Set(grepOut.split("\n").map((s) => s.trim()).filter(Boolean));
    const baselineIds = new Set();
    const walk = (dir) => {
      let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const ent of names) {
        const p = dir + "/" + ent.name;
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile() && ent.name.endsWith(".md")) {
          try { for (const id of extractFactIds(fs.readFileSync(p, "utf8"))) baselineIds.add(id); } catch (e) {}
        }
      }
    };
    walk(SEMANTIC_ROOT + "/knowledge");
    if (!baselineIds.size || !currentIds.size) return;
    kbTrainingCache = { key, currentIds, baselineIds };
    scheduleRecompose();
  })().catch(() => {}).finally(() => { kbTrainingInflight = null; });
  return kbTrainingInflight;
}

// 5-min safety net; the event path (fetchMaster / watchers) does the real work.
setInterval(() => { refreshLiveFacts().then(() => refreshGraph()).then(() => refreshEvents()).then(() => refreshSemantic()).then(() => refreshTraining()).catch(() => {}); refreshProbes().catch(() => {}); }, 300000).unref();
refreshEvents().catch(() => {});
refreshProbes().catch(() => {});
refreshSemantic().then(() => refreshTraining()).catch(() => {});
function readInboxCount(fallback) {
  try { return fs.readdirSync(INBOX_DIR).filter(f => f.endsWith(".md")).length; }
  catch (e) { return fallback; }
}
// Outward-window pulls log (scripts/window-pull.mjs writes <root>/.brain/
// window-pulls.jsonl; the box reads the first candidate that exists).
const WINDOW_PULLS_FILES = ["/root/brain/consolidate/.brain/window-pulls.jsonl", "/root/brain/.brain/window-pulls.jsonl"];
function readWindowPulls() {
  for (const p of WINDOW_PULLS_FILES) {
    try {
      const rows = [];
      for (const l of fs.readFileSync(p, "utf8").split("\n")) {
        if (!l.trim()) continue;
        try { rows.push(JSON.parse(l)); } catch (e) { /* skip torn line */ }
      }
      return rows;
    } catch (e) { /* next candidate */ }
  }
  return [];
}

function readJsonlCandidates(files) {
  for (const p of files) {
    try {
      const rows = [];
      for (const l of fs.readFileSync(p, "utf8").split("\n")) {
        if (!l.trim()) continue;
        try { rows.push(JSON.parse(l)); } catch (e) { /* skip torn line */ }
      }
      return rows;
    } catch (e) { /* next candidate */ }
  }
  return [];
}
// Core demand store (feeds the demand stream events).
const DEMANDS_FILES = ["/root/brain/consolidate/core/demands.jsonl", "/root/brain/repo/core/demands.jsonl"];
function readDemandRows() { return readJsonlCandidates(DEMANDS_FILES); }
// Outward-window step artefact (scripts/window-pull.mjs onStep sink).
const WINDOW_STEPS_FILES = ["/root/brain/consolidate/.brain/window-steps.jsonl", "/root/brain/.brain/window-steps.jsonl"];
function readWindowSteps() { return readJsonlCandidates(WINDOW_STEPS_FILES); }

// KB feed artefact readers (design section 7). Candidate lists follow the
// window-pulls pattern: the consolidate clone is the live working tree, the
// repo clone is the fallback. First readable artefact wins; none -> null.
const LAST_MERGE_FILES = ["/root/brain/consolidate/.brain/last-merge.json", "/root/brain/repo/.brain/last-merge.json"];
function readLastMergeRaw() {
  for (const p of LAST_MERGE_FILES) {
    try { const d = JSON.parse(fs.readFileSync(p, "utf8")); if (d && typeof d === "object") return d; } catch (e) { /* next candidate */ }
  }
  return null;
}
const HEALTH_LEARN_FILES = ["/root/brain/consolidate/.brain/health-learn.json", "/root/brain/repo/.brain/health-learn.json"];
function readHealthLearnRaw() {
  for (const p of HEALTH_LEARN_FILES) {
    try { const d = JSON.parse(fs.readFileSync(p, "utf8")); if (d && typeof d === "object") return d; } catch (e) { /* next candidate */ }
  }
  return null;
}
// Serves the system-refinement tile registry from the box checkout at request time.
const DEV_PROGRESS_FILES = ["/root/brain/consolidate/portal/dev-progress.json", "/root/brain/repo/portal/dev-progress.json"];
function readDevProgressRaw(files) {
  const list = Array.isArray(files) ? files : DEV_PROGRESS_FILES;
  for (const p of list) {
    try { const d = JSON.parse(fs.readFileSync(p, "utf8")); if (d && typeof d === "object" && !Array.isArray(d)) return d; } catch (e) { /* next candidate */ }
  }
  return null;
}
const REJECTED_DIRS = ["/root/brain/consolidate/inbox/rejected", "/root/brain/repo/inbox/rejected"];
function readRejectedPile() {
  for (const dir of REJECTED_DIRS) {
    try { return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).length; } catch (e) { /* next candidate */ }
  }
  return null;
}
// The ask log is the backend's own log (portalAskLog writes one portal-ask
// JSON line per answered/refused ask). Tail-read like the watchdog probe.
const ASK_LOG_TAIL_BYTES = 256 * 1024;
function readAskLogTail() {
  try {
    const st = fs.statSync(LOG);
    const len = Math.min(ASK_LOG_TAIL_BYTES, st.size);
    const fd = fs.openSync(LOG, "r");
    try { const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); return buf.toString("utf8"); }
    finally { fs.closeSync(fd); }
  } catch (e) { return ""; }
}
// The brain-core activity log (the awake loop's own record, ACTIVITY):
// tail-read the same way; parseActivityLog keeps only its council and
// promotion lines for the event stream.
const ACTIVITY_TAIL_BYTES = 256 * 1024;
function readActivityTail() {
  try {
    const st = fs.statSync(ACTIVITY);
    const len = Math.min(ACTIVITY_TAIL_BYTES, st.size);
    const fd = fs.openSync(ACTIVITY, "r");
    try { const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, st.size - len); return buf.toString("utf8"); }
    finally { fs.closeSync(fd); }
  } catch (e) { return ""; }
}

function liveState() {
  const b = readBeat();
  const a = readActivity();
  const d = readDemands(); const q = readQueue(); const s = readSkills(); const c = readCore();
  const questions = readQuestions();
  const st = { beat: b || a.beat, awake_cycle: readAwakeCycle(), facts: liveFactsCache.facts, facts_source: liveFactsCache.source, inbox: readInboxCount(a.inbox), ts: a.ts, twin: "offline",
           sync: readSync(), graph_hash: graphHashNow(), rev: currentState ? currentState.rev : null,
           demands_open: d.open, demands_top: d.top,
           queue_depth: q.depth, skills_permanent: s.permanent, skills_total: s.total,
           core_size: c.core_size, promotions_total: c.promotions_total,
           throughput_1h: readThroughput().throughput_1h,
           promotions_pending: c.promotions_pending, avg_confidence: c.avg_confidence,
           consolidation_today_min: readConsolidation().today_min,
           time_votes_pending: readTimeVotes(),
            hunger: questions, confidence_nodes: readConfidenceNodes(),
           window: buildWindowBlock({ enabled: readWindowFlag(), pulls: readWindowPulls(), questions, steps: readWindowSteps(), now: Date.now() }),
           ...(eventsCache.ready ? { activity: eventsCache.events } : {}),
           health: readHealth() }; // fs-based + probe cache; services/ci stay null/absent until probes land
  // Refresh trigger state (design section 7 GPU line): the set difference from
  // the async cache plus the RUNS tail date, computed by buildTrainingBlock.
  const runsTail = readRunsTail();
  const training = buildTrainingBlock({ currentIds: kbTrainingCache.currentIds, baselineIds: kbTrainingCache.baselineIds, lastRunAt: runsTail ? runsTail.dateISO : null });
  if (training) st.training = training;
  return st;
}

// ---------- Event hub: compose, hash-gate, broadcast ----------
// SSE clients live here (the stream route and every broadcaster use this set).
const clients = new Set();
const SSE_MAX_CLIENTS = 20;
let currentState = null;
let lastBroadcastHash = null;
let lastBroadcastBeat = null;
let lastBroadcastAwake = null;
// Time-derived fields never count toward change detection; rev itself is excluded (circular).
const HASH_EXCLUDE = ["throughput_1h", "consolidation_today_min", "rev"];
function stateHash(st) {
  const copy = { ...st };
  for (const k of HASH_EXCLUDE) delete copy[k];
  // sync.at changes only on real relay contact (a genuine event worth a broadcast) and sync.state only on
  // idle/waiting transitions; sync.words/dial are derived from at + now and must not feed change detection.
  if (st.sync && typeof st.sync === "object") {
    copy.sync = { v: st.sync.v, at: st.sync.at, state: st.sync.state };
  }
  // health carries ages, loads and uptimes; only its discrete fields count toward change detection.
  if (st.health) {
    const hs = healthSig(st.health);
    // KB feed blocks: discrete sigs only (event times, counts, corpus stamp) —
    // the same pattern as the window block below; timings and mtimes ride along.
    if (st.health.merge) hs.merge = { at: st.health.merge.at, merged: st.health.merge.merged, rejected: st.health.merge.rejected, duplicates: st.health.merge.duplicates, facts: st.health.merge.facts ?? null };
    if (st.health.gate) hs.gate = { rejected_last_run: st.health.gate.rejected_last_run ?? null, pile: st.health.gate.pile ?? null };
    if (st.health.semantic) hs.semantic = { rows: st.health.semantic.rows, facts: st.health.semantic.facts, stamp: st.health.semantic.stamp };
    if (st.health.ask) hs.ask = { last_at: st.health.ask.last_at, today: st.health.ask.today };
    if (st.health.processes) hs.processes = { total: st.health.processes.total, last_at: st.health.processes.last_at };
    copy.health = hs;
  }
  // training: a fact-count difference and a computed outer date — both discrete.
  if (st.training) copy.training = { facts_since_refresh: st.training.facts_since_refresh ?? null, next_outer_date: st.training.next_outer_date ?? null };
  // window: only the discrete state counts (pull text/times ride along without forcing broadcasts).
  if (st.window) copy.window = { enabled: st.window.enabled, state: st.window.state, questions_open: st.window.questions_open, pulls: st.window.pulls.length + "@" + (st.window.pulls[0] ? st.window.pulls[0].at : "") };
  return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
}
function composeState() {
  const st = liveState();
  st.rev = stateHash(st).slice(0, 12);
  st.bundle_check = bundleCheck;
  return st;
}
function sseBroadcast(name, data) {
  const frame = "event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n";
  for (const c of [...clients]) {
    try { c.write(frame); } catch (e) { clients.delete(c); }
  }
}
function recomposeAndBroadcast() {
  const st = composeState();
  currentState = st;
  const h = stateHash(st);
  if (h === lastBroadcastHash) return;
  const name = (st.beat !== lastBroadcastBeat || st.awake_cycle !== lastBroadcastAwake) ? "beat" : "state";
  lastBroadcastHash = h;
  lastBroadcastBeat = st.beat;
  lastBroadcastAwake = st.awake_cycle;
  sseBroadcast(name, st);
  log("broadcast " + name + " rev=" + st.rev + " beat=" + st.beat + " clients=" + clients.size);
}
let recomposeTimer = null;
function scheduleRecompose() {
  if (recomposeTimer) return;
  recomposeTimer = setTimeout(() => {
    recomposeTimer = null;
    try { recomposeAndBroadcast(); } catch (e) {}
  }, 250);
}

// ---------- Brain Room API ----------
function readBrain() {
  const out = { core_entries: [], hunger: [], nodes: [], promotions_pending: 0,
                questions: [], recent_promotions: [], core_size: 0, avg_confidence: 0 };
  try {
    const text = fs.readFileSync(CORE_MD, "utf8");
    const chunks = text.split(/^## /m).slice(1);
    for (const c of chunks) {
      const title = c.split("\n")[0].trim();
      const body = c.split("\n").slice(1).join("\n").trim();
      if (/^CORE-\d+/.test(title)) out.core_entries.push({ id: title.split(" —")[0], title, body: body.slice(0, 600) });
      else if (/^HUNGER/i.test(title)) {
        out.hunger = body.split("\n").filter(l => /^\d+\.\s/.test(l)).map(l => l.replace(/^\d+\.\s*/, "").replace(/^\d+\.\s*/, "").trim()).filter(l => l.length > 10).slice(0, 8);
      }
    }
    out.core_size = out.core_entries.length;
  } catch (e) {}
  try {
    const conf = JSON.parse(fs.readFileSync(CONF_JSON, "utf8"));
    const nodes = conf.nodes || {};
    let sum = 0, n = 0;
    for (const id of Object.keys(nodes)) {
      const nd = nodes[id];
      out.nodes.push({ id, label: (nd.label || nd.essence || id).slice(0, 140),
                       confidence: nd.score || 0, status: nd.status || "raw" });
      sum += nd.score || 0; n++;
    }
    out.avg_confidence = n ? Math.round(sum / n * 100) / 100 : 0;
    out.nodes.sort((a, b) => b.confidence - a.confidence);
  } catch (e) {}
  try {
    const ptext = fs.readFileSync(PROMO_MD, "utf8");
    out.promotions_pending = ptext.split("## PROP-").filter(b => /status: AWAITING-VERDICTS/.test(b)).length;
  } catch (e) {}
  try {
    out.questions = fs.readFileSync(Q_MD, "utf8").split("\n")
      .filter(l => /^\d+\.\s/.test(l.trim())).map(l => l.replace(/^\d+\.\s*/, "").trim()).filter(l => l.length > 10).slice(0, 8);
  } catch (e) {}
  try {
    const lines = fs.readFileSync(ACTIVITY, "utf8").trim().split("\n").slice(-40);
    for (const l of lines) {
      try { const e2 = JSON.parse(l);
        if (e2.kind === "promotion" || e2.kind === "council")
          out.recent_promotions.push({ t: e2.t, kind: e2.kind, label: (e2.label || "").slice(0, 160) });
      } catch (e2) {}
    }
    out.recent_promotions = out.recent_promotions.slice(-8);
  } catch (e) {}
  return out;
}

function relevantNodes(question, nodes, k) {
  const toks = question.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3);
  const stop = new Set(["what","when","where","which","who","whom","this","that","with","from","have","has","had","were","been","will","would","there","their","about","your"]);
  const scored = nodes.map(nd => {
    const hay = (nd.id + " " + nd.label).toLowerCase();
    let s = nd.confidence;
    for (const t of toks) { if (stop.has(t)) continue; if (hay.includes(t)) s += 0.5; }
    return { nd, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, k).map(x => x.nd);
}

function pickThinker() {
  try {
    const c = fs.readFileSync(AUTH_CACHE, "utf8").trim().split("\n")[0];
    if (c === "yes") return "claude";
  } catch (e) {}
  return "localmind";
}

function think(prompt, cb) {
  const thinker = pickThinker();
  const args = thinker === "claude" ? ["-p", prompt, "--model", "sonnet", "--max-turns", "1"]
                                    : [prompt];
  const bin = thinker === "claude" ? "claude" : "/root/brain/backend/localmind.sh";
  const env = Object.assign({}, process.env, thinker === "claude" ? {} : { LOCALMIND_TOKENS: "220" });
  execFile(bin, args, { timeout: 55000, maxBuffer: 64 * 1024, env }, (err, stdout, stderr) => {
    if (err) return cb(err);
    cb(null, String(stdout || "").trim().slice(0, 1200), thinker);
  });
}

function logConv(q, a, sources, thinker) {
  const line = "## " + new Date().toISOString() + "\nQ: " + q.slice(0, 300) +
               "\nA (" + thinker + "): " + a.slice(0, 800) +
               "\nSources: " + sources.join(", ") + "\n\n";
  try { fs.appendFileSync(CONV_MD, line); } catch (e) {}
}

const askLimits = new Map();
function readBody(req, cb) {
  let body = "";
  req.on("data", c => { body += c; if (body.length > 8192) req.destroy(); });
  req.on("end", () => { try { cb(null, JSON.parse(body || "{}")); } catch (e) { cb(e); } });
}

// S4 brain bar: POST /api/portal-ask. The portal page is public, so this
// route calls the ask module's handleAsk directly (same module instance as
// /api/ask: shared in-flight mutex and per-IP gate). It carries no ask-auth
// credential of any kind and never reads the allow file, and it always asks
// with seat=false and no filing hints, so the seat and filing paths are
// unreachable from here. Gate: tailnet reach + the exact-origin allowlist.
const PORTAL_ORIGINS = process.env.PORTAL_ORIGINS ? process.env.PORTAL_ORIGINS.split(",") : ["http://127.0.0.1:4173"];
const MSP_LOCAL_ORIGINS = new Set([
  "http://127.0.0.1:4173",
  "http://localhost:4173",
  ...PORTAL_ORIGINS.map((o) => o.trim()).filter(Boolean)
]);
function mspCorsOrigin(req) {
  const o = String(req.headers.origin || "").trim();
  return o && MSP_LOCAL_ORIGINS.has(o) ? o : null;
}
function mspCorsHeaders(req) {
  const o = mspCorsOrigin(req);
  return o ? { "Access-Control-Allow-Origin": o, "Vary": "Origin" } : { "Vary": "Origin" };
}
const PORTAL_ASK_GAP_MS = 10000;
const PORTAL_ASK_DAILY_CAP = 200;
const portalAskLast = new Map();
let portalAskDaily = { day: "", n: 0 };
function portalAskDailyPass() {
  const d = new Date();
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  if (portalAskDaily.day !== day) portalAskDaily = { day, n: 0 };
  if (portalAskDaily.n >= PORTAL_ASK_DAILY_CAP) return false;
  portalAskDaily.n++;
  return true;
}

// Vercel link: server-side portal auth. The auth file (BRAIN_AUTH_FILE) holds
// {"verifier":{salt,hash},"token_secret"}. No usable file -> authEnabled is
// false and every gate below is skipped (legacy tailnet-only rollout mode).
const AUTH_RETRY_MS = 5000;
let authState = null;
let authCheckedAt = 0;
function loadAuth() {
  if (authState) return authState;
  const now = Date.now();
  if (now - authCheckedAt < AUTH_RETRY_MS) return null;
  authCheckedAt = now;
  try {
    const d = JSON.parse(fs.readFileSync(process.env.BRAIN_AUTH_FILE || "/root/brain/backend/auth.env", "utf8"));
    if (d && d.verifier && typeof d.verifier.salt === "string" && typeof d.verifier.hash === "string"
      && typeof d.token_secret === "string" && d.token_secret) authState = d;
  } catch (e) {}
  return authState;
}
const authEnabled = () => !!loadAuth();
// Bearer header; the SSE stream (EventSource cannot set headers) also takes ?t=.
function requireAuth(req, allowQuery) {
  const a = loadAuth();
  if (!a) return true;
  let tok = "";
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
  if (m) tok = m[1];
  else if (allowQuery) {
    try { tok = new URL(req.url, "http://x").searchParams.get("t") || ""; } catch (e) {}
  }
  return verifyToken(tok, a.token_secret, Date.now()).ok;
}
// Exact-match CORS echo: only an allowlisted Origin is ever reflected.
const corsEcho = (req) => (PORTAL_ORIGINS.includes(req.headers.origin) ? req.headers.origin : null);
const isLocalDirect = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)
  && req.headers["x-forwarded-for"] === undefined;
function denyUnauthorized(req, res) {
  return portalReply(res, 401, { error: "unauthorized" }, corsEcho(req));
}

const AUTH_MAX_FAILS = 5;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const authFails = new Map();
function authFailsFor(ip, now) {
  const recent = (authFails.get(ip) || []).filter((t) => now - t < AUTH_WINDOW_MS);
  if (recent.length) authFails.set(ip, recent); else authFails.delete(ip);
  return recent;
}
function portalAuth(req, res) {
  const origin = req.headers.origin;
  if (origin !== undefined && !PORTAL_ORIGINS.includes(origin)) return portalReply(res, 403, { error: "forbidden" }, null);
  const echo = origin === undefined ? null : origin;
  if (req.method === "OPTIONS") {
    return portalReply(res, 204, null, echo, { "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
  }
  if (req.method !== "POST") return portalReply(res, 405, { error: "method_not_allowed" }, echo, { "Allow": "POST, OPTIONS" });
  if (String(req.headers["content-type"] || "").trim().toLowerCase() !== "application/json") {
    return portalReply(res, 400, { error: "bad_request", note: "Content-Type must be application/json" }, echo);
  }
  const chunks = []; let size = 0; let tooBig = false;
  req.on("data", (c) => { size += c.length; if (size > 2048) tooBig = true; else chunks.push(c); });
  req.on("end", () => {
    const bad = (note) => portalReply(res, 400, { error: "bad_request", note }, echo);
    if (tooBig) return bad("body too large");
    let data = null;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
    if (!data || typeof data !== "object" || Array.isArray(data)) return bad("body must be a JSON object");
    const v = validateAuthBody(data);
    if (!v.ok) return bad(v.note);
    const a = loadAuth();
    if (!a) return portalReply(res, 503, { error: "auth_unprovisioned" }, echo);
    const ip = req.socket.remoteAddress;
    const now = Date.now();
    if (authFailsFor(ip, now).length >= AUTH_MAX_FAILS) {
      log("portal-auth locked_out");
      return portalReply(res, 429, { error: "locked_out" }, echo);
    }
    if (!verifyPassword(v.password, a.verifier)) {
      authFails.set(ip, authFailsFor(ip, now).concat(now));
      log("portal-auth unauthorized");
      return portalReply(res, 401, { error: "unauthorized" }, echo);
    }
    authFails.delete(ip);
    const token = issueToken(a.token_secret, now);
    const exp = verifyToken(token, a.token_secret, now).exp;
    log("portal-auth ok");
    const out = { token, exp };
    if (v.device) out.device_token = issueDeviceToken(a.token_secret, a.verifier, now);
    return portalReply(res, 200, out, echo);
  });
}
const DEVICE_AUTH_MAX_FAILS = 20;
const deviceAuthFails = new Map();
function deviceAuthFailsFor(ip, now) {
  const recent = (deviceAuthFails.get(ip) || []).filter((t) => now - t < AUTH_WINDOW_MS);
  if (recent.length) deviceAuthFails.set(ip, recent); else deviceAuthFails.delete(ip);
  return recent;
}
function portalAuthDevice(req, res) {
  const origin = req.headers.origin;
  if (origin !== undefined && !PORTAL_ORIGINS.includes(origin)) return portalReply(res, 403, { error: "forbidden" }, null);
  const echo = origin === undefined ? null : origin;
  if (req.method === "OPTIONS") {
    return portalReply(res, 204, null, echo, { "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
  }
  if (req.method !== "POST") return portalReply(res, 405, { error: "method_not_allowed" }, echo, { "Allow": "POST, OPTIONS" });
  if (String(req.headers["content-type"] || "").trim().toLowerCase() !== "application/json") {
    return portalReply(res, 400, { error: "bad_request", note: "Content-Type must be application/json" }, echo);
  }
  const chunks = []; let size = 0; let tooBig = false;
  req.on("data", (c) => { size += c.length; if (size > 2048) tooBig = true; else chunks.push(c); });
  req.on("end", () => {
    const bad = (note) => portalReply(res, 400, { error: "bad_request", note }, echo);
    if (tooBig) return bad("body too large");
    let data = null;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
    if (!data || typeof data !== "object" || Array.isArray(data)) return bad("body must be a JSON object");
    const keys = Object.keys(data);
    if (keys.length !== 1 || keys[0] !== "device_token") return bad("body must be exactly {device_token}");
    if (typeof data.device_token !== "string" || data.device_token.length > 512) return bad("device_token must be a string of at most 512 characters");
    const a = loadAuth();
    if (!a) return portalReply(res, 503, { error: "auth_unprovisioned" }, echo);
    const ip = req.socket.remoteAddress;
    const now = Date.now();
    if (deviceAuthFailsFor(ip, now).length >= DEVICE_AUTH_MAX_FAILS) {
      log("portal-auth-device locked_out");
      return portalReply(res, 429, { error: "locked_out" }, echo);
    }
    const r = verifyDeviceToken(data.device_token, a.token_secret, a.verifier, now, { windowOpen: windowOpen() });
    if (!r.ok) {
      if (r.reason === "signature") deviceAuthFails.set(ip, deviceAuthFailsFor(ip, now).concat(now));
      log("portal-auth-device unauthorized");
      return portalReply(res, 401, { error: "unauthorized" }, echo);
    }
    const token = issueToken(a.token_secret, now);
    log("portal-auth-device ok");
    return portalReply(res, 200, { token, exp: verifyToken(token, a.token_secret, now).exp }, echo);
  });
}
// Gate-off window: the mint route exists only while the flag AND the dead-man
// date (BRAIN_GATE_OFF_UNTIL, epoch ms) say so; unset/invalid UNTIL = closed.
function windowOpen() {
  return process.env.BRAIN_GATE_OFF === "1" && Number.isFinite(Number(process.env.BRAIN_GATE_OFF_UNTIL))
    && Date.now() < Number(process.env.BRAIN_GATE_OFF_UNTIL);
}
const WINDOW_MINT_GAP_MS = 10000;
const WINDOW_MINT_HOURLY_CAP = 60;
const windowMintLast = new Map();
let windowMints = [];
function portalWindowSession(req, res) {
  const origin = req.headers.origin;
  if (origin !== undefined && !PORTAL_ORIGINS.includes(origin)) return portalReply(res, 403, { error: "forbidden" }, null);
  const echo = origin === undefined ? null : origin;
  if (req.method === "OPTIONS") {
    return portalReply(res, 204, null, echo, { "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
  }
  if (req.method !== "POST") return portalReply(res, 405, { error: "method_not_allowed" }, echo, { "Allow": "POST, OPTIONS" });
  if (String(req.headers["content-type"] || "").trim().toLowerCase() !== "application/json") {
    return portalReply(res, 400, { error: "bad_request", note: "Content-Type must be application/json" }, echo);
  }
  const chunks = []; let size = 0; let tooBig = false;
  req.on("data", (c) => { size += c.length; if (size > 256) tooBig = true; else chunks.push(c); });
  req.on("end", () => {
    const bad = (note) => portalReply(res, 400, { error: "bad_request", note }, echo);
    if (tooBig) return bad("body too large");
    let data = null;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 0) return bad("body must be exactly {}");
    const a = loadAuth();
    if (!a) return portalReply(res, 503, { error: "auth_unprovisioned" }, echo);
    const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
    const key = xff.length ? xff[xff.length - 1] : req.socket.remoteAddress;
    const now = Date.now();
    for (const [k, t] of windowMintLast) if (now - t > WINDOW_MINT_GAP_MS) windowMintLast.delete(k);
    windowMints = windowMints.filter((t) => now - t < 60 * 60 * 1000);
    if (now - (windowMintLast.get(key) || 0) < WINDOW_MINT_GAP_MS || windowMints.length >= WINDOW_MINT_HOURLY_CAP) {
      log("portal-window-session rate_limited");
      return portalReply(res, 429, { error: "rate_limited" }, echo);
    }
    windowMintLast.set(key, now);
    windowMints.push(now);
    const token = issueWindowToken(a.token_secret, a.verifier, now);
    const exp = verifyDeviceToken(token, a.token_secret, a.verifier, now, { windowOpen: true }).exp;
    log("portal-window-session ok");
    return portalReply(res, 200, { device_token: token, exp }, echo);
  });
}
function portalReply(res, status, body, origin, extra) {
  const h = Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin" }, extra || {});
  if (origin) h["Access-Control-Allow-Origin"] = origin;
  res.writeHead(status, h);
  res.end(body === null ? undefined : JSON.stringify(body));
}
function portalAskLog(request_id, thinker, citation_count, status, refusal_reason, timings) {
  log("portal-ask " + JSON.stringify(buildAskLogPayload({ request_id: request_id || null, thinker: thinker || null,
    citation_count: citation_count || 0, status, refusal_reason: refusal_reason || null, timings: timings || null })));
}
// Portal ask may only show answers from the local model or from the
// deterministic self-state path (date, time, beat, counts, greeting:
// answered from live state, no thinker involved). Any other thinker
// label on a 200 (e.g. 'seat') stays blocked by the guard below.
function portalThinkerAllowed(thinker) {
  return thinker === "localmind" || thinker === "self_state";
}

// Ask change actions: the brain bar proposes, this route executes once, with the
// same write-token gate as /api/msp/dump. Body: {"token":"act-..."} or {"token":"act-...","cancel":true}.
function portalAskConfirm(req, res) {
  if (req.method !== "OPTIONS" && !requireAuth(req)) return denyUnauthorized(req, res);
  const origin = req.headers.origin;
  if (origin !== undefined && !PORTAL_ORIGINS.includes(origin)) return portalReply(res, 403, { error: "forbidden" }, null);
  const echo = origin === undefined ? null : origin;
  if (req.method === "OPTIONS") {
    return portalReply(res, 204, null, echo, { "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Msp-Write-Token", "Access-Control-Max-Age": "600" });
  }
  if (req.method !== "POST") return portalReply(res, 405, { error: "method_not_allowed" }, echo, { "Allow": "POST, OPTIONS" });
  const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
  if (!authCheck.ok) return portalReply(res, 401, { error: authCheck.error }, echo);
  const chunks = []; let size = 0;
  req.on("data", (c) => { size += c.length; if (size <= 2048) chunks.push(c); });
  req.on("end", async () => {
    let data = null;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
    if (size > 2048 || !data || typeof data.token !== "string") return portalReply(res, 400, { error: "bad_request" }, echo);
    try {
      const out = await handleAskConfirm({ token: data.token, cancel: data.cancel === true });
      if (out.ok && !data.cancel) {
        mspEventBus.emit("msp.dump", { source: "ask-confirm", entityId: out.dumpId || "ask-confirm", action: "ask_confirm" });
      }
      return portalReply(res, out.status || 200, out, echo);
    } catch (e) {
      return portalReply(res, 500, { error: "confirm_internal" }, echo);
    }
  });
}
function portalAsk(req, res) {
  if (req.method !== "OPTIONS" && !requireAuth(req)) return denyUnauthorized(req, res); // preflights carry no credentials
  const origin = req.headers.origin;
  if (origin !== undefined && !PORTAL_ORIGINS.includes(origin)) return portalReply(res, 403, { error: "forbidden" }, null);
  const echo = origin === undefined ? null : origin;
  if (req.method === "OPTIONS") {
    return portalReply(res, 204, null, echo, { "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Max-Age": "600" });
  }
  if (req.method !== "POST") return portalReply(res, 405, { error: "method_not_allowed" }, echo, { "Allow": "POST, OPTIONS" });
  if (String(req.headers["content-type"] || "").trim().toLowerCase() !== "application/json") {
    return portalReply(res, 400, { error: "bad_request", note: "Content-Type must be application/json" }, echo);
  }
  const chunks = []; let size = 0; let tooBig = false;
  req.on("data", (c) => { size += c.length; if (size > 32768) tooBig = true; else chunks.push(c); });
  req.on("end", async () => {
    const bad = (note) => {
      portalAskLog(null, null, 0, 400, "bad_request");
      return portalReply(res, 400, { error: "bad_request", note }, echo);
    };
    if (tooBig) return bad("body too large");
    let data = null;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
    const v = validateAskBody(data);
    if (!v.ok) return bad(v.note);
    const { question, quote } = v;
    const ip = req.socket.remoteAddress;
    const now = Date.now();
    for (const [k, t] of portalAskLast) if (now - t > PORTAL_ASK_GAP_MS) portalAskLast.delete(k);
    if (now - (portalAskLast.get(ip) || 0) < PORTAL_ASK_GAP_MS) {
      portalAskLog(null, null, 0, 429, "rate_limited");
      return portalReply(res, 429, { refusal_reason: "rate_limited", note: "One question per 10 seconds, please." }, echo);
    }
    if (authEnabled() && !portalAskDailyPass()) {
      portalAskLog(null, null, 0, 429, "daily_cap");
      return portalReply(res, 429, { refusal_reason: "daily_cap", note: "The daily question limit has been reached. Try again tomorrow." }, echo);
    }
    portalAskLast.set(ip, now);
    try {
      const r = await handleAsk({ question, quote, seatRequested: false, filingHints: undefined, ip, pulseFirst: true }, boxConfig());
      if (r.status === 200 && !portalThinkerAllowed(r.thinker)) {
        portalAskLog(r.request_id, r.thinker, 0, 502, "thinker_unavailable");
        return portalReply(res, 502, { refusal_reason: "thinker_unavailable", note: "The brain's local model was not the one that answered, so nothing is shown.",
          request_id: r.request_id, contract_version: r.contract_version }, echo);
      }
      if (r.status === 200) {
        const cites = Array.isArray(r.citations) ? r.citations : [];
        const hits = (r.retrieval_debug && Array.isArray(r.retrieval_debug.hits)) ? r.retrieval_debug.hits : [];
        portalAskLog(r.request_id, r.thinker, cites.length, 200, null, r.timings);
        return portalReply(res, 200, {
          answer: r.answer,
          intent: r.intent,
          citations: cites.map((c) => ({ fid: c.fid, confidence: c.confidence, snippet: c.snippet })),
          retrieval_debug: { hits: hits.map((h) => ({ fid: h.fid, score: h.score, confidence: h.confidence })), history_turns: (r.retrieval_debug && r.retrieval_debug.history_turns) || 0 },
          thinker: r.thinker,
          warnings: Array.isArray(r.warnings) ? r.warnings : [],
          timings: r.timings ?? null,
          request_id: r.request_id,
          contract_version: r.contract_version,
          ...(r.pending_action ? { pending_action: r.pending_action } : {})
        }, echo);
      }
      const reason = String(r.refusal_reason || r.error || "ask_failed").slice(0, 64);
      portalAskLog(r.request_id, null, 0, r.status, reason);
      return portalReply(res, r.status, { refusal_reason: reason, note: typeof r.note === "string" ? r.note : undefined,
        request_id: r.request_id, contract_version: r.contract_version }, echo);
    } catch (e) {
      portalAskLog(null, null, 0, 500, "ask_internal");
      return portalReply(res, 500, { refusal_reason: "ask_internal", note: "The brain hit an internal problem." }, echo);
    }
  });
}

// H1 history catch-up: diff the served history head against the consolidate
// clone's portal/graph.json at serve time. Cached by (base mtime, graph blob).
const CATCHUP_CLONE = "/root/brain/consolidate";
let catchupCache = null;
function gitOut(args) {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", CATCHUP_CLONE, ...args], { timeout: 5000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => err ? reject(err) : resolve(stdout));
  });
}
async function historyCatchupLine(baseBuf) {
  const mtime = fs.statSync("/root/brain/backend/graph-history.jsonl").mtimeMs;
  const blob = (await gitOut(["rev-parse", "origin/master:portal/graph.json"])).trim();
  if (catchupCache && catchupCache.mtime === mtime && catchupCache.blob === blob) return catchupCache.line;
  const { computeCatchupRow } = await import("./history-catchup.mjs");
  const graph = JSON.parse(fs.readFileSync(CATCHUP_CLONE + "/portal/graph.json", "utf8"));
  const rows = baseBuf.toString("utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const row = computeCatchupRow(rows, graph, blob);
  const line = row ? JSON.stringify(row) + "\n" : "";
  catchupCache = { mtime, blob, line };
  return line;
}

const server = http.createServer((req, res) => {
  let path = "/";
  try { path = new URL(req.url, "http://x").pathname; } catch (e) {}
  const isMspPath = path.startsWith("/api/msp/") || path.startsWith("/api/doc/") || path.startsWith("/api/screen-hands/") || path.startsWith("/api/box/") || path.startsWith("/api/kb/") || path.startsWith("/api/graph/") || path.startsWith("/api/totp/") || path.startsWith("/api/outward/") || path.startsWith("/api/v2/") || path.startsWith("/api/training/") || path === "/api/settings";
  const reqStartMs = isMspPath ? Date.now() : 0;
  const reqId = isMspPath ? makeRequestId(req.headers["x-request-id"]) : "";
  if (isMspPath) {
    res.on("finish", () => {
      const line = formatMspAccessLog({
        requestId: reqId,
        method: req.method,
        pathname: path,
        status: res.statusCode,
        durationMs: Date.now() - reqStartMs
      });
      console.log(line);
      log(line);
    });
  }
  if (path === "/api/portal-ask-confirm") return portalAskConfirm(req, res);
  if (path === "/api/portal-ask") return portalAsk(req, res); // S4: before the generic OPTIONS block
  if (path === "/api/auth") return portalAuth(req, res);
  if (path === "/api/auth/device") return portalAuthDevice(req, res);
  if (path === "/api/window-session" && windowOpen()) return portalWindowSession(req, res);
  if (req.method === "OPTIONS") {
    // Scoped CORS for /api/msp/*: local orb origin only, never wildcard '*'.
    if (path.startsWith("/api/msp/") || path.startsWith("/api/doc/") || path.startsWith("/api/screen-hands/") || path.startsWith("/api/box/") || path.startsWith("/api/kb/") || path.startsWith("/api/graph/") || path.startsWith("/api/totp/") || path.startsWith("/api/outward/") || path.startsWith("/api/v2/") || path.startsWith("/api/training/") || path === "/api/settings") {
      const origin = mspCorsOrigin(req);
      if (!origin) {
        res.writeHead(403, mspSecurityHeaders(reqId, { "Content-Type": "application/json", "Vary": "Origin" }));
        return res.end(JSON.stringify({ ok: false, status: 403, error: "origin_not_allowed" }));
      }
      res.writeHead(204, mspSecurityHeaders(reqId, {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, x-msp-write-token",
        "Vary": "Origin"
      }));
      return res.end();
    }
    // Auth on: exact-match echo only. Auth off: legacy wildcard.
    const h = { "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization", "Vary": "Origin" };
    if (!authEnabled()) h["Access-Control-Allow-Origin"] = "*";
    else if (corsEcho(req)) h["Access-Control-Allow-Origin"] = corsEcho(req);
    res.writeHead(204, h);
    return res.end();
  }
  // Catch-all gate: with auth on, every route needs a token. Only the box's own
  // direct loopback callers are exempt; X-Forwarded-For means the Serve/Funnel proxy.
  if (authEnabled() && !isLocalDirect(req) && !requireAuth(req, path === "/api/stream" || path === "/stream")) return denyUnauthorized(req, res);
  const liveRoute = path === "/api/live-state" || path === "/live-state" || path === "/api/stream" || path === "/stream"
    || path === "/api/graph-history.jsonl" || path === "/graph-history.jsonl"
    || path === "/api/graph-delta" || path === "/graph-delta" || path === "/api/graph" || path === "/graph"
    || path === "/api/facts" || path === "/facts" || path === "/api/census" || path === "/census"
    || path === "/api/msp/staleness" || path === "/api/msp/questions" || path === "/api/msp/answer" || path === "/api/msp/changelog" || path === "/api/msp/summary" || path === "/api/msp/graph" || path === "/api/msp/records" || path === "/api/msp/health" || path === "/api/msp/export" || path === "/api/msp/import" || path === "/api/msp/meta" || path === "/api/msp/search" || path === "/api/msp/ask" || path === "/api/msp/dump" || path === "/api/msp/dumps" || path === "/api/msp/sync" || path === "/api/msp/updates" || path === "/api/msp/stream" || path === "/api/msp/events" || path.startsWith("/api/msp/records/") || path.startsWith("/api/doc/") || path.startsWith("/api/screen-hands/") || path.startsWith("/api/box/") || path.startsWith("/api/kb/") || path.startsWith("/api/graph/") || path.startsWith("/api/totp/") || path.startsWith("/api/outward/") || path.startsWith("/api/v2/") || path.startsWith("/api/training/") || path === "/api/settings"
    || path === "/api/dev-progress" || path === "/dev-progress"
    || path === "/api/graph-history" || path === "/graph-history";
  if (liveRoute && !requireAuth(req, path === "/api/stream" || path === "/stream")) return denyUnauthorized(req, res);
  // Gated routes echo an allowlisted Origin when auth is on; wildcard only in legacy mode.
  // /api/msp/* is ALWAYS scoped to local orb origins (never wildcard '*') + security headers.
  const acao = authEnabled() ? corsEcho(req) : "*";
  const corsH = isMspPath
    ? mspSecurityHeaders(reqId, mspCorsHeaders(req))
    : (acao ? { "Access-Control-Allow-Origin": acao, "Vary": "Origin" } : { "Vary": "Origin" });
  if (path === "/api/live-state" || path === "/live-state") {
    refreshLiveFacts().then(() => {
      res.writeHead(200, Object.assign({ "Content-Type": "application/json" }, corsH));
      res.end(JSON.stringify(composeState()));
    });
  } else if (path === "/api/stream" || path === "/stream") {
    if (clients.size >= SSE_MAX_CLIENTS) {
      res.writeHead(503, { "Content-Type": "text/plain", "Retry-After": "5" });
      return res.end("too many streams");
    }
    res.writeHead(200, Object.assign({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    }, corsH));
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    const drop = () => { clients.delete(res); };
    req.on("close", drop);
    res.on("error", drop);
    try {
      // First frame = full current state, so a reconnecting page converges at once.
      res.write("retry: 3000\n\n");
      res.write("event: state\ndata: " + JSON.stringify(composeState()) + "\n\n");
      clients.add(res);
    } catch (e) { drop(); }
  } else if (path === "/api/dev-progress" || path === "/dev-progress") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    // Serve-time read of the box's live tree (the mirror fetchMaster keeps
    // current), like /api/graph: a registry flip shows at the next
    // heartbeat, not the next publish or the next nightly clone pull.
    // The clone working files (readDevProgressRaw) are the fallback only.
    fetchMaster().then(() => showMaster("portal/dev-progress.json")).then((buf) => {
      let dev = null;
      if (buf) {
        try { const d = JSON.parse(buf.toString("utf8")); if (d && typeof d === "object" && !Array.isArray(d)) dev = d; } catch (e) { /* fall through to the file fallback */ }
      }
      if (!dev) dev = readDevProgressRaw();
      if (!dev) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "dev-progress unavailable" }));
      }
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(dev));
    });
  } else if (path === "/api/graph-delta" || path === "/graph-delta") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    const hdr = Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH);
    let from = "";
    try { from = new URL(req.url, "http://x").searchParams.get("from") || ""; } catch (e) {}
    const cur = graphSnapshots.length ? graphSnapshots[graphSnapshots.length - 1] : null;
    let body;
    if (!cur) body = { resync: true, hash: null };
    else if (from && from === cur.hash) body = { base_hash: from, hash: cur.hash, added_nodes: [], updated_nodes: [], removed_ids: [], added_edges: [], removed_edge_keys: [] };
    else {
      const base = from ? graphSnapshots.find((s) => s.hash === from) : null;
      body = base ? { base_hash: from, hash: cur.hash, ...diffGraph(base, cur) } : { resync: true, hash: cur.hash };
    }
    res.writeHead(200, hdr);
    res.end(JSON.stringify(body));
  } else if (path === "/api/graph" || path === "/graph") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    // Serve-time refresh of the live tree, so the graph body is the box's current graph, never a published file.
    fetchMaster().then(() => showMaster("portal/graph.json")).then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "graph unavailable" }));
      }
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(buf);
    });
  } else if (path === "/api/facts" || path === "/facts") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "facts unavailable" }));
      }
      try {
        const g = JSON.parse(buf.toString("utf8"));
        const sp = new URL(req.url, "http://x").searchParams;
        const q = (sp.get("q") || "").trim().toLowerCase();
        const client = (sp.get("client") || "").trim().toLowerCase();
        let facts = [];
        for (const n of (g.nodes || [])) {
          for (const f of (n.facts || [])) {
            facts.push({ id: f.id, nodeId: n.id, nodeLabel: n.label, domain: n.domain, date: f.date, label: f.label, text: f.text });
          }
        }
        if (client) facts = facts.filter((f) => f.nodeId.toLowerCase().includes(client) || f.nodeLabel.toLowerCase().includes(client));
        if (q) facts = facts.filter((f) => f.text.toLowerCase().includes(q) || f.nodeLabel.toLowerCase().includes(q));
        res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify({ source: "synthetic-msp", count: facts.length, facts }));
      } catch (e) {
        res.writeHead(500, Object.assign({ "Content-Type": "application/json" }, corsH));
        res.end(JSON.stringify({ error: "facts parse failed" }));
      }
    });
  } else if (path === "/api/census" || path === "/census") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    showMaster("portal/census.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "census unavailable" }));
      }
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(buf);
    });
  } else if (path === "/api/msp/staleness") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const windowDays = Math.max(1, Number(sp.get("windowDays")) || DEFAULT_WINDOW_DAYS);
      const asOf = sp.get("asOf") || undefined;
      const out = runStalenessCheck({ graph: JSON.parse(buf.toString("utf8")), stateFile: SYNTHETIC_STATE_FILE, windowDays, asOf });
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/questions") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const windowDays = Math.max(1, Number(sp.get("windowDays")) || DEFAULT_WINDOW_DAYS);
      const asOf = sp.get("asOf") || undefined;
      const limit = Number(sp.get("limit")) || DEFAULT_QUESTIONS_LIMIT;
      const out = generateMissingInfoQuestions({ graph: JSON.parse(buf.toString("utf8")), stateFile: SYNTHETIC_STATE_FILE, windowDays, asOf, limit });
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/summary") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const windowDays = Math.max(1, Number(sp.get("windowDays")) || DEFAULT_WINDOW_DAYS);
      const asOf = sp.get("asOf") || undefined;
      const out = getSyntheticSummary({ graph: JSON.parse(buf.toString("utf8")), stateFile: SYNTHETIC_STATE_FILE, changelogFile: SYNTHETIC_CHANGELOG_FILE, windowDays, asOf });
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/graph") {
    if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "application/json", "Allow": "GET" }); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const out = buildSyntheticOrbGraph({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
        asOf: sp.has("asOf") ? sp.get("asOf") : undefined
      });
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/records") {
    if (req.method === "GET") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) {
          res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
        }
        const sp = new URL(req.url, "http://x").searchParams;
        const out = listSyntheticRecords({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          state: sp.has("state") ? sp.get("state") : undefined,
          q: sp.has("q") ? sp.get("q") : undefined,
          sort: sp.has("sort") ? sp.get("sort") : undefined,
          limit: sp.has("limit") ? sp.get("limit") : undefined,
          offset: sp.has("offset") ? sp.get("offset") : undefined,
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        });
        res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify(out));
      });
    } else if (req.method === "POST") {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) {
        res.writeHead(401, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 401, error: authCheck.error }));
      }
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const MAX_BODY_BYTES = 16384;
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          tooLarge = true;
          res.writeHead(413, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          res.end(JSON.stringify({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES }));
          req.resume();
        } else {
          chunks.push(c);
        }
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          res.writeHead(400, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 400, error: "invalid JSON body" }));
        }
        showMaster("portal/graph.json").then((buf) => {
          if (!buf) {
            res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
            return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
          }
          const sp = new URL(req.url, "http://x").searchParams;
          const out = createSyntheticRecord({
            graph: JSON.parse(buf.toString("utf8")),
            stateFile: SYNTHETIC_STATE_FILE,
            changelogFile: SYNTHETIC_CHANGELOG_FILE,
            body: data,
            windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
            asOf: sp.has("asOf") ? sp.get("asOf") : undefined
          });
          if (out.ok) mspEventBus.emit("msp.create", { entityId: out.clientId, action: "create", summary: out.summary });
          res.writeHead(out.status || 201, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          res.end(JSON.stringify(out));
        });
      });
    } else {
      res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET, POST" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" }));
    }
  } else if (path === "/api/msp/health") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const out = getSyntheticHealth({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        version: APP_VERSION,
        commit: APP_COMMIT
      });
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/export") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const out = exportSyntheticSnapshot({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        changelogFile: SYNTHETIC_CHANGELOG_FILE
      });
      res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/import") {
    if (req.method !== "POST") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "POST" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
    if (!authCheck.ok) {
      res.writeHead(401, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 401, error: authCheck.error }));
    }
    const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
    if (!rl.ok) {
      res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
    }
    const MAX_IMPORT_BYTES = 262144;
    const chunks = []; let size = 0; let tooLarge = false;
    req.on("data", (c) => {
      if (tooLarge) return;
      size += c.length;
      if (size > MAX_IMPORT_BYTES) {
        tooLarge = true;
        res.writeHead(413, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_IMPORT_BYTES }));
        req.resume();
      } else {
        chunks.push(c);
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      let data = null;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        res.writeHead(400, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 400, error: "invalid JSON body" }));
      }
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) {
          res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
        }
        const sp = new URL(req.url, "http://x").searchParams;
        const out = importSyntheticSnapshot({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          snapshot: data,
          windowDays: Math.max(1, Number(sp.get("windowDays")) || DEFAULT_WINDOW_DAYS),
          asOf: sp.get("asOf") || undefined
        });
        if (out.ok) mspEventBus.emit("msp.import", { action: "import", summary: out.afterSummary });
        res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify(out));
      });
    });
  } else if (path === "/api/msp/meta") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const out = getSyntheticMeta({
        graph: JSON.parse(buf.toString("utf8")),
        graphRawBuffer: buf,
        stateFile: SYNTHETIC_STATE_FILE,
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
        asOf: sp.has("asOf") ? sp.get("asOf") : undefined
      });
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/search") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const out = searchSyntheticRecords({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        q: sp.has("q") ? sp.get("q") : "",
        limit: sp.has("limit") ? sp.get("limit") : undefined,
        windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
        asOf: sp.has("asOf") ? sp.get("asOf") : undefined
      });
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/ask") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const qStr = sp.has("q") ? sp.get("q") : "";
      // A change request is only proposed here; it is saved by /api/portal-ask-confirm.
      const proposedAction = planAskAction(qStr);
      if (proposedAction) {
        res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: true, status: 200, mode: "deterministic-no-llm", intent: "propose_change",
          answer: proposedAction.summary + " Nothing is saved until you confirm.", pending_action: proposedAction, matches: [], totalMatches: 0 }));
      }
      const out = askSyntheticRecords({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        q: qStr,
        limit: sp.has("limit") ? sp.get("limit") : undefined,
        windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
        asOf: sp.has("asOf") ? sp.get("asOf") : undefined
      });
      // A structured MSP answer (aggregate/ordinal, compare, relation, ...)
      // counts as matched even when no record rows matched: otherwise the
      // documentation fallback below replaces a real computed answer with
      // generic doc hits (seen live: "sixth city by devices" -> 117 docs).
      const mspMatched = Boolean(
        (Array.isArray(out.matchedRecords) && out.matchedRecords.length > 0)
        || Number(out.matchedCount) > 0
        || (Array.isArray(out.matches) && out.matches.length > 0)
        || out.aggregate || out.compare || out.clientRelation || out.connections
        || out.targetFilter || out.termFilter || out.siblingClients
        || out.personClients || out.rosterExclusion || out.profileFilter
        || out.metricSuperlative || out.clientFootprint
      );
      const isMspStatusQuery = /\b(stale|fresh|missing|overdue|outdated|which\s+clients?|how\s+many\s+clients?|open\s+questions?|needs?\s+attention)\b/i.test(qStr);
      if (out.ok) {
        // 1) Retrieve ingested dump notes matching the query (always checked so dumped notes are immediately retrievable)
        const dumpOut = searchSyntheticDumps({ dumpsFile: SYNTHETIC_DUMPS_FILE, q: qStr, limit: 5 });
        if (dumpOut.ok && dumpOut.results.length > 0) {
          out.dumpMatches = dumpOut.results;
          out.dumpMatchCount = dumpOut.total;
          const topDump = dumpOut.results[0];
          const dumpSnippet = `Ingested dump ${topDump.dumpId}${topDump.title ? ` (${topDump.title})` : ""}: ${topDump.text}`;
          if (!mspMatched) {
            out.answer = dumpSnippet;
            out.source = "msp+dumps";
          } else if (!String(out.answer || "").includes(topDump.dumpId)) {
            out.answer = `${out.answer} ${dumpSnippet}`;
          }
        }
        // 2) Retrieve documentation-core matches (skip broad doc fallback on MSP status queries)
        if (!isMspStatusQuery) {
          const docOut = askDocCore({ storeFile: DOC_STORE_FILE, q: qStr, limit: 5 });
          if (docOut.ok && docOut.totalMatches > 0) {
            out.docMatches = docOut.matches;
            out.docMatchCount = docOut.totalMatches;
            if (!mspMatched && (!dumpOut.ok || dumpOut.results.length === 0)) {
              out.answer = docOut.answer;
              out.source = "msp+doc-core";
            }
          }
        }
      }
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path.startsWith("/api/msp/records/")) {
    const rawId = decodeURIComponent(path.slice("/api/msp/records/".length));
    if (!rawId || rawId.includes("/")) {
      res.writeHead(400, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 400, error: "invalid record id" }));
    }
    const sp = new URL(req.url, "http://x").searchParams;
    const windowDays = sp.has("windowDays") ? sp.get("windowDays") : undefined;
    const asOf = sp.has("asOf") ? sp.get("asOf") : undefined;
    if (req.method === "GET") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) {
          res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
        }
        const out = getSyntheticRecord({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          clientId: rawId,
          windowDays,
          asOf
        });
        if (out.ok) mspEventBus.emit("msp.patch", { entityId: out.clientId, action: "patch", summary: out.summary });
        res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify(out));
      });
    } else if (req.method === "PATCH") {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) {
        res.writeHead(401, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 401, error: authCheck.error }));
      }
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const MAX_BODY_BYTES = 16384;
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          tooLarge = true;
          res.writeHead(413, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          res.end(JSON.stringify({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES }));
          req.resume();
        } else {
          chunks.push(c);
        }
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          res.writeHead(400, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 400, error: "invalid JSON body" }));
        }
        showMaster("portal/graph.json").then((buf) => {
          if (!buf) {
            res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
            return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
          }
          const out = patchSyntheticRecord({
            graph: JSON.parse(buf.toString("utf8")),
            stateFile: SYNTHETIC_STATE_FILE,
            changelogFile: SYNTHETIC_CHANGELOG_FILE,
            clientId: rawId,
            patch: data,
            windowDays,
            asOf
          });
          res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          res.end(JSON.stringify(out));
        });
      });
    } else {
      res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET, PATCH" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" }));
    }
  } else if (path === "/api/msp/stream") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    const sp = new URL(req.url, "http://x").searchParams;
    const sinceParam = sp.get("since") || req.headers["last-event-id"] || "0";
    res.writeHead(200, Object.assign({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive"
    }, corsH));
    const unsub = mspEventBus.subscribe(res, { lastEventId: Number(sinceParam) || 0 });
    const pulseTimer = setInterval(() => {
      try {
        res.write(`id: ${mspEventBus.seq}\nevent: core.pulse\ndata: ${JSON.stringify({ id: mspEventBus.seq, type: "core.pulse", at: new Date().toISOString(), source: "synthetic-msp-copy" })}\n\n`);
      } catch {
        clearInterval(pulseTimer);
        unsub();
      }
    }, 25000);
    pulseTimer.unref();
    req.on("close", () => { clearInterval(pulseTimer); unsub(); });
  } else if (path === "/api/msp/events") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    const sp = new URL(req.url, "http://x").searchParams;
    const out = mspEventBus.snapshot({ since: sp.get("since") || 0, limit: sp.get("limit") || 50 });
    res.writeHead(200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
    res.end(JSON.stringify(out));
  } else if (path.startsWith("/api/box/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    if ((path === "/api/box/status" || path === "/api/box/health") && req.method === "GET") {
      showMaster("portal/graph.json").then(async (buf) => {
        const localHealth = buf ? getSyntheticHealth({ graph: JSON.parse(buf.toString("utf8")), stateFile: SYNTHETIC_STATE_FILE, version: APP_VERSION, commit: APP_COMMIT }) : null;
        const out = await probeBoxHealth({ localHealth });
        sendJson(out);
      });
      return;
    }
    if (path === "/api/box/roundtrip" && req.method === "POST") {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      showMaster("portal/graph.json").then(async (buf) => {
        const localSummary = buf ? getSyntheticSummary({ graph: JSON.parse(buf.toString("utf8")), stateFile: SYNTHETIC_STATE_FILE, changelogFile: SYNTHETIC_CHANGELOG_FILE }) : null;
        const out = await runBoxSyntheticRoundTrip({ localSummary });
        sendJson(out);
      });
      return;
    }
    return sendJson({ ok: false, status: 404, error: "unknown_box_route" });
  } else if (path.startsWith("/api/screen-hands/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    const withWriteGuard = (handler) => {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const MAX_BODY_BYTES = 16384;
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          tooLarge = true;
          sendJson({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES });
          req.resume();
        } else {
          chunks.push(c);
        }
      });
      req.on("end", async () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        }
        sendJson(await handler(data));
      });
    };

    const sp = new URL(req.url, "http://x").searchParams;
    const parts = path.slice("/api/screen-hands/".length).split("/").map((p) => decodeURIComponent(p));

    if (parts[0] === "procedures" && parts.length === 1) {
      if (req.method === "GET") return sendJson(listProcedures({ storeFile: SCREEN_HANDS_PROCEDURES_FILE }));
      if (req.method === "POST") return withWriteGuard((body) => saveProcedure({ storeFile: SCREEN_HANDS_PROCEDURES_FILE, body }));
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "procedures" && parts.length === 2) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson(getProcedure({ storeFile: SCREEN_HANDS_PROCEDURES_FILE, procedureId: parts[1] }));
    }
    if (parts[0] === "audit" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson(readScreenHandsAudit({ auditFile: SCREEN_HANDS_AUDIT_FILE, limit: sp.has("limit") ? sp.get("limit") : undefined }));
    }
    if (parts[0] === "inspect" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      inspectAccessibilityTree({
        windowTitle: sp.get("windowTitle") || "",
        maxDepth: Math.min(4, Math.max(1, Number(sp.get("maxDepth")) || 1)),
        maxElements: Math.min(80, Math.max(1, Number(sp.get("maxElements")) || 25)),
        auditFile: SCREEN_HANDS_AUDIT_FILE
      }).then(sendJson);
      return;
    }
    if (parts[0] === "snapshot" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      snapshotAccessibilityTree({
        windowTitle: sp.get("windowTitle") || "",
        maxDepth: Math.min(4, Math.max(1, Number(sp.get("maxDepth")) || 2)),
        maxElements: Math.min(80, Math.max(1, Number(sp.get("maxElements")) || 40)),
        auditFile: SCREEN_HANDS_AUDIT_FILE
      }).then(sendJson);
      return;
    }
    if (parts[0] === "export" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      const payload = {
        exportedAt: new Date().toISOString(),
        procedures: listProcedures({ storeFile: SCREEN_HANDS_PROCEDURES_FILE }).procedures,
        audit: readScreenHandsAudit({ auditFile: SCREEN_HANDS_AUDIT_FILE, limit: 100 }).entries
      };
      res.writeHead(200, Object.assign({
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="screen-hands-procedures.json"',
        "Cache-Control": "no-store"
      }, corsH));
      return res.end(JSON.stringify(payload, null, 2) + "\n");
    }
    if (parts[0] === "instant" && parts.length === 1) {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard(async (body) => {
        const out = await runInstantCommand({
          auditFile: SCREEN_HANDS_AUDIT_FILE,
          command: body.command || body.op,
          target: body.target,
          value: body.value,
          windowTitle: body.windowTitle || "",
          dryRun: body.dryRun !== false,
          background: body.background !== false,
          approvedRisks: Array.isArray(body.approvedRisks) ? body.approvedRisks : []
        });
        if (out.ok) mspEventBus.emit("screen_hands.instant", { action: body.command || body.op, meta: { dryRun: out.dryRun } });
        return out;
      });
    }
    if (parts[0] === "replay" && parts.length === 1) {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard(async (body) => {
        const out = await replayProcedure({
          storeFile: SCREEN_HANDS_PROCEDURES_FILE,
          auditFile: SCREEN_HANDS_AUDIT_FILE,
          procedureId: body.procedureId,
          params: body.params || {},
          dryRun: body.dryRun !== false,
          approvedRisks: Array.isArray(body.approvedRisks) ? body.approvedRisks : [],
          onStep: (ev) => {
            mspEventBus.emit("screen_hands.step", { source: "screen-hands", entityId: body.procedureId, action: ev.phase, meta: ev });
          }
        });
        if (out.ok) mspEventBus.emit("screen_hands.replay", { entityId: body.procedureId, action: "replay", meta: { dryRun: out.dryRun } });
        return out;
      });
    }
    if (parts[0] === "sessions" && parts.length === 1) {
      if (req.method === "GET") return sendJson(listRecordingSessions({ sessionsFile: SCREEN_HANDS_SESSIONS_FILE }));
      if (req.method === "POST") return withWriteGuard((body) => {
        const out = startRecordingSession({ sessionsFile: SCREEN_HANDS_SESSIONS_FILE, body });
        if (out.ok) mspEventBus.emit("screen_hands.session_started", { entityId: out.sessionId, action: "session_start" });
        return out;
      });
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "sessions" && parts.length === 3 && parts[2] === "steps") {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard((body) => appendSessionStep({ sessionsFile: SCREEN_HANDS_SESSIONS_FILE, sessionId: parts[1], body }));
    }
    if (parts[0] === "sessions" && parts.length === 3 && parts[2] === "promote") {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard((body) => {
        const out = promoteSessionToProcedure({ sessionsFile: SCREEN_HANDS_SESSIONS_FILE, storeFile: SCREEN_HANDS_PROCEDURES_FILE, sessionId: parts[1], body });
        if (out.ok) mspEventBus.emit("screen_hands.session_promoted", { entityId: out.procedureId, action: "session_promote", meta: { sessionId: parts[1] } });
        return out;
      });
    }
    return sendJson({ ok: false, status: 404, error: "unknown_screen_hands_route" });
  } else if (path === "/api/settings") {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    if (req.method === "GET") return sendJson(getSettings({ settingsFile: SETTINGS_FILE }));
    if (req.method === "PATCH") {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > 4096) { tooLarge = true; sendJson({ ok: false, status: 413, error: "payload_too_large" }); req.resume(); }
        else chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
        if (!data || typeof data !== "object" || Array.isArray(data)) return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        const out = patchSettings({ settingsFile: SETTINGS_FILE, body: data });
        if (out.ok) mspEventBus.emit("settings.updated", { source: "settings-store", action: "patch_settings" });
        sendJson(out);
      });
      return;
    }
    return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
  } else if (path.startsWith("/api/training/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    const withWriteGuard = (handler) => {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > 16384) { tooLarge = true; sendJson({ ok: false, status: 413, error: "payload_too_large" }); req.resume(); }
        else chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = {};
        if (chunks.length > 0) {
          try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return sendJson({ ok: false, status: 400, error: "invalid JSON body" }); }
        }
        sendJson(handler(data));
      });
    };
    const factsCount = v2Store.getCounts().facts || 0;
    if (path === "/api/training/status" && req.method === "GET") {
      return sendJson(getTrainingStatus({ stateFile: TRAINING_STATE_FILE, currentFactsCount: factsCount }));
    }
    if (path === "/api/training/chunks" && req.method === "GET") {
      return sendJson(listTrainingChunks());
    }
    if (path === "/api/training/runs" && req.method === "POST") {
      return withWriteGuard((body) => {
        const out = recordTrainingRun({ stateFile: TRAINING_STATE_FILE, body, currentFactsCount: factsCount });
        if (out.ok) mspEventBus.emit("training.run_recorded", { source: "training-lane", entityId: out.runId, action: "run" });
        return out;
      });
    }
    if (path === "/api/training/gate" && req.method === "POST") {
      return withWriteGuard((body) => {
        const out = runTrainingGate({ stateFile: TRAINING_STATE_FILE, body });
        if (out.ok) mspEventBus.emit(out.pass ? "training.gate_passed" : "training.gate_failed", { source: "training-lane", entityId: out.promotedTag || "discarded", action: "gate" });
        return out;
      });
    }
    if (path === "/api/training/rollback" && req.method === "POST") {
      return withWriteGuard((body) => {
        const out = rollbackTrainingAdapter({ stateFile: TRAINING_STATE_FILE, reason: body.reason });
        if (out.ok) mspEventBus.emit("training.rollback", { source: "training-lane", entityId: out.activeTag, action: "rollback" });
        return out;
      });
    }
    return sendJson({ ok: false, status: 404, error: "unknown_training_route" });
  } else if (path.startsWith("/api/v2/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    const sp = new URL(req.url, "http://x").searchParams;
    if (path === "/api/v2/stream") {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      res.writeHead(200, Object.assign({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-store",
        "Connection": "keep-alive"
      }, corsH));
      const unsub = v2Store.subscribeSse(res);
      const hb = setInterval(() => {
        try { res.write(`event: heartbeat\ndata: ${JSON.stringify({ last_seq: v2Store.state.lastSeq, at: new Date().toISOString() })}\n\n`); } catch {}
      }, 25000);
      req.on("close", () => { clearInterval(hb); unsub(); });
      return;
    }
    if (path === "/api/v2/counts" && req.method === "GET") {
      const baseCounts = v2Store.getCounts();
      const ver = getDocVerificationSummary({ storeFile: DOC_STORE_FILE, limit: 0 });
      return sendJson({
        ...baseCounts,
        verification: {
          total: ver.total,
          verified: ver.verified,
          reviewed: ver.reviewed,
          draft: ver.draft,
          stale: ver.stale,
          verifiedPct: ver.verifiedPct
        }
      });
    }
    if (path === "/api/v2/graph" && req.method === "GET") return sendJson(v2Store.getGraph(sp.get("asOf")));
    if (path === "/api/v2/registry" && req.method === "GET") return sendJson(v2Store.getRegistry());
    if (path === "/api/v2/timeline" && req.method === "GET") return sendJson(v2Store.getTimeline());
    if (path === "/api/v2/health" && req.method === "GET") return sendJson(v2Store.getHealth());
    if (path === "/api/v2/search" && req.method === "GET") return sendJson(v2Store.search({ q: sp.get("q") || "", limit: sp.get("limit") || 12 }));
    if (path === "/api/v2/path" && req.method === "GET") return sendJson(v2Store.findPath({ from: sp.get("from"), to: sp.get("to") }));
    if (path.startsWith("/api/v2/entity/") && req.method === "GET") {
      const entityId = decodeURIComponent(path.slice("/api/v2/entity/".length));
      return sendJson(v2Store.getEntity(entityId));
    }
    if (path === "/api/v2/events" && req.method === "GET") {
      return sendJson(v2Store.readFrom({ from: sp.get("from") || 1, limit: sp.get("limit") || 100 }));
    }
    if (path === "/api/v2/classify" && req.method === "POST") {
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > 16384) { tooLarge = true; sendJson({ ok: false, status: 413, error: "payload_too_large" }); req.resume(); }
        else chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
        if (!data || typeof data !== "object" || Array.isArray(data)) return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        sendJson(v2Store.classify({ text: data.text, explicitType: data.explicitType || null }));
      });
      return;
    }
    if (path === "/api/v2/events" && req.method === "POST") {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > 65536) { tooLarge = true; sendJson({ ok: false, status: 413, error: "payload_too_large" }); req.resume(); }
        else chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
        if (!data || typeof data !== "object") return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        const events = Array.isArray(data) ? data : (Array.isArray(data.events) ? data.events : [data]);
        const out = v2Store.appendEvents(events, { actor: data.actor || "api" });
        if (out.ok) mspEventBus.emit("v2.events_appended", { source: "events-store", action: "append", meta: { appended: out.appended, last_seq: out.last_seq } });
        sendJson(out);
      });
      return;
    }
    return sendJson({ ok: false, status: 404, error: "unknown_v2_route" });
  } else if (path.startsWith("/api/kb/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    const sp = new URL(req.url, "http://x").searchParams;
    if (path === "/api/kb/metrics") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        sendJson(getKbMetrics({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          dumpsFile: SYNTHETIC_DUMPS_FILE,
          docStoreFile: DOC_STORE_FILE,
          proceduresFile: SCREEN_HANDS_PROCEDURES_FILE,
          auditFile: SCREEN_HANDS_AUDIT_FILE,
          v2Counts: v2Store.getCounts(),
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : DEFAULT_WINDOW_DAYS,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        }));
      });
      return;
    }
    if (path === "/api/kb/feed") {
      return sendJson(getKbFeed({
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        dumpsFile: SYNTHETIC_DUMPS_FILE,
        docStoreFile: DOC_STORE_FILE,
        auditFile: SCREEN_HANDS_AUDIT_FILE,
        limit: sp.has("limit") ? sp.get("limit") : undefined
      }));
    }
    if (path === "/api/kb/board") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        sendJson(getKbBoard({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          dumpsFile: SYNTHETIC_DUMPS_FILE,
          docStoreFile: DOC_STORE_FILE,
          proceduresFile: SCREEN_HANDS_PROCEDURES_FILE,
          auditFile: SCREEN_HANDS_AUDIT_FILE,
          outwardLogFile: OUTWARD_LOG_FILE,
          v2Counts: v2Store.getCounts(),
          range: sp.has("range") ? sp.get("range") : "21",
          beat: kbBeatCounter,
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : DEFAULT_WINDOW_DAYS,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        }));
      });
      return;
    }
    if (path === "/api/kb/lifecycle") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        sendJson(getKbLifecycle({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          dumpsFile: SYNTHETIC_DUMPS_FILE,
          docStoreFile: DOC_STORE_FILE,
          auditFile: SCREEN_HANDS_AUDIT_FILE,
          outwardLogFile: OUTWARD_LOG_FILE,
          v2Counts: v2Store.getCounts(),
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : DEFAULT_WINDOW_DAYS,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        }));
      });
      return;
    }
    if (path === "/api/kb/facts") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        sendJson(getKbFacts({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          docStoreFile: DOC_STORE_FILE,
          proceduresFile: SCREEN_HANDS_PROCEDURES_FILE,
          v2Counts: v2Store.getCounts(),
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : DEFAULT_WINDOW_DAYS,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        }));
      });
      return;
    }
    if (path === "/api/kb/activity") {
      return sendJson(getKbActivity({
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        dumpsFile: SYNTHETIC_DUMPS_FILE,
        docStoreFile: DOC_STORE_FILE,
        auditFile: SCREEN_HANDS_AUDIT_FILE,
        days: sp.has("days") ? sp.get("days") : 14
      }));
    }
    if (path === "/api/kb/standing") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        sendJson(getKbStanding({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          docStoreFile: DOC_STORE_FILE,
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : DEFAULT_WINDOW_DAYS,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        }));
      });
      return;
    }
    if (path === "/api/kb/build") {
      return sendJson(getKbBuild());
    }
    if (path.startsWith("/api/kb/stage/") && path.endsWith("/events")) {
      const stageId = decodeURIComponent(path.slice("/api/kb/stage/".length, -"/events".length));
      return sendJson(getKbStageEvents({
        stageId,
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        dumpsFile: SYNTHETIC_DUMPS_FILE,
        docStoreFile: DOC_STORE_FILE,
        auditFile: SCREEN_HANDS_AUDIT_FILE,
        outwardLogFile: OUTWARD_LOG_FILE,
        limit: sp.has("limit") ? sp.get("limit") : 10
      }));
    }
    if (path === "/api/kb/growth") {
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        sendJson(getKbGrowthExtended({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          dumpsFile: SYNTHETIC_DUMPS_FILE,
          docStoreFile: DOC_STORE_FILE,
          proceduresFile: SCREEN_HANDS_PROCEDURES_FILE,
          range: sp.has("range") ? sp.get("range") : "21",
          days: sp.has("days") ? sp.get("days") : undefined
        }));
      });
      return;
    }
    if (path === "/api/kb/growth/replay") {
      return sendJson(getKbGrowthReplay({
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        dumpsFile: SYNTHETIC_DUMPS_FILE,
        docStoreFile: DOC_STORE_FILE,
        auditFile: SCREEN_HANDS_AUDIT_FILE,
        limit: sp.has("limit") ? sp.get("limit") : undefined,
        sinceBeat: sp.has("sinceBeat") ? sp.get("sinceBeat") : 0
      }));
    }
    if (path === "/api/kb/processes") {
      return sendJson(getKbProcesses({
        startedAtMs: SERVER_BOOT_MS,
        watchdogLogFile: WATCHDOG_LOG_FILE,
        commit: APP_COMMIT,
        sseClients: clients.size
      }));
    }
    return sendJson({ ok: false, status: 404, error: "unknown_kb_route" });
  } else if (path.startsWith("/api/graph/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    const sp = new URL(req.url, "http://x").searchParams;
    if ((path === "/api/graph/unified" && req.method === "GET") || (path === "/api/graph/rebuild" && req.method === "POST")) {
      if (req.method === "POST") {
        const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
        if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      }
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) return sendJson({ ok: false, status: 503, error: "synthetic graph unavailable" });
        const incRev = sp.get("includeRevisions") === "true" || sp.get("includeRevisions") === "1";
        const out = buildUnifiedBrainGraph({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          docStoreFile: DOC_STORE_FILE,
          proceduresFile: SCREEN_HANDS_PROCEDURES_FILE,
          v2Counts: v2Store.getCounts(),
          includeRevisions: incRev,
          windowDays: sp.has("windowDays") ? sp.get("windowDays") : DEFAULT_WINDOW_DAYS,
          asOf: sp.has("asOf") ? sp.get("asOf") : undefined
        });
        if (req.method === "POST" && out.ok) {
          mspEventBus.emit("graph.rebuilt", { source: "unified-graph-builder", action: "rebuild", meta: { nodeCount: out.nodeCount, edgeCount: out.edgeCount, fingerprint: out.fingerprint } });
        }
        sendJson(out);
      });
      return;
    }
    return sendJson({ ok: false, status: 404, error: "unknown_graph_route" });
  } else if (path.startsWith("/api/totp/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    const withWriteGuard = (handler) => {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const MAX_BODY_BYTES = 4096;
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          tooLarge = true;
          sendJson({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES });
          req.resume();
        } else chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
        if (!data || typeof data !== "object" || Array.isArray(data)) return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        sendJson(handler(data));
      });
    };
    const sp = new URL(req.url, "http://x").searchParams;
    const parts = path.slice("/api/totp/".length).split("/").map((p) => decodeURIComponent(p));
    if (parts[0] === "entries" && parts.length === 1) {
      if (req.method === "GET") return sendJson(listTotpEntries({ vaultFile: TOTP_VAULT_FILE, orgId: sp.get("orgId") || null }));
      if (req.method === "POST") return withWriteGuard((body) => registerTotpEntry({ vaultFile: TOTP_VAULT_FILE, body }));
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "entries" && parts.length === 3 && parts[2] === "code") {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson(generateTotpCode({ vaultFile: TOTP_VAULT_FILE, totpId: parts[1] }));
    }
    if (parts[0] === "entries" && parts.length === 2 && req.method === "DELETE") {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      return sendJson(deleteTotpEntry({ vaultFile: TOTP_VAULT_FILE, totpId: parts[1] }));
    }
    return sendJson({ ok: false, status: 404, error: "unknown_totp_route" });
  } else if (path.startsWith("/api/outward/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    if (path === "/api/outward/status" && req.method === "GET") {
      return sendJson(getOutwardStatus({ logFile: OUTWARD_LOG_FILE }));
    }
    if (path === "/api/outward/check" && req.method === "POST") {
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > 4096) { tooLarge = true; sendJson({ ok: false, status: 413, error: "payload_too_large" }); req.resume(); }
        else chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
        if (!data || typeof data !== "object" || Array.isArray(data)) return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        const cfg = loadSettings(SETTINGS_FILE);
        const out = runOutwardCheck({ logFile: OUTWARD_LOG_FILE, body: data, enabled: cfg.outwardWindowEnabled });
        mspEventBus.emit(out.ok ? "outward.check" : "outward.blocked", { source: "outward-window", action: out.ok ? "check" : "blocked" });
        sendJson(out);
      });
      return;
    }
    return sendJson({ ok: false, status: 404, error: "unknown_outward_route" });
  } else if (path.startsWith("/api/doc/")) {
    const sendJson = (out) => {
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    };
    const withWriteGuard = (handler) => {
      const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
      if (!authCheck.ok) return sendJson({ ok: false, status: 401, error: authCheck.error });
      const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
      if (!rl.ok) {
        res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
      }
      const MAX_BODY_BYTES = 16384;
      const chunks = []; let size = 0; let tooLarge = false;
      req.on("data", (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          tooLarge = true;
          sendJson({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES });
          req.resume();
        } else {
          chunks.push(c);
        }
      });
      req.on("end", () => {
        if (tooLarge) return;
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          return sendJson({ ok: false, status: 400, error: "invalid JSON body" });
        }
        sendJson(handler(data));
      });
    };

    const sp = new URL(req.url, "http://x").searchParams;
    const parts = path.slice("/api/doc/".length).split("/").map((p) => decodeURIComponent(p));

    if (parts[0] === "templates" && parts.length === 1) {
      if (req.method === "GET") return sendJson(listTemplates({ storeFile: DOC_STORE_FILE, level: sp.get("level") || undefined, condition: sp.get("condition") || undefined, category: sp.get("category") || undefined }));
      if (req.method === "POST") return withWriteGuard((body) => createTemplate({ storeFile: DOC_STORE_FILE, body }));
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "onboard" && parts[1] === "questions" && parts.length === 2) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson({ ok: true, status: 200, source: "msp-doc-core", questions: ONBOARDING_QUESTIONS });
    }
    if (parts[0] === "onboard" && parts[1] === "preview" && parts.length === 2) {
      if (req.method === "GET") {
        const sitesParam = sp.get("sites");
        const tplParam = sp.get("templateIds");
        return sendJson(previewOnboardClient({
          storeFile: DOC_STORE_FILE,
          body: {
            identityModel: sp.get("identityModel") || "hybrid",
            m365Enabled: sp.has("m365Enabled") ? sp.get("m365Enabled") !== "false" : undefined,
            includeOptional: sp.get("includeOptional") === "true" || sp.get("includeOptional") === "1",
            sites: sitesParam ? sitesParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
            templateIds: tplParam ? tplParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined
          }
        }));
      }
      if (req.method === "POST") {
        return withWriteGuard((body) => previewOnboardClient({ storeFile: DOC_STORE_FILE, body }));
      }
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "export" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      const store = loadDocStore(DOC_STORE_FILE);
      res.writeHead(200, Object.assign({
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="msp-doc-core-export.json"',
        "Cache-Control": "no-store"
      }, corsH));
      return res.end(JSON.stringify({ exportedAt: new Date().toISOString(), ...store }, null, 2) + "\n");
    }
    if (parts[0] === "onboard" && parts.length === 1) {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard((body) => {
        const out = onboardClient({ storeFile: DOC_STORE_FILE, body });
        if (out.ok) mspEventBus.emit("doc.onboard", { source: "msp-doc-core", entityId: out.orgId, action: "onboard", meta: out.created });
        return out;
      });
    }
    if (parts[0] === "ask" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson(askDocCore({ storeFile: DOC_STORE_FILE, q: sp.get("q") || "", orgId: sp.get("orgId") || null, limit: sp.get("limit") || 8 }));
    }
    if (parts[0] === "graph" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      const incRev = sp.get("includeRevisions") === "true" || sp.get("includeRevisions") === "1";
      return sendJson(buildDocBrainGraph({ storeFile: DOC_STORE_FILE, includeRevisions: incRev }));
    }
    if (parts[0] === "orgs" && parts.length === 1) {
      if (req.method === "GET") return sendJson(listOrganizations({ storeFile: DOC_STORE_FILE }));
      if (req.method === "POST") return withWriteGuard((body) => {
        const out = createOrganization({ storeFile: DOC_STORE_FILE, body });
        if (out.ok) mspEventBus.emit("doc.org_created", { source: "msp-doc-core", entityId: out.orgId, action: "create_org" });
        return out;
      });
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "orgs" && parts.length === 2) {
      const orgId = parts[1];
      if (req.method === "GET") return sendJson(getOrganization({ storeFile: DOC_STORE_FILE, orgId }));
      if (req.method === "PATCH") return withWriteGuard((body) => {
        const out = patchOrganization({ storeFile: DOC_STORE_FILE, orgId, body });
        if (out.ok) mspEventBus.emit("doc.org_updated", { source: "msp-doc-core", entityId: orgId, action: "patch_org" });
        return out;
      });
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "orgs" && parts.length === 3) {
      const [, orgId, sub] = parts;
      if (sub === "documents") {
        if (req.method === "GET") return sendJson(listDocuments({ storeFile: DOC_STORE_FILE, orgId, level: sp.get("level") || undefined, domain: sp.get("domain") || undefined, status: sp.get("status") || undefined }));
        if (req.method === "POST") return withWriteGuard((body) => {
          const out = createDocument({ storeFile: DOC_STORE_FILE, orgId, body });
          if (out.ok) mspEventBus.emit("doc.document_created", { source: "msp-doc-core", entityId: out.docId, action: "create_document", meta: { orgId } });
          return out;
        });
      } else if (sub === "passwords") {
        if (req.method === "GET") return sendJson(listPasswords({ storeFile: DOC_STORE_FILE, orgId }));
        if (req.method === "POST") return withWriteGuard((body) => {
          const out = createPasswordPointer({ storeFile: DOC_STORE_FILE, orgId, body });
          if (out.ok) mspEventBus.emit("doc.password_created", { source: "msp-doc-core", entityId: out.pwId, action: "create_password_pointer", meta: { orgId } });
          return out;
        });
      } else if (sub === "configurations") {
        if (req.method === "GET") return sendJson(listConfigurations({ storeFile: DOC_STORE_FILE, orgId }));
        if (req.method === "POST") return withWriteGuard((body) => {
          const out = createConfiguration({ storeFile: DOC_STORE_FILE, orgId, body });
          if (out.ok) mspEventBus.emit("doc.configuration_created", { source: "msp-doc-core", entityId: out.cfgId, action: "create_configuration", meta: { orgId } });
          return out;
        });
      } else if (sub === "menu" && req.method === "GET") {
        return sendJson(getOrganizationMenu({ storeFile: DOC_STORE_FILE, orgId }));
      } else if (sub === "graph" && req.method === "GET") {
        const incRev = sp.get("includeRevisions") === "true" || sp.get("includeRevisions") === "1";
        return sendJson(buildDocBrainGraph({ storeFile: DOC_STORE_FILE, orgId, includeRevisions: incRev }));
      }
      return sendJson({ ok: false, status: 404, error: "unknown_doc_route" });
    }
    if (parts[0] === "orgs" && parts.length === 4 && parts[2] === "templates" && parts[3] === "apply") {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      const orgId = parts[1];
      return withWriteGuard((body) => {
        const out = applyTemplatesToOrg({ storeFile: DOC_STORE_FILE, orgId, body });
        if (out.ok && out.appliedCount > 0) {
          mspEventBus.emit("doc.template_applied", { source: "msp-doc-core", entityId: orgId, action: "apply_templates", meta: { appliedCount: out.appliedCount, skippedCount: out.skippedCount } });
        }
        return out;
      });
    }
    if (parts[0] === "verification" && parts.length === 1) {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson(getDocVerificationSummary({ storeFile: DOC_STORE_FILE, limit: sp.has("limit") ? sp.get("limit") : 50 }));
    }
    if (parts[0] === "documents" && parts.length === 2) {
      const docId = parts[1];
      if (req.method === "GET") return sendJson(getDocument({ storeFile: DOC_STORE_FILE, docId }));
      if (req.method === "PATCH") return withWriteGuard((body) => {
        const out = patchDocument({ storeFile: DOC_STORE_FILE, docId, body });
        if (out.ok) {
          const isVerify = body && String(body.status || "").toLowerCase() === "verified";
          mspEventBus.emit(isVerify ? "doc.document_verified" : "doc.document_updated", {
            source: "msp-doc-core",
            entityId: docId,
            action: isVerify ? "verify_document" : "patch_document",
            meta: out.verification || undefined
          });
        }
        return out;
      });
      return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
    }
    if (parts[0] === "documents" && parts.length === 3 && parts[2] === "verify") {
      if (req.method !== "POST") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      const docId = parts[1];
      return withWriteGuard((body) => {
        const out = verifyDocument({ storeFile: DOC_STORE_FILE, docId, body });
        if (out.ok) {
          mspEventBus.emit("doc.document_verified", {
            source: "msp-doc-core",
            entityId: docId,
            action: "verify_document",
            meta: out.verification || undefined
          });
        }
        return out;
      });
    }
    if (parts[0] === "documents" && parts.length === 3 && parts[2] === "revisions") {
      if (req.method !== "GET") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return sendJson(listDocumentRevisions({ storeFile: DOC_STORE_FILE, docId: parts[1] }));
    }
    if (parts[0] === "passwords" && parts.length === 2) {
      if (req.method !== "PATCH") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard((body) => {
        const out = patchPasswordPointer({ storeFile: DOC_STORE_FILE, pwId: parts[1], body });
        if (out.ok) mspEventBus.emit("doc.password_updated", { source: "msp-doc-core", entityId: parts[1], action: "patch_password_pointer" });
        return out;
      });
    }
    if (parts[0] === "configurations" && parts.length === 2) {
      if (req.method !== "PATCH") return sendJson({ ok: false, status: 405, error: "method_not_allowed" });
      return withWriteGuard((body) => {
        const out = patchConfiguration({ storeFile: DOC_STORE_FILE, cfgId: parts[1], body });
        if (out.ok) mspEventBus.emit("doc.configuration_updated", { source: "msp-doc-core", entityId: parts[1], action: "patch_configuration" });
        return out;
      });
    }
    return sendJson({ ok: false, status: 404, error: "unknown_doc_route" });
  } else if (path === "/api/msp/dump") {
    if (req.method !== "POST") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "POST" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
    if (!authCheck.ok) {
      res.writeHead(401, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 401, error: authCheck.error }));
    }
    const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
    if (!rl.ok) {
      res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
    }
    const MAX_BODY_BYTES = 16384;
    const chunks = []; let size = 0; let tooLarge = false;
    req.on("data", (c) => {
      if (tooLarge) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        res.writeHead(413, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES }));
        req.resume();
      } else {
        chunks.push(c);
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      let data = null;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        res.writeHead(400, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 400, error: "invalid JSON body" }));
      }
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) {
          res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
        }
        const out = submitSyntheticDump({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          dumpsFile: SYNTHETIC_DUMPS_FILE,
          body: data,
          windowDays: data.windowDays !== undefined ? data.windowDays : DEFAULT_WINDOW_DAYS,
          asOf: data.asOf || undefined
        });
        if (out.ok) {
          const cls = v2Store.classify({ text: data.text });
          if (cls.ok) out.classification = { reasons: cls.reasons, proposedEvents: cls.proposedEvents };
          mspEventBus.emit("msp.dump", { entityId: out.dumpId, action: "dump", summary: out.summary, meta: { linkedClients: out.linkedClients, updatedClients: out.updatedClients } });
        }
        res.writeHead(out.status || 201, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify(out));
      });
    });
  } else if (path === "/api/msp/dumps") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    const sp = new URL(req.url, "http://x").searchParams;
    const out = readSyntheticDumps({
      dumpsFile: SYNTHETIC_DUMPS_FILE,
      limit: sp.has("limit") ? sp.get("limit") : undefined
    });
    res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
    res.end(JSON.stringify(out));
  } else if (path === "/api/msp/sync") {
    if (req.method !== "POST") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "POST" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
    if (!authCheck.ok) {
      res.writeHead(401, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 401, error: authCheck.error }));
    }
    const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
    if (!rl.ok) {
      res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
    }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const out = runSyntheticSync({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
        asOf: sp.has("asOf") ? sp.get("asOf") : undefined
      });
      if (out.ok) mspEventBus.emit("msp.sync", { action: "sync", summary: out.summary });
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/updates") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      if (!buf) {
        res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
      }
      const sp = new URL(req.url, "http://x").searchParams;
      const out = getSyntheticUpdates({
        graph: JSON.parse(buf.toString("utf8")),
        stateFile: SYNTHETIC_STATE_FILE,
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        dumpsFile: SYNTHETIC_DUMPS_FILE,
        limit: sp.has("limit") ? sp.get("limit") : undefined,
        windowDays: sp.has("windowDays") ? sp.get("windowDays") : undefined,
        asOf: sp.has("asOf") ? sp.get("asOf") : undefined
      });
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/changelog") {
    if (req.method !== "GET") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "GET" }, corsH)); return res.end(JSON.stringify({ ok: false, status: 405, error: "method_not_allowed" })); }
    showMaster("portal/graph.json").then((buf) => {
      const sp = new URL(req.url, "http://x").searchParams;
      const out = readChangelog({
        changelogFile: SYNTHETIC_CHANGELOG_FILE,
        limit: sp.has("limit") ? sp.get("limit") : undefined,
        graph: buf ? JSON.parse(buf.toString("utf8")) : null,
        stateFile: SYNTHETIC_STATE_FILE,
        windowDays: Math.max(1, Number(sp.get("windowDays")) || DEFAULT_WINDOW_DAYS),
        asOf: sp.get("asOf") || undefined
      });
      res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      res.end(JSON.stringify(out));
    });
  } else if (path === "/api/msp/answer") {
    if (req.method !== "POST") { res.writeHead(405, Object.assign({ "Content-Type": "application/json", "Allow": "POST" }, corsH)); return res.end(JSON.stringify({ error: "method_not_allowed" })); }
    const authCheck = verifyMspWriteToken(req.headers["x-msp-write-token"]);
    if (!authCheck.ok) {
      res.writeHead(401, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 401, error: authCheck.error }));
    }
    const rl = mspWriteLimiter.check(req.socket && req.socket.remoteAddress);
    if (!rl.ok) {
      res.writeHead(429, Object.assign({ "Content-Type": "application/json", "Retry-After": String(rl.retryAfterSec) }, corsH));
      return res.end(JSON.stringify({ ok: false, status: 429, error: rl.error, retryAfterSec: rl.retryAfterSec }));
    }
    const MAX_BODY_BYTES = 16384;
    const chunks = []; let size = 0; let tooLarge = false;
    req.on("data", (c) => {
      if (tooLarge) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        res.writeHead(413, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify({ ok: false, status: 413, error: "payload_too_large", maxBytes: MAX_BODY_BYTES }));
        req.resume();
      } else {
        chunks.push(c);
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      let data = null;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        res.writeHead(400, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        return res.end(JSON.stringify({ ok: false, status: 400, error: "invalid JSON body" }));
      }
      showMaster("portal/graph.json").then((buf) => {
        if (!buf) {
          res.writeHead(503, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
          return res.end(JSON.stringify({ ok: false, status: 503, error: "synthetic graph unavailable" }));
        }
        const out = applyConversationalUpdate({
          graph: JSON.parse(buf.toString("utf8")),
          stateFile: SYNTHETIC_STATE_FILE,
          changelogFile: SYNTHETIC_CHANGELOG_FILE,
          clientId: data.clientId,
          answer: data.answer,
          questionId: data.questionId || null,
          windowDays: Math.max(1, Number(data.windowDays) || DEFAULT_WINDOW_DAYS),
          asOf: data.asOf || undefined
        });
        if (out.ok) mspEventBus.emit("msp.answer", { entityId: out.clientId, action: "answer", summary: out.summary });
        res.writeHead(out.status || 200, Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH));
        res.end(JSON.stringify(out));
      });
    });
  } else if ((path === "/api/doorbell" || path === "/doorbell") && req.method === "POST") {
    readBody(req, (err, data) => {
      if (err) { res.writeHead(400); return res.end(JSON.stringify({ error: "bad body" })); }
      const event = {
        kind: String((data && data.kind) || "unknown").slice(0, 32),
        detail: String((data && data.detail) || "").slice(0, 256),
        detected_at: String((data && data.detected_at) || new Date().toISOString()).slice(0, 64),
        doorbell_at: new Date().toISOString()
      };
      const payload = "event: doorbell\ndata: " + JSON.stringify(event) + "\n\n";
      for (const c of [...clients]) { try { c.write(payload); } catch (e) { clients.delete(c); } }
      scheduleRecompose();
      res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify({ ok: true }));
    });
} else if (path === "/api/brain" || path === "/brain") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify(readBrain()));
  } else if (path === "/room" || path === "/api/room") {
    try {
      const html = fs.readFileSync(ROOM_HTML, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    } catch (e) { res.writeHead(404); res.end("room not built yet"); }
  } else if (path === "/api/window" && req.method === "GET") {
    // S3 controls: outward-window permission flag. The response carries the
    // same allowlisted-Origin CORS echo as every other gated route (corsH):
    // the bearer-token auth above is the security layer, CORS is not. Without
    // the echo the portal itself (a different origin) cannot read the answer
    // and its switch shows a permanent false "needs live connection"
    // (D7 posture corrected 2026-11-16, owner-reported).
    res.writeHead(200, Object.assign({ "Content-Type": "application/json" }, corsH));
    res.end(JSON.stringify({ enabled: readWindowFlag() }));
  } else if (path === "/api/window" && req.method === "POST") {
    const ct = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (ct !== "application/json") {
      res.writeHead(400, Object.assign({ "Content-Type": "application/json" }, corsH));
      return res.end(JSON.stringify({ error: "Content-Type: application/json required" }));
    }
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > 2048) req.destroy(); else chunks.push(c); });
    req.on("end", () => {
      let data = null;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
      if (!data || typeof data.enabled !== "boolean") {
        res.writeHead(400, Object.assign({ "Content-Type": "application/json" }, corsH));
        return res.end(JSON.stringify({ error: "body must be JSON {enabled: boolean}" }));
      }
      writeWindowFlag(data.enabled, req.socket && req.socket.remoteAddress);
      scheduleRecompose();
      res.writeHead(200, Object.assign({ "Content-Type": "application/json" }, corsH));
      res.end(JSON.stringify({ enabled: data.enabled }));
    });
  } else if (path === "/api/thread" || path === "/thread") {
    const jh = Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH);
    if (req.method === "GET") {
      const st = readThreadFile(THREAD_FILE);
      res.writeHead(200, jh);
      return res.end(JSON.stringify({ records: st.records, cleared_at: st.cleared_at, updated_at: st.updated_at, dropped_total: st.dropped_total || 0 }));
    }
    if (req.method !== "PUT") {
      res.writeHead(405, Object.assign({}, jh, { "Allow": "GET, PUT" }));
      return res.end(JSON.stringify({ error: "method_not_allowed" }));
    }
    const ct = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (ct !== "application/json") {
      res.writeHead(400, jh);
      return res.end(JSON.stringify({ error: "Content-Type: application/json required" }));
    }
    const CAP = 4 * 1024 * 1024;
    const chunks = []; let size = 0; let over = false;
    req.on("data", (c) => {
      if (over) return;
      size += c.length;
      if (size > CAP) {
        over = true;
        res.writeHead(413, Object.assign({}, jh, { "Connection": "close" }));
        res.end(JSON.stringify({ error: "thread too large" }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (over) return;
      let data = null;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) {}
      if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.records)) {
        res.writeHead(400, jh);
        return res.end(JSON.stringify({ error: "body must be JSON {records: []}" }));
      }
      // Synchronous read-merge-write: no await between read and write.
      try {
        if (data.clear === true) {
          const w = writeThreadFile(THREAD_FILE, { records: [], cleared_at: Date.now() });
          res.writeHead(200, jh);
          return res.end(JSON.stringify({ ok: true, count: 0, cleared_at: w.cleared_at }));
        }
        const now = Date.now();
        const st = readThreadFile(THREAD_FILE);
        const valid = data.records.map((r) => validateThreadRecord(r, now)).filter(Boolean);
        const merged = mergeThreadRecords({ records: st.records, dropped_total: st.dropped_total || 0 }, { records: valid }, st.cleared_at);
        const w = writeThreadFile(THREAD_FILE, { records: merged.records, cleared_at: st.cleared_at, dropped_total: merged.dropped_total });
        res.writeHead(200, jh);
        return res.end(JSON.stringify({ ok: true, count: merged.records.length, updated_at: w.updated_at }));
      } catch (e) {
        res.writeHead(500, jh);
        return res.end(JSON.stringify({ error: "thread write failed" }));
      }
    });
  } else if (path === "/api/thread-op" || path === "/thread-op") {
    const jh = Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, corsH);
    const reply = (code, body, extra) => { res.writeHead(code, Object.assign({}, jh, extra || {})); return res.end(JSON.stringify(body)); };
    if (req.method === "GET") {
      const id = new URL(req.url, "http://x").searchParams.get("id") || "";
      return loadOpsGraph().then((graph) => {
        const d = deriveOpState(id.slice(0, 64), { proposalsDir: OPS_PROPOSALS_DIR, ledgerFile: OPS_LEDGER_FILE, graph });
        return reply(200, { opId: id.slice(0, 64), state: d.state, detail: d.detail, gate: d.gate || null });
      }).catch(() => reply(500, { error: "op state failed" }));
    }
    if (req.method !== "POST") return reply(405, { error: "method_not_allowed" }, { "Allow": "GET, POST" });
    const ip = req.socket.remoteAddress;
    const now = Date.now();
    for (const [k, t] of opLast) if (now - t > OP_GAP_MS) opLast.delete(k);
    const wait = OP_GAP_MS - (now - (opLast.get(ip) || 0));
    if (wait > 0) return reply(429, { error: "rate_limited", retry_after_ms: wait });
    opLast.set(ip, now);
    readBody(req, (err, data) => {
      if (err) return reply(400, { error: "bad body", code: "bad-body" });
      loadOpsGraph().then((graph) => {
        if (!graph) return reply(503, { error: "graph unavailable" });
        const v = validateOpInput(data, { graphIds: new Set(graph.nodes.map((n) => n && n.id)) });
        if (!v.ok) return reply(400, { error: v.error, code: v.code });
        try {
          const out = stageOp(v.value, { proposalsDir: OPS_PROPOSALS_DIR, ledgerFile: OPS_LEDGER_FILE, graph });
          return reply(200, { opId: out.opId, state: "proposed", gate: { pass: out.gate.pass, codes: out.gate.codes } });
        } catch (e) {
          const m = String(e && e.message || "");
          if (m.startsWith("privacy-refused:")) return reply(422, { error: "privacy-refused", patterns: m.slice(16).split(",").filter(Boolean) });
          if (m.startsWith("daily proposal cap")) return reply(429, { error: "daily_cap", note: m });
          return reply(500, { error: "op stage failed" });
        }
      }).catch(() => reply(500, { error: "op failed" }));
    });
  } else if (path === "/api/gate-queue" && req.method === "GET") {
    // S3 controls: read-only gate queue (D6). Same CORS echo as every other
    // gated route (see /api/window above; D7 posture corrected 2026-11-16).
    res.writeHead(200, Object.assign({ "Content-Type": "application/json" }, corsH));
    res.end(JSON.stringify(readGateQueue()));
  } else if ((path === "/api/ask" || path === "/ask") && req.method === "POST") {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > 16384) req.destroy(); else chunks.push(c); });
    req.on("end", async () => {
      try {
        const r = await handleAskHttp({ method: req.method, headers: req.headers, ip: req.socket.remoteAddress, rawBody: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(r.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(r.body));
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "ask_internal", contract_version: 1 }));
      }
    });
  } else if ((path === "/api/answer" || path === "/answer") && req.method === "POST") {
    readBody(req, (err, data) => {
      const qid = String((data && data.question_id) || "").trim().slice(0, 80);
      const ans = String((data && data.answer) || "").trim().slice(0, 2000);
      if (!qid || !ans) { res.writeHead(400, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "question_id and answer required" })); }
      const ts = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      const fn = "user-answer-" + qid.replace(/[^a-zA-Z0-9-]+/g, "") + "-" + ts + ".md";
      const content = "# USER ANSWER (user-confirmed, confidence 0.9 — his word is gold)\n\nQuestion: " + qid + "\n\nAnswer: " + ans + "\n";
      try {
        fs.writeFileSync(INBOX_DIR + "/" + fn, content);
        fs.appendFileSync(ACTIVITY, JSON.stringify({ t: new Date().toISOString(), kind: "user-answer", twin: "offline", label: "user answered hunger: " + qid.slice(0, 80) }) + "\n");
      } catch (e) { res.writeHead(500, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "write failed" })); }
      scheduleRecompose();
      res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify({ ok: true, file: fn }));
    });
  } else if (path === "/api/graph-history.jsonl" || path === "/graph-history.jsonl" || path === "/api/graph-history" || path === "/graph-history") {
    // Timeline history for the portal slider (ids/beats/counts only, never
    // text). Served tailnet-only via Serve, like the rest of the backend.
    let data;
    try { data = fs.readFileSync("/root/brain/backend/graph-history.jsonl"); }
    catch (e) { data = readSyntheticFile("portal/graph-history.jsonl"); }
    if (!data) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("history not available"); return; }
    // H1: append a serve-time catch-up row when the repo graph is ahead of the
    // base file. Any failure serves the base file exactly as before.
    historyCatchupLine(data).catch(() => "").then((extra) => {
      const body = extra ? Buffer.concat([data, Buffer.from(data.length && data[data.length - 1] !== 10 ? "\n" : ""), Buffer.from(extra)]) : data;
      res.writeHead(200, Object.assign({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, corsH));
      res.end(body);
    });
  } else if (path === "/api/sync-status.json" || path === "/sync-status.json") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    res.end(JSON.stringify(readSync()));
  } else {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  }
});

// Keepalive: a named 'ping' event (comments are invisible to EventSource listeners).
setInterval(() => { sseBroadcast("ping", {}); }, 20000).unref();

// ---------- Event watcher ----------
// Parent directories are watched (rename-safe: atomic temp+rename writers replace the inode) and events are
// filtered by filename. Each watcher re-arms itself on error; a 2s stat sweep is the fs.watch insurance.
const WAKE_FILE = ".wake-requested";
const WATCH_SPECS = [
  { dir: "/root/brain/runtime", files: ["offline-beat.json", "bridge-last-sync", "throughput.jsonl", "window-flag.json", "awake-cycle.count"] },
  { dir: INBOX_DIR, files: null },
  { dir: "/root/brain/repo/.brain", files: ["activity.jsonl", "confidence.json", "core.md", "promotions.md", "questions.md", "devhouse-questions.md", "requirements.md", "last-merge.json"] },
  { dir: "/root/brain/consolidate/.brain", files: ["last-merge.json", "window-pulls.jsonl"] },
  { dir: "/root/brain/semantic-prod/.brain", files: ["embeddings.jsonl"] },
  { dir: "/root/brain/models", files: ["RUNS.md", "REGISTRY.md"] },
  { dir: "/root/brain/local-max/runtime/v1", files: [WAKE_FILE] }
];
const WATCH_REARM_MS = 5000;
function armWatch(spec) {
  let w = null;
  let rearmed = false;
  const rearm = () => {
    if (rearmed) return;
    rearmed = true;
    try { if (w) w.close(); } catch (e) {}
    setTimeout(() => armWatch(spec), WATCH_REARM_MS).unref();
  };
  try {
    w = fs.watch(spec.dir, { persistent: false }, (ev, fname) => {
      const name = fname == null ? null : String(fname);
      if (spec.files && name !== null && !spec.files.includes(name)) return;
      if (name === null || name === WAKE_FILE) { if (spec.files && spec.files.includes(WAKE_FILE)) fetchMaster().catch(() => {}); }
      if (name === "embeddings.jsonl") refreshSemantic().then(() => refreshTraining()).catch(() => {});
      scheduleRecompose();
    });
    w.on("error", rearm);
  } catch (e) { rearm(); }
}
function statSig(p) {
  try { const s = fs.statSync(p); return s.mtimeMs + ":" + s.size; } catch (e) { return "-"; }
}
const STAT_PATHS = [];
for (const spec of WATCH_SPECS) {
  if (spec.files) for (const f of spec.files) STAT_PATHS.push(spec.dir + "/" + f);
  else STAT_PATHS.push(spec.dir);
}
const lastStat = new Map(STAT_PATHS.map((p) => [p, statSig(p)]));
let fallbackTicks = 0;
function fallbackTick() {
  let changed = false, wake = false, kb = false;
  for (const p of STAT_PATHS) {
    const sig = statSig(p);
    if (sig !== lastStat.get(p)) {
      lastStat.set(p, sig);
      changed = true;
      if (p.endsWith("/" + WAKE_FILE)) wake = true;
      if (p.endsWith("/embeddings.jsonl")) kb = true;
    }
  }
  if (wake) fetchMaster().catch(() => {});
  if (kb) refreshSemantic().then(() => refreshTraining()).catch(() => {});
  fallbackTicks++;
  if (fallbackTicks % 15 === 0) { try { recomposeAndBroadcast(); } catch (e) {} } // 30s insurance compose
  else if (changed) scheduleRecompose();
}

for (const spec of WATCH_SPECS) armWatch(spec);
setInterval(fallbackTick, 2000).unref();

// Seed the change gate so startup itself is not a broadcast, then warm the master mirror + graph baseline.
try { currentState = composeState(); lastBroadcastHash = stateHash(currentState); lastBroadcastBeat = currentState.beat; lastBroadcastAwake = currentState.awake_cycle; } catch (e) {}
try { fetchMaster().catch(() => {}); } catch (e) {}
try { refreshGraph().catch(() => {}); } catch (e) {}

const PORT = Number(process.env.PORT || 3000);
server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    log("FATAL port " + PORT + " already in use on 127.0.0.1");
  } else {
    log("FATAL server error: " + (err && err.message ? err.message : String(err)));
  }
  process.exit(1);
});
function gracefulExit(sig) {
  log("backend received " + sig + ", shutting down");
  try { server.close(() => process.exit(0)); } catch (e) { process.exit(0); }
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on("SIGTERM", () => gracefulExit("SIGTERM"));
process.on("SIGINT", () => gracefulExit("SIGINT"));
server.listen(PORT, "127.0.0.1", () => log("backend listening on 127.0.0.1:" + PORT));
log("backend starting");
