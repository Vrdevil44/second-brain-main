#!/usr/bin/env node
// self-inspect.mjs — REA rebuild phase 1: read-only static inspection of the
// brain's own repo. Three questions: what calls this module, which modules
// contain this string, what changed between two revisions. Every answer is an
// Evidence record: observations, labelled inferences, named unknowns.
//
// Parsing runs in a worker process (this same file) so the budgets are real.
// Parser: @babel/parser 7.24.7, vendored flat beside this file.

import { createRequire } from 'node:module';
import { fork, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');

export const PARSER_INFO = {
  name: '@babel/parser',
  version: '7.24.7',
  vendoredPath: 'scripts/babel-parser-7.24.7.vendor.cjs',
};

export const DEFAULTS = {
  parseDeadlineMs: 5000,
  heapCapMb: 256,
  sizeCapBytes: 1048576,
  parseBudgetMs: 120000,
};

export const EFFECTS = {
  reads: ['files under --root (fs mode)', 'git objects via git -C <root> (git mode, diff)'],
  writes: ['--out bundle only (exclusive create; refuses knowledge/, core/, inbox/)'],
  network: false,
  process: ['worker processes for parsing', 'git subprocess (rev-parse, ls-tree, cat-file)'],
  gitAllowlist: ['rev-parse', 'ls-tree', 'cat-file'],
};

const PARSEABLE_EXT = new Set(['.mjs', '.js', '.cjs']);
const OVERSIZE_BLOB_BYTES = 33554432;
const LITERAL_CAP = 5000;

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = (xs) => [...new Set(xs)].sort(byStr);
const isParseablePath = (p) => PARSEABLE_EXT.has(path.posix.extname(p));

// ───────────────────────────── git ─────────────────────────────

function gitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  return env;
}

function assertAllowed(args) {
  if (!EFFECTS.gitAllowlist.includes(args[0])) {
    throw new Error(`git subcommand not allowed: ${args[0]}`);
  }
}

function git(root, args, input) {
  assertAllowed(args);
  return spawnSync('git', ['-C', root, ...args], {
    env: gitEnv(),
    input,
    maxBuffer: 2 ** 31 - 1,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function parseLsTree(buf) {
  // `ls-tree -r -z -l`: '<mode> <type> <oid> <size>\t<path>' joined by NUL.
  const entries = [];
  for (const raw of buf.toString('utf8').split('\0')) {
    if (!raw) continue;
    const m = /^(\d+) (\w+) ([0-9a-f]+) +(\S+)\t([\s\S]*)$/.exec(raw);
    if (!m) continue;
    entries.push({ mode: m[1], type: m[2], oid: m[3], size: m[4] === '-' ? 0 : Number(m[4]), path: m[5] });
  }
  return entries;
}

// ───────────────────────────── file maps ─────────────────────────────

function walkFs(root) {
  const out = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? path.join(root, rel) : root;
    for (const name of fs.readdirSync(abs)) {
      if (name === '.git' || name === 'node_modules') continue;
      const relPath = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(root, relPath));
      if (st.isSymbolicLink()) out.push({ path: relPath, symlink: true });
      else if (st.isDirectory()) stack.push(relPath);
      else if (st.isFile()) out.push({ path: relPath, symlink: false });
    }
  }
  return out.sort((a, b) => byStr(a.path, b.path));
}

export async function buildFileMapFs(root) {
  const files = [];
  const texts = new Map();
  const blobIds = new Map();
  const head = (() => {
    const r = git(root, ['rev-parse', 'HEAD']);
    return r.status === 0 ? r.stdout.toString('utf8').trim() : null;
  })();
  const oidAlgo = head && head.length === 64 ? 'sha256' : 'sha1';
  for (const ent of walkFs(root)) {
    if (ent.symlink) {
      files.push({ path: ent.path, kind: 'symlink', digest: null, bytes: 0, parseable: false });
      continue;
    }
    const bytes = fs.readFileSync(path.join(root, ent.path));
    const parseable = isParseablePath(ent.path);
    files.push({ path: ent.path, kind: 'file', digest: sha256(bytes), bytes: bytes.length, parseable });
    if (parseable) texts.set(ent.path, bytes.toString('utf8'));
    if (head) {
      const h = crypto.createHash(oidAlgo);
      h.update(`blob ${bytes.length}\0`);
      h.update(bytes);
      blobIds.set(ent.path, h.digest('hex'));
    }
  }
  return { source: 'fs', head, dirty: head ? fsDirty(root, head, files, blobIds) : false, files, texts };
}

// `status` is outside the git allowlist, so dirtiness is derived from the
// HEAD tree: any tracked blob that differs or is missing, or any file on disk
// that HEAD does not track (ignored files count — conservative).
function fsDirty(root, head, files, blobIds) {
  const r = git(root, ['ls-tree', '-r', '-z', '-l', head]);
  if (r.status !== 0) return false;
  const tracked = new Map(parseLsTree(r.stdout).map((e) => [e.path, e]));
  const onDisk = new Set(files.map((f) => f.path));
  for (const f of files) {
    if (f.kind !== 'file') continue;
    const t = tracked.get(f.path);
    if (!t || t.type !== 'blob' || t.mode === '120000' || t.oid !== blobIds.get(f.path)) return true;
  }
  for (const [p, t] of tracked) {
    if (t.type !== 'blob' || t.mode === '120000') continue;
    if (/(^|\/)(\.git|node_modules)(\/|$)/.test(p)) continue;
    if (!onDisk.has(p)) return true;
  }
  return false;
}

export async function buildFileMapGit(root, rev) {
  const rp = git(root, ['rev-parse', '--verify', `${rev}^{commit}`]);
  if (rp.status !== 0) throw new Error(`unknown revision: ${rev}`);
  const sha = rp.stdout.toString('utf8').trim();
  const ls = git(root, ['ls-tree', '-r', '-z', '-l', sha]);
  if (ls.status !== 0) throw new Error(`ls-tree failed for ${sha}: ${ls.stderr.toString('utf8').trim()}`);
  const entries = parseLsTree(ls.stdout);

  const files = [];
  const oversize = [];
  const want = new Map(); // oid -> keep text?
  for (const e of entries) {
    if (e.mode === '120000') {
      files.push({ path: e.path, kind: 'symlink', digest: null, bytes: 0, parseable: false });
    } else if (e.mode === '160000' || e.type === 'commit') {
      files.push({ path: e.path, kind: 'submodule', digest: null, bytes: 0, parseable: false });
    } else if (e.size > OVERSIZE_BLOB_BYTES) {
      oversize.push(e.path);
      files.push({ path: e.path, kind: 'file', digest: null, bytes: e.size, parseable: isParseablePath(e.path) });
    } else {
      const parseable = isParseablePath(e.path);
      files.push({ path: e.path, kind: 'file', digest: null, bytes: e.size, parseable });
      want.set(e.oid, want.get(e.oid) || parseable);
    }
  }
  const blobs = await catFileBatch(root, want);
  const texts = new Map();
  const byPath = new Map(entries.map((e) => [e.path, e]));
  for (const f of files) {
    const e = byPath.get(f.path);
    if (f.kind !== 'file' || !want.has(e.oid)) continue;
    const blob = blobs.get(e.oid);
    if (!blob) throw new Error(`blob missing from object store: ${e.oid} (${f.path})`);
    f.digest = blob.digest;
    if (f.parseable && blob.chunks) texts.set(f.path, Buffer.concat(blob.chunks).toString('utf8'));
  }
  files.sort((a, b) => byStr(a.path, b.path));
  return { source: 'git', rev: sha, files, texts, oversize: oversize.sort(byStr) };
}

// ONE `git cat-file --batch` child; frames are '<oid> <type> <size>\n<bytes>\n'.
function catFileBatch(root, want) {
  return new Promise((resolve, reject) => {
    const results = new Map();
    if (want.size === 0) return resolve(results);
    const args = ['-C', root, 'cat-file', '--batch'];
    assertAllowed(['cat-file']);
    const child = spawn('git', args, { env: gitEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = Buffer.alloc(0);
    let cur = null;
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.stdout.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        if (!cur) {
          const nl = buf.indexOf(10);
          if (nl < 0) break;
          const parts = buf.toString('utf8', 0, nl).split(' ');
          buf = buf.subarray(nl + 1);
          if (parts[1] === 'missing') continue;
          cur = {
            oid: parts[0],
            remaining: Number(parts[2]),
            hash: crypto.createHash('sha256'),
            chunks: want.get(parts[0]) ? [] : null,
          };
        }
        if (cur.remaining > 0) {
          const take = Math.min(buf.length, cur.remaining);
          if (take === 0) break;
          const slice = buf.subarray(0, take);
          cur.hash.update(slice);
          if (cur.chunks) cur.chunks.push(Buffer.from(slice));
          cur.remaining -= take;
          buf = buf.subarray(take);
          if (cur.remaining > 0) break;
        }
        if (buf.length < 1) break; // trailing newline not here yet
        buf = buf.subarray(1);
        results.set(cur.oid, { digest: cur.hash.digest('hex'), chunks: cur.chunks });
        cur = null;
      }
    });
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`cat-file --batch failed (${code}): ${stderr.trim()}`));
      else resolve(results);
    });
    child.stdin.on('error', () => {});
    child.stdin.end([...want.keys()].join('\n') + '\n');
  });
}

