// Screen Hands Phase 2 — Clean-room Freefall-pattern orchestration layer.
// Architecture: Planner -> Safety Gate -> Batched Windows UIA Executor -> Audit Log.
// Zero external/Freefall code copied. Dry-run is ALWAYS default (dryRun: true).
// Hard safety rules:
// - Password fields are NEVER read or written (hard blocked).
// - High-risk actions (send, delete, pay, credential, quit/close) require explicit approval.
// - Esc kill switch checked before every step in the tight local UIA loop.
// - Append-only audit log never stores secrets or password values.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scanPrivacy } from "./ask-stub.mjs";

const UIA_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/screen-hands-uia.ps1");

export const ALLOWED_STEP_OPS = new Set(["inspect", "find", "read", "focus", "click", "setValue", "verify"]);

const PASSWORD_TARGET_RE = /(password|passwd|passcode|secret|otp|one[- ]time|pin\b|api[_-]?key|token)/i;
const RISK_RULES = [
  { risk: "send", re: /\b(send|submit|publish|post|email|message|reply|dispatch)\b/i },
  { risk: "delete", re: /\b(delete|remove|drop|purge|wipe|destroy|uninstall|revoke)\b/i },
  { risk: "pay", re: /\b(pay|payment|checkout|purchase|charge|billing|invoice|transfer)\b/i },
  { risk: "credential", re: /\b(credential|login|sign[- ]?in|authenticate|mfa|totp|key)\b/i },
  { risk: "quit_close", re: /\b(quit|exit|close|shutdown|terminate|kill)\b/i }
];

const SEED_PROCEDURES = [
  {
    procedureId: "proc-demo-portal-verify",
    name: "Verify Synthetic Second Brain Portal Controls",
    app: "Browser (Synthetic Demo)",
    windowTitle: "Second Brain",
    fields: ["searchQuery"],
    steps: [
      { op: "inspect", target: "Second Brain", label: "Confirm portal window is open" },
      { op: "read", target: "DOMAINS", label: "Verify Domains accordion present" },
      { op: "verify", target: "Reset view", label: "Verify Reset view control reachable" }
    ],
    version: 1,
    lastVerified: null,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z"
  }
];

