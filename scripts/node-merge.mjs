// node-merge — Phase 4B node-merge mechanism: validation-gated, never automatic. Zero deps, no model calls, no network.
// INVARIANTS: (1) a merge needs a scope:node-merge approval line in <root>/core/approvals/session-log.md, bound to the ORDERED
// pair, the proposal body and both page hashes, single use; (2) the executor writes frontmatter, fact/relation rows, the alias
// table and ledgers only — page fact text is never touched; (3) every function takes {root}: nothing here pins the real repo
// (core.mjs's LINE_RE / loadApprovals / verifyToken are deliberately NOT used; only the pure tokenOf/proposalBodySha256 are);
// (4) half-applied merges are repaired from the write-ahead journal, never by guessing; (5) refusals are returned as
// {ok:false, code, reason} and leave no partial state.
import {
  readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, openSync, closeSync, appendFileSync, realpathSync,
} from 'node:fs';
import { join, dirname, resolve, relative, sep, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { tokenOf, proposalBodySha256 } from './core.mjs';
import { classify, CLASS_ORDER } from './classify.mjs';
import { validateFact } from './validate-fact.mjs';
import {
  readNodes, frontmatter, mentions, appendNodeLedger, readAliases, resolveAlias, AliasError,
} from './node-lifecycle.mjs';

export { resolveAlias };

const sha = (b) => createHash('sha256').update(b).digest('hex');
const HEX = /^[0-9a-f]{64}$/;
const ID = '[A-Za-z0-9][A-Za-z0-9._-]*';
// Own strict anchored regex (C1): node-merge lines are invisible to core.mjs LINE_RE, and core lines are invisible here.
const NM_RE = new RegExp(`^APPROVAL (\\S+) \\| scope:node-merge \\| ids:(${ID})→(${ID}) \\| proposal:sha256:([0-9a-f]{64}) \\| pages:(\\S+) \\| notBefore:(\\S+) \\| session:(\\S+) \\| said:"(.+)"$`);
const PAGE_ENTRY = /^([^\s,:][^\s,]*):sha256:([0-9a-f]{64})$/;
const OPEN_STATES = ['pending', 'confirmed'];
const CLOSED_STATES = ['executed', 'rejected', 'merged', 'promoted'];
const JOURNAL_ALLOWED = [/^knowledge\//, /^core\//, /^inbox\/proposals\//, /^\.brain\/next-id$/, /^INDEX\.md$/];

class Refusal extends Error { constructor(code, reason) { super(reason); this.code = code; } }
const refuse = (code, reason) => { throw new Refusal(code, reason); };
export class CrashSimulated extends Error { constructor(n) { super(`simulated crash after write ${n}`); this.name = 'CrashSimulated'; } }
class FaultInjected extends Error { constructor(n) { super(`injected fault after write ${n}`); this.name = 'FaultInjected'; } }

const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const P = (root, ...a) => join(root, ...a);
const readText = (p) => readFileSync(p, 'utf8');
const readOrNull = (p) => (existsSync(p) ? readFileSync(p) : null);
const posix = (p) => p.split(sep).join('/');
const nl = (s) => s.replace(/\r\n/g, '\n');

// ---------- approval line parser (C1, C3) ----------
// parseNodeMergeLine(line) -> {at, source, target, proposalSha, pages:[{file,sha}], notBefore, session, said, token} | null.
// null on any malformed shape; pages are validated for shape here and for content in the token checks.
export function parseNodeMergeLine(raw) {
  const line = String(raw).trim();
  const m = NM_RE.exec(line);
  if (!m) return null;
  const pages = m[5].split(',').map((e) => PAGE_ENTRY.exec(e));
  if (pages.some((x) => !x)) return { malformed: true, line, token: tokenOf(line), source: m[2], target: m[3], at: m[1], session: m[7], pages: [], proposalSha: m[4], notBefore: m[6], said: m[8] };
  return {
    at: m[1], source: m[2], target: m[3], proposalSha: m[4], pages: pages.map((x) => ({ file: x[1], sha: x[2] })),
    notBefore: m[6], session: m[7], said: m[8], line, token: tokenOf(line),
  };
}

// Reads <root>/core/approvals/session-log.md itself (C3).
export function loadNodeMergeApprovals({ root }) {
  const p = P(root, 'core', 'approvals', 'session-log.md');
  if (!existsSync(p)) return [];
  return readText(p).split('\n').map(parseNodeMergeLine).filter(Boolean);
}

// ---------- ledgers / state files ----------
const consumedPath = (root) => P(root, '.brain', 'merge-tokens-consumed.jsonl');
const journalPath = (root) => P(root, '.brain', 'merge-intent.json');

// Fail-closed (C14): one unparseable line refuses everything, because a replay guard that skips lines is no guard.
function readConsumed(root) {
  const p = consumedPath(root);
  if (!existsSync(p)) return [];
  return readText(p).split('\n').filter((l) => l.trim()).map((l, i) => {
    let r;
    try { r = JSON.parse(l); } catch { return refuse('CONSUMED_LEDGER_CORRUPT', `.brain/merge-tokens-consumed.jsonl:${i + 1} unparseable`); }
    if (!r || typeof r.token !== 'string') return refuse('CONSUMED_LEDGER_CORRUPT', `.brain/merge-tokens-consumed.jsonl:${i + 1} has no token`);
    return r;
  });
}

function readJsonlStrict(root, rel) {
  const p = P(root, rel);
  if (!existsSync(p)) return []; // missing file == empty file (C11)
  return readText(p).split('\n').map((l, i) => ({ l, i })).filter(({ l }) => l.trim() && !l.startsWith('#')).map(({ l, i }) => {
    try { return JSON.parse(l); } catch { return refuse('JSONL_UNPARSEABLE', `${rel}:${i + 1} unparseable; refusing rather than skipping rows`); }
  });
}
const toJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');

// ---------- locked nodes ----------
function lockedNodeIds(root) {
  const p = P(root, 'core', 'constitution.lock.json');
  if (!existsSync(p)) return refuse('LOCK_FILE_MISSING', 'core/constitution.lock.json missing; cannot establish which nodes are locked');
  let j;
  try { j = JSON.parse(readText(p)); } catch { return refuse('LOCK_FILE_UNPARSEABLE', 'core/constitution.lock.json unparseable'); }
  const out = new Set();
  for (const k of ['locked_nodes', 'nodes', 'node_ids']) if (Array.isArray(j?.[k])) for (const x of j[k]) out.add(String(x));
  return out;
}

// ---------- node lookup ----------
function findNodes(root, ids) {
  let nodes;
  try { nodes = readNodes(root); } catch (e) { return refuse('NODE_SCAN_FAILED', `cannot read node headers: ${e.message}`); }
  const out = {};
  for (const id of ids) {
    const hits = nodes.filter((n) => n.id === id);
    if (hits.length > 1) return refuse('DUPLICATE_ID', `frontmatter id ${id} appears on ${hits.length} pages`);
    out[id] = hits[0] || null;
  }
  return out;
}

// ---------- classification (F1, C10) ----------
const maxClass = (a, b) => (CLASS_ORDER.indexOf(b) > CLASS_ORDER.indexOf(a) ? b : a);
const MOST_SENSITIVE = CLASS_ORDER[CLASS_ORDER.length - 1];
function safeClassify(item) {
  try {
    const c = classify(item).class;
    return CLASS_ORDER.includes(c) ? c : MOST_SENSITIVE;
  } catch { return MOST_SENSITIVE; } // undeterminable -> most sensitive
}
const tagOf = (fm) => (fm && CLASS_ORDER.includes(fm.class) ? fm.class : undefined);

// ---------- frontmatter editing (mechanical writes only) ----------
function setFrontmatter(content, edits) {
  const text = nl(content);
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) return refuse('NO_FRONTMATTER', 'page has no frontmatter');
  const lines = m[1].split('\n');
  for (const [k, v] of Object.entries(edits)) {
    const re = new RegExp(`^${k}:`);
    const idx = lines.findIndex((l) => re.test(l));
    const line = `${k}: ${v}`;
    if (idx >= 0) lines[idx] = line; else lines.push(line);
  }
  return `---\n${lines.join('\n')}\n---${text.slice(m[0].length)}`;
}

// ---------- git ----------
function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
function assertRepoRoot(root) {
  const r = git(root, ['rev-parse', '--show-toplevel']);
  if (!r.ok) return refuse('NOT_A_REPO', 'root is not a git work tree');
  let a; let b;
  try { a = realpathSync(r.out); b = realpathSync(root); } catch { return refuse('NOT_A_REPO', 'cannot resolve repo root'); }
  if (a !== b) return refuse('NOT_REPO_ROOT', `git toplevel ${a} is not the merge root ${b}`);
  return a;
}

// ---------- merge lock (shares .brain/merge.lock with `brain merge`) ----------
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function withMergeLock(root, fn) {
  const lock = P(root, '.brain', 'merge.lock');
  mkdirSync(dirname(lock), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 2 && fd === null; attempt++) {
    try { fd = openSync(lock, 'wx'); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readText(lock).trim().split(/\s+/)[0]); } catch { /* raced */ }
      if (pid && pidAlive(pid) && pid !== process.pid) return refuse('LOCK_HELD', `merge lock held by pid ${pid}`);
      if (pid === process.pid) return refuse('LOCK_HELD', 'merge lock held by this process');
      try { unlinkSync(lock); } catch { /* raced */ }
    }
  }
  if (fd === null) return refuse('LOCK_HELD', 'could not acquire merge lock');
  writeFileSync(lock, `${process.pid} ${Date.now()}\n`);
  closeSync(fd);
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* gone */ } }
}

