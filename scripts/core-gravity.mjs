#!/usr/bin/env node
// core-gravity.mjs — the core's gravity field: how strongly each mesh node
// pulls toward the center of the mind. Pure signal aggregation, zero deps,
// no model calls (cost discipline). Run on every heartbeat think-beat and
// by the nightly before consolidate.
//
// Reads:
//   knowledge/{people,projects,topics,places,patterns,library}/*.md  (fact ids, dates, relations)
//   ~/workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat/requirements.md (demand refs, contradictions, dangling)
//   ~/workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat/questions.md     (echo surfacing history)
// Writes: .brain/gravity.json  {"updated": ISO, "weights": {F-id: 0..1}}  (atomic)
//
// v1 formula:
//   w = min(1, 0.10 + 0.25*echo_freq + 0.25*demand_refs + 0.20*recency + 0.20*degree)
//   w *= 1.5 (cap 1.0) for F-IDs named in contradictions or dangling wires.
// Norms are min-max over the mesh. Missing inputs degrade to the 0.10 base.
// The core is NEVER a node: this file scores memories, it does not mint one.
import { readFileSync, writeFileSync, renameSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const HOME = process.env.HOME || '/home/hatch';
const HB = join(HOME, 'workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat');
const OUT = join(ROOT, '.brain', 'gravity.json');

const FID_RE = /F-\d+/g;
const DOMAINS = ['people', 'projects', 'topics', 'places', 'patterns', 'library'];
const REL_RE = /→\s*([A-Z]+(?:-[A-Z]+)*)\s*\[(F-\d+)\]/g;

function atomicWrite(path, text) {
  const tmp = path + '.tmp.' + process.pid;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function readText(p) {
  try { return readFileSync(p, 'utf8'); } catch { return ''; }
}

// ---- mesh: ids, recorded dates, degrees ------------------------------------
function loadMesh() {
  const ids = new Map(); // id -> { date: 'YYYY-MM-DD'|null, line, domain }
  const degree = new Map();
  let files = 0;
  for (const domain of DOMAINS) {
    const dir = join(ROOT, 'knowledge', domain);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.md') || name.startsWith('_')) continue;
      let content;
      try { content = readFileSync(join(dir, name), 'utf8'); } catch { continue; }
      files++;
      for (const line of content.split('\n')) {
        const m = line.match(/^\[(F-\d+)\]/);
        if (!m) continue;
        const id = m[1];
        if (ids.has(id)) continue;
        const d = line.match(/recorded:(\d{4}-\d{2}-\d{2})/);
        ids.set(id, { date: d ? d[1] : null, line: line.slice(0, 500), domain });
        for (const rm of line.matchAll(REL_RE)) {
          const t = rm[2];
          degree.set(id, (degree.get(id) || 0) + 1);
          degree.set(t, (degree.get(t) || 0) + 1);
        }
      }
    }
  }
  return { ids, degree, files };
}

// ---- heartbeat signals ------------------------------------------------------
function fidCounts(text) {
  const c = new Map();
  for (const m of text.matchAll(FID_RE)) c.set(m[0], (c.get(m[0]) || 0) + 1);
  return c;
}

function contradictionAndDangling(reqText) {
  const contra = new Set(), dangling = new Set();
  for (const line of reqText.split('\n')) {
    if (/UNACCEPTABLE/.test(line)) for (const m of line.matchAll(FID_RE)) contra.add(m[0]);
    else if (/BROKEN WIRE/.test(line)) for (const m of line.matchAll(FID_RE)) dangling.add(m[0]);
  }
  return { contra, dangling };
}

// ---- permanence tiers (his spec 2026-10-17: confidence = how sure + how permanent)
// Identity (0.95): name, parents — never changes
// Stable (0.70): car, job, home — changes over years
// Contextual (0.35): specific people/places in one context — one-time
// New (0.15): unvalidated, fresh, demanded — not yet judged
export function permanenceOf(id, line, domain) {
  const t = (line + ' ' + domain).toLowerCase();
  // Identity tier: his name, parents
  if (/\b(family-a|dixit|mother|mummy|mama)\b/.test(t) && /died|passed|2022/.test(t)) return 0.95;
  if (/\b(father|papa|dad)\b/.test(t) && /india|alone|67|68/.test(t)) return 0.95;
  if (/\\bowner-identity\\b/.test(t)) return 0.95;
  if (/date of birth|april 10|2002/.test(t)) return 0.95;
  // Stable tier: car, job, home
  if (/\b(2018|chrysler|300)\b/.test(t) && /car/.test(t)) return 0.70;
  if (/\bf12\.net|f12\b/.test(t) && /job|work|project/.test(t)) return 0.70;
  if (/hillside|burnaby|1bhk|27th/.test(t)) return 0.70;
  // Contextual tier: specific people/places in limited context
  if (domain === 'people' && !/primary-anchor|family-a|family-b/.test(t)) return 0.35;
  if (domain === 'places' && /shop|store|medical|clinic/.test(t)) return 0.35;
  // Default: new/unvalidated
  return 0.15;
}

// ---- main -------------------------------------------------------------------
function main() {
  const { ids, degree, files } = loadMesh();
  if (!ids.size) { console.error('core-gravity: no facts parsed from knowledge/ — refusing'); return 1; }

  const reqText = readText(join(HB, 'requirements.md'));
  const qText = readText(join(HB, 'questions.md'));
  const echoFreq = fidCounts(qText + '\n' + reqText); // surfacing history: questions + current demands
  const demandRefs = fidCounts(reqText);
  const { contra, dangling } = contradictionAndDangling(reqText);
  const hot = new Set([...contra, ...dangling]);

  const norm = (map) => {
    let mx = 0;
    for (const v of map.values()) if (v > mx) mx = v;
    const out = new Map();
    for (const [k, v] of map) out.set(k, mx > 0 ? v / mx : 0);
    return out;
  };
  const echoN = norm(echoFreq), demN = norm(demandRefs), degN = norm(degree);

  // recency: days since recorded, newer = heavier. Undated = 0.
  const nowMs = Date.now();
  let maxAge = 0;
  const ages = new Map();
  for (const [id, f] of ids) {
    if (!f.date) { ages.set(id, -1); continue; }
    const age = Math.max(0, (nowMs - new Date(f.date + 'T00:00:00Z').getTime()) / 86400000);
    ages.set(id, age);
    if (age > maxAge) maxAge = age;
  }
  const recN = new Map();
  for (const [id, age] of ages) recN.set(id, age < 0 ? 0 : (maxAge > 0 ? 1 - age / maxAge : 1));

  const weights = {};
  for (const [id, f] of ids) {
    // His spec 2026-10-17: confidence = permanence base + corroboration signals.
    // Permanence is the anchor. Identity tier (0.95) stays dominant;
    // lower tiers blend more with live signals.
    const perm = permanenceOf(id, f.line || '', f.domain || '');
    const signal = 0.25 * (echoN.get(id) || 0)
      + 0.25 * (demN.get(id) || 0)
      + 0.20 * (recN.get(id) || 0)
      + 0.20 * (degN.get(id) || 0);
    // Blend weight: identity tier keeps 90% permanence, others 70%.
    const permW = perm >= 0.9 ? 0.90 : 0.70;
    let w = perm * permW + signal * (1 - permW);
    if (hot.has(id)) w = Math.min(1, w * 1.5);
    // Floor at 0.10 so nothing vanishes; cap at 1.0.
    weights[id] = Math.round(Math.min(1, Math.max(0.10, w)) * 1000) / 1000;
  }

  atomicWrite(OUT, JSON.stringify({ updated: new Date().toISOString(), weights }, null, 1) + '\n');
  const vals = Object.values(weights);
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  console.log(`core-gravity: ${ids.size} nodes from ${files} files | hot=${hot.size} | avg=${avg.toFixed(3)} -> .brain/gravity.json`);
  return 0;
}

// Guarded so promotion-gate.mjs can import permanenceOf without running the gravity pass.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
