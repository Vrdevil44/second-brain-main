#!/usr/bin/env node
// merge-on-confirmation.mjs — Phase 6 (g6): sibling pages about the same thing converge into one node once their
// shared facts are confirmed. Deterministic, no model, no network, zero dependencies. Importable without side effects.
//   T6.1 detectSiblingSets   confirmation detector (read-only)
//   T6.2 planSiblingMerges / runSiblingMerges   all-or-nothing auto-merge per set; nothing is ever deleted
//   T6.3 merge-quality scoring + at most one governed core demand when the yield is poor
//
//   node scripts/merge-on-confirmation.mjs [detect|nightly] [--root DIR] [--now ISO] [--dry-run] [--json]
//   exit 0 on success (poor quality is still 0), 2 on usage. BRAIN_WRITES=0 puts nightly in detection-only mode.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THRESHOLDS } from './consolidation-intel.mjs';
import { addDemand, readDemands } from './demands.mjs';
import { CORE_CEILING, countOpenCoreDemands } from './core-demands.mjs';

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(SELF), '..');

export const EFFECTS = {
  detect: { reads: ['knowledge/**/*.md', 'people/**/*.md', 'projects/**/*.md', 'topics/**/*.md'], writes: [], network: false, process: [] },
  nightly: {
    reads: ['knowledge/**/*.md', 'people/**/*.md', 'projects/**/*.md', 'topics/**/*.md', '.brain/next-id', '.brain/merge.lock', 'core/demands.jsonl'],
    writes: ['merged pages (temp file + rename)', '.brain/next-id', '.brain/sibling-merges.jsonl', '.brain/merge-quality.jsonl', 'core/aliases.jsonl', '.brain/merge.lock', 'at most one core demand via the demand store'],
    network: false,
    process: [],
  },
};

const SCAN_DIRS = ['knowledge', 'people', 'projects', 'topics'];
const CONF_RANK = { stated: 3, observed: 2, inferred: 1 };
const STOP = new Set('a an the and or of to in on at for with is are was were be been has have had his her he she it its this that as by from but not no also into than then so very'.split(' '));
const OPEN = new Set(['proposed', 'approved', 'in-work']);
const TOKEN_TAG = 'merge-on-confirmation';

// ---------- helpers ----------
const lf = (t) => String(t).replace(/\r\n/g, '\n');
const toDate = (now) => (now instanceof Date ? now : new Date(now ?? process.env.BRAIN_NOW ?? Date.now()));
const isoOf = (now) => toDate(now).toISOString();
const dayOf = (now) => isoOf(now).slice(0, 10);
const effDry = (dryRun) => (dryRun !== undefined && dryRun !== null ? Boolean(dryRun) : process.env.BRAIN_WRITES === '0');
const rootOf = (root) => path.resolve(root || process.env.BRAIN_ROOT || DEFAULT_ROOT);
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const normText = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => !STOP.has(w)) || []);
const rankOf = (f) => CONF_RANK[f.conf] || 0;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function nearDup(a, b) {
  const ta = tokens(a); const tb = tokens(b);
  if (ta.size < 3 || tb.size < 3) return false;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return inter / (ta.size + tb.size - inter) >= 0.8;
}
const compatible = (a, b) => normText(a.text) === normText(b.text) || nearDup(a.text, b.text);

