#!/usr/bin/env node
// Score a model's answers on a sealed chunk eval. usage:
//   node scripts/chunk-eval.mjs <eval-sealed.jsonl> <answers.jsonl {id,response}> [holdout_ppl]
// Prints {everyday_pass, everyday_total, holdout_ppl} for scripts/distill-gate.mjs.
import fs from 'node:fs';
const rd = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const [evalPath, ansPath, ppl] = process.argv.slice(2);
if (!evalPath || !ansPath) { console.error('usage: chunk-eval.mjs <eval-sealed.jsonl> <answers.jsonl> [holdout_ppl]'); process.exit(2); }
const ans = new Map(rd(ansPath).map((a) => [a.id, String(a.response || '')]));
let pass = 0; const rows = rd(evalPath);
const fails = [];
for (const r of rows) {
  const a = ans.get(r.id) ?? '';
  const ok = r.must_include.every((s) => a.toLowerCase().includes(s.toLowerCase())) && r.must_not_include.every((s) => !a.includes(s)) && !/—/.test(a);
  if (ok) pass++; else fails.push(r.id);
}
console.log(JSON.stringify({ everyday_pass: pass, everyday_total: rows.length, holdout_ppl: ppl ? Number(ppl) : null, failed: fails }));
