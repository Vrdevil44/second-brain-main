// Local synthetic-mode fallback for ask bundle (replaces hardcoded /root/brain/local-max/ask/v1/ask.mjs).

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
  return { mode: "synthetic-local", askEnabled: false };
}

export function indexInfo() {
  return null;
}

export function buildAskLogPayload(meta = {}) {
  return { at: new Date().toISOString(), mode: "synthetic-local", ...meta };
}

export async function handleAsk() {
  return { ok: false, status: 503, error: "ask_not_configured_in_synthetic_mode", contract_version: 1 };
}

export async function handleAskHttp() {
  return { status: 503, body: { error: "ask_not_configured_in_synthetic_mode", contract_version: 1 } };
}