// ───────────────────────────── selection ─────────────────────────────

export function selectFiles(files, prefixes) {
  const pool = files.filter((f) => f.parseable);
  let chosen;
  if (prefixes == null) {
    chosen = pool.filter((f) => {
      const segs = f.path.split('/');
      if (segs.includes('vendor') || segs.includes('archive')) return false;
      return !segs[segs.length - 1].endsWith('.min.js');
    });
  } else {
    chosen = pool.filter((f) => prefixes.some((p) => f.path.startsWith(p)));
  }
  const selected = chosen.map((f) => f.path).sort(byStr);
  const set = new Set(selected);
  const unselected = files.filter((f) => !set.has(f.path)).map((f) => f.path).sort(byStr);
  return { selected, unselected };
}

// ───────────────────────────── evidence ─────────────────────────────

export function evidence({ operation, target, digest, observations = [], inferences = [], unknowns = [], coverage, limitations }) {
  return {
    evidence_id: 'SI-' + sha256(JSON.stringify([operation, target, digest])).slice(0, 12),
    operation,
    target,
    digest,
    observations,
    inferences,
    unknowns,
    coverage,
    limitations,
  };
}

function modeLines(maps) {
  const lines = [];
  for (const m of maps) {
    if (m.source === 'git') lines.push(`git mode: tree pinned at commit ${m.rev}`);
    else lines.push(`fs mode: working tree at HEAD ${m.head ?? 'none'}, dirty: ${m.dirty}`);
  }
  return lines;
}

function stdLimitations(maps, extra = []) {
  return [
    `parser: ${PARSER_INFO.name} ${PARSER_INFO.version} (vendored at ${PARSER_INFO.vendoredPath})`,
    'static analysis only: no runtime behaviour is claimed',
    ...modeLines(maps),
    'git-mode digests hash raw blobs (no autocrlf/gitattributes), so a git-mode and an fs-mode digest of the same commit can differ',
    ...extra,
  ];
}

// ───────────────────────────── worker ─────────────────────────────

