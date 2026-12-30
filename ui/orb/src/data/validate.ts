import type { RecordPatch } from './types';

export const NOTES_MAX = 1000;
export const STATUSES = ['active', 'attention', 'remediation'] as const;
export const NAME_MAX = 120;
export const DOMAINS = ['projects', 'people', 'topics', 'places', 'patterns', 'library', 'systems'] as const;
const ALLOWED = ['name', 'domain', 'notes', 'lastVerified', 'complianceReviewed', 'migrationPlanConfirmed', 'status'] as const;

export type Checked = { ok: true; patch: RecordPatch } | { ok: false; field: string; message: string };
const no = (field: string, message: string): Checked => ({ ok: false, field, message });

export function isRealDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!, t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/**
 * Client-side check that mirrors the backend rules, so a bad edit is stopped with a plain message
 * before it is sent: unknown field, empty value, wrong type, bad date, bad status, notes over 1000.
 * The server still has the last word (secret scan included).
 */
export function validatePatch(input: Record<string, unknown>): Checked {
  const keys = Object.keys(input);
  if (keys.length === 0) return no('', 'Nothing changed.');
  const unknown = keys.find((k) => !(ALLOWED as readonly string[]).includes(k));
  if (unknown) return no(unknown, "That field can't be edited.");
  const out: RecordPatch = {};
  if ('name' in input) {
    const v = input['name'];
    if (typeof v !== 'string') return no('name', 'Name must be text.');
    const t = v.trim();
    if (t === '') return no('name', "Name can't be empty.");
    if (t.length > NAME_MAX) return no('name', `Name is too long (${NAME_MAX} max, you have ${t.length}).`);
    out.name = t;
  }
  if ('domain' in input) {
    const v = input['domain'];
    if (typeof v !== 'string' || !(DOMAINS as readonly string[]).includes(v.trim().toLowerCase())) return no('domain', 'Pick one of the listed domains.');
    out.domain = v.trim().toLowerCase();
  }
  if ('notes' in input) {
    const v = input['notes'];
    if (typeof v !== 'string') return no('notes', 'Notes must be text.');
    const t = v.trim();
    if (t === '') return no('notes', "Notes can't be empty.");
    if (t.length > NOTES_MAX) return no('notes', `Notes are too long (${NOTES_MAX} max, you have ${t.length}).`);
    out.notes = t;
  }
  if ('lastVerified' in input) {
    const v = input['lastVerified'];
    if (typeof v !== 'string' || v.trim() === '') return no('lastVerified', "Date can't be empty.");
    if (!isRealDate(v.trim())) return no('lastVerified', 'Use a date like 2026-12-29.');
    out.lastVerified = v.trim();
  }
  for (const k of ['complianceReviewed', 'migrationPlanConfirmed'] as const) {
    if (k in input) {
      if (typeof input[k] !== 'boolean') return no(k, 'That switch must be on or off.');
      out[k] = input[k] as boolean;
    }
  }
  if ('status' in input) {
    const v = input['status'];
    if (typeof v !== 'string' || !(STATUSES as readonly string[]).includes(v)) return no('status', 'Pick active, attention or remediation.');
    out.status = v as RecordPatch['status'];
  }
  return { ok: true, patch: out };
}
