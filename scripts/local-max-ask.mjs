#!/usr/bin/env node
// Ask bundle tool. The canonical ask implementation is local-max/ask/v1/ask.mjs;
// this script only syncs the shared helpers into the bundle and keeps
// ask-manifest.json honest. It never reads or writes ask.mjs content.
//
//   node scripts/local-max-ask.mjs --build   copy shared + write-gate + retrieval-core, rewrite manifest shas
//   node scripts/local-max-ask.mjs --check   verify bundle files against the manifest (no writes)
//
// ASK-GUIDE.md is a maintained bundle file (frozen from the last generated text);
// it does not follow CONTRACT_VERSION / REFUSAL_REASONS / ASK_LIMITS automatically.

import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ASK_VERSION = 'v1';
const BUNDLE_FILES = ['ask.mjs', 'local-max-shared.mjs', 'write-gate.mjs', 'retrieval-core.mjs', 'seat-budget.mjs', 'ASK-GUIDE.md'];
const SYNCED_FROM_SCRIPTS = ['local-max-shared.mjs', 'write-gate.mjs', 'retrieval-core.mjs', 'seat-budget.mjs'];

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const bundleDir = (root) => join(root, 'local-max', 'ask', ASK_VERSION);

export function buildAsk({ root = resolve(HERE, '..') } = {}) {
  const dest = bundleDir(root);
  mkdirSync(dest, { recursive: true });
  for (const name of SYNCED_FROM_SCRIPTS) copyFileSync(join(HERE, name), join(dest, name));
  const manifestPath = join(dest, 'ask-manifest.json');
  const prior = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const manifest = { ...prior, files: BUNDLE_FILES.map((file) => ({ file, sha256: sha256File(join(dest, file)) })) };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return { dest, manifest };
}

export function checkAsk({ root = resolve(HERE, '..') } = {}) {
  const dest = bundleDir(root);
  const manifest = JSON.parse(readFileSync(join(dest, 'ask-manifest.json'), 'utf8'));
  const drifted = [];
  for (const { file, sha256 } of manifest.files) {
    let actual = null;
    try { actual = sha256File(join(dest, file)); } catch { /* missing file counts as drift */ }
    if (actual !== sha256) drifted.push(file);
  }
  return { ok: drifted.length === 0, drifted };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = process.argv[2];
  if (flag === '--build') {
    const { dest, manifest } = buildAsk();
    console.log(`built ${manifest.files.length} files + manifest in ${dest}`);
  } else if (flag === '--check') {
    const { ok, drifted } = checkAsk();
    if (ok) console.log('ask bundle check: ok');
    else { for (const f of drifted) console.log(`ask bundle check: DRIFT ${f}`); process.exitCode = 1; }
  } else {
    console.error('usage: node scripts/local-max-ask.mjs --build | --check');
    process.exitCode = 2;
  }
}