// ---------- proposals ----------
function proposalDir(root) { return P(root, 'inbox', 'proposals'); }
function proposalRelOf(root, proposalFile) {
  const abs = isAbsolute(proposalFile) ? resolve(proposalFile) : resolve(root, proposalFile);
  const rel = posix(relative(resolve(root), abs));
  if (rel.startsWith('..') || !rel.startsWith('inbox/proposals/') || !rel.endsWith('.md')) return refuse('PROPOSAL_PATH', 'proposal must be a file under inbox/proposals/');
  return { abs, rel };
}

// Open non-merge proposals / other open merge proposals touching these ids (C8, C9). ANY parse failure refuses.
function scanProposals(root, ids, thisRel) {
  const dir = proposalDir(root);
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md') && x !== 'README.md' && !x.startsWith('.')).sort()) {
    const rel = `inbox/proposals/${f}`;
    let raw;
    try { raw = nl(readText(join(dir, f))); } catch { return refuse('PROPOSAL_SCAN_FAILED', `${rel} unreadable`); }
    const fm = frontmatter(raw);
    if (!fm) return refuse('PROPOSAL_SCAN_FAILED', `${rel} has no parseable frontmatter`);
    const state = (fm.state || '').trim();
    if (!state) return refuse('PROPOSAL_SCAN_FAILED', `${rel} has no state`);
    if (CLOSED_STATES.includes(state)) continue;
    if (!OPEN_STATES.includes(state)) return refuse('PROPOSAL_SCAN_FAILED', `${rel} has unrecognised state "${state}"`);
    if (fm.type === 'node-merge') {
      if (rel === thisRel) continue;
      if (ids.some((i) => i === fm.source || i === fm.target)) return refuse('CHAINED_MERGE', `another open node-merge proposal (${rel}) involves one of these nodes`);
      continue;
    }
    for (const id of ids) if (mentions(raw, id)) return refuse('PENDING_PROPOSAL', `open proposal ${rel} references node ${id}`);
  }
}