const HANDLER_OPS = new Set(['===', '!==', '==', '!=']);
const PATHLIKE = /pathname|url/i;

function extractFacts(ast, text) {
  const facts = {
    exports: [],
    imports: [],
    requires: [],
    dynamicImports: [],
    awaitBindings: [],
    callSites: [],
    localFunctions: [],
    literals: [],
    hasMainGuard: /import\.meta\.url/.test(text) && /process\.argv\[1\]/.test(text),
    unknowns: [],
  };
  const literals = new Map(); // value -> { handler, comparedName }
  const handlerNodes = new Map(); // literal node -> comparedName
  let truncated = false;

  const isLit = (n) => n && (n.type === 'StringLiteral' || (n.type === 'TemplateLiteral' && n.expressions.length === 0));
  const litValue = (n) => (n.type === 'StringLiteral' ? n.value : n.quasis[0].value.cooked);
  const nameOf = (n) => {
    if (!n) return null;
    if (n.type === 'Identifier') return n.name;
    if (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
      if (!n.computed && n.property.type === 'Identifier') return n.property.name;
      if (n.computed && n.property.type === 'StringLiteral') return n.property.value;
    }
    return null;
  };
  const patternIds = (p, out) => {
    if (!p) return;
    if (p.type === 'Identifier') out.push(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((x) => patternIds(x.type === 'RestElement' ? x.argument : x.value, out));
    else if (p.type === 'ArrayPattern') p.elements.forEach((x) => patternIds(x, out));
    else if (p.type === 'AssignmentPattern') patternIds(p.left, out);
    else if (p.type === 'RestElement') patternIds(p.argument, out);
  };
  const addLiteral = (node) => {
    const value = litValue(node);
    if (value == null) return;
    const h = handlerNodes.get(node);
    const prev = literals.get(value);
    if (prev) {
      if (h && !prev.handler) { prev.handler = true; prev.comparedName = h; }
      return;
    }
    if (literals.size >= LITERAL_CAP) { truncated = true; return; }
    literals.set(value, { handler: Boolean(h), comparedName: h || null });
  };
  const specOf = (arg) => (arg && isLit(arg) ? litValue(arg) : null);

  const program = ast.program;
  for (const st of program.body) {
    const decl = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration : st;
    if (decl && decl.type === 'FunctionDeclaration' && decl.id) facts.localFunctions.push(decl.id.name);
  }

  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) { for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]); continue; }
    if (!node || typeof node.type !== 'string') continue;
    switch (node.type) {
      case 'StringLiteral':
        addLiteral(node);
        break;
      case 'TemplateLiteral':
        if (node.expressions.length === 0) addLiteral(node);
        break;
      case 'BinaryExpression':
        if (HANDLER_OPS.has(node.operator)) {
          for (const [lit, other] of [[node.left, node.right], [node.right, node.left]]) {
            if (!isLit(lit)) continue;
            const n = nameOf(other);
            if (n && PATHLIKE.test(n)) handlerNodes.set(lit, n);
          }
        }
        break;
      case 'ImportDeclaration': {
        const imp = { specifier: node.source.value, kind: 'import', names: [], defaultLocal: null, namespaceLocal: null };
        for (const s of node.specifiers) {
          if (s.type === 'ImportSpecifier') imp.names.push({ imported: s.imported.name ?? s.imported.value, local: s.local.name });
          else if (s.type === 'ImportDefaultSpecifier') imp.defaultLocal = s.local.name;
          else if (s.type === 'ImportNamespaceSpecifier') imp.namespaceLocal = s.local.name;
        }
        facts.imports.push(imp);
        break;
      }
      case 'ExportAllDeclaration':
        facts.imports.push({ specifier: node.source.value, kind: 'reexport', names: [], defaultLocal: null, namespaceLocal: null });
        break;
      case 'ExportNamedDeclaration':
        if (node.source) facts.imports.push({ specifier: node.source.value, kind: 'reexport', names: [], defaultLocal: null, namespaceLocal: null });
        if (node.declaration) {
          const d = node.declaration;
          if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) facts.exports.push(d.id.name);
          else if (d.type === 'VariableDeclaration') d.declarations.forEach((x) => patternIds(x.id, facts.exports));
        }
        for (const s of node.specifiers || []) facts.exports.push(s.exported.name ?? s.exported.value);
        break;
      case 'ExportDefaultDeclaration':
        facts.exports.push('default');
        break;
      case 'VariableDeclarator': {
        const init = node.init;
        if (init && init.type === 'AwaitExpression' && init.argument.type === 'CallExpression' && init.argument.callee.type === 'Import') {
          const spec = specOf(init.argument.arguments[0]);
          if (spec != null) {
            const b = { specifier: spec, names: [], namespaceLocal: null };
            if (node.id.type === 'ObjectPattern') {
              for (const p of node.id.properties) {
                if (p.type !== 'ObjectProperty' || p.computed || p.key.type !== 'Identifier') continue;
                const v = p.value.type === 'AssignmentPattern' ? p.value.left : p.value;
                if (v.type === 'Identifier') b.names.push({ imported: p.key.name, local: v.name });
              }
            } else if (node.id.type === 'Identifier') b.namespaceLocal = node.id.name;
            facts.awaitBindings.push(b);
          }
        }
        break;
      }
      case 'CallExpression':
      case 'OptionalCallExpression': {
        const c = node.callee;
        if (c.type === 'Import') {
          const spec = specOf(node.arguments[0]);
          facts.dynamicImports.push({ specifier: spec });
          if (spec == null) facts.unknowns.push('non-literal dynamic import: the specifier is computed at runtime');
        } else if (c.type === 'Identifier' && c.name === 'require') {
          const spec = node.arguments[0] && node.arguments[0].type === 'StringLiteral' ? node.arguments[0].value : null;
          facts.requires.push({ specifier: spec });
          if (spec == null) facts.unknowns.push('non-literal require: the specifier is computed at runtime');
        } else if (c.type === 'Identifier') {
          facts.callSites.push({ callee: { type: 'ident', name: c.name } });
        } else if ((c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') && c.object.type === 'Identifier') {
          const prop = nameOf(c);
          facts.callSites.push({ callee: prop == null ? { type: 'other' } : { type: 'member', object: c.object.name, property: prop } });
        } else {
          facts.callSites.push({ callee: { type: 'other' } });
        }
        break;
      }
      default:
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'range' || key === '__clone' || key === 'tokens' || key === 'comments') continue;
      const v = node[key];
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  if (truncated) facts.unknowns.push(`literal index truncated at ${LITERAL_CAP} values`);
  facts.literals = [...literals].map(([value, v]) => ({ value, handler: v.handler, comparedName: v.comparedName }));
  facts.exports = uniqSorted(facts.exports);
  facts.unknowns = uniqSorted(facts.unknowns);
  return facts;
}

