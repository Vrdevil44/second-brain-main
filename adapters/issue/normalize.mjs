// issue adapter — normalize(raw, ctx) turns one GitHub issue into envelope input (see adapters/README.md).
// Pure: no I/O, no clock. raw = {number, id, title, body, created_at}.
// Issue body written by the Shortcut is a JSON object: {client_uuid, captured_at, text?, url?, media_pointer?}.
// A body that is not that JSON is still captured (text = body or title; uuid derived from the issue id), never dropped.
import { createHash } from 'node:crypto';
import { UUID_RE, canonicalUtc } from '../../scripts/envelope.mjs';

const MEDIA_REPO = 'dream-brain-capture';
const MEDIA_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

// dream-brain-capture/<path> | dream-brain-capture:<path>  ->  canonical pointer, or null. Never any other repo, never "..".
export function parseMediaPointer(p) {
  if (typeof p !== 'string') return null;
  const m = p.trim().match(new RegExp(`^${MEDIA_REPO}[:/](.+)$`));
  if (!m || !MEDIA_PATH_RE.test(m[1]) || m[1].split('/').some((s) => s === '..' || s === '' || s === '.')) return null;
  return { repo: MEDIA_REPO, path: m[1], pointer: `${MEDIA_REPO}/${m[1]}` };
}

// Deterministic UUID-shaped id so a body without client_uuid still dedupes across workflow reruns.
function derivedUuid(issueId) {
  const h = createHash('sha256').update(`issue:${issueId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function parseBody(body) {
  const t = (body || '').trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, '$1');
  if (!t.startsWith('{')) return null;
  try { const o = JSON.parse(t); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}
const str = (v) => (typeof v === 'string' && v.trim() ? v : undefined);

export function normalize(raw) {
  const j = parseBody(raw.body);
  const ext = { number: raw.number };
  const uuid = typeof j?.client_uuid === 'string' && UUID_RE.test(j.client_uuid.toLowerCase()) ? j.client_uuid.toLowerCase() : derivedUuid(raw.id);
  if (uuid !== j?.client_uuid?.toLowerCase?.()) ext.uuid_derived = true;
  let capturedAt;
  try { capturedAt = canonicalUtc(j?.captured_at); } catch { capturedAt = canonicalUtc(raw.created_at); ext.captured_at_from = 'issue-created'; }

  const out = { source: 'issue', captured_at: capturedAt, client_uuid: uuid, ext };
  if (j) {
    out.text = str(j.text); out.url = str(j.url);
    const cmt = str(j.comment); // v3.1: share-time comment travels verbatim; consolidate writes it as cmt:
    if (cmt !== undefined) out.comment = cmt;
    const mp = str(j.media_pointer);
    const parsed = parseMediaPointer(mp);
    if (parsed) out.media_pointer = parsed.pointer;
    else if (mp) ext.media_pointer_invalid = mp.slice(0, 200);
  }
  if (!j || (!out.text && !out.url && !out.media_pointer)) out.text = str(raw.body) || str(raw.title) || `(empty issue #${raw.number})`;
  return out;
}