const layman = (n, fm) => `${fm.title ? `"${fm.title}"` : n.id} (${n.kind}, currently ${n.state})`;

// proposeMerge({root, sourceId, targetId}) -> {ok, id, path, sha256, class} | {ok:false, code, reason}
export function proposeMerge({ root, sourceId, targetId }) {
  try {
    if (!sourceId || !targetId) refuse('BAD_ARGS', 'source and target ids required');
    if (sourceId === targetId) refuse('SAME_NODE', 'source and target are the same node');
    const found = findNodes(root, [sourceId, targetId]);
    const s = found[sourceId]; const t = found[targetId];
    if (!s) refuse('NODE_MISSING', `source page ${sourceId} not found`);
    if (!t) refuse('NODE_MISSING', `target page ${targetId} not found`);
    if (s.state === 'merged' || t.state === 'merged') refuse('ALREADY_MERGED', 'a node in this pair is already merged');
    if (s.kind !== t.kind) refuse('KIND_MISMATCH', `kind ${s.kind} vs ${t.kind}: cross-kind merges are not allowed`);
    const locked = lockedNodeIds(root);
    for (const id of [sourceId, targetId]) if (locked.has(id)) refuse('LOCKED_NODE', `${id} is covered by constitution.lock.json (needs constitution scope)`);
    const stagedAt = nowDate().toISOString();
    const sfm = frontmatter(readText(s.path)) || {}; const tfm = frontmatter(readText(t.path)) || {};
    const mergedClass = [s, t].reduce((c, n) => maxClass(c, safeClassify({ text: readText(n.path), source: n.rel, user_tag: tagOf(frontmatter(readText(n.path))) })), 'general');
    const facts = readJsonlStrict(root, 'core/facts.jsonl');
    const moving = facts.filter((r) => rowBelongs(r, sourceId, s.rel) && !['superseded', 'deprecated'].includes(r.state)).length;
    const body = [
      `# Merge proposal: ${sourceId} into ${targetId}`,
      '',
      `Node ${sourceId} (the source) is ${layman(s, sfm)}.`,
      `Node ${targetId} (the target) is ${layman(t, tfm)}.`,
      '',
      `If approved, ${targetId} survives and ${sourceId} is marked merged into it. Nothing is deleted.`,
      `What ${targetId} keeps: its own page and facts, plus ${moving} confirmed fact row(s) moved across from ${sourceId} as new rows (provenance kept in each row's ev).`,
      `What gets superseded: ${sourceId}'s own fact rows (kept as history), and ${sourceId} stops being a live node; new notes that name it are redirected to ${targetId}.`,
      `Privacy class of the merged node: ${mergedClass} (the most sensitive of the two).`,
      '',
      `source: ${sourceId}`,
      `target: ${targetId}`,
      '',
    ].join('\n');
    const tag = sha(`${sourceId}\0${targetId}\0${stagedAt}`).slice(0, 8);
    const file = `node-merge-${sourceId}-to-${targetId}-${tag}.md`.replace(/[^A-Za-z0-9._-]/g, '-');
    const rel = `inbox/proposals/${file}`;
    const content = `---\ntype: node-merge\nstate: pending\nstaged_at: ${stagedAt}\nsource: ${sourceId}\ntarget: ${targetId}\nclass: ${mergedClass}\n---\n${body}`;
    const dup = (() => { try { scanProposals(root, [sourceId, targetId], rel); return null; } catch (e) { return e instanceof Refusal ? e : null; } })();
    if (dup) refuse(dup.code, dup.message);
    mkdirSync(proposalDir(root), { recursive: true });
    writeFileSync(P(root, rel), content);
    return { ok: true, id: file.replace(/\.md$/, ''), path: rel, sha256: proposalBodySha256(content), class: mergedClass, stagedAt };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }
}