function workerMain() {
  const parser = createRequire(import.meta.url)('./babel-parser-7.24.7.vendor.cjs');
  process.on('disconnect', () => process.exit(0));
  process.on('message', ({ path: p, text }) => {
    void p;
    let reply;
    try {
      let ast;
      const opts = { errorRecovery: false, allowReturnOutsideFunction: false, plugins: [] };
      try {
        ast = parser.parse(text, { ...opts, sourceType: 'unambiguous' });
      } catch {
        ast = parser.parse(text, { ...opts, sourceType: 'module' });
      }
      reply = { ok: true, facts: extractFacts(ast, text) };
    } catch (err) {
      reply = { ok: false, reason: 'parse-error', message: String(err && err.message) };
    }
    process.send(reply);
  });
}

// ───────────────────────────── parse pool (parent) ─────────────────────────────

const STDERR_TAIL_BYTES = 8192;

function makePool(heapCapMb) {
  let cur = null; // { proc, tail }
  const spawnChild = () => {
    const proc = fork(SELF, [], {
      execArgv: [`--max-old-space-size=${heapCapMb}`],
      env: { ...process.env, SI_WORKER: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const c = { proc, tail: '' };
    proc.stdout.resume();
    proc.stderr.on('data', (d) => { c.tail = (c.tail + d).slice(-STDERR_TAIL_BYTES); });
    proc.on('error', () => {});
    return c;
  };
  const kill = (c) => {
    if (cur === c) cur = null;
    c.proc.kill('SIGKILL');
  };
  return {
    run(job, deadlineMs) {
      return new Promise((resolve) => {
        if (!cur) cur = spawnChild();
        const c = cur;
        let timer = null;
        const finish = (res, doKill) => {
          if (!timer) return;
          clearTimeout(timer);
          timer = null;
          c.proc.off('message', onMessage);
          c.proc.off('close', onClose);
          c.proc.off('error', onClose);
          if (doKill) kill(c);
          resolve(res);
        };
        const onMessage = (m) => finish(m, false);
        const onClose = (code, signal) => {
          if (cur === c) cur = null;
          const heap = signal === 'SIGABRT' || /heap out of memory|Allocation failed/i.test(c.tail);
          finish({ ok: false, reason: heap ? 'heap' : 'worker' }, true);
        };
        timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }, true), deadlineMs);
        c.proc.on('message', onMessage);
        c.proc.on('close', onClose);
        c.proc.on('error', onClose);
        try {
          c.proc.send(job, (err) => { if (err) onClose(null, null); });
        } catch {
          onClose(null, null);
        }
      });
    },
    async close() {
      if (cur) kill(cur);
    },
  };
}

// ───────────────────────────── resolution ─────────────────────────────

const isRelative = (s) => s === '.' || s === '..' || s.startsWith('./') || s.startsWith('../') || s.startsWith('/');

function resolveSpecifier(importer, spec, pathSet) {
  if (!isRelative(spec)) return { bare: true };
  if (spec.startsWith('/')) return { to: null };
  const base = path.posix.join(path.posix.dirname(importer), spec);
  if (base.startsWith('../') || base === '..') return { to: null };
  for (const suffix of ['', '.mjs', '.js', '.cjs', '/index.mjs', '/index.js']) {
    if (pathSet.has(base + suffix)) return { to: base + suffix };
  }
  return { to: null };
}

