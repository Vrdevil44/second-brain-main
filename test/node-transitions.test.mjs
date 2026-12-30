// Phase 4E: dormancy transition + revival ledger rows. FIXTURE REPO ONLY; the real repo is hash-guarded before/after.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recordTransitions, isDormant, wouldRevive } from '../scripts/node-lifecycle.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAIN = join(REPO, 'scripts', 'brain.mjs');
const DAY = 86400000;
const NOTES = ['active→dormant', 'dormant→revived via confirmed fact', 'dormant→active'];
// distinct from node ids and from the fixed notes
const FACT_A = 'Ferrous kestrel migrates over granite ridgelines each autumn';
const FACT_B = 'Lantern festival volunteers rehearse beneath the eastern pier';

const hashTree = (dir) => {
  const h = createHash('sha256');
  const walk = (d) => {
    if (!existsSync(d)) { h.update(`missing:${d}`); return; }
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p); else h.update(p).update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex');
};
const realHash = () => ['core', 'knowledge', 'inbox'].map((d) => hashTree(join(REPO, d))).join('|');
const REAL_WM = join(REPO, '.brain', 'node-dormancy-seen.json');

let base; let before0;
const page = (id) => `---\nid: ${id}\ntitle: ${id}\nkind: topic\nstate: active\n---\n# ${id}\n\nlegacy page body\n`;
const factRow = (id, text, at) => JSON.stringify({ id: `F-${Math.random().toString(36).slice(2, 8)}`, state: 'confirmed', text: `${text} ${id}`, confirmed_at: new Date(at).toISOString() }) + '\n';

// each case gets its own fixture root so ledgers never bleed between cases
function fixture(name) {
  const root = join(base, name);
  for (const d of ['knowledge/topics', 'core/staging', 'daily-dump', '.brain', 'inbox/proposals']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'core', 'facts.jsonl'), '');
  const f = {
    root,
    node: (id, state) => writeFileSync(join(root, 'knowledge', 'topics', `${id}.md`), page(id).replace('state: active', `state: ${state || 'active'}`)),
    fact: (id, at, text = FACT_A) => appendFileSync(join(root, 'core', 'facts.jsonl'), factRow(id, text, at)),
    wm: (ids, at, seen = ids) => writeFileSync(join(root, '.brain', 'node-dormancy-seen.json'), JSON.stringify({ at: new Date(at).toISOString(), ids, seen })),
    readWm: () => JSON.parse(readFileSync(join(root, '.brain', 'node-dormancy-seen.json'), 'utf8')),
    rows: () => { const p = join(root, 'core', 'staging', 'ledger.jsonl'); return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
  };
  ledgerRoots.push(root);
  return f;
}
const ledgerRoots = [];

before(() => {
  assert.ok(!process.env.BRAIN_ROOT, 'BRAIN_ROOT must be unset when the suite starts');
  assert.ok(!existsSync(REAL_WM), 'real repo already has a dormancy watermark');
  before0 = realHash();
  base = mkdtempSync(join(tmpdir(), 'node-transitions-'));
  // CLI smoke precondition: brain.mjs must resolve its root from BRAIN_ROOT, otherwise never run it
  assert.match(readFileSync(BRAIN, 'utf8'), /const ROOT = resolve\(process\.env\.BRAIN_ROOT/, 'brain.mjs does not honour BRAIN_ROOT');
});
after(() => {
  rmSync(base, { recursive: true, force: true });
  assert.equal(realHash(), before0, 'real repo core/knowledge/inbox changed');
  assert.ok(!existsSync(REAL_WM), 'real watermark was created');
});

test('1 first run seeds watermark, writes no rows', () => {
  const f = fixture('c1');
  f.node('topic-a');
  assert.equal(recordTransitions(f.root, { now: Date.now() }), 0);
  assert.deepEqual(f.readWm().ids, ['topic-a']); // dormant (no refs)
  assert.deepEqual(f.readWm().seen, ['topic-a']);
  assert.deepEqual(f.rows(), []);
});

test('1b new page born dormant is seeded silently, not active→dormant', () => {
  const f = fixture('c1b');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a'); f.fact('topic-a', now - DAY);
  f.wm([], now - DAY, ['topic-a']); // topic-a seen and active
  f.node('topic-b'); // brand-new page, no refs: born dormant
  assert.equal(recordTransitions(f.root, { now }), 0);
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.readWm().ids, ['topic-b']);
  assert.deepEqual(f.readWm().seen.sort(), ['topic-a', 'topic-b']);
});