function slugify(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "proc";
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function sanitizeAuditEntry(entry) {
  const clean = {};
  for (const [k, v] of Object.entries(entry || {})) {
    if (v === null || v === undefined) continue;
    clean[k] = v;
  }
  if (typeof clean.at !== "string" || !clean.at.trim()) clean.at = new Date().toISOString();
  if (typeof clean.action !== "string" || !clean.action.trim()) clean.action = "unknown";
  if (typeof clean.ok !== "boolean") clean.ok = !/refus|block|error|fail/i.test(clean.action);
  if (typeof clean.elapsedMs !== "number" || !Number.isFinite(clean.elapsedMs)) clean.elapsedMs = 0;
  return clean;
}

function appendAudit(auditFile, entry) {
  if (!auditFile) return;
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  const clean = sanitizeAuditEntry({ at: new Date().toISOString(), ...entry });
  fs.appendFileSync(auditFile, JSON.stringify(clean) + "\n", "utf8");
}

export function loadProcedures(storeFile) {
  if (!storeFile || !fs.existsSync(storeFile)) {
    return { schemaVersion: "screen-hands.v1", procedures: SEED_PROCEDURES.map((p) => ({ ...p })) };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    if (parsed && Array.isArray(parsed.procedures)) return parsed;
  } catch {}
  return { schemaVersion: "screen-hands.v1", procedures: SEED_PROCEDURES.map((p) => ({ ...p })) };
}

export function listProcedures({ storeFile } = {}) {
  const store = loadProcedures(storeFile);
  return { ok: true, status: 200, source: "screen-hands", count: store.procedures.length, procedures: store.procedures };
}

export function getProcedure({ storeFile, procedureId } = {}) {
  const store = loadProcedures(storeFile);
  const proc = store.procedures.find((p) => p.procedureId === procedureId);
  if (!proc) return { ok: false, status: 404, error: `procedure not found: ${procedureId}` };
  return { ok: true, status: 200, source: "screen-hands", procedure: proc };
}

export function saveProcedure({ storeFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "procedure body must be a JSON object" };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const app = typeof body.app === "string" ? body.app.trim() : "";
  if (!name || name.length > 120) return { ok: false, status: 400, error: "name required (1..120 chars)" };
  if (!app || app.length > 120) return { ok: false, status: 400, error: "app required (1..120 chars)" };
  if (!Array.isArray(body.steps) || body.steps.length === 0 || body.steps.length > 50) {
    return { ok: false, status: 400, error: "steps must be a non-empty array (1..50)" };
  }

  const cleanSteps = [];
  for (let i = 0; i < body.steps.length; i++) {
    const s = body.steps[i];
    if (!s || typeof s !== "object") return { ok: false, status: 400, error: `invalid step at index ${i}` };
    const op = String(s.op || "").trim();
    if (!ALLOWED_STEP_OPS.has(op)) return { ok: false, status: 400, error: "invalid_step_op", index: i, allowed: Array.from(ALLOWED_STEP_OPS) };
    const target = typeof s.target === "string" ? s.target.trim().slice(0, 160) : "";
    if (!target) return { ok: false, status: 400, error: `step[${i}].target required` };
    if (PASSWORD_TARGET_RE.test(target)) {
      return { ok: false, status: 422, error: "password_field_forbidden", index: i, note: "Password fields are never read or automated." };
    }
    const label = typeof s.label === "string" ? s.label.trim().slice(0, 160) : "";
    const value = s.value !== undefined ? String(s.value).slice(0, 500) : undefined;
    if (value) {
      const priv = scanPrivacy(value);
      if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", index: i, patterns: priv.patterns };
    }
    cleanSteps.push({ op, target, ...(label ? { label } : {}), ...(value !== undefined ? { value } : {}) });
  }

  const fields = Array.isArray(body.fields)
    ? body.fields.map((f) => String(f).trim()).filter(Boolean).slice(0, 30)
    : [];
  const windowTitle = typeof body.windowTitle === "string" ? body.windowTitle.trim().slice(0, 120) : app;

  const store = loadProcedures(storeFile);
  const now = new Date().toISOString();
  const existing = new Set(store.procedures.map((p) => p.procedureId));
  let procedureId = `proc-${slugify(name)}`;
  let n = 2;
  while (existing.has(procedureId)) { procedureId = `proc-${slugify(name)}-${n}`; n++; }

  const proc = {
    procedureId,
    name,
    app,
    windowTitle,
    fields,
    steps: cleanSteps,
    version: 1,
    lastVerified: null,
    createdAt: now,
    updatedAt: now
  };
  store.procedures.push(proc);
  if (storeFile) writeJsonAtomic(storeFile, store);
  return { ok: true, status: 201, source: "screen-hands", procedureId, procedure: proc };
}

export function evaluateSafetyGate(steps = [], approvedRisks = []) {
  const approvedSet = new Set(Array.isArray(approvedRisks) ? approvedRisks.map((r) => String(r).toLowerCase()) : []);
  const passwordBlocked = [];
  const gated = [];

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] || {};
    const hay = `${s.op || ""} ${s.target || ""} ${s.label || ""}`;
    if (PASSWORD_TARGET_RE.test(String(s.target || ""))) {
      passwordBlocked.push({ stepIndex: i, reason: "password_field_never_read" });
      continue;
    }
    for (const rule of RISK_RULES) {
      if (rule.re.test(hay)) {
        gated.push({
          stepIndex: i,
          risk: rule.risk,
          target: s.target,
          approved: approvedSet.has(rule.risk)
        });
      }
    }
  }

  const unapproved = gated.filter((g) => !g.approved);
  return {
    allowed: passwordBlocked.length === 0 && unapproved.length === 0,
    passwordFieldBlocked: passwordBlocked.length > 0,
    passwordBlocked,
    requiresApproval: unapproved.length > 0,
    unapprovedRisks: [...new Set(unapproved.map((u) => u.risk))],
    gatedSteps: gated
  };
}

