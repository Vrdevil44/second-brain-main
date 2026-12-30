// C9: old entry points are LOG-ONLY shims. Their stdout, JSON and exit codes are frozen; the log is
// failure-safe and bounded. eval-v0's false-memory probe reads `search.mjs --json` -> hits[].text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { logDoor, readDoorLog, reportDoorLog, MAX_BYTES, KEEP_LINES, DOOR_LOG_REL } from '../scripts/door-log.mjs';
import { makeFixtureRoot } from './helpers-retrieval-fixture.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (script, args, root, env = {}) => {
  const r = spawnSync(process.execPath, [join(REPO, 'scripts', script), ...args], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

test('logDoor never throws, never prints, never creates .brain/, and honours BRAIN_DOOR_LOG=off', () => {
  const nowhere = join(mkdtempSync(join(tmpdir(), 'dl-')), 'no-such-root');
  assert.doesNotThrow(() => logDoor(nowhere, { via: 'lookup', q: 'x' }));
  assert.ok(!existsSync(nowhere));
  assert.doesNotThrow(() => logDoor(undefined, { via: 'lookup', q: 'x' }));
  const root = makeFixtureRoot({ withIndex: false });
  mkdirSync(join(root, DOOR_LOG_REL));                       // the log path is a directory: unwritable
  assert.doesNotThrow(() => logDoor(root, { via: 'lookup', q: 'x' }));
  rmSync(join(root, DOOR_LOG_REL), { recursive: true });
  process.env.BRAIN_DOOR_LOG = 'off';
  logDoor(root, { via: 'lookup', q: 'x' });
  delete process.env.BRAIN_DOOR_LOG;
  assert.ok(!existsSync(join(root, DOOR_LOG_REL)));
});

test('logDoor records the fields, cuts q at 200 chars, and bounds the file (keeps the newest lines)', () => {
  const root = makeFixtureRoot({ withIndex: false });
  logDoor(root, { via: 'search-fts', q: 'a'.repeat(500), n_hits: 2, status: 'ok', degraded: ['X'], ms: 5, caller: 'tester' });
  const [row] = readDoorLog(root);
  assert.deepEqual(Object.keys(row), ['v', 'ts', 'via', 'caller', 'q', 'n_hits', 'status', 'degraded', 'ms']);
  assert.equal(row.q.length, 200);
  assert.equal(row.caller, 'tester');
  const big = 'q'.repeat(190);
  for (let i = 0; i < Math.ceil(MAX_BYTES / 230) + 50; i++) logDoor(root, { via: 'lookup', q: big + i });
  assert.ok(statSync(join(root, DOOR_LOG_REL)).size < MAX_BYTES, 'log not bounded');
  const rows = readDoorLog(root);
  assert.ok(rows.length > 0 && rows.length < Math.ceil(MAX_BYTES / 230) + 50, 'rotation never trimmed the log');
  assert.ok(KEEP_LINES > 0);
  assert.ok(rows[rows.length - 1].q.endsWith(String(Math.ceil(MAX_BYTES / 230) + 49)), 'newest line lost');
});

test('retirement rule: INSUFFICIENT HISTORY until 30 days of log, then RETIRABLE only with zero non-test callers', () => {
  const root = makeFixtureRoot({ withIndex: false });
  const day = 86400000, now = Date.parse('2026-12-31T00:00:00Z');
  const put = (ts, via, caller) => writeFileSync(join(root, DOOR_LOG_REL), JSON.stringify({ v: 1, ts: new Date(ts).toISOString(), via, caller, q: 'x', degraded: [] }) + '\n', { flag: 'a' });
  put(now - 10 * day, 'search-fts', 'test');
  assert.equal(reportDoorLog(root, { now }).vias['search-fts'].verdict, 'INSUFFICIENT HISTORY');
  rmSync(join(root, DOOR_LOG_REL));
  put(now - 40 * day, 'search-grep', 'someone');           // establishes >= 30 days of history; old caller outside window
  put(now - 10 * day, 'search-fts', 'test');
  const rep = reportDoorLog(root, { now });
  assert.equal(rep.vias['search-fts'].verdict, 'RETIRABLE', 'only the test suite called it in the window');
  assert.equal(rep.vias['search-grep'].verdict, 'RETIRABLE');
  put(now - 1 * day, 'search-fts', null);                  // an unknown caller counts as a real caller
  assert.equal(reportDoorLog(root, { now }).vias['search-fts'].verdict, 'IN USE');
  assert.equal(rep.vias.lookup.verdict, 'door');
});

test('search.mjs is frozen: stdout/JSON/exit identical with logging on, off, and with an unwritable log; unknown probe stays hit-less', () => {
  const root = makeFixtureRoot({ withIndex: false });
  run('search.mjs', ['warm up the index'], root, { BRAIN_DOOR_LOG: 'off' });   // first call builds .brain/brain.db and says so; compare warm calls
  const probes = [['chrysler bumper', '--json'], ['quantum zebra migration', '--json'], ['chrysler bumper'], ['quantum zebra migration']];
  for (const p of probes) {
    const off = run('search.mjs', p, root, { BRAIN_DOOR_LOG: 'off' });
    rmSync(join(root, DOOR_LOG_REL), { force: true });
    const on = run('search.mjs', p, root, { BRAIN_DOOR_LOG: 'on' });
    assert.ok(existsSync(join(root, DOOR_LOG_REL)), 'search.mjs did not log');
    rmSync(join(root, DOOR_LOG_REL), { recursive: true, force: true });
    mkdirSync(join(root, DOOR_LOG_REL));                     // unwritable log
    const bad = run('search.mjs', p, root, { BRAIN_DOOR_LOG: 'on' });
    rmSync(join(root, DOOR_LOG_REL), { recursive: true, force: true });
    // the index-refresh note carries timings; compare everything but ms
    const norm = (r) => ({ code: r.code, stderr: r.stderr, stdout: r.stdout.replace(/"ms":\d+/g, '"ms":0').replace(/\d+ms/g, '0ms') });
    assert.deepEqual(norm(on), norm(off), `logging changed output for ${p.join(' ')}`);
    assert.deepEqual(norm(bad), norm(off), `an unwritable log changed output for ${p.join(' ')}`);
  }
  // eval-v0's contract: JSON.parse(stdout).hits[].text, and an unknown probe has zero hits
  const known = JSON.parse(run('search.mjs', ['chrysler bumper', '--json', '--tier', 'fts'], root, { BRAIN_DOOR_LOG: 'off' }).stdout);
  assert.ok(known.hits.length > 0 && known.hits.every((h) => typeof h.text === 'string'));
  const unknown = JSON.parse(run('search.mjs', ['quantum zebra migration', '--json'], root, { BRAIN_DOOR_LOG: 'off' }).stdout);
  assert.deepEqual(unknown.hits, []);
  // and the shim logged under its own name
  run('search.mjs', ['chrysler bumper', '--json'], root, { BRAIN_DOOR_LOG: 'on', BRAIN_CALLER: 'shim-test' });
  assert.ok(readDoorLog(root).some((r) => r.via === 'search-fts' && r.caller === 'shim-test'));
});

test('brain search (grep path) is frozen the same way', () => {
  const root = makeFixtureRoot({ withIndex: false });
  const args = ['search', 'chrysler', '--json'];
  const off = run('brain.mjs', args, root, { BRAIN_DOOR_LOG: 'off' });
  mkdirSync(join(root, DOOR_LOG_REL));
  const bad = run('brain.mjs', args, root, { BRAIN_DOOR_LOG: 'on' });
  rmSync(join(root, DOOR_LOG_REL), { recursive: true });
  const on = run('brain.mjs', args, root, { BRAIN_DOOR_LOG: 'on' });
  assert.deepEqual({ code: on.code, stdout: on.stdout }, { code: off.code, stdout: off.stdout });
  assert.deepEqual({ code: bad.code, stdout: bad.stdout }, { code: off.code, stdout: off.stdout });
  assert.ok(readDoorLog(root).some((r) => r.via === 'search-grep'));
});

test('semantic-retrieval stays a library: it does not import the door (no cycle), and only logs on the --query path', () => {
  const src = readFileSync(join(REPO, 'scripts', 'semantic-retrieval.mjs'), 'utf8');
  assert.ok(!/from '\.\/lookup\.mjs'/.test(src));
  assert.equal([...src.matchAll(/logDoor\(/g)].length, 1);
  const lk = readFileSync(join(REPO, 'scripts', 'lookup.mjs'), 'utf8');
  assert.ok(/from '\.\/semantic-retrieval\.mjs'/.test(lk), 'door builds on the semantic library');
});
