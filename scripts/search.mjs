#!/usr/bin/env node
// search — FTS5 retrieval over the brain (Week 6). Node builtins + node:sqlite only.
// Index: .brain/brain.db (gitignored, always rebuildable) over knowledge/ + core/ + inbox/ (pending).
// Incremental: one content hash per page; only pages whose hash changed are reindexed. Hashing the working
// tree is the source of truth (works for uncommitted edits, which `git diff` alone would miss).
// Stale gate: every search re-hashes the tree and reindexes changed/new/removed pages before answering.
// Exit codes: 0 ok (hits or "Unrecorded") · 2 usage.
// Usage: node scripts/search.mjs <query> [--tier hot|index|fts] [--as-of D] [--world-as-of D] [--all] [--json]
//        node scripts/search.mjs --reindex [--full] [--json]
import { readFileSync, readdirSync, existsSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { logDoor } from './door-log.mjs';

// node:sqlite still prints an ExperimentalWarning on some Node versions; silence only that one.
const emit0 = process.emitWarning;
process.emitWarning = (w, ...rest) => (/SQLite/i.test(String(w?.message ?? w)) ? undefined : emit0.call(process, w, ...rest));
const { DatabaseSync } = await import('node:sqlite');
process.emitWarning = emit0;

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const P = (...a) => join(ROOT, ...a);
const rel = (p) => relative(ROOT, p).split(sep).join('/');
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const DB_PATH = () => P('.brain', 'brain.db');
const SOURCE_DIRS = ['knowledge', 'core', 'inbox'];
const FAR = '9999-12-31';

class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg) => { throw new Exit(code, msg); };

// ---------- parsing (schema/fact.v1.md: parse from the edges, text may contain `|`) ----------
const FACT_RE = /^(?:\[(F-\d+)\]\s+)?(recorded:\S+.*?)\|(.*)\|([^|]*)$/;
function kv(s) {
  const o = {};
  for (const m of s.matchAll(/(\w+):(\S+)/g)) o[m[1]] = m[2];
  return o;
}
function parseFactLine(line) {
  if (!/^(\[F-\d+\]\s+)?recorded:/.test(line)) return null;
  const m = FACT_RE.exec(line);
  if (!m) return null;
  const pre = kv(m[2]); const prov = kv(m[4]);
  const [from = '', until = ''] = (pre.valid || '').split('..');
  return {
    id: m[1] || '', text: m[3].trim(), key: prov.key || '', src: prov.src || '', conf: prov.conf || '',
    status: pre.status || 'active', recorded: pre.recorded || '', valid_from: from, valid_until: until || 'none',
  };
}

function listPages() {
  const out = [];
  const walk = (abs) => {
    let entries = [];
    try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const p = join(abs, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.md') || e.name === 'README.md' || !statSync(p).isFile()) continue;
      out.push(rel(p));
    }
  };
  for (const d of SOURCE_DIRS) walk(P(d));
  return out;
}
const hashOf = (text) => createHash('sha256').update(text).digest('hex');

// ---------- index ----------
function openDb() {
  mkdirSync(P('.brain'), { recursive: true });
  const db = new DatabaseSync(DB_PATH());
  db.exec(`
    CREATE TABLE IF NOT EXISTS pages (page TEXT PRIMARY KEY, hash TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS facts USING fts5(
      text, key, id UNINDEXED, page UNINDEXED, src UNINDEXED, conf UNINDEXED, status UNINDEXED,
      recorded UNINDEXED, valid_from UNINDEXED, valid_until UNINDEXED, line UNINDEXED,
      tokenize = 'porter unicode61'
    );`);
  return db;
}

function rowsForPage(page, text) {
  const rows = [];
  const isCore = page.startsWith('core/');
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const f = parseFactLine(line);
    if (f) { rows.push({ ...f, page, line: i + 1 }); return; }
    // core/ pages are prose, not facts: index their lines so the fts tier can answer from them too
    if (isCore && !line.startsWith('#') && !line.startsWith('---')) {
      rows.push({ id: '', text: line.replace(/^[-*]\s+/, ''), key: '', src: 'core', conf: '', status: 'prose', recorded: '', valid_from: '', valid_until: 'none', page, line: i + 1 });
    }
  });
  return rows;
}

