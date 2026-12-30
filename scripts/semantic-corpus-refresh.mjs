#!/usr/bin/env node
// semantic-corpus-refresh — keep the LIVE ask corpus in step with the merged tree.
//
// The backend's ask path serves from a standalone snapshot root:
// loadCorpus reads its knowledge/**.md + core/facts.jsonl, and the
// semantic leg reads its .brain/embeddings.jsonl.
// Consolidation merges into master and rebuilds INDEX/graph/census there,
// but until 2026-11-22 NOTHING in the merge chain synced this snapshot or
// rebuilt its index — the only historical refresh was the criteria-driven
// embedding-refresh driver's wire step, which fires at >=50 new facts or
// >=7 days, leaves the index untouched on a gate FAIL, and indexes whatever
// copy happens to sit in semantic-prod. Result (2026-11-22): two merges
// landed 104 facts, the KB panel showed them, and portal asks still
// retrieved the frozen 2026-11-15/16 snapshot (F-2556 invisible).
//
// This script is the missing trigger, wired into consolidate.mjs step 10
// (fail-soft, after doctor). It is drift-gated and no-ops when the corpus
// already matches the source tree: fact-id sets equal, every knowledge file
// the same size, and the index at least as new as the corpus files it was
// built from. On drift it mirrors knowledge/ + core/facts.jsonl into the
// snapshot, backs up the old index (the wire step's precedent), and re-runs
// the indexer INCREMENTALLY under the incumbent (majority) model — no model
// change, no gate, no Kaggle.
//
// Usage: node scripts/semantic-corpus-refresh.mjs [--dry-run]
// Env:   BRAIN_ROOT             source tree (default: this repo)
//        BRAIN_SEMANTIC_ROOT    corpus root (required)
//        LOCAL_MAX_FACTS_ROOT   corpus root (same meaning as the backend's)
// Exit:  0 ok / skipped / in-sync · 1 failed (caller logs it; a consolidation
//        run never fails on this step).

import { existsSync, readFileSync, readdirSync, statSync, copyFileSync, cpSync, rmSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.BRAIN_ROOT || join(SCRIPTS, '..'));
const SEMANTIC_ROOT_RAW = process.env.BRAIN_SEMANTIC_ROOT || process.env.LOCAL_MAX_FACTS_ROOT;
const SEMANTIC_ROOT = SEMANTIC_ROOT_RAW ? resolve(SEMANTIC_ROOT_RAW) : null;
const DRY_RUN = process.argv.includes('--dry-run');
const INDEXER_TIMEOUT_MS = 19 * 60 * 1000;

const say = (m) => console.log(`corpus-refresh: ${m}`);

if (!SEMANTIC_ROOT) {
  say('FAILED: no corpus root configured — set BRAIN_SEMANTIC_ROOT or LOCAL_MAX_FACTS_ROOT');
  process.exit(1);
}

