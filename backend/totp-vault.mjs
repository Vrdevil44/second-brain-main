// Local-Only TOTP Vault Service (RFC 6238 HMAC-SHA1 via node:crypto, zero external deps).
// Hard security rules:
// - Secrets are stored ONLY in the gitignored local file (.brain/totp-vault.local.json).
// - Secrets are NEVER returned over HTTP, NEVER exported, and NEVER logged.
// - API responses return only metadata (totpId, label, orgId, issuer, digits, period)
//   and ephemeral 6/8-digit TOTP codes with remainingSec.

import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";
import { scanPrivacy } from "./ask-stub.mjs";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "totp";
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export function decodeBase32(input) {
  const cleaned = String(input || "").toUpperCase().replace(/[\s=-]+/g, "");
  if (!cleaned || cleaned.length < 16 || cleaned.length > 128) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function computeTotp(base32Secret, { nowMs = Date.now(), period = 30, digits = 6 } = {}) {
  const key = decodeBase32(base32Secret);
  if (!key || key.length === 0) return null;
  const step = Math.floor(nowMs / 1000 / period);
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  const mod = 10 ** digits;
  const code = String(binary % mod).padStart(digits, "0");
  const elapsedInPeriod = Math.floor(nowMs / 1000) % period;
  const remainingSec = period - elapsedInPeriod;
  return { code, remainingSec, period, digits };
}

function loadVault(vaultFile) {
  if (!vaultFile || !fs.existsSync(vaultFile)) {
    return { schemaVersion: "totp-vault.local.v1", entries: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(vaultFile, "utf8"));
    if (parsed && Array.isArray(parsed.entries)) return parsed;
  } catch {}
  return { schemaVersion: "totp-vault.local.v1", entries: [] };
}

function stripSecret(entry) {
  return {
    totpId: entry.totpId,
    label: entry.label,
    orgId: entry.orgId || null,
    issuer: entry.issuer || "",
    digits: entry.digits || 6,
    period: entry.period || 30,
    secretStoredLocally: true,
    createdAt: entry.createdAt
  };
}

export function listTotpEntries({ vaultFile, orgId = null } = {}) {
  const vault = loadVault(vaultFile);
  let entries = vault.entries;
  if (orgId) entries = entries.filter((e) => e.orgId === orgId);
  return {
    ok: true,
    status: 200,
    source: "totp-vault-local",
    secretStorage: "local-only-never-exported",
    count: entries.length,
    entries: entries.map(stripSecret)
  };
}

export function registerTotpEntry({ vaultFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "totp body must be a JSON object" };
  }
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label || label.length > 100) return { ok: false, status: 400, error: "label required (1..100 chars)" };
  const issuer = typeof body.issuer === "string" ? body.issuer.trim().slice(0, 80) : "";
  const orgId = typeof body.orgId === "string" && body.orgId.trim() ? body.orgId.trim().slice(0, 80) : null;

  const priv = scanPrivacy(`${label} ${issuer}`);
  if (!priv.clean) return { ok: false, status: 422, error: "privacy_refused", patterns: priv.patterns };

  const rawSecret = typeof body.secret === "string" ? body.secret.trim() : "";
  if (!decodeBase32(rawSecret)) {
    return { ok: false, status: 400, error: "secret must be a valid Base32 string (16..128 chars)" };
  }

  const digits = body.digits === 8 ? 8 : 6;
  const period = body.period === 60 ? 60 : 30;
  const vault = loadVault(vaultFile);
  const existing = new Set(vault.entries.map((e) => e.totpId));
  let totpId = `totp-${slugify(label)}`;
  let n = 2;
  while (existing.has(totpId)) { totpId = `totp-${slugify(label)}-${n}`; n++; }

  const entry = {
    totpId,
    label,
    orgId,
    issuer,
    digits,
    period,
    secret: rawSecret.toUpperCase().replace(/[\s=-]+/g, ""),
    createdAt: new Date().toISOString()
  };
  vault.entries.push(entry);
  if (vaultFile) writeJsonAtomic(vaultFile, vault);
  return {
    ok: true,
    status: 201,
    source: "totp-vault-local",
    totpId,
    entry: stripSecret(entry)
  };
}

export function generateTotpCode({ vaultFile, totpId, nowMs = Date.now() } = {}) {
  const vault = loadVault(vaultFile);
  const entry = vault.entries.find((e) => e.totpId === totpId);
  if (!entry) return { ok: false, status: 404, error: `totp entry not found: ${totpId}` };
  const computed = computeTotp(entry.secret, { nowMs, period: entry.period || 30, digits: entry.digits || 6 });
  if (!computed) return { ok: false, status: 500, error: "totp_generation_failed" };
  return {
    ok: true,
    status: 200,
    source: "totp-vault-local",
    totpId: entry.totpId,
    label: entry.label,
    orgId: entry.orgId || null,
    issuer: entry.issuer || "",
    ...computed
  };
}

export function deleteTotpEntry({ vaultFile, totpId } = {}) {
  const vault = loadVault(vaultFile);
  const idx = vault.entries.findIndex((e) => e.totpId === totpId);
  if (idx === -1) return { ok: false, status: 404, error: `totp entry not found: ${totpId}` };
  vault.entries.splice(idx, 1);
  if (vaultFile) writeJsonAtomic(vaultFile, vault);
  return { ok: true, status: 200, source: "totp-vault-local", deleted: totpId };
}