function walkMd(dir) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkMd(p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

export function parseFact(line, idx) {
  const first = line.indexOf(' | ');
  const last = line.lastIndexOf(' | ');
  const prefix = first >= 0 ? line.slice(0, first) : line;
  const prov = last > first && first >= 0 ? line.slice(last + 3) : '';
  const text = last > first && first >= 0 ? line.slice(first + 3, last).trim() : '';
  const g = (re, s) => (s.match(re) || [])[1] || null;
  const status = g(/\bstatus:(\S+)/, prefix);
  return {
    idx, line,
    id: g(/^\[(F-\d+)\]/, prefix),
    status,
    contests: g(/\bcontests:(F-\d+)/, prefix),
    supersededBy: g(/\bsuperseded_by:(F-\d+)/, prefix),
    text,
    src: g(/\bsrc:(\S+)/, prov),
    conf: g(/\bconf:(\S+)/, prov),
    key: g(/\bkey:(\S+)/, prov),
    ev: g(/\bev:(\S+)/, prov),
    living: status === 'active' || status === 'contested',
  };
}

function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) return null;
  const fm = {};
  for (const l of m[1].split('\n')) {
    const k = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(l);
    if (k) fm[k[1]] = k[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return fm;
}

function loadPages(root) {
  const eligible = [];
  const all = [];
  for (const d of SCAN_DIRS) {
    for (const abs of walkMd(path.join(root, d))) {
      const text = lf(fs.readFileSync(abs, 'utf8'));
      const lines = text.split('\n');
      const facts = [];
      lines.forEach((l, i) => { if (l.startsWith('[F-')) facts.push(parseFact(l, i)); });
      const page = path.relative(root, abs).split(path.sep).join('/');
      all.push({ page, facts });
      if (path.basename(abs).startsWith('_')) continue;
      const fm = frontmatter(text);
      if (!fm || !fm.id || !fm.kind) continue;
      const state = fm.state || 'active';
      if (state === 'merged' || state === 'dormant') continue;
      eligible.push({ abs, page, text, lines, facts, id: fm.id, kind: fm.kind, title: fm.title || '', living: facts.filter((f) => f.living) });
    }
  }
  return { pages: eligible.sort((a, b) => byStr(a.id, b.id) || byStr(a.page, b.page)), all };
}

const keyedLiving = (p) => {
  const m = new Map();
  for (const f of p.living) if (f.key) { if (!m.has(f.key)) m.set(f.key, []); m.get(f.key).push(f); }
  return m;
};

// ====================================================================
// T6.1 — detector
// ====================================================================
function detectOn(pages) {
  const info = pages.map((p) => ({ p, keys: keyedLiving(p), nt: normText(p.title) }));
  const parent = info.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < info.length; i += 1) {
    for (let j = i + 1; j < info.length; j += 1) {
      const A = info[i]; const B = info[j];
      if (A.p.kind !== B.p.kind) continue;
      const shared = [...A.keys.keys()].filter((k) => B.keys.has(k));
      if (!shared.length) continue;
      let edge = shared.length >= 2 || (A.nt && A.nt === B.nt);
      if (!edge) edge = A.p.living.some((fa) => B.p.living.some((fb) => nearDup(fa.text, fb.text)));
      if (edge) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  info.forEach((x, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(x); });
  const sets = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const carriers = new Map();
    for (const m of members) for (const [k, fs_] of m.keys) { if (!carriers.has(k)) carriers.set(k, []); carriers.get(k).push(...fs_.map((f) => ({ f, page: m.p.id }))); }
    const groupKeys = [];
    let ok = true;
    for (const [k, cs] of carriers) {
      if (new Set(cs.map((c) => c.page)).size < 2) continue;
      groupKeys.push(k);
      const top = Math.max(...cs.map((c) => rankOf(c.f)));
      if (top !== 3) { ok = false; break; }
      if (cs.some((c) => c.f.status === 'contested' || c.f.contests)) { ok = false; break; }
      const tops = cs.filter((c) => rankOf(c.f) === top);
      for (let a = 0; a < tops.length && ok; a += 1) for (let b = a + 1; b < tops.length; b += 1) if (!compatible(tops[a].f, tops[b].f)) { ok = false; break; }
      if (!ok) break;
    }
    if (!ok || !groupKeys.length) continue;
    const ranked = members.map((m) => m.p).sort((a, b) => (b.living.length - a.living.length)
      || (b.living.filter((f) => f.conf === 'stated').length - a.living.filter((f) => f.conf === 'stated').length)
      || byStr(a.id, b.id));
    const [target, ...rest] = ranked;
    const keys = groupKeys.sort();
    sets.push({
      targetId: target.id, targetPage: target.page,
      sources: rest.map((p) => ({ id: p.id, page: p.page })).sort((a, b) => byStr(a.id, b.id)),
      sharedKeys: keys, confirmedKeys: [...keys],
    });
  }
  sets.sort((a, b) => byStr(a.targetId, b.targetId));
  return sets;
}

export function detectSiblingSets({ root } = {}) {
  const { pages } = loadPages(rootOf(root));
  return { sets: detectOn(pages), scannedPages: pages.length };
}

// ====================================================================
// T6.2 — planning one set (pure, in memory)
// ====================================================================
function supersedeLine(line, by) {
  const i = line.indexOf(' | ');
  const head = i >= 0 ? line.slice(0, i) : line;
  if (!/\bstatus:active\b/.test(head)) return null;
  return head.replace(/\bstatus:active\b/, `status:superseded superseded_by:${by}`) + (i >= 0 ? line.slice(i) : '');
}

function movedLine(line, newId, sourceId, targetId, oldId) {
  const tag = `${TOKEN_TAG}:${sourceId}>${targetId}:${oldId}`;
  const out = line.replace(/^\[F-\d+\]/, `[${newId}]`);
  if (/\bev:\S+/.test(out)) return out.replace(/\bev:(\S+)/, (_, e) => `ev:${e};${tag}`);
  return `${out.trimEnd()} ev:${tag}`;
}

function planSet(set, byId, alloc) {
  const target = byId.get(set.targetId);
  const sources = set.sources.map((s) => byId.get(s.id));
  const gkeys = new Set(set.sharedKeys);
  for (const s of sources) {
    const c = s.living.find((f) => f.status === 'contested');
    if (c) return { refuse: `contested-fact:${c.id} on source ${s.id}` };
  }
  const tc = target.living.find((f) => f.status === 'contested' && f.key && gkeys.has(f.key));
  if (tc) return { refuse: `contested-fact:${tc.id} on target ${target.id}` };

  const state = target.living.map((f) => ({ id: f.id, key: f.key, rank: rankOf(f), text: f.text, ref: { fact: f } }));
  const edits = new Map(); // page id -> Map(idx -> line)
  const edit = (pageId, idx, line) => { if (!edits.has(pageId)) edits.set(pageId, new Map()); edits.get(pageId).set(idx, line); };
  const movedAll = [];
  const moves = [];
  let superseded = 0;

  const retireOnSource = (src, f, by) => {
    const l = supersedeLine(f.line, by);
    if (l === null) return false;
    edit(src.id, f.idx, l); superseded += 1; return true;
  };
  const supersedeState = (g, by) => {
    const idx = state.indexOf(g);
    if (g.ref.moved) {
      const l = supersedeLine(g.ref.moved.line, by);
      if (l === null) return false;
      g.ref.moved.line = l;
    } else {
      const l = supersedeLine(g.ref.fact.line, by);
      if (l === null) return false;
      edit(target.id, g.ref.fact.idx, l);
    }
    state.splice(idx, 1); superseded += 1; return true;
  };
  const moveFact = (src, f, g) => {
    const newId = alloc();
    const mv = { fromId: f.id, sourceId: src.id, newId, line: movedLine(f.line, newId, src.id, target.id, f.id) };
    movedAll.push(mv);
    if (g && !supersedeState(g, newId)) return false;
    if (!retireOnSource(src, f, newId)) return false;
    state.push({ id: newId, key: f.key, rank: rankOf(f), text: f.text, ref: { moved: mv } });
    return true;
  };

  for (const src of sources) {
    for (const f of src.living) {
      const k = f.key;
      const g = k ? state.find((s) => s.key === k) : null;
      let action; let okay = true;
      if (g) {
        const same = normText(f.text) === normText(g.text);
        if (same) { action = 'duplicate'; okay = retireOnSource(src, f, g.id); }
        else if (rankOf(f) > g.rank) { action = 'move-supersede-target'; okay = moveFact(src, f, g); }
        else { action = nearDup(f.text, g.text) ? 'duplicate' : 'retire'; okay = retireOnSource(src, f, g.id); }
      } else {
        const d = !k ? state.find((s) => nearDup(f.text, s.text)) : null;
        if (d) { action = 'duplicate'; okay = retireOnSource(src, f, d.id); }
        else { action = 'move'; okay = moveFact(src, f, null); }
      }
      if (!okay) return { refuse: `cannot rewrite ${f.id} on ${src.id} (status not active)` };
      moves.push({ fromId: f.id, action });
    }
  }
  return { moves, edits, moved: movedAll, superseded, target, sources };
}

function setFrontmatter(content, edits) {
  const m = /^---\n([\s\S]*?)\n---/.exec(content);
  if (!m) return null;
  const lines = m[1].split('\n');
  for (const [k, v] of Object.entries(edits)) {
    const idx = lines.findIndex((l) => l.startsWith(`${k}:`));
    if (idx >= 0) lines[idx] = `${k}: ${v}`; else lines.push(`${k}: ${v}`);
  }
  return `---\n${lines.join('\n')}\n---${content.slice(m[0].length)}`;
}

function existingList(text, key) {
  const m = new RegExp(`^${key}:\\s*\\[(.*)\\]\\s*$`, 'm').exec((/^---\n([\s\S]*?)\n---/.exec(text) || [])[1] || '');
  return m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
}

// Build the final file contents for a planned set and validate; returns {files: Map(abs -> text)} or {refuse}
function renderSet(plan, set, today) {
  const { target, sources, edits, moved } = plan;
  const files = new Map();
  const before = [target, ...sources].reduce((n, p) => n + p.facts.length, 0);
  const render = (p, extra) => {
    const lines = p.lines.slice();
    for (const [idx, l] of edits.get(p.id) || []) lines[idx] = l;
    if (extra && extra.length) {
      let at = -1;
      lines.forEach((l, i) => { if (l.startsWith('[F-')) at = i; });
      if (at >= 0) lines.splice(at + 1, 0, ...extra);
      else { if (lines[lines.length - 1] === '') lines.pop(); lines.push(...extra, ''); }
    }
    return lines.join('\n');
  };
  let t = render(target, moved.map((m) => m.line));
  t = setFrontmatter(t, { 'merged-from': `[${[...existingList(target.text, 'merged-from'), ...set.sources.map((s) => s.id)].join(', ')}]`, updated: today });
  if (t === null) return { refuse: `no frontmatter on ${target.id}` };
  files.set(target.abs, t);
  for (const s of sources) {
    const r = setFrontmatter(render(s), { state: 'merged', 'merged-into': target.id, updated: today });
    if (r === null) return { refuse: `no frontmatter on ${s.id}` };
    files.set(s.abs, r);
  }
  // validation: every line re-parses, superseded lines point at ids on the target, no line dropped
  const newIds = new Set(moved.map((m) => m.newId));
  const targetIds = new Set(files.get(target.abs).split('\n').filter((l) => l.startsWith('[F-')).map((l) => parseFact(l, 0).id));
  let after = 0;
  for (const text of files.values()) {
    for (const l of text.split('\n')) {
      if (!l.startsWith('[F-')) continue;
      after += 1;
      const f = parseFact(l, 0);
      if (!f.id || !f.status) return { refuse: `validation: unparseable fact line ${l.slice(0, 60)}` };
      if (f.status === 'superseded' && !f.supersededBy) return { refuse: `validation: ${f.id} superseded without superseded_by` };
      if (f.supersededBy && newIds.has(f.supersededBy) && !targetIds.has(f.supersededBy)) return { refuse: `validation: ${f.id} points at ${f.supersededBy} missing from target` };
    }
  }
  for (const m of moved) if (!targetIds.has(m.newId)) return { refuse: `validation: moved ${m.newId} not on target` };
  if (after !== before + moved.length) return { refuse: `validation: fact-line count ${after} != ${before} + ${moved.length}` };
  return { files };
}

// ====================================================================
// plan / run
// ====================================================================
export function planSiblingMerges({ root, now } = {}) {
  void now;
  const { pages } = loadPages(rootOf(root));
  const byId = new Map(pages.map((p) => [p.id, p]));
  const out = [];
  for (const set of detectOn(pages)) {
    let n = 0;
    const plan = planSet(set, byId, () => `F-NEW-${n++}`);
    if (plan.refuse) continue;
    out.push({ targetId: set.targetId, targetPage: set.targetPage, sourceIds: set.sources.map((s) => s.id), moves: plan.moves });
  }
  return { sets: out };
}

function thinRate(pages) {
  let total = 0; let thin = 0;
  for (const p of pages) { total += p.living.length; if (p.living.length <= 1) thin += p.living.length; }
  return total ? thin / total : 0;
}

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function acquireLock(root) {
  const lock = path.join(root, '.brain', 'merge.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 2 && fd === null; attempt += 1) {
    try { fd = fs.openSync(lock, 'wx'); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readText(lock).trim().split(/\s+/)[0]); } catch { /* raced */ }
      if (pid && pidAlive(pid) && pid !== process.pid) return null;
      if (pid === process.pid) return null;
      try { fs.unlinkSync(lock); } catch { /* raced */ }
    }
  }
  if (fd === null) return null;
  fs.writeFileSync(lock, `${process.pid} ${Date.now()}\n`);
  fs.closeSync(fd);
  return () => { try { fs.unlinkSync(lock); } catch { /* gone */ } };
}

