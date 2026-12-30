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
  { id: "ADV-FW-001", kind: "vulnerability", vendor: "Firewall", topic: "SSL-VPN and Management Interface Hardening", severity: "high", summary: "Disable WAN management access, enforce MFA on SSL-VPN, and verify firmware currency within 30 days." },
  { id: "ADV-M365-002", kind: "procedure", vendor: "Microsoft 365", topic: "Conditional Access and Break-Glass Baseline", severity: "medium", summary: "Block legacy authentication, require phishing-resistant MFA for admins, and keep two break-glass accounts excluded with vault-pointer monitoring." },
  { id: "ADV-BKP-003", kind: "procedure", vendor: "Backup and DR", topic: "3-2-1 Immutable Backup Restore Drill", severity: "medium", summary: "Verify immutable repository lock and run a documented restore drill at least every 30 days." },
  { id: "ADV-AD-004", kind: "vulnerability", vendor: "Active Directory", topic: "NTLM and LDAP Signing with Tiered Admin Separation", severity: "high", summary: "Enforce LDAP signing and channel binding, disable NTLMv1, and isolate Domain Admin credentials from standard workstations." },
  { id: "ADV-INTUNE-005", kind: "procedure", vendor: "Microsoft Intune", topic: "BitLocker Escrow and Endpoint Compliance Policy", severity: "medium", summary: "Verify BitLocker recovery keys escrow to Entra ID and require compliant device status in Conditional Access." },
  { id: "ADV-VMW-006", kind: "vulnerability", vendor: "VMware ESXi", topic: "Hypervisor Management Network Isolation and Patching", severity: "high", summary: "Keep ESXi and vCenter management interfaces on an isolated VLAN with no internet exposure and apply quarterly security patches." },
  { id: "ADV-HV-007", kind: "procedure", vendor: "Hyper-V", topic: "Cluster Quorum and Checkpoint Hygiene", severity: "low", summary: "Audit stale VM checkpoints weekly, confirm cluster witness quorum, and test host failover quarterly." },
  { id: "ADV-SW-008", kind: "procedure", vendor: "Switches and VLANs", topic: "Management VLAN, Spanning Tree and Port Security", severity: "medium", summary: "Separate management VLAN from user and IoT subnets, enable BPDU guard on access ports, and back up running configs." },
  { id: "ADV-WIFI-009", kind: "vulnerability", vendor: "Wireless", topic: "WPA3 Enterprise and Guest Client Isolation", severity: "medium", summary: "Enforce WPA3/WPA2-AES with client isolation on guest SSIDs and isolate IoT devices from corporate VLANs." },
  { id: "ADV-DNS-010", kind: "procedure", vendor: "DNS and Mail Auth", topic: "SPF, DKIM and DMARC Enforcement", severity: "medium", summary: "Verify SPF lookup count stays under 10, rotate DKIM keys annually, and progress DMARC policy to quarantine or reject." },
  { id: "ADV-RMM-011", kind: "vulnerability", vendor: "RMM and Patching", topic: "RMM Agent MFA, Script Signing and Patch SLA", severity: "high", summary: "Require hardware MFA on RMM consoles, enforce script approval workflows, and patch critical OS vulnerabilities within 14 days." },
  { id: "ADV-EDR-012", kind: "procedure", vendor: "Endpoint Security", topic: "EDR Tamper Protection and Exclusion Review", severity: "medium", summary: "Confirm EDR tamper protection is enabled across all endpoints and review path exclusions every 90 days." },
  { id: "ADV-VPN-013", kind: "vulnerability", vendor: "Remote Access VPN", topic: "Split-Tunnel Policy and Stale Certificate Revocation", severity: "medium", summary: "Revoke VPN certificates immediately on user offboarding and enforce MFA on all remote access tunnels." },
  { id: "ADV-COMP-014", kind: "procedure", vendor: "Compliance and Governance", topic: "Quarterly Access Review and Offboarding Checklist", severity: "low", summary: "Run quarterly privileged-role reviews and verify token revocation plus mailbox conversion on every offboarding." }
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

export function runOutwardCheck({ logFile, body, enabled = true } = {}) {
  if (enabled === false) {
    return { ok: false, status: 409, error: "outward_window_disabled", note: "Outward Window is turned off in Settings." };
  }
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