function rowBelongs(r, nodeId, nodeRel) {
  const j = JSON.stringify(r);
  return mentions(j, nodeId) || (typeof r.ev === 'string' && r.ev.includes(nodeRel));
}

// ---------- token verification (F6, C2) ----------
// Throws Refusal; returns {approval, proposal:{abs,rel,raw,fm}, nodes:{source,target}}.
function checkToken({ root, token, proposalFile, now = nowDate() }) {
  if (!token || typeof token !== 'string') refuse('TOKEN_MISSING', 'no token supplied');
  const approval = loadNodeMergeApprovals({ root }).find((a) => a.token === token);
  if (!approval) refuse('TOKEN_UNKNOWN', 'token does not match any scope:node-merge line in core/approvals/session-log.md (hand-typed, wrong scope, or absent)');
  if (approval.malformed) refuse('PAGES_MALFORMED', 'pages: field malformed');
  const at = Date.parse(approval.at);
  if (Number.isNaN(at)) refuse('TOKEN_TIME', 'approval timestamp unparseable');
  if (at > now.getTime()) refuse('TOKEN_FUTURE', 'approval timestamp is in the future');
  const nb = Date.parse(approval.notBefore);
  if (Number.isNaN(nb)) refuse('TOKEN_NOTBEFORE', 'notBefore unparseable');
  if (at < nb) refuse('TOKEN_PREDATES', 'approval predates the proposal it claims to approve');

  const pr = proposalRelOf(root, proposalFile);
  let raw;
  try { raw = nl(readText(pr.abs)); } catch { return refuse('PROPOSAL_MISSING', 'proposal file missing or unreadable'); }
  const fm = frontmatter(raw);
  if (!fm) refuse('PROPOSAL_INVALID', 'proposal has no frontmatter');
  if (fm.type !== 'node-merge') refuse('PROPOSAL_INVALID', 'proposal is not type: node-merge');
  if (fm.state !== 'pending') refuse('PROPOSAL_NOT_PENDING', `proposal state is "${fm.state}", need pending`);
  if (fm.source !== approval.source || fm.target !== approval.target) refuse('PAIR_MISMATCH', 'proposal source/target differ from the approved ordered pair');
  if (fm.staged_at !== approval.notBefore) refuse('NOTBEFORE_MISMATCH', 'token notBefore is not the proposal staged_at');
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  if (!mentions(body, approval.source) || !mentions(body, approval.target)) refuse('BODY_IDS', 'proposal body does not name both node ids');
  if (proposalBodySha256(raw) !== approval.proposalSha) refuse('PROPOSAL_CHANGED', 'proposal body changed after approval');
  if (approval.source === approval.target) refuse('SAME_NODE', 'source equals target');

  const found = findNodes(root, [approval.source, approval.target]);
  const s = found[approval.source]; const t = found[approval.target];
  if (!s || !t) refuse('NODE_MISSING', `${!s ? 'source' : 'target'} page missing`);
  if (approval.pages.length !== 2) refuse('PAGES_COUNT', 'pages: needs exactly two entries');
  const files = approval.pages.map((p) => p.file);
  if (new Set(files).size !== 2) refuse('PAGES_DUPLICATE', 'pages: duplicate file entries');
  const byFile = new Map(approval.pages.map((p) => [p.file, p.sha]));
  for (const n of [s, t]) {
    if (!byFile.has(n.rel)) refuse('PAGES_UNMATCHED', `pages: has no entry for ${n.rel}`);
  }
  for (const n of [s, t]) {
    if (sha(readFileSync(n.path)) !== byFile.get(n.rel)) refuse('PAGE_CHANGED', `${n.rel} changed after approval`);
  }
  return { approval, proposal: { ...pr, raw, fm }, nodes: { source: s, target: t } };
}

