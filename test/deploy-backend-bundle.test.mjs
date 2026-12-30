// deploy-backend.sh must ship the WHOLE ask bundle (Wave 4, C11): a new ask.mjs against old siblings on the box is a broken ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const sh = readFileSync(join(REPO, 'scripts', 'deploy-backend.sh'), 'utf8');

test('deploy-backend.sh parses (bash -n)', () => {
  assert.equal(spawnSync('bash', ['-n', join(REPO, 'scripts', 'deploy-backend.sh')]).status, 0);
});

test('the ask file set comes from ask-manifest.json (no hard-coded list to drift) and includes the manifest itself', () => {
  assert.match(sh, /ask_files\(\)/);
  assert.match(sh, /ASK_FILES\+=\(ask-manifest\.json\)/);
  assert.ok(!/BOX_ASK=\/root/.test(sh), 'the single-file ask.mjs path is gone');
});

test('--check compares every bundle file; deploy sha-verifies them before the restart and keeps a rollback copy first', () => {
  assert.match(sh, /for f in "\$\{ASK_FILES\[@\]\}"; do compare "local-max\/ask\/v1\/\$f \(ask bundle\)"/);
  const iVerify = sh.indexOf('NOT restarting (rollback copy');
  const iRestart = sh.indexOf('systemctl restart brain-backend');
  const iRollback = sh.indexOf('rollback="$BOX_BACKUPS/ask-v1-$stamp"');
  const iFirstAskCopy = sh.indexOf('box cp "$WIN_HOME/$STAGE_PREFIX$f" "$BOX_ASK_DIR/$f"');
  assert.ok(iRollback > 0 && iRollback < iFirstAskCopy, 'rollback copy must precede the first overwrite');
  assert.ok(iVerify > iFirstAskCopy && iVerify < iRestart, 'sha verification must precede the restart');
  assert.match(sh, /chmod -R a-w "\$rollback"/);
});

test('named-file copy only: no rsync, no delete of box bundle files, no directory sync', () => {
  assert.ok(!/rsync|rm -rf|--delete/.test(sh));
  assert.ok(!/box rm -f "\$BOX_ASK_DIR/.test(sh));
});

test('the repo checks its own bundle against ask-manifest.json before it touches the box', () => {
  assert.match(sh, /does not match ask-manifest\.json \(sha256\)/);
});
