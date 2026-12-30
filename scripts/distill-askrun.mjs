#!/usr/bin/env node
// Measurement runner: probe a raw ollama model, or run an ask bundle end to end.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const mode = argv[0];
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    if (argv[i].startsWith('--')) opts[argv[i].slice(2)] = argv[++i];
  }
  return { mode, opts };
}
const usage = () => {
  console.error('usage:\n  distill-askrun.mjs probe --model <name> --set <jsonl> --out <jsonl> [--ollama <url>]\n  distill-askrun.mjs ask --bundle <dir> --set <jsonl> --out <jsonl>');
  process.exit(2);
};
const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

const { mode, opts } = parseArgs(process.argv.slice(2));
if (!['probe', 'ask'].includes(mode) || !opts.set || !opts.out) usage();
if (mode === 'probe' && !opts.model) usage();
if (mode === 'ask' && !opts.bundle) usage();

let rows;
try { rows = readJsonl(opts.set); } catch (e) { console.error(`cannot read set: ${e.message}`); process.exit(2); }
fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
const append = (obj) => fs.appendFileSync(opts.out, JSON.stringify(obj) + '\n');
let ok = 0, failed = 0;

if (mode === 'probe') {
  const base = (opts.ollama || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  for (const row of rows) {
    try {
      const t0 = Date.now();
      const res = await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: opts.model, prompt: row.prompt, stream: false, options: { temperature: 0, num_predict: 160 } }),
      });
      if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
      const j = await res.json();
      const latency_ms = Date.now() - t0;
      const eval_tokens = j.eval_count ?? null;
      const eval_ms = j.eval_duration != null ? Math.round(j.eval_duration / 1e6) : null;
      const tok_s = j.eval_count && j.eval_duration
        ? Math.round((j.eval_count / (j.eval_duration / 1e9)) * 10) / 10 : null;
      append({ id: row.id, area: row.area, model: opts.model, latency_ms, eval_tokens, eval_ms, tok_s, response: j.response ?? '' });
      ok++;
    } catch (e) {
      append({ id: row.id, error: String(e.message || e) });
      failed++;
    }
  }
} else {
  const mod = await import(pathToFileURL(path.resolve(opts.bundle, 'ask.mjs')).href);
  let cfg = mod.boxConfig();
  if (process.env.DISTILL_ASK_ROOT) cfg = { ...cfg, root: process.env.DISTILL_ASK_ROOT };
  for (const row of rows) {
    try {
      const t0 = Date.now();
      const r = await mod.handleAsk({ question: row.q }, cfg, {});
      const latency_ms = Date.now() - t0;
      append({ id: row.id, q: row.q, status: r?.status ?? null, thinker: r?.thinker ?? null, latency_ms, answer: r?.answer ?? null });
      ok++;
    } catch (e) {
      append({ id: row.id, error: String(e.message || e) });
      failed++;
    }
  }
}
console.log(`${mode}: ${ok} ok, ${failed} errors, ${rows.length} rows -> ${opts.out}`);
process.exit(0);