// verifyNodeMergeToken({root, token, proposalFile}) -> {ok, reason, code?}. Read-only.
export function verifyNodeMergeToken({ root, token, proposalFile, now }) {
  try {
    if (readConsumed(root).some((c) => c.token === token)) refuse('TOKEN_REPLAY', 'token already consumed');
    if (existsSync(journalPath(root))) {
      let j = null;
      try { j = JSON.parse(readText(journalPath(root))); } catch { /* handled below */ }
      if (j && j.token === token) return { ok: true, reason: 'journal present: recovery path', recovery: true };
    }
    checkToken({ root, token, proposalFile, now });
    return { ok: true, reason: 'ok' };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }
}

// ---------- plan (no writes) ----------
function buildPlan({ root, approval, proposal, nodes, sessionId }) {
  const { source: s, target: t } = nodes;
  if (s.state === 'merged') refuse('ALREADY_MERGED', `source ${s.id} is already merged`);
  if (t.state === 'merged') refuse('ALREADY_MERGED', `target ${t.id} is already merged`);
  if (s.kind !== t.kind) refuse('KIND_MISMATCH', `kind ${s.kind} vs ${t.kind}`);
  const locked = lockedNodeIds(root);
  for (const n of [s, t]) if (locked.has(n.id)) refuse('LOCKED_NODE', `${n.id} is covered by constitution.lock.json (needs constitution scope)`);
  if (sessionId !== approval.session) refuse('SESSION_MISMATCH', 'sessionId does not match the approval line session');
  if (readConsumed(root).some((c) => c.session === sessionId)) refuse('CHAINED_MERGE', 'a merge already consumed this session; one merge per session');
  scanProposals(root, [s.id, t.id], proposal.rel);

  // alias table
  let aliases;
  try { aliases = readAliases(root); } catch (e) { return refuse('ALIAS_TABLE_UNPARSEABLE', e.message); }
  if (aliases.some((a) => a.source === s.id)) refuse('ALIAS_EXISTS', `an alias row already exists for ${s.id}`);
  if (aliases.some((a) => a.source === t.id)) refuse('ALIAS_EXISTS', `target ${t.id} already appears as an alias source`);
  try { if (resolveAlias(t.id, { root }) === s.id) refuse('ALIAS_CYCLE', 'merge would create an alias cycle'); } catch (e) {
    if (e instanceof AliasError) refuse('ALIAS_CYCLE', e.message);
    throw e;
  }

  const stamp = nowDate();
  const today = stamp.toISOString().slice(0, 10);
  const sContent = readText(s.path); const tContent = readText(t.path);
  const sfm = frontmatter(sContent); const tfm = frontmatter(tContent);

  // facts & relations
  const factsRel = 'core/facts.jsonl'; const relsRel = 'core/relations.jsonl';
  const facts = readJsonlStrict(root, factsRel);
  const rels = readJsonlStrict(root, relsRel);
  const moved = facts.filter((r) => rowBelongs(r, s.id, s.rel) && !['superseded', 'deprecated'].includes(r.state));

  // ids: never collide with row ids, page F-ids, or the issued counter
  let maxF = 0;
  const bump = (str) => { for (const m of String(str).matchAll(/\bF-(\d{4,})\b/g)) maxF = Math.max(maxF, Number(m[1])); };
  for (const r of facts) bump(r.id);
  const walkMd = (dir) => { if (!existsSync(dir)) return; for (const n of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, n.name); if (n.isDirectory()) walkMd(p); else if (n.name.endsWith('.md')) bump(readText(p)); } };
  walkMd(P(root, 'knowledge'));
  const counterPath = P(root, '.brain', 'next-id');
  let counterBefore = null;
  if (existsSync(counterPath)) {
    const m = /^F-(\d{4,})$/.exec(readText(counterPath).trim());
    if (m) { counterBefore = readText(counterPath); maxF = Math.max(maxF, Number(m[1]) - 1); }
  }
  let nextF = maxF + 1;
  let maxR = 0;
  for (const r of rels) { const m = /^R-(\d+)$/.exec(r.id || ''); if (m) maxR = Math.max(maxR, Number(m[1])); }
  let nextR = maxR + 1;
  const fId = (n) => `F-${String(n).padStart(4, '0')}`;
  const rId = (n) => `R-${String(n).padStart(4, '0')}`;

  // class (F1, C10): MAX over pages, moved rows, user tags; fail closed
  let mergedClass = 'general';
  for (const [n, c, fm] of [[s, sContent, sfm], [t, tContent, tfm]]) mergedClass = maxClass(mergedClass, safeClassify({ text: c, source: n.rel, user_tag: tagOf(fm) }));
  for (const r of moved) mergedClass = maxClass(mergedClass, safeClassify({ text: r.text, source: s.rel, user_tag: CLASS_ORDER.includes(r.class) ? r.class : undefined }));
  // keywords/source rules over the combined text can only raise; the tag carries the MAX so far so absence of a tag never lowers or invents a class
  mergedClass = maxClass(mergedClass, safeClassify({ text: `${sContent}\n${tContent}\n${moved.map((r) => r.text).join('\n')}`, source: t.rel, user_tag: mergedClass }));

  const newRows = []; const idMap = new Map();
  const outFacts = facts.map((r) => ({ ...r }));
  for (const old of moved) {
    const id = fId(nextF++);
    idMap.set(old.id, id);
    const row = {
      ...old, id, class: mergedClass, recorded: today,
      ev: `${String(old.ev || '').replace(/\s*;\s*$/, '')}; node-merge:${s.id}->${t.id}#${old.id}`,
    };
    delete row.superseded_by;
    newRows.push(row);
    const target = outFacts.find((r) => r.id === old.id);
    target.state = 'superseded';
    target.superseded_by = id;
  }
  // validate (re-run validate-fact over every produced/changed row BEFORE writing)
  for (const row of newRows) {
    const v = validateFact({ ...row, user_tag: mergedClass }, { ownPage: t.rel, source: t.rel });
    if (!v.ok) refuse('FACT_VALIDATION', `produced row ${row.id}: ${v.reason}`);
    if (v.classOverridden) refuse('FACT_CLASS', `produced row ${row.id}: classifier disagrees with merged class`);
  }
  for (const old of outFacts.filter((r) => idMap.has(r.id))) {
    // no ownPage: the old row's ev legitimately points at its own (source) page; only its supersede chain is being checked
    const v = validateFact(old);
    if (!v.ok) refuse('FACT_VALIDATION', `superseded row ${old.id}: ${v.reason}`);
  }
  // relations: SUPERSEDES pointer per moved row + re-pointed edges (new rows appended; old rows marked, never dropped)
  const newRels = [];
  for (const [oldId, newId] of idMap) newRels.push({ id: rId(nextR++), from: newId, to: oldId, type: 'SUPERSEDES', recorded: today });
  const outRels = rels.map((r) => ({ ...r }));
  for (const r of outRels) {
    if (r.state === 'superseded') continue;
    if (!idMap.has(r.from) && !idMap.has(r.to)) continue;
    if (r.type === 'SUPERSEDES' && idMap.has(r.to) && !idMap.has(r.from)) { /* an edge pointing at the old row still re-points */ }
    const nr = { id: rId(nextR++), from: idMap.get(r.from) || r.from, to: idMap.get(r.to) || r.to, type: r.type, recorded: today };
    newRels.push(nr);
    r.state = 'superseded'; r.superseded_by = nr.id;
  }

  // merged page content
  const mergedFrom = (() => {
    const cur = (tfm['merged-from'] || '').replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean);
    return `[${[...cur, s.id].join(', ')}]`;
  })();
  const sNew = setFrontmatter(sContent, { state: 'merged', 'merged-into': t.id });
  const tNew = setFrontmatter(tContent, { 'merged-from': mergedFrom, class: mergedClass });
  // re-run classify on the result; must equal MAX (regex-based, can only rise)
  const recheck = safeClassify({ text: `${tNew}\n${moved.map((r) => r.text).join('\n')}`, source: t.rel, user_tag: mergedClass });
  if (recheck !== mergedClass) refuse('CLASS_RECHECK', `merged class ${mergedClass} != re-classified ${recheck}`);
  const sPost = frontmatter(sNew); const tPost = frontmatter(tNew);
  if (sPost.state !== 'merged' || sPost['merged-into'] !== t.id || tPost['merged-from'] !== mergedFrom) refuse('FRONTMATTER_VERIFY', 'frontmatter edits did not verify');

  const aliasRow = { source: s.id, target: t.id, at: stamp.toISOString(), token: approval.token };
  const propNew = setFrontmatter(proposal.raw, { state: 'executed' });
  const aliasRel = 'core/aliases.jsonl';
  const prevAlias = existsSync(P(root, aliasRel)) ? readText(P(root, aliasRel)) : '';
  const writes = [
    { rel: s.rel, content: sNew },
    { rel: t.rel, content: tNew },
  ];
  if (idMap.size) writes.push({ rel: factsRel, content: toJsonl([...outFacts, ...newRows]) });
  if (newRels.length) writes.push({ rel: relsRel, content: toJsonl([...outRels, ...newRels]) });
  writes.push({ rel: aliasRel, content: (prevAlias && !prevAlias.endsWith('\n') ? `${prevAlias}\n` : prevAlias) + JSON.stringify(aliasRow) + '\n' });
  writes.push({ rel: proposal.rel, content: propNew });
  if (counterBefore !== null && idMap.size) writes.push({ rel: '.brain/next-id', content: `${fId(nextF)}\n` });
  writes.push({ rel: 'core/staging/ledger.jsonl', ledger: { event: 'merge', ids: [s.id, t.id], note: `node-merge ${s.id}->${t.id}` } });
  return { writes, source: s, target: t, class: mergedClass, factsMoved: idMap.size, relationsAdded: newRels.length };
}