function buildModule(p, digest, text, facts, pathSet) {
  const imports = [];
  const loads = [];
  const externals = [];
  const unknowns = [...facts.unknowns];
  const bindings = new Map(); // local -> { to, name } | { to, namespace: true }
  const resolve = (spec, kind, label) => {
    const r = resolveSpecifier(p, spec, pathSet);
    if (r.bare) { externals.push(spec); return null; }
    if (r.to == null) unknowns.push(`${label}: ${spec}`);
    return r.to;
  };

  for (const imp of facts.imports) {
    const to = resolve(imp.specifier, imp.kind, 'unresolved import');
    if (imp.kind === 'import' && to != null) {
      for (const n of imp.names) bindings.set(n.local, { to, name: n.imported });
      if (imp.defaultLocal) bindings.set(imp.defaultLocal, { to, name: 'default' });
      if (imp.namespaceLocal) bindings.set(imp.namespaceLocal, { to, namespace: true });
    }
    if (!isRelative(imp.specifier)) continue;
    imports.push({ to, specifier: imp.specifier, kind: imp.kind });
  }
  for (const rq of facts.requires) {
    if (rq.specifier == null) continue;
    const to = resolve(rq.specifier, 'require', 'unresolved import');
    if (isRelative(rq.specifier)) imports.push({ to, specifier: rq.specifier, kind: 'require' });
  }
  for (const d of facts.dynamicImports) {
    if (d.specifier == null) continue;
    const to = resolve(d.specifier, 'load', 'unresolved dynamic import');
    if (isRelative(d.specifier)) loads.push({ to, specifier: d.specifier });
  }
  for (const b of facts.awaitBindings) {
    const r = resolveSpecifier(p, b.specifier, pathSet);
    if (r.bare || r.to == null) continue;
    for (const n of b.names) bindings.set(n.local, { to: r.to, name: n.imported });
    if (b.namespaceLocal) bindings.set(b.namespaceLocal, { to: r.to, namespace: true });
  }

  const locals = new Set(facts.localFunctions);
  const calls = new Map();
  const addCall = (to, name) => calls.set(`${to}\0${name}`, { to, name });
  for (const { callee } of facts.callSites) {
    if (callee.type === 'ident') {
      const b = bindings.get(callee.name);
      if (b && !b.namespace) addCall(b.to, b.name);
      else if (!b && locals.has(callee.name)) addCall(p, callee.name);
    } else if (callee.type === 'member') {
      const b = bindings.get(callee.object);
      if (!b) continue;
      if (b.namespace) addCall(b.to, callee.property);
      else unknowns.push(`unresolved binding shape: ${callee.object}.${callee.property}() called on a binding imported from ${b.to}`);
    }
  }

  const dedupe = (list, keyFn) => [...new Map(list.map((x) => [keyFn(x), x])).values()];
  const cmp = (a, b) => byStr(a.to ?? '', b.to ?? '') || byStr(a.specifier ?? a.name ?? '', b.specifier ?? b.name ?? '') || byStr(a.kind ?? '', b.kind ?? '');
  return {
    path: p,
    digest,
    exports: uniqSorted(facts.exports),
    imports: dedupe(imports, (x) => `${x.to}\0${x.specifier}\0${x.kind}`).sort(cmp),
    loads: dedupe(loads, (x) => `${x.to}\0${x.specifier}`).sort(cmp),
    calls: [...calls.values()].sort(cmp),
    externals: uniqSorted(externals),
    unknowns: uniqSorted(unknowns),
    entry: text.startsWith('#!') || facts.hasMainGuard,
  };
}

// ───────────────────────────── inspect ─────────────────────────────

export async function inspect(fileMap, opts = {}) {
  const startedAt = Date.now();
  const caps = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (opts[k] != null) caps[k] = opts[k];
  const select = opts.select ?? null;
  const { selected } = selectFiles(fileMap.files, select);
  const byPath = new Map(fileMap.files.map((f) => [f.path, f]));
  const pathSet = new Set(fileMap.files.filter((f) => f.kind === 'file').map((f) => f.path));

  const skips = [];
  const modules = new Map();
  const literals = new Map();
  const pool = makePool(caps.heapCapMb);
  try {
    for (const p of selected) {
      const file = byPath.get(p);
      const text = fileMap.texts.get(p);
      if (file.bytes > caps.sizeCapBytes || text === undefined) { skips.push({ path: p, reason: 'oversize' }); continue; }
      if (Date.now() - startedAt > caps.parseBudgetMs) { skips.push({ path: p, reason: 'budget' }); continue; }
      const res = await pool.run({ path: p, text }, caps.parseDeadlineMs);
      if (!res.ok) { skips.push({ path: p, reason: res.reason }); continue; }
      modules.set(p, buildModule(p, file.digest, text, res.facts, pathSet));
      for (const lit of res.facts.literals) {
        if (!literals.has(lit.value)) literals.set(lit.value, []);
        literals.get(lit.value).push({ path: p, handler: lit.handler, comparedName: lit.comparedName });
      }
    }
  } finally {
    await pool.close();
  }
  skips.sort((a, b) => byStr(a.path, b.path));
  const coverage = skips.length ? 'partial' : 'full';

  const digest = sha256(JSON.stringify({
    inventory: fileMap.files.map((f) => [f.path, f.digest]).sort((a, b) => byStr(a[0], b[0])),
    parser: `${PARSER_INFO.name}@${PARSER_INFO.version}`,
    selection: selected,
    caps: {
      parseDeadlineMs: caps.parseDeadlineMs,
      heapCapMb: caps.heapCapMb,
      sizeCapBytes: caps.sizeCapBytes,
      parseBudgetMs: caps.parseBudgetMs,
    },
    skips: skips.map((s) => ({ path: s.path, reason: s.reason })),
  }));

  const selectedSet = new Set(selected);
  const parseableCount = fileMap.files.filter((f) => f.parseable).length;
  const unknowns = [];
  for (const f of fileMap.files) if (f.kind !== 'file') unknowns.push(`not read: ${f.kind} ${f.path}`);
  for (const p of fileMap.oversize || []) unknowns.push(`oversize blob not read: ${p}`);
  const unselected = parseableCount - selectedSet.size;
  if (unselected > 0) unknowns.push(`${unselected} parseable files excluded by selection; path and digest known, contents not analysed`);
  const nonJs = fileMap.files.filter((f) => f.kind === 'file' && !f.parseable).length;
  if (nonJs > 0) unknowns.push(`${nonJs} non-JavaScript files inventoried by path and digest only; contents not analysed (scripts embedded in HTML are not parsed)`);
  for (const s of skips) unknowns.push(`not parsed: ${s.path} (${s.reason})`);

  const inventory = evidence({
    operation: 'inventory',
    target: fileMap.source === 'git' ? fileMap.rev : 'fs-tree',
    digest,
    observations: [
      `${fileMap.files.length} files inventoried`,
      `${parseableCount} parseable files`,
      `${selected.length} selected for parsing`,
      `${modules.size} parsed`,
      `${skips.length} skipped`,
    ],
    unknowns,
    coverage,
    limitations: stdLimitations([fileMap]),
  });
  return { inventory, modules, skips, selected, coverage, digest, literals, fileMap };
}