function walkMd(dir, out = []) {
  let names;
  try { names = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of names) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walkMd(p, out);
    else if (ent.isFile() && ent.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// Per-file signature of a knowledge/ tree: rel path -> size, the fact-id set
// (the same extraction the backend's refresh-trigger block and the refresh
// driver's --check both use), and the newest file mtime.
function treeSignature(knowledgeDir) {
  const files = new Map();
  const ids = new Set();
  let maxMtimeMs = 0;
  for (const p of walkMd(knowledgeDir)) {
    let st, text;
    try { st = statSync(p); text = readFileSync(p, 'utf8'); } catch { continue; }
    files.set(relative(knowledgeDir, p), st.size);
    if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
    for (const m of text.matchAll(/\bF-\d{3,}\b/g)) ids.add(m[0]);
  }
  return { files, ids, maxMtimeMs };
}

function readIndex(indexPath) {
  const byModel = new Map();
  let total = 0;
  for (const line of readFileSync(indexPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || typeof r.id !== 'string' || typeof r.model !== 'string') continue;
    total++;
    if (!byModel.has(r.model)) byModel.set(r.model, new Set());
    byModel.get(r.model).add(r.id);
  }
  let model = null, best = -1;
  for (const [m, ids] of byModel) if (ids.size > best) { best = ids.size; model = m; }
  return { total, model, ids: model ? byModel.get(model) : new Set() };
}

function main() {
  if (SEMANTIC_ROOT === ROOT) { say('skipped (corpus root is the source tree)'); return 0; }
  const srcKnowledge = join(ROOT, 'knowledge');
  const dstKnowledge = join(SEMANTIC_ROOT, 'knowledge');
  const indexPath = join(SEMANTIC_ROOT, '.brain', 'embeddings.jsonl');
  if (!existsSync(dstKnowledge) || !existsSync(indexPath)) {
    say(`skipped (no live corpus at ${SEMANTIC_ROOT})`);
    return 0;
  }
  if (!existsSync(srcKnowledge)) { say(`FAILED: source knowledge/ missing under ${ROOT}`); return 1; }

  const src = treeSignature(srcKnowledge);
  const dst = treeSignature(dstKnowledge);
  const before = readIndex(indexPath);
  if (!before.model) { say('FAILED: live index has no usable rows; refusing to guess the model'); return 1; }

  const missingInDst = [...src.ids].filter((id) => !dst.ids.has(id));
  const staleInDst = [...dst.ids].filter((id) => !src.ids.has(id));
  let sizeDrift = 0;
  for (const [rel, size] of src.files) if (dst.files.get(rel) !== size) sizeDrift++;
  for (const rel of dst.files.keys()) if (!src.files.has(rel)) sizeDrift++;
  const srcCore = join(ROOT, 'core', 'facts.jsonl');
  const dstCore = join(SEMANTIC_ROOT, 'core', 'facts.jsonl');
  const coreSize = (p) => { try { return statSync(p).size; } catch { return -1; } };
  const coreDrift = coreSize(srcCore) !== coreSize(dstCore);
  // The index is stale if it predates the corpus files it should cover —
  // catches in-place fact-text edits that keep ids and sizes unchanged
  // (the clone's checkout refreshes their mtimes, rsync -a preserves them).
  const indexStale = statSync(indexPath).mtimeMs < Math.max(dst.maxMtimeMs, coreSize(dstCore) >= 0 ? statSync(dstCore).mtimeMs : 0);

  if (!missingInDst.length && !staleInDst.length && !sizeDrift && !coreDrift && !indexStale) {
    say(`in sync (${src.ids.size} facts, ${before.total} index rows, model ${before.model})`);
    return 0;
  }
  say(`drift: ${missingInDst.length} new, ${staleInDst.length} stale, ${sizeDrift} file size diffs, core ${coreDrift ? 'differs' : 'same'}, index ${indexStale ? 'stale' : 'fresh'} (model ${before.model})`);
  if (DRY_RUN) { say('dry-run: would mirror knowledge/ + core/facts.jsonl and reindex'); return 0; }

  // Mirror the corpus files the ask path actually reads: knowledge/**
  // (aliases.json rides along inside it) and core/facts.jsonl.
  const rsync = spawnSync('rsync', ['-a', '--delete', srcKnowledge + '/', dstKnowledge + '/'], { encoding: 'utf8' });
  if (rsync.error || rsync.status !== 0) {
    // Fallback for hosts without rsync: copy over, then delete extras.
    cpSync(srcKnowledge, dstKnowledge, { recursive: true, force: true });
    for (const p of walkMd(dstKnowledge)) {
      if (!src.files.has(relative(dstKnowledge, p))) rmSync(p, { force: true });
    }
    if (rsync.error) say(`rsync unavailable (${rsync.error.message}); used fs copy`);
  }
  if (existsSync(srcCore) && existsSync(join(SEMANTIC_ROOT, 'core'))) copyFileSync(srcCore, dstCore);

  // Back up the index before touching it (embedding-refresh wire precedent).
  const stamp = new Date().toISOString().slice(0, 10);
  copyFileSync(indexPath, `${indexPath}.bak-corpus-refresh-${stamp}`);

  // Incremental reindex under the INCUMBENT model — a different model would
  // strand the new rows outside the majority-model row set the ask path reads.
  const idx = spawnSync(process.execPath, [join(SCRIPTS, 'semantic-retrieval.mjs'), '--index', '--model', before.model], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: INDEXER_TIMEOUT_MS,
    env: { ...process.env, BRAIN_ROOT: SEMANTIC_ROOT, BRAIN_EMBED_MODEL: before.model },
  });
  if (idx.error || idx.status !== 0) {
    say(`FAILED: indexer exit ${idx.status ?? 'signal'} — ${String(idx.stderr || idx.error?.message || '').slice(0, 200)}`);
    return 1;
  }
  const after = readIndex(indexPath);
  say(`synced: ${src.ids.size} facts, index rows ${before.total} -> ${after.total} (model ${after.model})`);
  return 0;
}

try { process.exit(main()); } catch (e) { say(`FAILED: ${e.message}`); process.exit(1); }
