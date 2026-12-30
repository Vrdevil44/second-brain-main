// install-hooks — installs the tracked pre-commit hook (.githooks/pre-commit) into this clone's git hooks directory.
// Zero dependencies. Usage: node scripts/install-hooks.mjs [--check] [--help]
//   (no args)   install the hook (idempotent; never overwrites a foreign hook)
//   --check     exit 0 if the hook is installed, 1 if it is not
//   --help, -h  print usage and exit 0
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(ROOT, '.githooks', 'pre-commit');

const USAGE = `install-hooks — installs the tracked pre-commit hook (.githooks/pre-commit) into this clone's git hooks directory.

Usage: node scripts/install-hooks.mjs [--check] [--help]
  (no args)   install the hook (idempotent; never overwrites a foreign hook)
  --check     exit 0 if the hook is installed, 1 if it is not
  --help, -h  print usage and exit 0`;

function hooksDir() {
  const result = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    const detail = (result.stderr || result.error?.message || '').trim();
    console.error(`install-hooks: could not resolve the git hooks directory${detail ? `: ${detail}` : ''}`);
    process.exit(1);
  }
  const path = result.stdout.trim();
  return isAbsolute(path) ? path : resolve(ROOT, path);
}

function destPath() {
  return join(hooksDir(), 'pre-commit');
}

function isInstalled(dest) {
  let stat;
  try {
    stat = lstatSync(dest);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink()) {
    try {
      const target = readlinkSync(dest);
      const resolved = isAbsolute(target) ? target : resolve(dirname(dest), target);
      return resolved === SOURCE;
    } catch {
      return false;
    }
  }
  if (stat.isFile()) {
    try {
      return readFileSync(dest).equals(readFileSync(SOURCE));
    } catch {
      return false;
    }
  }
  return false;
}

function exists(dest) {
  try {
    lstatSync(dest);
    return true;
  } catch {
    return false;
  }
}

function check() {
  const dest = destPath();
  if (isInstalled(dest)) {
    console.log(`pre-commit hook installed: ${dest}`);
    return 0;
  }
  console.error('pre-commit hook not installed: run node scripts/install-hooks.mjs to install it');
  return 1;
}

function install() {
  if (!existsSync(SOURCE)) {
    console.error(`install-hooks: tracked hook not found: ${SOURCE}`);
    return 1;
  }
  const hooks = hooksDir();
  const dest = join(hooks, 'pre-commit');
  if (isInstalled(dest)) {
    console.log(`already installed: ${dest}`);
    return 0;
  }
  if (exists(dest)) {
    console.error(
      `install-hooks: refusing to overwrite existing pre-commit hook at ${dest}: ` +
        'it is not the tracked hook from .githooks/pre-commit. ' +
        'Merge it with .githooks/pre-commit manually, then re-run this installer.',
    );
    return 1;
  }
  mkdirSync(hooks, { recursive: true });
  try {
    symlinkSync(SOURCE, dest);
    console.log(`installed pre-commit hook: ${dest} -> ${SOURCE}`);
  } catch {
    copyFileSync(SOURCE, dest);
    chmodSync(dest, 0o755);
    console.log(`installed pre-commit hook: ${dest} (copied from ${SOURCE})`);
  }
  return 0;
}

function main(argv) {
  if (argv.length === 0) return install();
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(USAGE);
    return 0;
  }
  if (argv.length === 1 && argv[0] === '--check') return check();
  console.error(USAGE);
  return 2;
}

process.exit(main(process.argv.slice(2)));
