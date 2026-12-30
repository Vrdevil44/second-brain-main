// GPU Training Lane Backend Service (Kaggle behaviour-only LoRA governance, eval gate, versioning & rollback)
// Spec: docs/gpu-training-plan.md
// Hard rules:
// - Synthetic MSP data only (never personal or client data).
// - Weekly GPU cap: 10 hours (600 min); max single run: 4 hours (240 min).
// - Refresh trigger: 50 new facts OR 7 days, whichever first.
// - Eval gate delegates directly to scripts/distill-gate.mjs (evaluateGate).
// - Passing candidate tags local-max-vN and keeps previousTag for instant rollback.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { evaluateGate } from "../scripts/distill-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CHUNKS_DIR = path.join(ROOT, "training", "chunks");

export const TRAINING_CAPS = {
  maxWeeklyGpuHours: 10,
  maxWeeklyGpuMinutes: 600,
  maxRunHours: 4,
  maxRunMinutes: 240,
  refreshFactsThreshold: 50,
  refreshDaysThreshold: 7
};

function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath);
  return createHash("sha256").update(raw).digest("hex");
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function defaultState() {
  return {
    schemaVersion: "training-lane.v1",
    activeTag: "local-max-v0",
    previousTag: null,
    versionSeq: 0,
    lastRunAt: null,
    lastRunFactsCount: 0,
    runs: [],
    gates: [],
    rollbacks: []
  };
}

export function loadTrainingState(stateFile) {
  if (!stateFile || !fs.existsSync(stateFile)) return defaultState();
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (parsed && Array.isArray(parsed.runs)) return parsed;
  } catch {}
  return defaultState();
}

export function listTrainingChunks({ chunksDir = DEFAULT_CHUNKS_DIR } = {}) {
  if (!chunksDir || !fs.existsSync(chunksDir)) {
    return { ok: true, status: 200, source: "training-lane", count: 0, chunks: [] };
  }
  const entries = fs.readdirSync(chunksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const chunks = [];
  for (const name of entries) {
    const dir = path.join(chunksDir, name);
    const manifestPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const exHash = sha256File(path.join(dir, "examples.jsonl"));
      const evHash = sha256File(path.join(dir, "eval-sealed.jsonl"));
      const examplesHashValid = Boolean(exHash && exHash === manifest.examples_sha256);
      const evalHashValid = Boolean(evHash && evHash === manifest.eval_sha256);
      chunks.push({
        chunk: manifest.chunk || name,
        syntheticOnly: Boolean(manifest.synthetic_only),
        behaviours: Array.isArray(manifest.behaviours) ? manifest.behaviours : [],
        trainRows: Number(manifest.train_rows) || 0,
        sealedRows: Number(manifest.sealed_rows) || 0,
        trainClients: Number(manifest.train_clients) || 0,
        sealedClients: Number(manifest.sealed_clients) || 0,
        examplesSha256: manifest.examples_sha256 || null,
        evalSha256: manifest.eval_sha256 || null,
        examplesHashValid,
        evalHashValid,
        verified: Boolean(manifest.synthetic_only && examplesHashValid && evalHashValid)
      });
    } catch {}
  }
  return { ok: true, status: 200, source: "training-lane", count: chunks.length, chunks };
}

function weeklyUsageMinutes(state, nowMs = Date.now()) {
  const cutoff = nowMs - 7 * 86400000;
  let total = 0;
  for (const r of state.runs || []) {
    const ts = Date.parse(r.createdAt || "");
    if (Number.isFinite(ts) && ts >= cutoff) {
      total += Number(r.gpuMinutes || r.estimatedGpuMinutes || 0);
    }
  }
  return total;
}

export function getTrainingStatus({
  stateFile,
  chunksDir = DEFAULT_CHUNKS_DIR,
  currentFactsCount = 0
} = {}) {
  const state = loadTrainingState(stateFile);
  const chunks = listTrainingChunks({ chunksDir });
  const usedMin = weeklyUsageMinutes(state);
  const remainingMin = Math.max(0, TRAINING_CAPS.maxWeeklyGpuMinutes - usedMin);
  const newFacts = Math.max(0, Number(currentFactsCount) - (Number(state.lastRunFactsCount) || 0));
  const daysSince = state.lastRunAt
    ? Math.max(0, Math.floor((Date.now() - Date.parse(state.lastRunAt)) / 86400000))
    : null;
  const triggerReady = newFacts >= TRAINING_CAPS.refreshFactsThreshold
    || (daysSince !== null && daysSince >= TRAINING_CAPS.refreshDaysThreshold);

  return {
    ok: true,
    status: 200,
    source: "training-lane",
    syntheticOnly: true,
    caps: TRAINING_CAPS,
    quota: {
      usedWeeklyGpuMinutes: usedMin,
      remainingCapMinutes: remainingMin,
      kaggleQuotaAssumed: false,
      note: "Real Kaggle quota must be confirmed from owner signed-in session before launching a run."
    },
    trigger: {
      currentFactsCount: Number(currentFactsCount) || 0,
      newFactsSinceLastRun: newFacts,
      daysSinceLastRun: daysSince,
      triggerReady
    },
    adapter: {
      activeTag: state.activeTag,
      previousTag: state.previousTag,
      rollbackAvailable: Boolean(state.previousTag)
    },
    chunks: chunks.chunks,
    recentRuns: (state.runs || []).slice(-10).reverse(),
    recentGates: (state.gates || []).slice(-10).reverse()
  };
}