// Hash the tree, compare with the stored hashes. Returns { changed[], removed[], texts{} } — empty = fresh.
function diffTree(db) {
  const stored = new Map(db.prepare('SELECT page, hash FROM pages').all().map((r) => [r.page, r.hash]));
  const texts = {}; const changed = [];
  for (const page of listPages()) {
    texts[page] = read(P(page));
    if (stored.get(page) !== hashOf(texts[page])) changed.push(page);
    stored.delete(page);
  }
  return { changed, removed: [...stored.keys()], texts };
}

export function reindex({ full = false } = {}) {
  const t0 = performance.now();
  if (full) rmSync(DB_PATH(), { force: true });
  const db = openDb();
  try {
    const { changed, removed, texts } = diffTree(db);
    const del = db.prepare('DELETE FROM facts WHERE page = ?');
    const delPage = db.prepare('DELETE FROM pages WHERE page = ?');
    const putPage = db.prepare('INSERT OR REPLACE INTO pages (page, hash) VALUES (?, ?)');
    const ins = db.prepare('INSERT INTO facts (text, key, id, page, src, conf, status, recorded, valid_from, valid_until, line) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    try {
      for (const page of removed) { del.run(page); delPage.run(page); }
      let facts = 0;
      for (const page of changed) {
        del.run(page);
        for (const r of rowsForPage(page, texts[page])) {
          ins.run(r.text, r.key, r.id, r.page, r.src, r.conf, r.status, r.recorded, r.valid_from, r.valid_until, r.line);
          facts++;
        }
        putPage.run(page, hashOf(texts[page]));
      }
      db.exec('COMMIT');
      const total = db.prepare('SELECT count(*) AS n FROM facts').get().n;
      return { reindexed: changed, removed, factsIndexed: facts, totalRows: total, pages: Object.keys(texts).length, ms: Math.round(performance.now() - t0) };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  } finally { db.close(); }
}

export function isStale() {
  if (!existsSync(DB_PATH())) return true;
  const db = openDb();
  try { const d = diffTree(db); return d.changed.length + d.removed.length > 0; } finally { db.close(); }
}

// ---------- query ----------
const STOP = new Set(['a', 'an', 'the', 'is', 'are', 'was', 'were', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'does', 'do', 'did', 'what', 'who', 'when', 'where', 'how', 'his', 'he', 'has', 'have', 'with']);
function tokens(q) {
  const all = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const kept = all.filter((w) => !STOP.has(w));
  return kept.length ? kept : all;
}
const ftsQuery = (q) => tokens(q).map((w) => `"${w}"`).join(' AND ');
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

function grepFiles(files, q) {
  const words = tokens(q);
  const hits = [];
  for (const f of files) {
    read(P(f)).split('\n').forEach((line, i) => {
      const l = line.toLowerCase();
      if (words.length && words.every((w) => l.includes(w))) hits.push({ page: f, line: i + 1, text: line.trim() });
    });
  }
  return hits;
}
const coreFiles = () => { // hot.md first, then the rest of core/
  let n = []; try { n = readdirSync(P('core')).filter((x) => x.endsWith('.md')).sort(); } catch { /* none */ }
  return n.sort((a, b) => (b === 'hot.md') - (a === 'hot.md')).map((x) => `core/${x}`);
};

function ftsSearch(q, { asOf, worldAsOf, all }) {
  const match = ftsQuery(q);
  if (!match) return [];
  const where = ['facts MATCH ?']; const args = [match];
  if (asOf) { where.push("valid_from <= ?", "(valid_until = 'none' OR valid_until >= ?)"); args.push(asOf, asOf); }
  if (worldAsOf) { where.push('recorded <= ?'); args.push(worldAsOf); }
  // expired facts are filtered by --as-of; superseded ones stay visible in time-travel queries
  if (!all && !asOf && !worldAsOf) where.push("status != 'superseded'");
  const db = openDb();
  try {
    return db.prepare(`SELECT id, page, line, text, key, src, conf, status, recorded, valid_from, valid_until FROM facts WHERE ${where.join(' AND ')} ORDER BY rank, page, line LIMIT 50`).all(...args).map((r) => ({ ...r }));
  } finally { db.close(); }
}

export function search(q, opts = {}) {
  const { tier, asOf, worldAsOf } = opts;
  if (tier && !['hot', 'index', 'fts'].includes(tier)) die(2, `--tier must be hot, index or fts (got "${tier}")`);
  for (const [n, v] of [['--as-of', asOf], ['--world-as-of', worldAsOf]]) if (v && !validDate(v)) die(2, `${n} needs YYYY-MM-DD`);
  const tried = [];
  // time-travel queries only make sense against structured facts, so they go straight to fts
  const order = tier ? [tier] : (asOf || worldAsOf ? ['fts'] : ['hot', 'index', 'fts']);
  for (const t of order) {
    tried.push(t);
    let hits; let index = null;
    if (t === 'hot') hits = grepFiles(coreFiles(), q);
    else if (t === 'index') hits = existsSync(P('INDEX.md')) ? grepFiles(['INDEX.md'], q) : [];
    else {
      if (isStale()) index = reindex(); // stale-index gate
      hits = ftsSearch(q, opts);
    }
    if (hits.length) return { query: q, tier: t, tried, hits, rebuilt: index };
  }
  return { query: q, tier: null, tried, hits: [], rebuilt: null };
}

// ---------- CLI ----------
function parse(argv) {
  const f = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const [k, v] = a.slice(2).split(/=(.*)/s);
    if (['all', 'json', 'reindex', 'full', 'help'].includes(k)) f[k] = true;
    else if (['tier', 'as-of', 'world-as-of'].includes(k)) { f[k] = v ?? argv[++i]; if (f[k] === undefined) die(2, `--${k} needs a value`); }
    else die(2, `unknown option --${k}`);
  }
  return { f, pos };
}