test('2 active→dormant', () => {
  const f = fixture('c2');
  const t = Date.parse('2026-06-01T00:00:00Z');
  f.node('topic-a'); f.fact('topic-a', t);
  f.wm([], t + DAY, ['topic-a']); // topic-a was seen active
  const r = recordTransitions(f.root, { now: t + 91 * DAY });
  assert.equal(r, 1);
  const rows = f.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'dormancy-transition');
  assert.deepEqual(rows[0].ids, ['topic-a']);
  assert.equal(rows[0].note, 'active→dormant');
  assert.deepEqual(f.readWm().ids, ['topic-a']);
});

test('3 dormant→revived via confirmed fact', () => {
  const f = fixture('c3');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a'); f.wm(['topic-a'], now - DAY);
  f.fact('topic-a', now - DAY, FACT_B);
  assert.equal(recordTransitions(f.root, { now }), 1);
  const [row] = f.rows();
  assert.equal(row.event, 'revival');
  assert.equal(row.note, 'dormant→revived via confirmed fact');
  assert.deepEqual(f.readWm().ids, []);
});

test('4 dormant→active via non-confirmed refs is a transition, not a revival', () => {
  for (const kind of ['dump', 'relation']) {
    const f = fixture(`c4-${kind}`);
    const now = Date.parse('2026-10-01T00:00:00Z');
    f.node('topic-a'); f.wm(['topic-a'], now - DAY);
    if (kind === 'dump') writeFileSync(join(f.root, 'daily-dump', '2026-09-30.md'), 'noted topic-a today\n');
    else writeFileSync(join(f.root, 'core', 'relations.jsonl'), JSON.stringify({ from: 'topic-a', to: 'topic-z', at: new Date(now - DAY).toISOString() }) + '\n');
    assert.equal(wouldRevive('topic-a', { root: f.root, now }), false);
    assert.equal(recordTransitions(f.root, { now }), 1);
    const [row] = f.rows();
    assert.equal(row.event, 'dormancy-transition');
    assert.equal(row.note, 'dormant→active');
  }
});

test('5 pending proposal neither revives nor un-dormants', () => {
  const f = fixture('c5');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a'); f.wm(['topic-a'], now - DAY);
  const prop = join(f.root, 'inbox', 'proposals', 'merge-topic-a.md');
  writeFileSync(prop, '---\nid: merge-topic-a\ntype: node-merge\nstate: pending\n---\nsource topic-a into topic-b\n');
  const pre = readFileSync(prop);
  assert.equal(wouldRevive('topic-a', { root: f.root, now }), false);
  assert.equal(isDormant('topic-a', { root: f.root, now }), true);
  assert.equal(recordTransitions(f.root, { now }), 0);
  assert.deepEqual(f.rows(), []);
  assert.ok(readFileSync(prop).equals(pre));
});

test('6 merged node after being seeded dormant: no row, dropped from watermark', () => {
  const f = fixture('c6');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a', 'merged'); f.wm(['topic-a'], now - DAY);
  f.fact('topic-a', now - DAY);
  assert.equal(recordTransitions(f.root, { now }), 0);
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.readWm().ids, []);
});

test('7 vanished page: no row, dropped from watermark', () => {
  const f = fixture('c7');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-b'); f.fact('topic-b', now - DAY);
  f.wm(['topic-gone'], now - DAY);
  assert.equal(recordTransitions(f.root, { now }), 0);
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.readWm().ids, []);
});

test('8 corrupt watermark: reseeded, no rows, one stderr warning', () => {
  const f = fixture('c8');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a');
  const wmPath = join(f.root, '.brain', 'node-dormancy-seen.json');
  for (const junk of ['{not json', JSON.stringify({ at: new Date(now - DAY).toISOString(), ids: [1, 2] }), JSON.stringify({ at: new Date(now - DAY).toISOString(), ids: 'x' }), JSON.stringify({ at: new Date(now - DAY).toISOString(), ids: ['topic-a'] })]) { // last: missing `seen`
    writeFileSync(wmPath, junk);
    const lines = [];
    const orig = process.stderr.write;
    process.stderr.write = (s) => { lines.push(String(s)); return true; };
    let r;
    try { r = recordTransitions(f.root, { now }); } finally { process.stderr.write = orig; }
    assert.equal(r, 0);
    assert.deepEqual(lines, ['node-dormancy-seen: corrupt, reseeded\n']);
    assert.deepEqual(f.readWm().ids, ['topic-a']);
    assert.deepEqual(f.readWm().seen, ['topic-a']);
  }
  assert.deepEqual(f.rows(), []);
});