// ───────────────────────────── ask: calls ─────────────────────────────

const BLIND_SPOTS = [
  'not seen: callers that load this module through a non-literal dynamic import() specifier',
  'not seen: callers that invoke this module by string through child_process spawn/exec',
  'not seen: scripts embedded in HTML files, which are not parsed',
];

function blindSpots(insp) {
  const lines = [...BLIND_SPOTS];
  for (const m of insp.modules.values()) {
    if (m.unknowns.some((u) => /non-literal dynamic import/.test(u))) {
      lines.push(`module ${m.path} has a non-literal dynamic import: what it loads is not seen`);
    }
  }
  if (insp.skips.length) {
    lines.push(`not parsed: ${insp.skips.length} selected files were skipped (${uniqSorted(insp.skips.map((s) => s.reason)).join(', ')}); edges through them are not seen`);
  }
  return lines;
}

function callsRecord(insp, target, observations, unknowns, coverage) {
  return evidence({
    operation: 'calls',
    target,
    digest: insp.digest,
    observations,
    unknowns,
    coverage,
    limitations: stdLimitations([insp.fileMap]),
  });
}

function ambiguous(insp, seed, candidates) {
  return callsRecord(
    insp,
    seed,
    candidates.map((c) => `candidate: ${c}`),
    [`ambiguous seed: ${seed} matches ${candidates.length} modules; no candidate was picked, name a full module path`, ...blindSpots(insp)],
    'partial',
  );
}

export function answerCalls(insp, seed) {
  const mods = insp.modules;
  let target = null;
  let via = null;
  if (mods.has(seed)) {
    target = seed;
  } else if (!seed.includes('/')) {
    const exporters = [];
    for (const m of mods.values()) {
      const direct = m.exports.includes(seed);
      const viaReexport = m.imports.some((i) => i.kind === 'reexport' && i.to && mods.get(i.to)?.exports.includes(seed));
      if (direct || viaReexport) exporters.push(m.path);
    }
    if (exporters.length > 1) return ambiguous(insp, seed, exporters);
    if (exporters.length === 1) { target = exporters[0]; via = `exported name ${seed}`; }
    else {
      const named = [...mods.keys()].filter((p) => path.posix.basename(p) === seed);
      if (named.length > 1) return ambiguous(insp, seed, named);
      if (named.length === 1) { target = named[0]; via = `basename ${seed}`; }
    }
  }
  if (target == null) {
    return callsRecord(
      insp,
      seed,
      [],
      [`seed not found: searched ${insp.selected.length} selected modules, ${mods.size} parsed, ${insp.skips.length} skipped`, ...blindSpots(insp)],
      'none',
    );
  }

  const relations = new Map(); // caller -> [sentence]
  const reverse = new Map(); // module -> Set(callers)
  const edge = (from, to, sentence) => {
    if (!reverse.has(to)) reverse.set(to, new Set());
    reverse.get(to).add(from);
    if (to !== target || from === target) return;
    if (!relations.has(from)) relations.set(from, []);
    const list = relations.get(from);
    if (!list.includes(sentence)) list.push(sentence);
  };
  const verb = { import: 'imports', reexport: 're-exports', require: 'requires' };
  for (const m of mods.values()) {
    for (const i of m.imports) if (i.to && i.to !== m.path) edge(m.path, i.to, `${m.path} ${verb[i.kind]} ${i.to}`);
    for (const l of m.loads) if (l.to && l.to !== m.path) edge(m.path, l.to, `${m.path} dynamically loads ${l.to}`);
    for (const c of m.calls) if (c.to !== m.path) edge(m.path, c.to, `${m.path} calls ${c.name} in ${c.to}`);
  }

  const direct = [...relations.keys()].sort(byStr);
  const observations = [];
  if (via) observations.push(`seed resolved to ${target} (${via}, exported by exactly one module)`);
  for (const d of direct) observations.push(relations.get(d).join('; '));

  const seen = new Set([target, ...direct]);
  const closure = [];
  let frontier = direct;
  while (frontier.length) {
    const next = [];
    for (const m of frontier) {
      for (const c of reverse.get(m) || []) {
        if (seen.has(c)) continue;
        seen.add(c);
        closure.push(c);
        next.push(c);
      }
    }
    frontier = next;
  }
  for (const c of closure.sort(byStr)) observations.push(`closure: ${c} reaches ${target} through the import graph`);

  return callsRecord(insp, target, observations, blindSpots(insp), insp.coverage);
}

// ───────────────────────────── ask: contains ─────────────────────────────

export function answerContains(insp, literal) {
  const hits = (insp.literals.get(literal) || []).slice().sort((a, b) => byStr(a.path, b.path));
  const observations = hits.map((h) => `${h.path} contains the literal`);
  const inferences = [];
  for (const h of hits) {
    if (!h.handler) continue;
    inferences.push({
      claim: `${h.path} likely handles requests for this path (handler)`,
      basis: `the literal appears in an equality comparison against ${h.comparedName} in ${h.path}; this repo routes by comparing the request path (backend/server.mjs), so a literal compared against a path-like name follows the handler pattern`,
    });
  }
  const unparsed = insp.fileMap.files.length - insp.modules.size;
  const unknowns = [
    `not searched: ${unparsed} inventoried files were not parsed (unselected, non-JavaScript, or skipped); absence is claimed only over the ${insp.modules.size} parsed modules`,
  ];
  return evidence({
    operation: 'contains',
    target: literal,
    digest: insp.digest,
    observations,
    inferences,
    unknowns,
    coverage: hits.length ? insp.coverage : 'partial',
    limitations: stdLimitations([insp.fileMap]),
  });
}

