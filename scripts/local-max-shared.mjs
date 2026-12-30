// local-max-shared.mjs
//
// The two small pieces the ask endpoint and the LM-5b chat shim must agree on:
// the privacy patterns and the chat-log lock. They live in this one file so
// the shim can adopt them later with a one-line import. Zero dependencies.
//
// The lock is a mkdir mutex. mkdir is atomic, so only one caller wins. A lock
// older than 60 seconds is treated as left behind by a crash and taken over.
import { mkdirSync, statSync, renameSync, rmSync } from 'node:fs';

export const LOCK_STALE_MS = 60 * 1000;
export const LOCK_WAIT_MS = 30 * 1000;
const LOCK_POLL_MS = 25;

// Same list the LM-5b shim uses for staged proposals (local-max-chat.mjs).
export const PRIVACY_PATTERNS = [
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, label: 'email-address' },
  { re: /\+?\d[\d\s().-]{7,}\d/, label: 'phone-number' },
  { re: /meeting notes/i, label: 'meeting-notes-marker' },
  { re: /1-844-880-9142/, label: 'eap-hotline' },
  { re: /\b\d{3}[- ]?\d{3}[- ]?\d{4}\b/, label: 'phone-number-loose' },
];

export function scanPrivacy(text) {
  const hits = [];
  for (const { re, label } of PRIVACY_PATTERNS) {
    if (re.test(text)) hits.push(label);
  }
  return [...new Set(hits)];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function takeOverIfStale(lockPath, staleMs) {
  let age;
  try { age = Date.now() - statSync(lockPath).mtimeMs; } catch { return true; } // gone already
  if (age <= staleMs) return false;
  // Rename first: only one waiter can win the rename, so two waiters never
  // both delete a lock that a third caller has just taken.
  const tomb = `${lockPath}.stale-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    renameSync(lockPath, tomb);
    rmSync(tomb, { recursive: true, force: true });
  } catch { /* someone else took it over first */ }
  return true;
}

// Run fn while holding the lock. Hold it only for the read-modify-write of the
// chat log, never across a model call.
export async function withChatLock(lockPath, fn, { staleMs = LOCK_STALE_MS, waitMs = LOCK_WAIT_MS } = {}) {
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(lockPath);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (takeOverIfStale(lockPath, staleMs)) continue;
      if (Date.now() - started > waitMs) {
        const err = new Error('chat lock wait timed out');
        err.code = 'LOCK_TIMEOUT';
        throw err;
      }
      await sleep(LOCK_POLL_MS);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}
