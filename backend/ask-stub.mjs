// Local synthetic-mode ask engine for /api/portal-ask and /api/ask.
// Deterministic, citation-backed, zero LLM, strictly synthetic MSP working-copy data only.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { planAskAction, confirmAskAction, cancelAskAction } from "./ask-actions.mjs";

export const ASK_TYPES = ["person", "project", "topic", "place", "pattern", "library", "system"];

const SECRET_PATTERNS = [
  ["github-pat", /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/],
  ["aws-key", /\bAKIA[0-9A-Z]{16}\b/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["openai-key", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/]
];

export function scanPrivacy(text = "") {
  const s = String(text);
  const hits = SECRET_PATTERNS.filter(([, re]) => re.test(s)).map(([name]) => name);
  return { clean: hits.length === 0, patterns: hits };
}

export function boxConfig() {
  return { mode: "synthetic-local", askEnabled: true };
}

export function indexInfo() {
  return { mode: "synthetic-local", source: "synthetic-msp-copy" };
}

export function buildAskLogPayload(meta = {}) {
  return { at: new Date().toISOString(), mode: "synthetic-local", ...meta };
}

function defaultGraphPath() {
  const dir = process.env.BRAIN_SYNTHETIC_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../portal");
  return path.join(dir, "graph.json");
}

function defaultStateFile() {
  return process.env.BRAIN_SYNTHETIC_STATE_FILE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.brain/synthetic-msp-state.json");
}

export async function handleAsk(params = {}) {
  const started = Date.now();
  const request_id = "ask-" + randomBytes(6).toString("hex");
  const question = typeof params.question === "string" ? params.question.trim() : "";
  if (!question) {
    return { ok: false, status: 400, refusal_reason: "question_required", request_id, contract_version: 1 };
  }
  const priv = scanPrivacy(question);
  if (!priv.clean) {
    return { ok: false, status: 422, refusal_reason: "privacy_refused", patterns: priv.patterns, request_id, contract_version: 1 };
  }

  // Change requests are proposed, never executed here. See ask-actions.mjs.
  const proposed = planAskAction(question);
  if (proposed) {
    return {
      ok: true, status: 200, request_id, contract_version: 1,
      thinker: "self_state", intent: "propose_change",
      answer: proposed.summary + " Nothing is saved until you confirm.",
      citations: [], retrieval_debug: { hits: [], history_turns: 0 },
      pending_action: proposed,
      timings: { total_ms: Date.now() - started }
    };
  }

  let graph = null;
  try {
    graph = JSON.parse(fs.readFileSync(defaultGraphPath(), "utf8"));
  } catch {
    return { ok: false, status: 503, refusal_reason: "synthetic_graph_unavailable", request_id, contract_version: 1 };
  }

  const { askSyntheticRecords, searchSyntheticDumps } = await import("./msp-self-healing.mjs");
  const res = askSyntheticRecords({
    graph,
    stateFile: defaultStateFile(),
    q: question,
    limit: 5
  });
  if (!res.ok) {
    return { ok: false, status: res.status || 400, refusal_reason: res.error || "bad_request", request_id, contract_version: 1 };
  }

  const matches = Array.isArray(res.matches) ? res.matches : (Array.isArray(res.matchedRecords) ? res.matchedRecords : []);
  const citations = matches.map((m) => ({
    fid: m.clientId,
    confidence: 1,
    snippet: `${m.label || m.clientId} [${m.state}${m.lastVerified ? `, verified ${m.lastVerified}` : ""}]`
  }));
  const hits = matches.map((m) => ({
    fid: m.clientId,
    score: typeof m.score === "number" ? m.score : 1,
    confidence: 1
  }));

  // Also retrieve ingested synthetic dump notes (from POST /api/msp/dump or confirmed Ask notes)
  const dumpOut = searchSyntheticDumps({ dumpsFile: defaultDumpsFile(), q: question, limit: 5 });
  let answer = res.answer;
  if (dumpOut.ok && dumpOut.results.length > 0) {
    for (const d of dumpOut.results) {
      citations.push({
        fid: d.dumpId,
        confidence: 1,
        snippet: `${d.title ? `${d.title}: ` : ""}${d.text}`
      });
      hits.push({
        fid: d.dumpId,
        score: typeof d.score === "number" ? d.score : 2,
        confidence: 1
      });
    }
    const topDump = dumpOut.results[0];
    const dumpSnippet = `Ingested dump ${topDump.dumpId}${topDump.title ? ` (${topDump.title})` : ""}: ${topDump.text}`;
    const hasMspMatch = matches.length > 0 || Number(res.matchedCount) > 0 || Boolean(res.aggregate || res.compare || res.clientRelation || res.connections);
    if (!hasMspMatch) {
      answer = dumpSnippet;
    } else if (!String(answer || "").includes(topDump.dumpId)) {
      answer = `${answer} ${dumpSnippet}`;
    }
  }

  return {
    ok: true,
    status: 200,
    request_id,
    contract_version: 1,
    thinker: "self_state",
    intent: "synthetic_msp_lookup",
    answer,
    citations,
    ...(dumpOut.ok && dumpOut.results.length > 0 ? { dumpMatches: dumpOut.results, dumpMatchCount: dumpOut.total } : {}),
    retrieval_debug: { hits, history_turns: 0 },
    timings: { total_ms: Date.now() - started }
  };
}

export async function handleAskHttp({ rawBody = "" } = {}) {
  let data = null;
  try { data = JSON.parse(String(rawBody || "{}")); } catch {}
  if (!data || typeof data !== "object") {
    return { status: 400, body: { ok: false, error: "invalid_json", contract_version: 1 } };
  }
  const r = await handleAsk({ question: data.question || data.q || "" });
  return { status: r.status || 200, body: r };
}

function defaultChangelogFile() {
  return process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.brain/synthetic-msp-changelog.jsonl");
}
function defaultDumpsFile() {
  return process.env.BRAIN_SYNTHETIC_DUMPS_FILE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.brain/synthetic-msp-dumps.jsonl");
}

export async function handleAskConfirm({ token = "", cancel = false } = {}) {
  if (cancel) return { ok: true, status: 200, cancelled: cancelAskAction(token) };
  return confirmAskAction(token, async ({ kind, body }) => {
    if (kind !== "dump") return { ok: false, status: 400, error: "unsupported_action" };
    let graph;
    try { graph = JSON.parse(fs.readFileSync(defaultGraphPath(), "utf8")); }
    catch { return { ok: false, status: 503, error: "synthetic_graph_unavailable" }; }
    const { submitSyntheticDump } = await import("./msp-self-healing.mjs");
    return submitSyntheticDump({ graph, stateFile: defaultStateFile(), changelogFile: defaultChangelogFile(), dumpsFile: defaultDumpsFile(), body });
  });
}
