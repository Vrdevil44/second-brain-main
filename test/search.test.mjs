// Tests for scripts/search.mjs (+ `brain search-fts`). node --test test/search.test.mjs
// Fixture tests run against a temp BRAIN_ROOT; the smoke test indexes the real knowledge/ (read-only: db goes to a temp root copy).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, cpSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEARCH = join(REPO, 'scripts', 'search.mjs');
const BRAIN = join(REPO, 'scripts', 'brain.mjs');

const CAR = `---
id: proj-car
---
# Car
[F-0001] recorded:2026-09-01 valid:2026-09-01..2026-09-30 status:superseded superseded_by:F-0002 | Needs brake pads soon | src:muse conf:observed key:brakes ev:x
[F-0002] recorded:2026-10-01 valid:2026-10-01..none status:active | Needs new tires before winter | src:muse conf:observed key:tires ev:x
[F-0003] recorded:2026-10-01 valid:2026-10-01..2026-10-10 status:active | Cartech visit | pipes | inside text | src:muse conf:observed key:cartech ev:x
`;
const MONEY = `---
id: topic-money
---
# Money
[F-0010] recorded:2026-10-02 valid:2026-10-02..none status:active | Amex balance is 1091 dollars | src:owner conf:stated key:amex ev:x
`;
const HOT = '# hot\n\n- Paycheque Oct 14 kills the Amex balance.\n';
const INDEX = '# INDEX\n\n- proj-car: Chrysler 300 notes, winterization\n';
const INBOX = '---\ntarget: topic-money\n---\n\nrecorded:2026-10-04 valid:2026-10-04..none status:active | Plans a bike purchase | src:muse conf:stated key:bike ev:chat\n';