// ───────────────────────────── diff ─────────────────────────────

export async function diffFileMaps(root, fromRev, toRev, opts = {}) {
  const mapFrom = await buildFileMapGit(root, fromRev);
  const mapTo = await buildFileMapGit(root, toRev);
  const inspFrom = await inspect(mapFrom, opts);
  const inspTo = await inspect(mapTo, opts);
  const limitations = stdLimitations([mapFrom, mapTo], [
    'a rename appears as a removal plus an addition; rename detection is not performed',
  ]);
  const pathLimitations = stdLimitations([mapFrom, mapTo]);

  const from = new Map(mapFrom.files.map((f) => [f.path, f]));
  const to = new Map(mapTo.files.map((f) => [f.path, f]));
  const added = [];
  const removed = [];
  const changed = [];
  let unchanged = 0;
  for (const [p, f] of to) {
    const o = from.get(p);
    if (!o) added.push(p);
    else if (o.digest !== f.digest) changed.push(p);
    else unchanged++;
  }
  for (const p of from.keys()) if (!to.has(p)) removed.push(p);

  const sideUnknown = 'not parsed on the target side; its internal edges are unknown';
  const records = [];
  const uncovered = [];
  const mk = (p, observations, unknowns, coverage, fd, td) => {
    if (coverage !== 'full') uncovered.push(p);
    records.push(evidence({
      operation: 'diff-path',
      target: p,
      digest: sha256(JSON.stringify([p, fd, td, inspFrom.digest, inspTo.digest])),
      observations,
      unknowns,
      coverage,
      limitations: pathLimitations,
    }));
  };
  for (const p of added) {
    const parsed = inspTo.modules.has(p);
    mk(p, [`added in ${mapTo.rev}: ${p} (digest ${to.get(p).digest})`], parsed ? [] : [sideUnknown], parsed ? 'full' : 'partial', null, to.get(p).digest);
  }
  for (const p of removed) {
    const parsed = inspFrom.modules.has(p);
    mk(p, [`removed in ${mapTo.rev}: ${p} (was digest ${from.get(p).digest})`], parsed ? [] : [sideUnknown.replace('target', 'source')], parsed ? 'full' : 'partial', from.get(p).digest, null);
  }
  for (const p of changed) {
    const a = from.get(p).digest;
    const b = to.get(p).digest;
    const observations = [`changed: ${p} digest ${a} -> ${b}`];
    const unknowns = [];
    let coverage = 'full';
    const mA = inspFrom.modules.get(p);
    const mB = inspTo.modules.get(p);
    if (mA && mB) {
      const setOf = (m) => new Set(m.imports.map((i) => i.to).filter(Boolean));
      const diffSets = (x, y) => [...x].filter((v) => !y.has(v)).sort(byStr);
      const iA = setOf(mA);
      const iB = setOf(mB);
      const eA = new Set(mA.exports);
      const eB = new Set(mB.exports);
      const parts = [
        ['imports added', diffSets(iB, iA)],
        ['imports removed', diffSets(iA, iB)],
        ['exports added', diffSets(eB, eA)],
        ['exports removed', diffSets(eA, eB)],
      ];
      for (const [label, list] of parts) if (list.length) observations.push(`${label}: ${list.join(', ')}`);
    } else {
      unknowns.push(`edge and export changes unknown: ${p} was not parsed on both sides`);
      coverage = 'partial';
    }
    mk(p, observations, unknowns, coverage, a, b);
  }
  records.sort((x, y) => byStr(x.target, y.target));

  const digest = sha256(JSON.stringify([inspFrom.digest, inspTo.digest]));
  const full = inspFrom.coverage === 'full' && inspTo.coverage === 'full';
  const summary = evidence({
    operation: 'diff',
    target: `${mapFrom.rev}..${mapTo.rev}`,
    digest,
    observations: [
      `${added.length} added, ${removed.length} removed, ${changed.length} changed (file level, from tree digests)`,
      `unchanged: ${unchanged} files`,
    ],
    unknowns: uniqSorted(uncovered).map((p) => `not parsed on one or both sides: ${p}`),
    coverage: full ? 'full' : 'partial',
    limitations,
  });
  return { summary, records, digest };
}

// ───────────────────────────── bundle output ─────────────────────────────

export function writeBundle(target, bundle) {
  for (const seg of String(target).split(/[\\/]/)) {
    if (seg === 'knowledge' || seg === 'core' || seg === 'inbox') {
      throw new Error(`writeBundle refused: target path is inside protected directory "${seg}/"`);
    }
  }
  fs.writeFileSync(target, JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx' });
}

// ───────────────────────────── CLI ─────────────────────────────

const USAGE = `usage: node scripts/self-inspect.mjs <command> [args] [flags]
commands:
  inventory                   hash every file, parse selected ones, summarize
  graph                       inventory record plus one record per parsed module
  calls <seed>                what calls this module (path, exported name, basename)
  contains <literal>          which modules contain this string literal
  diff <fromRev> <toRev>      file and edge changes between two revisions
flags:
  --root DIR  --rev REV  --select PREFIX (repeatable)  --limit N (50)  --offset N (0)
  --json  --out FILE  --deadline-ms N  --heap-mb N  --size-cap N  --budget-ms N
`;

const VALUE_FLAGS = {
  '--root': 'root', '--rev': 'rev', '--select': 'select', '--limit': 'limit', '--offset': 'offset',
  '--out': 'out', '--deadline-ms': 'parseDeadlineMs', '--heap-mb': 'heapCapMb', '--size-cap': 'sizeCapBytes', '--budget-ms': 'parseBudgetMs',
};
const NUMERIC = new Set(['limit', 'offset', 'parseDeadlineMs', 'heapCapMb', 'sizeCapBytes', 'parseBudgetMs']);

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = { select: [], limit: 50, offset: 0, json: false, root: REPO_ROOT };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { flags.json = true; continue; }
    if (a.startsWith('--')) {
      const key = VALUE_FLAGS[a];
      if (!key) throw new UsageError(`unknown flag: ${a}`);
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`flag ${a} needs a value`);
      if (NUMERIC.has(key)) {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new UsageError(`flag ${a} needs a non-negative number`);
        flags[key] = n;
      } else if (key === 'select') flags.select.push(v);
      else flags[key] = v;
      continue;
    }
    pos.push(a);
  }
  return { cmd: pos[0], args: pos.slice(1), flags };
}

