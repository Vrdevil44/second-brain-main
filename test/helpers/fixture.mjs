// Shared throwaway-brain builder for the Week 9 tests and scripts/acceptance.mjs. Node builtins only.
// Seeds from test/fixtures/consolidation/seed, copies this repo's scripts/ + adapters/ + schema/, and (optionally) adds a bare origin.
// Nothing here ever reads or writes the real repo's data; the only thing taken from it is code.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, cpSync, renameSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SEED = join(REPO, 'test', 'fixtures', 'consolidation', 'seed');
export const NOW = '2026-10-04T18:00:00Z'; // 11:00 in Vancouver, 2026-10-04
// no user config, no prompts, no credentials: the same conditions as a freshly provisioned VM
export const CLEAN_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false', SSH_ASKPASS: '/bin/false' };

export function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...CLEAN_ENV }, maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// The seed nests pages (knowledge/topics/money.md); the real brain is flat (knowledge/topic-money.md) and so is what FTS indexes.
function flattenKnowledge(root) {
  const k = join(root, 'knowledge');
  for (const d of readdirSync(k)) {
    const dir = join(k, d);
    if (!statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir)) {
      const id = /^id: (\S+)/m.exec(readFileSync(join(dir, f), 'utf8'))?.[1] || `${d}-${f.replace(/\.md$/, '')}`;
      renameSync(join(dir, f), join(k, `${id}.md`));
    }
    rmSync(dir, { recursive: true });
  }
}

export function makeBrain({ remote = false, now = NOW } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'brain-w9-'));
  const root = join(base, 'work');
  cpSync(SEED, root, { recursive: true });
  for (const d of ['scripts', 'adapters', 'schema']) cpSync(join(REPO, d), join(root, d), { recursive: true });
  flattenKnowledge(root);
  git(root, 'init', '-q', '-b', 'master');
  const b = {
    base, root, bare: null,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
    read: (rel) => readFileSync(join(root, rel), 'utf8'),
    exists: (rel) => existsSync(join(root, rel)),
    ls: (rel) => (existsSync(join(root, rel)) ? readdirSync(join(root, rel)).sort() : []),
    write(rel, content) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), content); },
    git: (...a) => git(root, ...a),
    commit(msg = 'fixture') { git(root, 'add', '-A'); return git(root, 'commit', '-q', '-m', msg, '--allow-empty'); },
    // run one of the repo's scripts against this brain; returns {code,out,err,all}
    node(script, args = [], env = {}, opts = {}) {
      const p = spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { cwd: root, encoding: 'utf8', input: opts.input, env: { ...process.env, ...CLEAN_ENV, BRAIN_ROOT: root, BRAIN_NOW: now, ...env } });
      return { code: p.status, out: p.stdout || '', err: p.stderr || '', all: (p.stdout || '') + (p.stderr || '') };
    },
    // same, but async so several can run at once
    spawn(script, args = [], env = {}) {
      return new Promise((resolve) => {
        import('node:child_process').then(({ spawn }) => {
          const c = spawn(process.execPath, [join(root, 'scripts', script), ...args], { cwd: root, env: { ...process.env, ...CLEAN_ENV, BRAIN_ROOT: root, BRAIN_NOW: now, ...env } });
          let out = ''; let err = '';
          c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
          c.on('close', (code) => resolve({ code, out, err, all: out + err }));
        });
      });
    },
    reindexTree: () => b.node('build-index.mjs'),
  };
  b.reindexTree();
  b.commit('seed');
  if (remote) {
    b.bare = join(base, 'origin.git');
    git(base, 'init', '-q', '--bare', '-b', 'master', b.bare);
    git(root, 'remote', 'add', 'origin', b.bare);
    git(root, 'push', '-q', '-u', 'origin', 'master');
    b.clone = (name) => { const d = join(base, name); git(base, 'clone', '-q', b.bare, d); return d; };
    b.remoteCount = () => Number(git(b.bare, 'rev-list', '--count', 'master').out);
  }
  return b;
}