// ---------- executor ----------
const snapshotOf = (root, rels) => {
  const pre = {}; const hashes = {};
  for (const rel of rels) { const b = readOrNull(P(root, rel)); pre[rel] = b === null ? null : b.toString('utf8'); hashes[rel] = b === null ? null : sha(b); }
  return { pre, hashes };
};

function restore(root, journal) {
  for (const [rel, content] of Object.entries(journal.preImages)) {
    const abs = P(root, rel);
    if (content === null) { try { unlinkSync(abs); } catch { /* absent */ } } else { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, content); }
  }
  const tracked = Object.keys(journal.preImages);
  git(root, ['reset', '-q', 'HEAD', '--', ...tracked]); // unstage only; fine if HEAD is unborn
}

function validJournal(root, j, approval) {
  if (!j || typeof j !== 'object' || !j.preImages || !j.preHashes || typeof j.token !== 'string') return false;
  for (const [rel, content] of Object.entries(j.preImages)) {
    if (rel.includes('..') || isAbsolute(rel) || !JOURNAL_ALLOWED.some((re) => re.test(rel))) return false;
    if ((content === null) !== (j.preHashes[rel] === null)) return false;
    if (content !== null && sha(Buffer.from(content)) !== j.preHashes[rel]) return false;
  }
  if (approval) for (const p of approval.pages) if (j.preHashes[p.file] !== p.sha) return false;
  return true;
}

