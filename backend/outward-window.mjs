// Outward Window Idle Checks — strictly limited to generic MSP procedures and
// software/firmware vulnerability advisories.
// HARD PRIVACY BOUNDARY:
// - NEVER sends or accepts passwords, secrets, personal names, emails, or client PII.
// - Only allow-listed kinds: "procedure" | "vulnerability".
// - Runs deterministically offline by default (no unapproved outbound network calls).

import fs from "node:fs";
import path from "node:path";
import { scanPrivacy } from "./ask-stub.mjs";

export const ALLOWED_OUTWARD_KINDS = new Set(["procedure", "vulnerability"]);

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const SECRET_OR_CRED_RE = /\b(password|passwd|passcode|secret|otp|totp|api[_-]?key|bearer|token|private\s*key|ssh-rsa|vault:\/\/|op:\/\/|bw:\/\/)\b/i;
const PERSON_OR_CONTACT_RE = /\b(mr\.|mrs\.|ms\.|dr\.|phone:|cell:|mobile:|ssn|sin\b|dob\b|employee\s+name|client\s+name)\b/i;

const SYNTHETIC_ADVISORIES = [
  {
    id: "ADV-FW-001",
    kind: "vulnerability",
    vendor: "Firewall",
    topic: "SSL-VPN / Management Interface Hardening",
    severity: "high",
    summary: "Disable WAN management access, enforce MFA on SSL-VPN, and verify firmware currency within 30 days."
  },
  {
    id: "ADV-M365-002",
    kind: "procedure",
    vendor: "Microsoft 365",
    topic: "Conditional Access & Break-Glass Baseline",
    severity: "medium",
    summary: "Block legacy authentication, require phishing-resistant MFA for admins, and keep two break-glass accounts excluded with vault-pointer monitoring."
  },
  {
    id: "ADV-BKP-003",
    kind: "procedure",
    vendor: "Backup & DR",
    topic: "3-2-1 Immutable Backup Restore Drill",
    severity: "medium",
    summary: "Verify immutable repository lock and run a documented restore drill at least every 30 days."
  },
  {
    id: "ADV-AD-004",
    kind: "vulnerability",
    vendor: "Active Directory",
    topic: "NTLM / LDAP Signing & Tiered Admin Separation",
    severity: "high",
    summary: "Enforce LDAP signing/channel binding and isolate Domain Admin credentials from standard workstations."
  }
];

function appendLog(logFile, entry) {
  if (!logFile) return;
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", "utf8");
}

function readLog(logFile, limit = 30) {
  if (!logFile || !fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean)
    .reverse()
    .slice(0, limit);
}

export function validateOutwardQuery({ kind, query } = {}) {
  const k = String(kind || "").trim().toLowerCase();
  if (!ALLOWED_OUTWARD_KINDS.has(k)) {
    return { ok: false, status: 400, error: "invalid_outward_kind", allowed: Array.from(ALLOWED_OUTWARD_KINDS) };
  }
  const q = typeof query === "string" ? query.trim() : "";
  if (!q || q.length > 200) {
    return { ok: false, status: 400, error: "query required (1..200 chars)" };
  }
  if (EMAIL_RE.test(q)) {
    return { ok: false, status: 422, error: "outward_privacy_blocked", reason: "email_forbidden" };
  }
  if (SECRET_OR_CRED_RE.test(q)) {
    return { ok: false, status: 422, error: "outward_privacy_blocked", reason: "credential_or_password_forbidden" };
  }
  if (PERSON_OR_CONTACT_RE.test(q)) {
    return { ok: false, status: 422, error: "outward_privacy_blocked", reason: "personal_name_or_contact_forbidden" };
  }
  const priv = scanPrivacy(q);
  if (!priv.clean) {
    return { ok: false, status: 422, error: "outward_privacy_blocked", reason: "privacy_pattern_matched", patterns: priv.patterns };
  }
  return { ok: true, kind: k, query: q };
}

export function getOutwardStatus({ logFile } = {}) {
  const recent = readLog(logFile, 20);
  return {
    ok: true,
    status: 200,
    source: "outward-window",
    mode: "idle-advisory-local-only",
    allowedKinds: Array.from(ALLOWED_OUTWARD_KINDS),
    blockedCategories: ["passwords", "secrets", "emails", "personal-names", "client-pii"],
    recentChecksCount: recent.length,
    recentChecks: recent
  };
}

export function runOutwardCheck({ logFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "check body must be a JSON object" };
  }
  const check = validateOutwardQuery({ kind: body.kind, query: body.query });
  if (!check.ok) {
    appendLog(logFile, {
      action: "outward_blocked",
      kind: String(body.kind || "unknown").slice(0, 32),
      reason: check.reason || check.error,
      ok: false
    });
    return check;
  }

  const tokens = check.query.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const matches = SYNTHETIC_ADVISORIES.filter((a) => {
    if (a.kind !== check.kind) return false;
    const hay = `${a.vendor} ${a.topic} ${a.summary}`.toLowerCase();
    return tokens.some((tok) => hay.includes(tok));
  });

  appendLog(logFile, {
    action: "outward_check",
    kind: check.kind,
    query: check.query,
    matchCount: matches.length,
    ok: true
  });

  return {
    ok: true,
    status: 200,
    source: "outward-window",
    mode: "idle-advisory-local-only",
    kind: check.kind,
    query: check.query,
    matchCount: matches.length,
    matches
  };
}