function main(argv) {
  const { f, pos } = parse(argv);
  if (f.help) {
    console.log(`search — FTS5 retrieval over knowledge/ + core/ + inbox/ (pending)
  node scripts/search.mjs <query> [--tier hot|index|fts] [--as-of YYYY-MM-DD] [--world-as-of YYYY-MM-DD] [--all] [--json]
  node scripts/search.mjs --reindex [--full] [--json]
Default: escalate hot (core/*.md) -> index (INDEX.md) -> fts (.brain/brain.db); first tier with hits wins.
--as-of: facts valid on that date (valid_from <= D <= valid_until). --world-as-of: facts recorded on or before D.
Either flag goes straight to fts. No hits anywhere prints "Unrecorded" (the brain never invents).`);
    return 0;
  }
  if (f.reindex) {
    const r = reindex({ full: f.full });
    console.log(f.json ? JSON.stringify(r) : `indexed ${r.reindexed.length} page(s), removed ${r.removed.length}; ${r.totalRows} rows over ${r.pages} pages in ${r.ms}ms`);
    return 0;
  }
  const q = pos.join(' ').trim();
  if (!q) die(2, 'search needs a <query>');
  const r = search(q, { tier: f.tier, asOf: f['as-of'], worldAsOf: f['world-as-of'], all: f.all });
  logDoor(ROOT, { via: 'search-fts', q, n_hits: r.hits.length, status: r.hits.length ? 'ok' : 'unrecorded' }); // log-only shim (Wave 4): output and exit codes frozen
  if (f.json) { console.log(JSON.stringify(r)); return 0; }
  if (!r.hits.length) { console.log(`Unrecorded (searched: ${r.tried.join(' → ')})`); return 0; }
  for (const h of r.hits) {
    const tag = r.tier === 'fts' ? `${h.id ? h.id + ' ' : ''}[${h.status}] ` : '';
    console.log(`${h.page}:${h.line}: ${tag}${h.text}`);
  }
  console.log(`${r.hits.length} hit(s) via ${r.tier}${r.rebuilt ? ` (index refreshed: ${r.rebuilt.reindexed.length} page(s))` : ''}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
    if (e instanceof Exit) { console.error(`search: ${e.message}`); process.exitCode = e.code; } else throw e;
  }
}