// executeMerge({root, token, proposalFile, sessionId, _fault}) -> {ok:true, ...ids/counts} | {ok:false, code, reason}
// _fault is a TEST-ONLY seam: {afterWrite: n[, crash: true]}. The CLI never passes it.
export function executeMerge({ root, token, proposalFile, sessionId, _fault }) {
  root = resolve(root);
  try {
    return withMergeLock(root, () => {
      assertRepoRoot(root);
      const consumed = readConsumed(root);
      if (consumed.some((c) => c.token === token)) refuse('TOKEN_REPLAY', 'token already consumed (replay refused)');
      const approvals = loadNodeMergeApprovals({ root });
      const approval = approvals.find((a) => a.token === token);
      if (!approval) refuse('TOKEN_UNKNOWN', 'token does not match any scope:node-merge line in core/approvals/session-log.md');
      const commitMsg = `node-merge ${approval.source}→${approval.target}`;

      // write-ahead journal recovery (C4)
      if (existsSync(journalPath(root))) {
        let j = null;
        try { j = JSON.parse(readText(journalPath(root))); } catch { refuse('JOURNAL_CORRUPT', 'merge-intent.json unparseable; refusing'); }
        if (j.token !== token) refuse('JOURNAL_OTHER_TOKEN', 'an unfinished merge journal exists for a different token');
        if (!validJournal(root, j, approval)) refuse('JOURNAL_INVALID', 'journal pre-image hashes do not verify against the token');
        if (sessionId !== j.sessionId) refuse('SESSION_MISMATCH', 'sessionId differs from the journalled session');
        const head = git(root, ['rev-parse', 'HEAD']);
        const subj = git(root, ['log', '-1', '--format=%s']);
        if (head.ok && j.preHead && head.out !== j.preHead && subj.out === commitMsg) {
          // the commit landed; only the consumed-ledger append / journal delete were missing
          appendConsumed(root, { token, source: approval.source, target: approval.target, session: j.sessionId, commit: head.out, recovered: true });
          unlinkSync(journalPath(root));
          return { ok: true, recovered: 'committed', source: approval.source, target: approval.target, commit: head.out };
        }
        restore(root, j);
        unlinkSync(journalPath(root));
      }

      const checked = checkToken({ root, token, proposalFile });
      const plan = buildPlan({ root, approval, proposal: checked.proposal, nodes: checked.nodes, sessionId });
      // INDEX.md rides the journal + the commit pathspec: it is rebuilt from the post-merge
      // tree below and committed with the merge, so it cannot drift. A rebuild failure throws
      // into the journal restore (fail-closed); the subject line is unchanged so journal
      // recovery still matches on it.
      const rels = [...plan.writes.map((w) => w.rel), 'INDEX.md'];
      const { pre, hashes } = snapshotOf(root, rels);
      const preHead = git(root, ['rev-parse', 'HEAD']).out || null;
      const journal = { token, sessionId, source: approval.source, target: approval.target, preHead, preHashes: hashes, preImages: pre, at: nowDate().toISOString() };
      mkdirSync(dirname(journalPath(root)), { recursive: true });
      writeFileSync(journalPath(root), JSON.stringify(journal));

      let n = 0;
      let indexChanged = false;
      try {
        for (const w of plan.writes) {
          if (w.ledger) appendNodeLedger(root, w.ledger);
          else { mkdirSync(dirname(P(root, w.rel)), { recursive: true }); writeFileSync(P(root, w.rel), w.content); }
          n++;
          if (_fault && Number.isInteger(_fault.afterWrite) && _fault.afterWrite === n) {
            if (_fault.crash) throw new CrashSimulated(n);
            throw new FaultInjected(n);
          }
        }
        // Rebuild INDEX.md from the post-merge working tree (plan v2: INDEX.md cannot
        // drift). Note: the rebuild reads the whole tree, not just the merged pages, so any
        // other uncommitted state is reflected in this commit's index too (mergeLive precedent).
        const indexScript = fileURLToPath(new URL('./build-index.mjs', import.meta.url));
        const indexBytes = () => readOrNull(P(root, 'INDEX.md'));
        const preIndex = indexBytes();
        const bi = spawnSync(process.execPath, [indexScript], {
          cwd: root, env: { ...process.env, BRAIN_ROOT: root },
          encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26,
        });
        if (bi.error || bi.status !== 0) {
          throw new Error(`build-index failed: ${((bi.error && bi.error.message) || (bi.stderr || bi.stdout || '').trim().split('\n')[0] || 'unknown error')}`);
        }
        const postIndex = indexBytes();
        indexChanged = (preIndex === null) !== (postIndex === null) || (preIndex !== null && !preIndex.equals(postIndex));
        const top = assertRepoRoot(root);
        if (top) {
          const add = git(root, ['add', '--', ...rels]);
          if (!add.ok) throw new Error(`git add failed: ${add.err}`);
          const c = git(root, ['-c', 'user.name=node-merge', '-c', 'user.email=node-merge@local', 'commit', '-q', '-m', commitMsg, '--', ...rels]);
          if (!c.ok) throw new Error(`git commit failed: ${c.err}`);
        }
      } catch (e) {
        if (e instanceof CrashSimulated) throw e; // simulated kill: leave journal + half-applied tree for the re-run
        restore(root, journal);
        try { unlinkSync(journalPath(root)); } catch { /* gone */ }
        if (e instanceof Refusal) throw e;
        return { ok: false, code: e instanceof FaultInjected ? 'FAULT_INJECTED' : 'EXECUTION_FAILED', reason: `${e.message}; pre-merge state restored` };
      }
      const commit = git(root, ['rev-parse', 'HEAD']).out;
      appendConsumed(root, { token, source: approval.source, target: approval.target, session: sessionId, commit });
      unlinkSync(journalPath(root));
      return { ok: true, source: approval.source, target: approval.target, class: plan.class, factsMoved: plan.factsMoved, relationsAdded: plan.relationsAdded, commit, indexChanged };
    });
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }
}

function appendConsumed(root, row) {
  mkdirSync(dirname(consumedPath(root)), { recursive: true });
  appendFileSync(consumedPath(root), JSON.stringify({ ...row, at: nowDate().toISOString() }) + '\n');
}