function mk(t) {
  const root = mkdtempSync(join(tmpdir(), 'search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const w = (p, c) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), c); };
  w('knowledge/proj-car.md', CAR); w('knowledge/topic-money.md', MONEY);
  w('core/hot.md', HOT); w('INDEX.md', INDEX); w('inbox/2026-10-04-bike.md', INBOX);
  const run = (args, bin = SEARCH) => {
    const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const json = (args) => JSON.parse(run([...args, '--json']).out);
  return { root, w, run, json };
}

describe('index build', () => {
  test('builds from knowledge/ core/ inbox/ and creates brain.db', (t) => {
    const b = mk(t);
    const r = JSON.parse(b.run(['--reindex', '--json']).out);
    assert.equal(r.pages, 4);
    assert.equal(r.reindexed.length, 4);
    assert.ok(existsSync(join(b.root, '.brain', 'brain.db')));
    assert.equal(b.json(['bike', '--tier', 'fts']).hits[0].page, 'inbox/2026-10-04-bike.md'); // pending inbox is searchable
    assert.equal(b.json(['inside text', '--tier', 'fts']).hits[0].id, 'F-0003'); // `|` inside text survives
  });
  test('brain search-fts delegates to search.mjs; grep search untouched', (t) => {
    const b = mk(t);
    const r = b.run(['search-fts', 'tires', '--tier', 'fts'], BRAIN);
    assert.equal(r.code, 0); assert.match(r.out, /F-0002/);
    assert.match(b.run(['search', 'tires'], BRAIN).out, /match\(es\)/);
  });
});

describe('incremental + stale gate', () => {
  test('editing one page reindexes only that page', (t) => {
    const b = mk(t);
    b.run(['--reindex']);
    assert.equal(JSON.parse(b.run(['--reindex', '--json']).out).reindexed.length, 0);
    b.w('knowledge/topic-money.md', MONEY + '[F-0011] recorded:2026-10-03 valid:2026-10-03..none status:active | Owes nothing on the visa | src:owner conf:stated key:visa ev:x\n');
    const r = JSON.parse(b.run(['--reindex', '--json']).out);
    assert.deepEqual(r.reindexed, ['knowledge/topic-money.md']);
  });
  test('search auto-rebuilds a stale index before answering', (t) => {
    const b = mk(t);
    b.run(['--reindex']);
    b.w('knowledge/topic-money.md', MONEY + '[F-0011] recorded:2026-10-03 valid:2026-10-03..none status:active | Owes nothing on the visa | src:owner conf:stated key:visa ev:x\n');
    const r = b.json(['visa', '--tier', 'fts']);
    assert.equal(r.hits.length, 1);
    assert.deepEqual(r.rebuilt.reindexed, ['knowledge/topic-money.md']);
    assert.equal(b.json(['visa', '--tier', 'fts']).rebuilt, null); // now fresh
  });
  test('deleted page is dropped from the index', (t) => {
    const b = mk(t);
    b.run(['--reindex']);
    rmSync(join(b.root, 'inbox', '2026-10-04-bike.md'));
    assert.equal(b.json(['bike', '--tier', 'fts']).hits.length, 0);
  });
});

describe('as-of', () => {
  test('--as-of filters expired and not-yet-valid facts', (t) => {
    const b = mk(t);
    assert.equal(b.json(['cartech', '--as-of', '2026-10-05']).hits.length, 1);
    assert.equal(b.json(['cartech', '--as-of', '2026-10-11']).hits.length, 0); // expired
    assert.equal(b.json(['cartech', '--as-of', '2026-09-30']).hits.length, 0); // not yet valid
    assert.equal(b.json(['tires', '--as-of', '2030-01-01']).hits.length, 1);   // valid:..none never expires
  });
  test('--as-of shows a superseded fact inside its validity window; default hides it', (t) => {
    const b = mk(t);
    assert.equal(b.json(['brake', '--as-of', '2026-09-15']).hits.length, 1);
    assert.equal(b.json(['brake', '--tier', 'fts']).hits.length, 0);
    assert.equal(b.json(['brake', '--tier', 'fts', '--all']).hits.length, 1);
  });
  test('--world-as-of filters by recorded date', (t) => {
    const b = mk(t);
    assert.equal(b.json(['tires', '--world-as-of', '2026-09-30']).hits.length, 0);
    assert.equal(b.json(['tires', '--world-as-of', '2026-10-01']).hits.length, 1);
  });
  test('bad date is a usage error', (t) => {
    assert.equal(mk(t).run(['tires', '--as-of', 'yesterday']).code, 2);
  });
});

describe('tiers', () => {
  test('escalates hot -> index -> fts, first tier with hits wins', (t) => {
    const b = mk(t);
    assert.equal(b.json(['paycheque']).tier, 'hot');
    assert.equal(b.json(['winterization']).tier, 'index');
    assert.equal(b.json(['tires']).tier, 'fts');
    const miss = b.json(['submarine']);
    assert.equal(miss.tier, null); assert.deepEqual(miss.tried, ['hot', 'index', 'fts']);
  });
  test('hot matches in both tiers: hot answers first (amex), --tier fts still reaches the db', (t) => {
    const b = mk(t);
    assert.equal(b.json(['amex']).tier, 'hot');
    assert.equal(b.json(['amex', '--tier', 'fts']).hits[0].id, 'F-0010');
  });
  test('zero hits prints Unrecorded', (t) => {
    assert.match(mk(t).run(['submarine']).out, /^Unrecorded/);
  });
  test('--tier forces a single tier', (t) => {
    const b = mk(t);
    assert.equal(b.json(['paycheque', '--tier', 'index']).hits.length, 0);
    assert.equal(b.json(['paycheque', '--tier', 'hot']).hits.length, 1);
    assert.equal(b.run(['x', '--tier', 'nope']).code, 2);
  });
});

describe('real knowledge/ smoke', () => {
  test('indexes the real brain and answers a query', (t) => {
    if (!existsSync(join(REPO, 'knowledge'))) {
      t.skip('no private knowledge/ directory in synthetic repo');
      return;
    }
    const root = mkdtempSync(join(tmpdir(), 'search-real-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const d of ['knowledge', 'core', 'inbox']) if (existsSync(join(REPO, d))) cpSync(join(REPO, d), join(root, d), { recursive: true });
    const env = { ...process.env, BRAIN_ROOT: root };
    const r = JSON.parse(spawnSync(process.execPath, [SEARCH, '--reindex', '--full', '--json'], { encoding: 'utf8', env }).stdout);
    // knowledge/ is hierarchical since 2026-10-08 (people/, projects/, topics/, ...): recurse.
    const mdFiles = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.md')) mdFiles.push(p);
      }
    };
    walk(join(REPO, 'knowledge'));
    const real = mdFiles.flatMap((p) => readFileSync(p, 'utf8').split('\n')).filter((l) => /^\[F-\d+\]/.test(l)).length;
    assert.ok(real >= 600, `expected ~750 facts in knowledge/, found ${real}`);
    assert.ok(r.totalRows >= real, `index has ${r.totalRows} rows < ${real} facts`);
    const q = JSON.parse(spawnSync(process.execPath, [SEARCH, 'tires', '--tier', 'fts', '--json'], { encoding: 'utf8', env }).stdout);
    assert.ok(q.hits.some((h) => h.page === 'knowledge/projects/car.md'));
  });
});
