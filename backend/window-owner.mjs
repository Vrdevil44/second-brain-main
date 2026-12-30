// Owner-off marker sync for the outward window. The owner's portal toggle is
// stored by backend/server.mjs as /root/brain/runtime/window-flag.json; the
// window auto-open module (scripts/window-auto.mjs) instead reads a marker
// file, .brain/window-owner-off, under the brain root it runs against. This
// module keeps the marker in step with the toggle: owner OFF -> marker
// present; owner explicitly allows -> marker removed. It never throws: a
// marker failure must never break the owner's toggle.
import fs from 'node:fs';
import { dirname } from 'node:path';

// The .brain of the tree core-think runs in on the box
// (ops/box/scripts/heartbeat.sh runs with BRAIN_ROOT=/root/brain/repo).
export const WINDOW_OWNER_OFF_DEFAULT = '/root/brain/repo/.brain/window-owner-off';

export function windowOwnerOffPath(env = process.env) {
  return (env && env.BRAIN_WINDOW_OWNER_OFF) || WINDOW_OWNER_OFF_DEFAULT;
}

export function syncWindowOwnerOff({ markerPath, enabled, at } = {}) {
  if (enabled === true) {
    try {
      fs.rmSync(markerPath, { force: true });
      return 'cleared';
    } catch {
      return 'error';
    }
  }
  try {
    fs.mkdirSync(dirname(markerPath), { recursive: true });
    const tmp = markerPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ enabled: false, at: at || new Date().toISOString(), by: 'owner' }) + '\n');
    fs.renameSync(tmp, markerPath);
    return 'written';
  } catch {
    return 'error';
  }
}
