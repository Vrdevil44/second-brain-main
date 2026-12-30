// Portal auth: pure node:crypto helpers for the brain backend's live routes.
// Password verifier = PBKDF2-SHA256; session token = HMAC-signed {exp}.
import { pbkdf2Sync, randomBytes, createHmac, createHash, timingSafeEqual } from "node:crypto";

const ITERATIONS = 200000;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

const b64u = (buf) => Buffer.from(buf).toString("base64url");

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function hashPassword(password, saltB64) {
  const salt = saltB64 ? Buffer.from(saltB64, "base64") : randomBytes(SALT_BYTES);
  const hash = pbkdf2Sync(String(password), salt, ITERATIONS, KEY_BYTES, "sha256");
  return { salt: salt.toString("base64"), hash: hash.toString("base64") };
}

export function verifyPassword(password, verifier) {
  try {
    if (!verifier || typeof verifier.salt !== "string" || typeof verifier.hash !== "string") return false;
    const got = Buffer.from(hashPassword(password, verifier.salt).hash, "base64");
    return safeEqual(got, Buffer.from(verifier.hash, "base64"));
  } catch (e) {
    return false;
  }
}

function sign(secret, payload) {
  return createHmac("sha256", String(secret)).update(payload).digest();
}

export function issueToken(secret, nowMs, ttlMs = DEFAULT_TTL_MS) {
  const payload = b64u(JSON.stringify({ exp: nowMs + ttlMs }));
  return payload + "." + b64u(sign(secret, payload));
}

export function verifyToken(token, secret, nowMs) {
  try {
    if (typeof token !== "string" || !token || !secret) return { ok: false };
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false };
    const want = sign(secret, parts[0]);
    if (!safeEqual(Buffer.from(parts[1], "base64url"), want)) return { ok: false };
    // base64url decoding is lenient; require the canonical form so a tampered tail can't alias
    if (b64u(want) !== parts[1]) return { ok: false };
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    // session tokens are kindless; any payload carrying a kind (e.g. a device token) is not a session
    if (payload && typeof payload === "object" && "kind" in payload) return { ok: false };
    const { exp } = payload;
    if (typeof exp !== "number" || !Number.isFinite(exp) || nowMs >= exp) return { ok: false };
    return { ok: true, exp };
  } catch (e) {
    return { ok: false };
  }
}

const DEVICE_TTL_MS = 24 * 60 * 60 * 1000;
const WINDOW_TTL_MS = 2 * 60 * 60 * 1000;
const verifierTag = (verifier) => createHash("sha256").update(String(verifier && verifier.hash)).digest("hex").slice(0, 16);

export function issueDeviceToken(secret, verifier, nowMs) {
  const payload = b64u(JSON.stringify({ exp: nowMs + DEVICE_TTL_MS, kind: "device", vh: verifierTag(verifier) }));
  return payload + "." + b64u(sign(secret, payload));
}

export function issueWindowToken(secret, verifier, nowMs) {
  const payload = b64u(JSON.stringify({ exp: nowMs + WINDOW_TTL_MS, kind: "window", vh: verifierTag(verifier) }));
  return payload + "." + b64u(sign(secret, payload));
}

// reason (internal): 'signature' = malformed or forged; the others are well-signed but not usable.
export function verifyDeviceToken(token, secret, verifier, nowMs, opts) {
  try {
    if (typeof token !== "string" || !token || !secret) return { ok: false, reason: "signature" };
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "signature" };
    const want = sign(secret, parts[0]);
    if (!safeEqual(Buffer.from(parts[1], "base64url"), want)) return { ok: false, reason: "signature" };
    if (b64u(want) !== parts[1]) return { ok: false, reason: "signature" };
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (!payload || typeof payload !== "object" || !(payload.kind === "device" || (payload.kind === "window" && !!opts && opts.windowOpen === true))) return { ok: false, reason: "kind" };
    if (payload.vh !== verifierTag(verifier)) return { ok: false, reason: "verifier" };
    const { exp } = payload;
    if (typeof exp !== "number" || !Number.isFinite(exp) || nowMs >= exp) return { ok: false, reason: "expired" };
    return { ok: true, exp };
  } catch (e) {
    return { ok: false, reason: "signature" };
  }
}

const isPlainObject = (d) => !!d && typeof d === "object" && !Array.isArray(d);
const onlyKeys = (d, allowed) => Object.keys(d).every((k) => allowed.includes(k));

export function validateAskBody(data) {
  if (!isPlainObject(data)) return { ok: false, note: "body must be a JSON object" };
  if (!onlyKeys(data, ["question", "quote"])) return { ok: false, note: "body must contain only question and quote" };
  if (typeof data.question !== "string") return { ok: false, note: "question must be a string" };
  const question = data.question.trim();
  if (!question) return { ok: false, note: "question must not be empty" };
  if (question.length > 2000) return { ok: false, note: "question is over 2000 characters" };
  if (data.quote === undefined || data.quote === null) return { ok: true, question, quote: null };
  const q = data.quote;
  if (!isPlainObject(q)) return { ok: false, note: "quote must be an object" };
  if (!onlyKeys(q, ["question", "answer"])) return { ok: false, note: "quote must contain only question and answer" };
  const quote = {};
  for (const f of ["question", "answer"]) {
    if (!(f in q)) continue;
    if (typeof q[f] !== "string") return { ok: false, note: "quote." + f + " must be a string" };
    if (q[f].length > 2000) return { ok: false, note: "quote." + f + " is over 2000 characters" };
    if (f === "question") quote.question = q[f]; else quote.answer = q[f];
  }
  return { ok: true, question, quote };
}

export function validateAuthBody(data) {
  if (!isPlainObject(data)) return { ok: false, note: "body must be a JSON object" };
  if (!onlyKeys(data, ["password", "device"])) return { ok: false, note: "body must contain only password and device" };
  if (typeof data.password !== "string" || data.password.length > 200) return { ok: false, note: "password must be a string of at most 200 characters" };
  if (data.device !== undefined && typeof data.device !== "boolean") return { ok: false, note: "device must be a boolean" };
  return { ok: true, password: data.password, device: data.device === true };
}