export function recordTrainingRun({
  stateFile,
  chunksDir = DEFAULT_CHUNKS_DIR,
  body,
  currentFactsCount = 0
} = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "run body must be a JSON object" };
  }
  const chunkId = typeof body.chunk === "string" ? body.chunk.trim() : "";
  if (!chunkId) return { ok: false, status: 400, error: "chunk is required (e.g. chunk-001)" };

  const timeoutMinutes = body.timeoutMinutes !== undefined ? Number(body.timeoutMinutes) : 120;
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > TRAINING_CAPS.maxRunMinutes) {
    return {
      ok: false,
      status: 400,
      error: "run_timeout_exceeds_cap",
      maxRunMinutes: TRAINING_CAPS.maxRunMinutes
    };
  }
  const estimatedGpuMinutes = body.estimatedGpuMinutes !== undefined ? Number(body.estimatedGpuMinutes) : Math.min(30, timeoutMinutes);
  if (!Number.isFinite(estimatedGpuMinutes) || estimatedGpuMinutes < 1 || estimatedGpuMinutes > TRAINING_CAPS.maxRunMinutes) {
    return { ok: false, status: 400, error: "estimatedGpuMinutes must be between 1 and 240" };
  }

  const chunks = listTrainingChunks({ chunksDir });
  const chunk = chunks.chunks.find((c) => c.chunk === chunkId);
  if (!chunk) return { ok: false, status: 404, error: `chunk not found: ${chunkId}` };
  if (!chunk.verified) {
    return { ok: false, status: 422, error: "chunk_manifest_hash_mismatch", chunk };
  }

  const state = loadTrainingState(stateFile);
  const usedMin = weeklyUsageMinutes(state);
  if (usedMin + estimatedGpuMinutes > TRAINING_CAPS.maxWeeklyGpuMinutes) {
    return {
      ok: false,
      status: 409,
      error: "weekly_gpu_cap_exceeded",
      usedWeeklyGpuMinutes: usedMin,
      requestedMinutes: estimatedGpuMinutes,
      maxWeeklyGpuMinutes: TRAINING_CAPS.maxWeeklyGpuMinutes
    };
  }

  const now = new Date().toISOString();
  const runId = `run-${chunkId}-${Date.now().toString(36)}`;
  const run = {
    runId,
    chunk: chunkId,
    status: body.status === "completed" ? "completed" : "queued",
    timeoutMinutes,
    estimatedGpuMinutes,
    gpuMinutes: body.gpuMinutes !== undefined ? Number(body.gpuMinutes) : estimatedGpuMinutes,
    quotaVerifiedByOwner: Boolean(body.quotaVerifiedByOwner),
    examplesSha256: chunk.examplesSha256,
    evalSha256: chunk.evalSha256,
    createdAt: now
  };
  state.runs.push(run);
  state.lastRunAt = now;
  state.lastRunFactsCount = Number(currentFactsCount) || state.lastRunFactsCount;
  if (stateFile) writeJsonAtomic(stateFile, state);
  return { ok: true, status: 201, source: "training-lane", runId, run };
}

export function runTrainingGate({ stateFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "gate body must be a JSON object" };
  }
  const verdict = evaluateGate(body.candidate, body.incumbent);
  const state = loadTrainingState(stateFile);
  const now = new Date().toISOString();
  let promotedTag = null;

  if (verdict.pass) {
    state.versionSeq = (Number(state.versionSeq) || 0) + 1;
    state.previousTag = state.activeTag;
    state.activeTag = `local-max-v${state.versionSeq}`;
    promotedTag = state.activeTag;
  }

  const record = {
    gateId: `gate-${Date.now().toString(36)}`,
    at: now,
    runId: typeof body.runId === "string" ? body.runId : null,
    chunk: typeof body.chunk === "string" ? body.chunk : "chunk-001",
    pass: verdict.pass,
    reasons: verdict.reasons,
    candidate: body.candidate,
    incumbent: body.incumbent,
    promotedTag,
    activeTag: state.activeTag,
    previousTag: state.previousTag
  };
  state.gates.push(record);
  if (stateFile) writeJsonAtomic(stateFile, state);

  return {
    ok: true,
    status: 200,
    source: "training-lane",
    pass: verdict.pass,
    reasons: verdict.reasons,
    promotedTag,
    activeTag: state.activeTag,
    previousTag: state.previousTag,
    gate: record
  };
}

export function rollbackTrainingAdapter({ stateFile, reason = "owner_rollback" } = {}) {
  const state = loadTrainingState(stateFile);
  if (!state.previousTag) {
    return { ok: false, status: 409, error: "no_previous_adapter_to_rollback", activeTag: state.activeTag };
  }
  const fromTag = state.activeTag;
  const toTag = state.previousTag;
  state.activeTag = toTag;
  state.previousTag = fromTag;
  const entry = { at: new Date().toISOString(), fromTag, toTag, reason: String(reason || "owner_rollback").slice(0, 120) };
  state.rollbacks.push(entry);
  if (stateFile) writeJsonAtomic(stateFile, state);
  return {
    ok: true,
    status: 200,
    source: "training-lane",
    activeTag: state.activeTag,
    previousTag: state.previousTag,
    rollback: entry
  };
}