function inspectOpts(flags) {
  const o = { select: flags.select.length ? flags.select : null };
  for (const k of ['parseDeadlineMs', 'heapCapMb', 'sizeCapBytes', 'parseBudgetMs']) if (flags[k] != null) o[k] = flags[k];
  return o;
}

async function loadMap(flags) {
  return flags.rev ? buildFileMapGit(flags.root, flags.rev) : buildFileMapFs(flags.root);
}

function inspectionSummary(insp) {
  return {
    files: insp.fileMap.files.length,
    selected: insp.selected.length,
    parsed: insp.modules.size,
    skipped: insp.skips.length,
    coverage: insp.coverage,
    digest: insp.digest,
  };
}

async function buildBundle(cmd, args, flags) {
  const opts = inspectOpts(flags);
  if (cmd === 'diff') {
    const d = await diffFileMaps(flags.root, args[0], args[1], opts);
    const [a, r, c] = d.summary.observations[0].match(/\d+/g);
    return {
      summary: { from: args[0], to: args[1], added: Number(a), removed: Number(r), changed: Number(c), coverage: d.summary.coverage, digest: d.digest },
      records: [d.summary, ...d.records],
    };
  }
  const insp = await inspect(await loadMap(flags), opts);
  if (cmd === 'calls' || cmd === 'contains') {
    const rec = cmd === 'calls' ? answerCalls(insp, args[0]) : answerContains(insp, args[0]);
    return { summary: { target: rec.target, coverage: rec.coverage }, records: [rec] };
  }
  const limitations = insp.inventory.limitations;
  if (cmd === 'inventory') {
    const selected = new Set(insp.selected);
    const records = insp.fileMap.files.map((f) => evidence({
      operation: 'inventory',
      target: f.path,
      digest: f.digest,
      observations: [`${f.bytes} bytes, kind ${f.kind}, parseable: ${f.parseable}, selected: ${selected.has(f.path)}, parsed: ${insp.modules.has(f.path)}`],
      coverage: 'full',
      limitations,
    }));
    return { summary: inspectionSummary(insp), records: records.sort((x, y) => byStr(x.target, y.target)) };
  }
  const records = [insp.inventory];
  for (const m of insp.modules.values()) {
    const list = (xs) => (xs.length ? xs.join(', ') : 'none');
    records.push(evidence({
      operation: 'graph',
      target: m.path,
      digest: m.digest,
      observations: [
        `${m.imports.length} imports: ${list(uniqSorted(m.imports.map((i) => i.to ?? `unresolved ${i.specifier}`)))}`,
        `${m.loads.length} loads: ${list(uniqSorted(m.loads.map((l) => l.to ?? `unresolved ${l.specifier}`)))}`,
        `${m.calls.length} calls: ${list(m.calls.map((c) => `${c.to}#${c.name}`))}`,
        `${m.exports.length} exports: ${list(m.exports)}`,
        `entry: ${m.entry}`,
      ],
      unknowns: m.unknowns,
      coverage: 'full',
      limitations,
    }));
  }
  return { summary: inspectionSummary(insp), records };
}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
    const { cmd, args } = parsed;
    const need = { inventory: 0, graph: 0, calls: 1, contains: 1, diff: 2 }[cmd];
    if (need === undefined) throw new UsageError(`unknown command: ${cmd ?? '(none)'}`);
    if (args.length !== need) throw new UsageError(`${cmd} takes ${need} argument(s)`);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`${err.message}\n${USAGE}`);
    return 2;
  }
  const { cmd, args, flags } = parsed;
  let bundle;
  try {
    bundle = await buildBundle(cmd, args, flags);
  } catch (err) {
    process.stderr.write(`self-inspect: ${err.message}\n`);
    return 1;
  }
  const total = bundle.records.length;
  bundle = {
    summary: bundle.summary,
    paging: { offset: flags.offset, limit: flags.limit, total },
    records: bundle.records.slice(flags.offset, flags.offset + flags.limit),
  };
  if (flags.out) {
    try {
      writeBundle(flags.out, bundle);
    } catch (err) {
      process.stderr.write(`self-inspect: ${err.message}\n`);
      return 1;
    }
    process.stdout.write(`bundle written to ${flags.out}\n`);
    return 0;
  }
  if (flags.json) {
    process.stdout.write(JSON.stringify(bundle, null, 2) + '\n');
    return 0;
  }
  const lines = Object.entries(bundle.summary).map(([k, v]) => `${k}: ${v}`);
  lines.push(`records: ${bundle.records.length} of ${total} (offset ${flags.offset}, limit ${flags.limit})`);
  for (const r of bundle.records) lines.push(`${r.evidence_id}  ${r.operation}  ${r.target}  ${r.coverage}`);
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

// Entry points: this same file is the parse worker and the CLI. Worker mode
// is decided first so a forked child never falls through into the CLI.
if (process.env.SI_WORKER === '1') {
  workerMain();
} else if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(SELF)) {
  process.exitCode = await main(process.argv.slice(2));
}