test('9 clock rollback: no writes, watermark byte-unchanged', () => {
  const f = fixture('c9');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a'); f.fact('topic-a', now - DAY);
  f.wm(['topic-a'], now + 10 * DAY);
  const wmPath = join(f.root, '.brain', 'node-dormancy-seen.json');
  const pre = readFileSync(wmPath);
  assert.equal(recordTransitions(f.root, { now }), 0);
  assert.ok(readFileSync(wmPath).equals(pre));
  assert.deepEqual(f.rows(), []);
});

test('10 idempotent; a held lock returns 0 silently', () => {
  const f = fixture('c10');
  const now = Date.parse('2026-10-01T00:00:00Z');
  f.node('topic-a'); f.node('topic-b'); f.fact('topic-b', now - DAY);
  f.wm(['topic-b'], now - DAY, ['topic-a', 'topic-b']); // b was dormant, now revived; a was seen active, now dormant
  assert.equal(recordTransitions(f.root, { now }), 2);
  assert.equal(recordTransitions(f.root, { now }), 0);
  assert.equal(f.rows().length, 2);
  f.fact('topic-a', now); // would revive a, but the lock is held
  writeFileSync(join(f.root, '.brain', 'node-dormancy-seen.lock'), '');
  assert.equal(recordTransitions(f.root, { now: now + 1 }), 0);
  assert.equal(f.rows().length, 2);
});

test('11 CLI smoke against the fixture only', () => {
  const f = fixture('c11');
  const now = Date.now();
  f.node('topic-a'); f.node('topic-b');
  f.fact('topic-b', now - DAY, FACT_A);
  const run = () => spawnSync(process.execPath, [BRAIN, 'nodes', 'status'], { cwd: f.root, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: f.root } });
  const r1 = run(); const r2 = run();
  assert.equal(r1.status, 0, r1.stderr); assert.equal(r2.status, 0, r2.stderr);
  console.log(r1.stdout);
  assert.match(r1.stdout, /transitions recorded this read: 0 \(see node ledger\)/); // first run seeds
  assert.match(r2.stdout, /transitions recorded this read: 0 \(see node ledger\)/);
  const strip = (s) => s.split('\n').filter((l) => !l.startsWith('transitions recorded'));
  assert.deepEqual(strip(r1.stdout), strip(r2.stdout));
  assert.ok(!(r1.stdout + r2.stdout).includes(FACT_A));
  // now a real transition via CLI: a fact appears for dormant topic-a
  f.fact('topic-a', now, FACT_B);
  const r3 = run();
  assert.match(r3.stdout, /transitions recorded this read: 1 \(see node ledger\)/);
  assert.ok(!r3.stdout.includes(FACT_B));
  assert.match(run().stdout, /transitions recorded this read: 0/);
});

test('12 F3 scan: ledger rows hold ids + fixed notes only, no fact text', () => {
  assert.ok(ledgerRoots.length > 0);
  let seen = 0;
  for (const root of ledgerRoots) {
    const p = join(root, 'core', 'staging', 'ledger.jsonl');
    if (!existsSync(p)) continue;
    const raw = readFileSync(p, 'utf8');
    for (const line of raw.split('\n').filter(Boolean)) {
      const r = JSON.parse(line); seen++;
      assert.deepEqual(Object.keys(r).sort(), ['at', 'event', 'ids', 'kind', 'note']);
      assert.ok(r.ids.every((i) => /^topic-[a-z]$/.test(i)));
      assert.ok(NOTES.includes(r.note));
    }
    for (const fact of [FACT_A, FACT_B]) for (let i = 0; i + 12 <= fact.length; i++) assert.ok(!raw.includes(fact.slice(i, i + 12)));
  }
  assert.ok(seen >= 5, `expected several ledger rows, saw ${seen}`);
});

test('13 F7 egress: ledger not referenced by portal/ or public payload paths', () => {
  const hits = [];
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) { if (e !== 'node_modules') walk(p); } else if (/staging\/ledger\.jsonl|staging.*ledger/.test(readFileSync(p, 'utf8'))) hits.push(p);
    }
  };
  walk(join(REPO, 'portal'));
  assert.deepEqual(hits, []);
});
