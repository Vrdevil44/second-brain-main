#!/usr/bin/env node
// Frozen-eval gate (T5.7): candidate must match/beat the incumbent on the sealed
// everyday set (same size) and holdout perplexity may not degrade by more than 5%.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const PPL_TOLERANCE = 1.05;

function validate(name, s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [`${name}: score object missing or malformed`];
  const errs = [];
  const num = (k) => typeof s[k] === 'number' && Number.isFinite(s[k]);
  for (const k of ['everyday_pass', 'everyday_total', 'holdout_ppl']) {
    if (!num(k)) errs.push(`${name}: ${k} must be a finite number`);
  }
  if (errs.length) return errs;
  if (!(s.everyday_total > 0)) errs.push(`${name}: everyday_total must be > 0`);
  if (s.everyday_pass < 0 || s.everyday_pass > s.everyday_total) errs.push(`${name}: everyday_pass must be within 0..everyday_total`);
  if (!(s.holdout_ppl > 0)) errs.push(`${name}: holdout_ppl must be > 0`);
  return errs;
}

export function evaluateGate(candidate, incumbent) {
  const bad = [...validate('candidate', candidate), ...validate('incumbent', incumbent)];
  if (bad.length) return { pass: false, reasons: bad };
  const reasons = [];
  if (candidate.everyday_total !== incumbent.everyday_total) {
    reasons.push(`everyday set size differs (candidate ${candidate.everyday_total} vs incumbent ${incumbent.everyday_total}); the seal must be the same set`);
  } else if (candidate.everyday_pass < incumbent.everyday_pass) {
    reasons.push(`everyday regression: candidate ${candidate.everyday_pass}/${candidate.everyday_total} < incumbent ${incumbent.everyday_pass}/${incumbent.everyday_total}`);
  }
  const limit = incumbent.holdout_ppl * PPL_TOLERANCE;
  if (candidate.holdout_ppl > limit) {
    reasons.push(`holdout perplexity degraded: ${candidate.holdout_ppl} > limit ${limit.toFixed(4)} (incumbent ${incumbent.holdout_ppl} + 5%)`);
  }
  return { pass: reasons.length === 0, reasons };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [cPath, iPath] = process.argv.slice(2);
  if (!cPath || !iPath) {
    console.error('usage: node scripts/distill-gate.mjs <candidate.json> <incumbent.json>');
    process.exit(2);
  }
  let c, i;
  try {
    c = JSON.parse(fs.readFileSync(cPath, 'utf8'));
    i = JSON.parse(fs.readFileSync(iPath, 'utf8'));
  } catch (e) {
    console.error(`cannot read inputs: ${e.message}`);
    process.exit(2);
  }
  const v = evaluateGate(c, i);
  console.log(JSON.stringify(v, null, 2));
  process.exit(v.pass ? 0 : 1);
}
