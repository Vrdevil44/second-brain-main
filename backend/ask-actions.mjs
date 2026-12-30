// Ask actions: the brain bar can propose a change, and only a separate confirm
// call executes it. Synthetic MSP working-copy data only. Nothing here writes
// until confirmAskAction() runs with the token that planAskAction() returned.
import { randomBytes } from "node:crypto";

export const ACTION_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 50;
const pending = new Map();

// "note: ...", "add a note ...", "log that ...", "remember that ...", "dump: ..."
// Optional client hint: "for <client name>" at the end of the lead-in.
const NOTE_RE = /^\s*(?:please\s+)?(?:(?:add|save|log|record|file)\s+(?:a\s+|this\s+)?(?:note|dump)|note\s+that|note|log\s+that|remember\s+that|dump)\s*(?:for\s+([^:]{2,60}?)\s*)?[:\-]\s*([\s\S]{3,2000})$/i;

export function planAskAction(question = "") {
  const q = String(question || "");
  const m = NOTE_RE.exec(q);
  if (!m) return null;
  const clientHint = m[1] ? m[1].trim() : null;
  const text = m[2].trim();
  const token = "act-" + randomBytes(8).toString("hex");
  const plan = {
    token,
    kind: "dump",
    expiresAt: Date.now() + ACTION_TTL_MS,
    body: { text, ...(clientHint ? { title: "Ask note for " + clientHint } : { title: "Ask note" }) },
    clientHint
  };
  if (pending.size >= MAX_PENDING) {
    const oldest = pending.keys().next().value;
    pending.delete(oldest);
  }
  pending.set(token, plan);
  return {
    token,
    kind: "dump",
    expires_in_s: Math.round(ACTION_TTL_MS / 1000),
    summary: "Save this note to the brain" + (clientHint ? " (looking for a client named " + clientHint + ")" : "") + ": \"" + (text.length > 140 ? text.slice(0, 137) + "..." : text) + "\"",
    changes: ["Adds one dump entry", "Links it to a client only if the text names one", "Records it in the changelog"],
    undo: "Not automatic. The dump stays in the changelog until removed from Knowledge Base."
  };
}

// run({ kind, body }) is injected by the server so this file stays pure and testable.
export async function confirmAskAction(token, run) {
  const plan = pending.get(String(token || ""));
  if (!plan) return { ok: false, status: 404, error: "unknown_or_used_token" };
  pending.delete(plan.token); // single use, even if the run fails
  if (Date.now() > plan.expiresAt) return { ok: false, status: 410, error: "token_expired" };
  const out = await run({ kind: plan.kind, body: plan.body });
  if (!out || !out.ok) return { ok: false, status: (out && out.status) || 500, error: (out && out.error) || "action_failed" };
  return {
    ok: true,
    status: 200,
    kind: plan.kind,
    result: out.summary || "Saved",
    linkedClients: out.linkedClients || [],
    updatedClients: out.updatedClients || [],
    dumpId: out.dumpId || null
  };
}

export function cancelAskAction(token) {
  return pending.delete(String(token || ""));
}

export function _resetPendingForTests() { pending.clear(); }