function writeAtomic(files) {
  const tmps = [];
  try {
    for (const [abs, text] of files) {
      const tmp = `${abs}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, text);
      tmps.push([tmp, abs]);
    }
  } catch (e) { for (const [tmp] of tmps) try { fs.unlinkSync(tmp); } catch { /* ignore */ } throw e; }
  for (const [tmp, abs] of tmps) fs.renameSync(tmp, abs);
}

function appendJsonl(root, rel, rec) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, `${JSON.stringify(rec)}\n`);
}

function fileDemand(root, token, scores) {
  try {
    const demands = readDemands(root);
    if (demands.some((d) => OPEN.has(d.status) && String(d.statement).includes(token))) return 'deduped';
    if (countOpenCoreDemands(demands) >= CORE_CEILING) return 'refused';
    const r = addDemand({
      root, kind: 'brainstorm', source: 'core', budget: 0.01, asksHim: false,
      statement: `Sibling merge quality poor (${token}): auto-merge yield is logged in .brain/merge-quality.jsonl`,
      rationale: `setsFlagged=${scores.setsFlagged} setsMerged=${scores.setsMerged} yield=${scores.yield} factsConsidered=${scores.factsConsidered} factsMoved=${scores.factsMoved} factYield=${scores.factYield}`,
      ev: ['.brain/merge-quality.jsonl'],
    });
    return r && r.ok ? 'filed' : 'refused';
  } catch { return 'refused'; }
}

export function runSiblingMerges({ root, now, dryRun } = {}) {
  root = rootOf(root);
  const dry = effDry(dryRun);
  const at = isoOf(now);
  const today = dayOf(now);
  let loaded = loadPages(root);
  let sets = detectOn(loaded.pages);
  const thinBefore = thinRate(loaded.pages);
  const out = { flagged: sets.length, merged: [], refused: [], scores: null, demand: 'none' };
  const factsConsidered = (ss, byId) => ss.reduce((n, s) => n + s.sources.reduce((m, x) => m + byId.get(x.id).living.length, 0), 0);
  let considered = factsConsidered(sets, new Map(loaded.pages.map((p) => [p.id, p])));
  let factsMoved = 0;

  if (sets.length && !dry) {
    const release = acquireLock(root);
    if (!release) {
      for (const s of sets) out.refused.push({ targetId: s.targetId, reason: 'merge lock held' });
    } else {
      try {
        // re-read under the lock so the plan never works from a stale scan
        loaded = loadPages(root);
        sets = detectOn(loaded.pages);
        out.flagged = sets.length;
        const byId = new Map(loaded.pages.map((p) => [p.id, p]));
        considered = factsConsidered(sets, byId);
        const counterText = readText(path.join(root, '.brain', 'next-id'));
        const cm = counterText && /^F-(\d+)\s*$/.exec(counterText);
        let counter = cm ? Number(cm[1]) : null;
        const width = cm ? cm[1].length : 4;
        let maxId = 0;
        for (const p of loaded.all) for (const f of p.facts) { const n = f.id ? Number(f.id.slice(2)) : 0; if (n > maxId) maxId = n; }
        for (const set of sets) {
          if (counter === null) { out.refused.push({ targetId: set.targetId, reason: 'next-id counter missing' }); continue; }
          if (counter <= maxId) { out.refused.push({ targetId: set.targetId, reason: 'counter mismatch' }); continue; }
          let c = counter;
          const plan = planSet(set, byId, () => { const id = `F-${String(c).padStart(width, '0')}`; c += 1; return id; });
          if (plan.refuse) { out.refused.push({ targetId: set.targetId, reason: plan.refuse }); continue; }
          const rendered = renderSet(plan, set, today);
          if (rendered.refuse) { out.refused.push({ targetId: set.targetId, reason: rendered.refuse }); continue; }
          try { writeAtomic(rendered.files); } catch (e) { out.refused.push({ targetId: set.targetId, reason: `write failed: ${e.message}` }); continue; }
          counter = c;
          const sourceIds = set.sources.map((s) => s.id);
          const newIds = plan.moved.map((m) => m.newId);
          fs.mkdirSync(path.join(root, '.brain'), { recursive: true });
          fs.writeFileSync(path.join(root, '.brain', 'next-id'), `F-${String(counter).padStart(width, '0')}\n`);
          if (fs.existsSync(path.join(root, 'core'))) for (const s of sourceIds) appendJsonl(root, 'core/aliases.jsonl', { source: s, target: set.targetId, at, token: TOKEN_TAG });
          appendJsonl(root, '.brain/sibling-merges.jsonl', { at, target: set.targetId, sources: sourceIds, moved: newIds.length, superseded: plan.superseded, newIds });
          out.merged.push({ targetId: set.targetId, targetPage: set.targetPage, sourceIds, moved: newIds.length, superseded: plan.superseded, newIds });
          factsMoved += newIds.length;
        }
      } finally { release(); }
    }
  }

  const after = dry ? loaded : loadPages(root);
  const flagged = out.flagged;
  const y = flagged ? out.merged.length / flagged : null;
  const fy = considered ? factsMoved / considered : null;
  out.scores = {
    setsFlagged: flagged, setsMerged: out.merged.length, yield: y,
    factsConsidered: considered, factsMoved, factYield: fy,
    thinFactRateBefore: thinBefore, thinFactRateAfter: thinRate(after.pages),
  };
  const min = THRESHOLDS.MERGE_YIELD_MIN;
  const reasons = [];
  if (flagged > 0 && y < min) reasons.push('merge-yield');
  if (flagged > 0 && considered > 0 && fy < min) reasons.push('fact-yield');
  if (reasons.length && !dry) out.demand = fileDemand(root, `sibling-merge-quality:${reasons.join('+')}`, out.scores);
  if (flagged > 0 && !dry) appendJsonl(root, '.brain/merge-quality.jsonl', { at, kind: 'sibling-merge', ...out.scores, demand: out.demand });
  return out;
}

// ====================================================================
// CLI
// ====================================================================
function main(argv) {
  const args = { cmd: 'nightly', root: undefined, now: undefined, dry: false, json: false };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('-')) args.cmd = rest.shift();
  while (rest.length) {
    const a = rest.shift();
    if (a === '--root') args.root = rest.shift();
    else if (a === '--now') args.now = rest.shift();
    else if (a === '--dry-run') args.dry = true;
    else if (a === '--json') args.json = true;
    else { console.error(`unknown argument: ${a}`); return 2; }
  }
  if (!['detect', 'nightly'].includes(args.cmd) || (args.now && Number.isNaN(new Date(args.now).getTime()))) {
    console.error('usage: merge-on-confirmation.mjs [detect|nightly] [--root DIR] [--now ISO] [--dry-run] [--json]');
    return 2;
  }
  const now = args.now || process.env.BRAIN_NOW || undefined;
  if (args.cmd === 'detect') {
    const r = detectSiblingSets({ root: args.root, now });
    console.log(args.json ? JSON.stringify(r) : `sibling sets: ${r.sets.length} flagged over ${r.scannedPages} page(s)`);
    return 0;
  }
  const r = runSiblingMerges({ root: args.root, now, dryRun: args.dry ? true : undefined });
  console.log(args.json ? JSON.stringify(r) : `sibling-merge: flagged ${r.flagged} · merged ${r.merged.length} · refused ${r.refused.length} · demand ${r.demand}`);
  return 0;
}

let isMain = false;
try { isMain = Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF); } catch { /* not a CLI run */ }
if (isMain) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; } }
