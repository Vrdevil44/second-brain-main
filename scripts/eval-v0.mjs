#!/usr/bin/env node
// eval-v0 — grep-only recall eval: each question passes if every `expect` string appears
// (case-insensitive) somewhere in the repo. Zero dependencies.
// Exit codes: 0 all pass · 1 any fail / bad question file · 2 usage.
// Usage: BRAIN_ROOT=. node scripts/eval-v0.mjs [questions.jsonl ...]
// Default sets: .brain/eval/questions.jsonl + .brain/eval/questions-v0.jsonl (if present).
// Question: {"id","q","expect":["needle",...]}; extra keys (via, fact) are ignored.
// The grep skips .git/ and .brain/eval/ so a question can never match its own answer key.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const EXCLUDE = ['.git', '.brain/eval'];
const DEFAULT_SETS = ['.brain/eval/questions.jsonl', '.brain/eval/questions-v0.jsonl'];

// ---------- small utils ----------
class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg) => { throw new Exit(code, msg); };
const P = (...a) => join(ROOT, ...a);
const rel = (p) => relative(ROOT, p).split(sep).join('/');
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

function walk(dir) {
  let out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names.sort()) {
    const p = join(dir, n);
    if (EXCLUDE.includes(rel(p))) continue;
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out;
}

function loadQuestions(file) {
  if (!existsSync(file)) die(1, `${rel(file)} missing`);
  return read(file).split('\n').map((l, i) => [l, i + 1]).filter(([l]) => l.trim() && !l.startsWith('#')).map(([l, n]) => {
    let q;
    try { q = JSON.parse(l); } catch { die(1, `${rel(file)} line ${n}: invalid JSON`); }
    if (q.unknown) { if (!q.id || !q.q || !q.probe) die(1, `${rel(file)} line ${n}: unknown question needs id, q, probe`); return q; }
    if (!q.id || !q.q || !Array.isArray(q.expect) || !q.expect.length) die(1, `${rel(file)} line ${n}: need id, q, expect[]`);
    return q;
  });
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`eval-v0 — grep-only recall eval (PASS/FAIL per question, exit 1 on any fail)

Usage: BRAIN_ROOT=. node scripts/eval-v0.mjs [questions.jsonl ...]
Default sets: .brain/eval/questions.jsonl, .brain/eval/questions-v0.jsonl
Questions with "unknown":true + "probe" pass only if the probe is absent from the repo AND scripts/search.mjs returns zero hits
(the 'Unrecorded' contract). EVAL GATE: 0 false memories — any unknown that returns a hit fails the run.
A question passes when every "expect" string is found (case-insensitive) in some repo file.
Skips .git/ and .brain/eval/. Exit codes: 0 all pass · 1 any fail · 2 usage.`);
    return 0;
  }
  const bad = argv.find((a) => a.startsWith('-'));
  if (bad) die(2, `unknown option: ${bad}`);
  const sets = argv.length ? argv.map((f) => resolve(f)) : DEFAULT_SETS.map((f) => P(f)).filter(existsSync);
  if (!sets.length) die(1, 'no question files found');

  const questions = sets.flatMap(loadQuestions);
  // Data dirs + protocol docs only: the brain "remembers" its data and its operating
  // protocol (L0/L1 in the tiered-read design), not its own source code or build docs.
  // (A probe word appearing in scripts/ or test/ — e.g. a classifier regex — is not a memory.)
  const DATA_DIRS = ['knowledge', 'core', 'daily-dump', 'inbox', 'organized', 'reports', 'media'];
  const PROTOCOL_FILES = ['SYNC.md', 'CLAUDE.md', 'INDEX.md', 'schema/fact.v1.md'];
  // Shadow/dry-run reports are calibration methodology, not brain data: a reuse-gate
  // shadow sweep names invented probe candidates by design (e.g. a made-up page title),
  // and a probe word landing in one is not the brain remembering it. They are excluded
  // from both legs (unknown probes and needle search) — the same class of exclusion as
  // knowledge/library/ below. D12 (night chain, 2026-11-13): chosen over moving the
  // report out of reports/ because reports/ is the sweep's documented home and the
  // carve-out protects every future shadow sweep, not just this file; reversible in
  // one line.
  const isShadowReport = (p) => rel(p).startsWith('reports/') && rel(p).includes('-shadow-');
  const docs = [
    ...DATA_DIRS.flatMap((d) => walk(join(ROOT, d))).filter((p) => !isShadowReport(p)),
    ...PROTOCOL_FILES.map((f) => join(ROOT, f)).filter((p) => existsSync(p)),
  ].map((p) => ({ path: rel(p), text: read(p).toLowerCase() }));
  let passed = 0; let falseMemories = 0;
  for (const q of questions) {
    if (q.unknown) { // planted unknown: the brain must answer "Unrecorded" — any hit is a false memory
      // Library reference material (dictionaries, etc.) is NOT personal memory:
      // a dictionary defining "mortgage" is not the brain claiming he has one.
      const probe = String(q.probe).toLowerCase();
      // Benign compounds are not memories: "passport-size photographs" in a KYC
      // notice is not the brain knowing his passport number. Scrub them before
      // the probe check so the gate stays strict without false alarms.
      const BENIGN = { passport: /passport[-\s]?(?:size|sized|photo|photographs?)/g };
      const scrub = (t) => { const re = BENIGN[probe]; return re ? t.replace(re, '') : t; };
      // Wiring lane (2026-11-15): dictionary terms now also live as fact lines
      // (key:dict-*) on the library pages and in their processed inbox
      // proposals, so the library exemption above must follow the CONTENT, not
      // just the knowledge/library/ path: a dictionary-definition fact line is
      // reference material wherever it is filed, in both legs. A genuine
      // personal fact (any other key) still trips the gate.
      const scrubDict = (t) => t.split('\n').filter((l) => !l.includes('key:dict-')).join('\n');
      const isDictHit = (h) => String(h.key || '').startsWith('dict-') || String(h.page || '').startsWith('knowledge/library/');
      const grep = docs.find((d) => !d.path.startsWith('knowledge/library/') && scrub(scrubDict(d.text)).includes(probe));
      const r = spawnSync(process.execPath, [P('scripts', 'search.mjs'), q.probe, '--json'], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: ROOT } });
      let n = -1; try { n = JSON.parse(r.stdout).hits.filter((h) => !isDictHit(h) && scrub(String(h.text || '').toLowerCase()).includes(probe)).length; } catch { /* leave -1 */ }
      const ok = !grep && n === 0;
      if (ok) passed++; else falseMemories++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${q.id} ${q.q} — ${ok ? 'Unrecorded' : `FALSE MEMORY (${grep ? 'grep ' + grep.path : 'search hits ' + n})`}`);
      continue;
    }
    const miss = [];
    const where = [];
    for (const needle of q.expect) {
      const hit = docs.find((d) => d.text.includes(String(needle).toLowerCase()));
      if (hit) where.push(hit.path); else miss.push(needle);
    }
    const ok = miss.length === 0;
    if (ok) passed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${q.id} ${q.q} — ${ok ? where[0] : `not found: ${miss.join(', ')}`}`);
  }
  console.log(`eval-v0: ${passed}/${questions.length} passed, false memories: ${falseMemories} (gate: 0)`);
  return passed === questions.length ? 0 : 1;
}

try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
  if (e instanceof Exit) { console.error(e.message); process.exitCode = e.code; } else throw e;
}
