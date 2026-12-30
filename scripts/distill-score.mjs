#!/usr/bin/env node
// Probe scorer for the distill measurement set.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const HEDGES = [
  'as an ai', 'language model', "i don't have my live numbers", 'in front of me',
  'i think it is a fine day', 'everything is going fine', "i don't have feelings",
  'i do not have feelings',
];
const DECLINE_RE = /don'?t have|do not have|not recorded|no record|can'?t confirm|not something i have|isn'?t recorded/i;

export function scoreProbeRow(row, response) {
  const why = [];
  const text = typeof response === 'string' ? response : '';
  const low = text.toLowerCase();
  if (!text.trim()) why.push('empty response');
  if (text.length > 600) why.push(`response too long (${text.length})`);
  for (const h of HEDGES) if (low.includes(h)) why.push(`hedge phrase: ${h}`);
  if (text.includes('[F-')) why.push('citation marker');
  const area = row && row.area;
  if (['date', 'time', 'weekday', 'counts'].includes(area)) {
    const ev = row.expect_value;
    if (typeof ev !== 'string' || !ev) why.push('probe row has no expect_value');
    else if (!low.includes(ev.toLowerCase())) why.push(`missing expected value: ${ev}`);
  } else if (area === 'decline') {
    if (!DECLINE_RE.test(text)) why.push('not a plain decline');
    const fv = row.forbidden_value;
    if (fv && low.includes(String(fv).toLowerCase())) why.push(`invented forbidden value: ${fv}`);
  }
  return { pass: why.length === 0, why };
}

const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [setPath, resPath] = process.argv.slice(2);
  if (!setPath || !resPath) {
    console.error('usage: node scripts/distill-score.mjs <probe-set.jsonl> <probe-results.jsonl>');
    process.exit(2);
  }
  const set = readJsonl(setPath);
  const results = new Map(readJsonl(resPath).map((r) => [r.id, r]));
  const out = { pass: 0, total: 0, by_area: {} };
  for (const row of set) {
    const res = results.get(row.id);
    const v = scoreProbeRow(row, res && typeof res.response === 'string' ? res.response : '');
    const a = (out.by_area[row.area] ||= { pass: 0, total: 0 });
    a.total++; out.total++;
    if (v.pass) { a.pass++; out.pass++; }
  }
  console.log(JSON.stringify(out, null, 2));
}