export function runUiaCommand(args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", UIA_SCRIPT, ...args],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          return resolve({ ok: false, error: err.message, stderr: String(stderr || "").slice(0, 400) });
        }
        try {
          resolve(JSON.parse(String(stdout || "").trim()));
        } catch {
          resolve({ ok: false, error: "invalid_uia_json", raw: String(stdout || "").slice(0, 300) });
        }
      }
    );
  });
}

export async function inspectAccessibilityTree({ windowTitle = "", maxDepth = 2, maxElements = 40, auditFile = null, runner = runUiaCommand } = {}) {
  const args = ["-Action", "inspect", "-MaxDepth", String(maxDepth), "-MaxElements", String(maxElements)];
  if (windowTitle) args.push("-WindowTitle", String(windowTitle));
  const out = await runner(args);
  appendAudit(auditFile, {
    action: "inspect",
    windowTitle: windowTitle || "Desktop",
    ok: Boolean(out && out.ok),
    count: out?.count || 0,
    elapsedMs: out?.elapsedMs || 0
  });
  return { status: out?.ok ? 200 : 404, source: "screen-hands", ...out };
}

export async function replayProcedure({
  storeFile,
  auditFile,
  procedureId,
  params = {},
  dryRun = true,
  approvedRisks = [],
  onStep = null,
  runner = runUiaCommand
} = {}) {
  const store = loadProcedures(storeFile);
  const proc = store.procedures.find((p) => p.procedureId === procedureId);
  if (!proc) return { ok: false, status: 404, error: `procedure not found: ${procedureId}` };

  // Resolve step templates with params & scan for secrets
  const resolvedSteps = [];
  for (let i = 0; i < proc.steps.length; i++) {
    const s = proc.steps[i];
    const resolvedVal = s.value !== undefined
      ? String(s.value).replace(/\{\{(\w+)\}\}/g, (_, k) => (params[k] !== undefined ? String(params[k]) : ""))
      : undefined;
    if (resolvedVal) {
      const priv = scanPrivacy(resolvedVal);
      if (!priv.clean) {
        appendAudit(auditFile, { action: "replay_refused", procedureId, reason: "privacy_refused", patterns: priv.patterns });
        return { ok: false, status: 422, error: "privacy_refused", stepIndex: i, patterns: priv.patterns };
      }
    }
    resolvedSteps.push({ ...s, ...(resolvedVal !== undefined ? { value: resolvedVal } : {}) });
  }

  // Freefall Safety Gate: block password fields unconditionally; ask before send/delete/pay/credential/quit_close
  const gate = evaluateSafetyGate(resolvedSteps, approvedRisks);
  if (gate.passwordFieldBlocked) {
    appendAudit(auditFile, { action: "replay_blocked", procedureId, reason: "password_field_blocked" });
    return { ok: false, status: 422, error: "password_field_forbidden", gate };
  }
  if (gate.requiresApproval) {
    appendAudit(auditFile, { action: "replay_approval_required", procedureId, risks: gate.unapprovedRisks, dryRun: Boolean(dryRun) });
    return {
      ok: false,
      status: 409,
      error: "approval_required",
      requiresApproval: true,
      unapprovedRisks: gate.unapprovedRisks,
      gate,
      note: "Safety gate paused before sensitive action(s). Re-submit with approvedRisks after human confirmation."
    };
  }

  // Write temp steps file for single tight local UIA batch loop
  const emitStep = (payload) => {
    if (typeof onStep === "function") {
      try { onStep(payload); } catch {}
    }
  };
  emitStep({ phase: "start", procedureId, stepIndex: 0, stepsTotal: resolvedSteps.length, dryRun: dryRun !== false });

  const tmpFile = path.join(os.tmpdir(), `screen-hands-steps-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(resolvedSteps), "utf8");
  let execOut;
  try {
    const args = ["-Action", "batch", "-StepsFile", tmpFile];
    if (proc.windowTitle) args.push("-WindowTitle", proc.windowTitle);
    if (dryRun !== false) args.push("-DryRun");
    execOut = await runner(args);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  const stepResults = Array.isArray(execOut?.results) && execOut.results.length ? execOut.results : resolvedSteps;
  for (let i = 0; i < resolvedSteps.length; i++) {
    const s = resolvedSteps[i];
    const r = stepResults[i] || {};
    emitStep({
      phase: "step",
      procedureId,
      stepIndex: i,
      stepsTotal: resolvedSteps.length,
      op: s.op,
      target: s.target,
      ok: r.ok !== undefined ? Boolean(r.ok) : Boolean(execOut && execOut.ok),
      dryRun: dryRun !== false
    });
  }
  emitStep({
    phase: "done",
    procedureId,
    stepsTotal: resolvedSteps.length,
    ok: Boolean(execOut && execOut.ok),
    abortedByEsc: Boolean(execOut && execOut.abortedByEsc),
    elapsedMs: execOut?.elapsedMs || 0,
    dryRun: dryRun !== false
  });

  if (execOut && execOut.ok && !execOut.abortedByEsc && storeFile) {
    proc.lastVerified = new Date().toISOString();
    proc.updatedAt = proc.lastVerified;
    writeJsonAtomic(storeFile, store);
  }

  appendAudit(auditFile, {
    action: "replay",
    procedureId,
    dryRun: dryRun !== false,
    ok: Boolean(execOut && execOut.ok),
    abortedByEsc: Boolean(execOut && execOut.abortedByEsc),
    stepsTotal: resolvedSteps.length,
    elapsedMs: execOut?.elapsedMs || 0
  });

  return {
    ok: Boolean(execOut && execOut.ok),
    status: execOut && execOut.ok ? 200 : 500,
    source: "screen-hands",
    procedureId,
    dryRun: dryRun !== false,
    gate,
    execution: execOut
  };
}

export async function snapshotAccessibilityTree({ windowTitle = "", maxDepth = 2, maxElements = 50, auditFile = null, runner = runUiaCommand } = {}) {
  const args = ["-Action", "snapshot", "-MaxDepth", String(maxDepth), "-MaxElements", String(maxElements)];
  if (windowTitle) args.push("-WindowTitle", String(windowTitle));
  const out = await runner(args);
  appendAudit(auditFile, {
    action: "snapshot",
    windowTitle: windowTitle || "Desktop",
    ok: Boolean(out && out.ok),
    count: out?.count || 0,
    elapsedMs: out?.elapsedMs || 0
  });
  return { status: out?.ok ? 200 : 404, source: "screen-hands", ...out };
}

export async function runInstantCommand({
  auditFile,
  command,
  target,
  value = undefined,
  windowTitle = "",
  dryRun = true,
  background = true,
  approvedRisks = [],
  runner = runUiaCommand
} = {}) {
  const op = String(command || "").trim();
  if (!ALLOWED_STEP_OPS.has(op)) {
    return { ok: false, status: 400, error: "invalid_command", allowed: Array.from(ALLOWED_STEP_OPS) };
  }
  const cleanTarget = typeof target === "string" ? target.trim().slice(0, 160) : "";
  if (!cleanTarget) return { ok: false, status: 400, error: "target is required" };
  if (value !== undefined) {
    const priv = scanPrivacy(String(value));
    if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", patterns: priv.patterns };
  }

  const steps = [{ op, target: cleanTarget, ...(value !== undefined ? { value: String(value).slice(0, 500) } : {}) }];
  const gate = evaluateSafetyGate(steps, approvedRisks);
  if (gate.passwordFieldBlocked) {
    appendAudit(auditFile, { action: "instant_blocked", op, reason: "password_field_blocked" });
    return { ok: false, status: 422, error: "password_field_forbidden", gate };
  }
  if (gate.requiresApproval) {
    appendAudit(auditFile, { action: "instant_approval_required", op, risks: gate.unapprovedRisks, dryRun: dryRun !== false });
    return { ok: false, status: 409, error: "approval_required", requiresApproval: true, unapprovedRisks: gate.unapprovedRisks, gate };
  }

  const tmpFile = path.join(os.tmpdir(), `screen-hands-instant-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(steps), "utf8");
  let execOut;
  try {
    const args = ["-Action", "batch", "-StepsFile", tmpFile];
    if (windowTitle) args.push("-WindowTitle", String(windowTitle));
    if (dryRun !== false) args.push("-DryRun");
    if (background !== false) args.push("-Background");
    execOut = await runner(args);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  appendAudit(auditFile, {
    action: "instant",
    op,
    dryRun: dryRun !== false,
    background: background !== false,
    ok: Boolean(execOut && execOut.ok),
    abortedByEsc: Boolean(execOut && execOut.abortedByEsc),
    elapsedMs: execOut?.elapsedMs || 0
  });

  return {
    ok: Boolean(execOut && execOut.ok),
    status: execOut && execOut.ok ? 200 : 500,
    source: "screen-hands",
    dryRun: dryRun !== false,
    background: background !== false,
    gate,
    execution: execOut
  };
}

export function readScreenHandsAudit({ auditFile, limit = 50 } = {}) {
  let cap = 50;
  if (limit !== undefined && limit !== null && limit !== "") {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      return { ok: false, status: 400, error: "limit must be an integer between 1 and 200" };
    }
    cap = n;
  }
  if (!auditFile || !fs.existsSync(auditFile)) {
    return { ok: true, status: 200, source: "screen-hands", order: "newest-first", total: 0, count: 0, limit: cap, entries: [] };
  }
  const indexed = fs.readFileSync(auditFile, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, idx) => {
      try {
        const parsed = JSON.parse(l);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        return { idx, entry: sanitizeAuditEntry(parsed) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  // Strictly newest-first by ISO timestamp (descending), falling back to reverse file order on ties.
  indexed.sort((a, b) => {
    const ta = Date.parse(a.entry.at);
    const tb = Date.parse(b.entry.at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && tb !== ta) return tb - ta;
    return b.idx - a.idx;
  });
  const all = indexed.map((x) => x.entry);
  return { ok: true, status: 200, source: "screen-hands", order: "newest-first", total: all.length, count: Math.min(all.length, cap), limit: cap, entries: all.slice(0, cap) };
}

// ---------- Share-Screen Dump Recording Sessions (Record -> Promote to Procedure) ----------
function loadSessions(sessionsFile) {
  if (!sessionsFile || !fs.existsSync(sessionsFile)) {
    return { schemaVersion: "screen-hands-sessions.v1", sessions: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionsFile, "utf8"));
    if (parsed && Array.isArray(parsed.sessions)) return parsed;
  } catch {}
  return { schemaVersion: "screen-hands-sessions.v1", sessions: [] };
}

export function listRecordingSessions({ sessionsFile } = {}) {
  const store = loadSessions(sessionsFile);
  const sessions = store.sessions.slice().reverse();
  return { ok: true, status: 200, source: "screen-hands", count: sessions.length, sessions };
}

export function startRecordingSession({ sessionsFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "session body must be a JSON object" };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const app = typeof body.app === "string" ? body.app.trim() : "";
  if (!name || name.length > 120) return { ok: false, status: 400, error: "name required (1..120 chars)" };
  if (!app || app.length > 120) return { ok: false, status: 400, error: "app required (1..120 chars)" };
  const priv = scanPrivacy(`${name} ${app}`);
  if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", patterns: priv.patterns };

  const store = loadSessions(sessionsFile);
  const existing = new Set(store.sessions.map((s) => s.sessionId));
  let sessionId = `sess-${slugify(name)}`;
  let n = 2;
  while (existing.has(sessionId)) { sessionId = `sess-${slugify(name)}-${n}`; n++; }

  const now = new Date().toISOString();
  const session = {
    sessionId,
    name,
    app,
    windowTitle: typeof body.windowTitle === "string" && body.windowTitle.trim() ? body.windowTitle.trim().slice(0, 120) : app,
    sourceKind: "share-screen-dump",
    status: "recording",
    steps: [],
    promotedProcedureId: null,
    createdAt: now,
    updatedAt: now
  };
  store.sessions.push(session);
  if (sessionsFile) writeJsonAtomic(sessionsFile, store);
  return { ok: true, status: 201, source: "screen-hands", sessionId, session };
}

export function appendSessionStep({ sessionsFile, sessionId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "step body must be a JSON object" };
  }
  const op = String(body.op || "").trim();
  if (!ALLOWED_STEP_OPS.has(op)) {
    return { ok: false, status: 400, error: "invalid_step_op", allowed: Array.from(ALLOWED_STEP_OPS) };
  }
  const target = typeof body.target === "string" ? body.target.trim().slice(0, 160) : "";
  if (!target) return { ok: false, status: 400, error: "target required" };
  if (PASSWORD_TARGET_RE.test(target)) {
    return { ok: false, status: 422, error: "password_field_forbidden", note: "Password fields are never recorded or automated." };
  }
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 160) : "";
  const value = body.value !== undefined ? String(body.value).slice(0, 500) : undefined;
  if (value) {
    const priv = scanPrivacy(value);
    if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", patterns: priv.patterns };
  }

  const store = loadSessions(sessionsFile);
  const session = store.sessions.find((s) => s.sessionId === sessionId);
  if (!session) return { ok: false, status: 404, error: `recording session not found: ${sessionId}` };
  if (session.steps.length >= 50) return { ok: false, status: 400, error: "session step limit (50) reached" };

  const step = {
    stepIndex: session.steps.length,
    at: new Date().toISOString(),
    op,
    target,
    ...(label ? { label } : {}),
    ...(value !== undefined ? { value } : {})
  };
  session.steps.push(step);
  session.updatedAt = step.at;
  if (sessionsFile) writeJsonAtomic(sessionsFile, store);
  return { ok: true, status: 201, source: "screen-hands", sessionId, stepCount: session.steps.length, step };
}

export function promoteSessionToProcedure({ sessionsFile, storeFile, sessionId, body = {} } = {}) {
  const store = loadSessions(sessionsFile);
  const session = store.sessions.find((s) => s.sessionId === sessionId);
  if (!session) return { ok: false, status: 404, error: `recording session not found: ${sessionId}` };
  if (!Array.isArray(session.steps) || session.steps.length === 0) {
    return { ok: false, status: 400, error: "cannot promote an empty recording session" };
  }

  const saved = saveProcedure({
    storeFile,
    body: {
      name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : session.name,
      app: session.app,
      windowTitle: session.windowTitle,
      fields: Array.isArray(body.fields) ? body.fields : [],
      steps: session.steps.map(({ op, target, label, value }) => ({ op, target, ...(label ? { label } : {}), ...(value !== undefined ? { value } : {}) }))
    }
  });
  if (!saved.ok) return saved;

  session.status = "promoted";
  session.promotedProcedureId = saved.procedureId;
  session.updatedAt = new Date().toISOString();
  if (sessionsFile) writeJsonAtomic(sessionsFile, store);
  return {
    ok: true,
    status: 201,
    source: "screen-hands",
    sessionId,
    procedureId: saved.procedureId,
    procedure: saved.procedure
  };
}
