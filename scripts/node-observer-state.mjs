// node-observer-state — the only file primitives phase 4E needs: an O_EXCL lockfile and an atomic (tmp + rename) JSON write.
// Kept OUT of node-lifecycle.mjs so that module stays free of unlink/rename/write (its invariant 3). These touch only
// .brain/ observer scratch (lock + watermark), never pages, facts, or the ledger. Zero deps.
import { writeFileSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs';

// Returns a release() function, or null when the lock is already held (caller returns silently).
export function acquireLock(path) {
  let fd;
  try { fd = openSync(path, 'wx'); } catch { return null; }
  return () => { try { closeSync(fd); } catch { /* closed */ } try { unlinkSync(path); } catch { /* already gone */ } };
}

export function writeJsonAtomic(path, obj) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj) + '\n');
  renameSync(tmp, path);
}
