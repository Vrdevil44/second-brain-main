// Unified Settings Store (local gitignored .brain/settings.json).
// Synthetic / local configuration only. AI is ALWAYS OFF by default.

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_SETTINGS = {
  schemaVersion: "settings.v1",
  outwardWindowEnabled: true,
  aiEnabled: false,
  idleLockMinutes: 15,
  freshnessWindowDays: {
    default: 30,
    backup: 14,
    network: 30,
    compliance: 90
  }
};

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

export function loadSettings(settingsFile) {
  const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!settingsFile || !fs.existsSync(settingsFile)) {
    return { ...base, updatedAt: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        ...base,
        outwardWindowEnabled: parsed.outwardWindowEnabled !== undefined ? Boolean(parsed.outwardWindowEnabled) : base.outwardWindowEnabled,
        aiEnabled: parsed.aiEnabled !== undefined ? Boolean(parsed.aiEnabled) : false,
        idleLockMinutes: Number.isInteger(parsed.idleLockMinutes) && parsed.idleLockMinutes >= 1 && parsed.idleLockMinutes <= 240
          ? parsed.idleLockMinutes
          : base.idleLockMinutes,
        freshnessWindowDays: {
          ...base.freshnessWindowDays,
          ...(parsed.freshnessWindowDays && typeof parsed.freshnessWindowDays === "object" ? parsed.freshnessWindowDays : {})
        },
        updatedAt: parsed.updatedAt || null
      };
    }
  } catch {}
  return { ...base, updatedAt: null };
}

export function getSettings({ settingsFile } = {}) {
  return {
    ok: true,
    status: 200,
    source: "settings-store",
    settings: loadSettings(settingsFile)
  };
}

export function patchSettings({ settingsFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "settings patch body must be a JSON object" };
  }
  const allowed = new Set(["outwardWindowEnabled", "aiEnabled", "idleLockMinutes", "freshnessWindowDays"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    return { ok: false, status: 400, error: "unknown_field", fields: unknown };
  }

  const cur = loadSettings(settingsFile);
  if (body.outwardWindowEnabled !== undefined) {
    if (typeof body.outwardWindowEnabled !== "boolean") return { ok: false, status: 400, error: "outwardWindowEnabled must be boolean" };
    cur.outwardWindowEnabled = body.outwardWindowEnabled;
  }
  if (body.aiEnabled !== undefined) {
    if (typeof body.aiEnabled !== "boolean") return { ok: false, status: 400, error: "aiEnabled must be boolean" };
    cur.aiEnabled = body.aiEnabled;
  }
  if (body.idleLockMinutes !== undefined) {
    const n = Number(body.idleLockMinutes);
    if (!Number.isInteger(n) || n < 1 || n > 240) return { ok: false, status: 400, error: "idleLockMinutes must be an integer between 1 and 240" };
    cur.idleLockMinutes = n;
  }
  if (body.freshnessWindowDays !== undefined) {
    if (!body.freshnessWindowDays || typeof body.freshnessWindowDays !== "object" || Array.isArray(body.freshnessWindowDays)) {
      return { ok: false, status: 400, error: "freshnessWindowDays must be an object" };
    }
    const allowedSla = new Set(["default", "backup", "network", "compliance"]);
    for (const [k, v] of Object.entries(body.freshnessWindowDays)) {
      if (!allowedSla.has(k)) return { ok: false, status: 400, error: `unknown freshness SLA key: ${k}` };
      const d = Number(v);
      if (!Number.isInteger(d) || d < 1 || d > 365) return { ok: false, status: 400, error: `freshnessWindowDays.${k} must be 1..365` };
      cur.freshnessWindowDays[k] = d;
    }
  }

  cur.updatedAt = new Date().toISOString();
  if (settingsFile) writeJsonAtomic(settingsFile, cur);
  return {
    ok: true,
    status: 200,
    source: "settings-store",
    settings: cur
  };
}
