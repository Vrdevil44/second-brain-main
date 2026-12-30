// Phase 7A doorbell tests — API-seat drafted, Max reviewed.
// Corrected by Max: per-test isolated STATE_DIR (shared root broke count
// assertions), ESM import repairs, mkdirSync helper fix. Assertions untouched.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { runDoorbell, parseDetectionLine, renderText, renderJson, parseArgs } from '../scripts/doorbell.mjs';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';

const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'brain-7a-'));
  return d;
};
const write = (dir, rel, content) => {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
};

// 1a: parseDetectionLine — inbox line
test('parseDetectionLine parses inbox-watch.log line', () => {
  const line = '2026-10-18T07:25:45Z new: 2026-10-18-0725-foo.md (381 bytes)';
  const result = parseDetectionLine(line);
  assert.deepEqual(result, {
    kind: 'inbox',
    detected_at: '2026-10-18T07:25:45Z',
    detail: '2026-10-18-0725-foo.md'
  });
});

// 1b: parseDetectionLine — push line
test('parseDetectionLine parses fastpoll.log line', () => {
  const line = '2026-10-18T08:35:18Z change detected (6b216b6e5218) -> running relay.sh';
  const result = parseDetectionLine(line);
  assert.deepEqual(result, {
    kind: 'push',
    detected_at: '2026-10-18T08:35:18Z',
    detail: '6b216b6e5218'
  });
});

// 1c: parseDetectionLine — startup line returns null
test('parseDetectionLine ignores startup line', () => {
  const result = parseDetectionLine('2026-10-18T07:00:00Z [startup] initialized');
  assert.equal(result, null);
});

// 1d: parseDetectionLine — baseline line returns null
test('parseDetectionLine ignores baseline line', () => {
  const result = parseDetectionLine('2026-10-18T07:00:01Z [baseline] scanning...');
  assert.equal(result, null);
});

// 1e: parseDetectionLine — fail-streak line returns null
test('parseDetectionLine ignores fail-streak line', () => {
  const result = parseDetectionLine('2026-10-18T07:10:00Z ls-remote failing 10x in a row — still waiting');
  assert.equal(result, null);
});

// 1f: parseDetectionLine — relay-ok line returns null
test('parseDetectionLine ignores relay-ok line', () => {
  const result = parseDetectionLine('2026-10-18T07:15:00Z relay finished ok (1.23s)');
  assert.equal(result, null);
});

// 1g: parseDetectionLine — garbage returns null
test('parseDetectionLine returns null for garbage', () => {
  const result = parseDetectionLine('random junk no pattern');
  assert.equal(result, null);
});

// 2a: runDoorbell emits one event per new detection line
test('runDoorbell emits events for inbox and push detections', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file1.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '2026-10-18T08:35:18Z change detected (abc123def456) -> running relay.sh\n');

  const result = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(result.emitted.length, 2);
  assert.equal(result.scanned.inbox, 1);
  assert.equal(result.scanned.push, 1);
  assert.equal(result.skipped, 0);
});

// 2b: runDoorbell creates marker files
test('runDoorbell creates marker files for emitted events', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file2.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const result = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(result.emitted.length, 1);
  const files = readdirSync(join(dir, '.doorbell-markers'));
  assert.equal(files.length, 1);
});

// 2c: runDoorbell appends to doorbell-events.jsonl
test('runDoorbell appends events to doorbell-events.jsonl', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file3.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  const events = readFileSync(join(dir, 'doorbell-events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'inbox');
  assert.equal(events[0].detail, 'file3.md');
});

// 3a: Idempotency — second run skips already-emitted events
test('runDoorbell skips already-emitted events on second run', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file4.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const first = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(first.emitted.length, 1);

  const second = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(second.emitted.length, 0);
  assert.equal(second.skipped, 1);
});

// 3b: Idempotency — event log unchanged
test('runDoorbell does not re-append events on second run', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file5.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  const before = readFileSync(join(dir, 'doorbell-events.jsonl'), 'utf8');
  await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  const after = readFileSync(join(dir, 'doorbell-events.jsonl'), 'utf8');
  assert.equal(before, after);
});

// 4a: Marker tailing — new lines emitted, old lines skipped
test('runDoorbell tails logs by marker; only new lines emit', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file6.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const first = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(first.emitted.length, 1);

  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file6.md (100 bytes)\n2026-10-18T07:26:00Z new: file7.md (100 bytes)\n');

  const second = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(second.emitted.length, 1);
  assert.equal(second.emitted[0].detail, 'file7.md');
});

// 5a: No backend HTTP call is made (the always-401 Funnel POST was removed
// 2026-11-12; the SSH relay is the channel). QA-authored replacement —
// coordinator seat, per the QA-separation rule (builder may not edit tests).
test('runDoorbell makes no backend HTTP call and marks channel ssh-relay', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let hits = 0;
  const server = createServer((req, res) => { hits++; res.writeHead(200); res.end(); });
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const url = `http://localhost:${server.address().port}`;

  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file8.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const result = await runDoorbell({
    STATE_DIR: dir,
    BACKEND_URL: url,
    NOW: '2026-10-18T10:00:00Z'
  });

  assert.equal(result.emitted.length, 1);
  assert.equal(hits, 0);
  assert.equal(result.emitted[0].channel, 'ssh-relay');
  assert.equal('backend_post' in result.emitted[0], false);
});

// 5b: Emission works with no BACKEND_URL configured at all.
test('runDoorbell emits with no BACKEND_URL configured', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file9.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const result = await runDoorbell({
    STATE_DIR: dir,
    NOW: '2026-10-18T10:00:00Z'
  });

  assert.equal(result.emitted.length, 1);
  assert.equal(result.emitted[0].channel, 'ssh-relay');
  assert.equal('backend_post' in result.emitted[0], false);
});

// 6a: Marker rotation — old markers pruned
test('runDoorbell prunes markers older than MARKER_TTL_DAYS', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file10.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const firstResult = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  const markerSha = firstResult.emitted[0].sha12;
  const markerPath = join(dir, '.doorbell-markers', `${markerSha}.json`);

  // Manually set marker mtime to 40 days ago
  const now = Date.now();
  const oldTime = now - (40 * 24 * 60 * 60 * 1000);
  utimesSync(markerPath, oldTime / 1000, oldTime / 1000);

  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file10.md (100 bytes)\n2026-10-18T07:26:00Z new: file11.md (100 bytes)\n');

  await runDoorbell({
    STATE_DIR: dir,
    MARKER_TTL_DAYS: 30,
    NOW: '2026-10-18T10:00:00Z'
  });

  // Old marker should be deleted (rotation runs after the emit pass)
  assert.ok(!existsSync(markerPath));
});

// 7a: Quiet polls — no detection lines
test('runDoorbell on quiet logs emits no events', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:00:00Z [startup] initialized\n');
  write(dir, 'fastpoll.log', '2026-10-18T07:00:01Z [baseline] scanning...\n');

  const result = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(result.emitted.length, 0);
  assert.equal(result.skipped, 0);
});

// 7b: Quiet polls — no events.jsonl written
test('runDoorbell does not create doorbell-events.jsonl on quiet poll', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:00:00Z [startup]\n');
  write(dir, 'fastpoll.log', '');

  await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.ok(!existsSync(join(dir, 'doorbell-events.jsonl')));
});

// 8a: Corrupt offsets.json — starts at 0
test('runDoorbell handles corrupt .doorbell-offsets.json gracefully', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, '.doorbell-offsets.json', 'invalid json {]');
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file12.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const result = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(result.emitted.length, 1);
});

// 8b: Missing offsets.json — starts at 0, markers dedupe
test('runDoorbell handles missing .doorbell-offsets.json', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file13.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  const result = await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  assert.equal(result.emitted.length, 1);
});

// 9a: parseArgs — --json flag
test('parseArgs parses --json flag', () => {
  const result = parseArgs(['--json']);
  assert.equal(result.json, true);
  assert.equal(result.error, undefined);
});

// 9b: parseArgs — --limit flag
test('parseArgs parses --limit flag with number', () => {
  const result = parseArgs(['--limit', '5']);
  assert.equal(result.limit, 5);
  assert.equal(result.error, undefined);
});

// 9c: parseArgs — unknown flag sets error
test('parseArgs sets error for unknown flag', () => {
  const result = parseArgs(['--bogus']);
  assert.equal(result.error, 'unknown flag: --bogus');
});

// 9d: parseArgs — combined flags
test('parseArgs handles multiple flags', () => {
  const result = parseArgs(['--json', '--limit', '10']);
  assert.equal(result.json, true);
  assert.equal(result.limit, 10);
});

// 10a: renderJson produces valid JSON array
test('renderJson produces valid JSON array of events', () => {
  const events = [
    { kind: 'inbox', detail: 'file.md', detected_at: '2026-10-18T07:25:45Z', doorbell_at: '2026-10-18T10:00:00Z', sha12: 'abc', backend_post: 'ok' },
    { kind: 'push', detail: 'xyz789', detected_at: '2026-10-18T08:35:18Z', doorbell_at: '2026-10-18T10:00:00Z', sha12: 'def', backend_post: 'ok' }
  ];
  const json = renderJson(events);
  const parsed = JSON.parse(json);
  assert.equal(Array.isArray(parsed), true);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].kind, 'inbox');
});

// 10b: renderText includes kind and detail
test('renderText includes kind and detail', () => {
  const events = [
    { kind: 'inbox', detail: 'file.md', detected_at: '2026-10-18T07:25:45Z', doorbell_at: '2026-10-18T10:00:00Z', sha12: 'abc', backend_post: 'ok' }
  ];
  const text = renderText(events);
  assert.ok(text.includes('inbox'));
  assert.ok(text.includes('file.md'));
});

// 11a: Fixture hygiene — knowledge dir untouched
test('runDoorbell leaves knowledge/ directory untouched', async (t) => {
  const dir = freshDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'knowledge'), { recursive: true });
  write(dir, 'knowledge/test.md', 'knowledge content');
  write(dir, 'inbox-watch.log', '2026-10-18T07:25:45Z new: file14.md (100 bytes)\n');
  write(dir, 'fastpoll.log', '');

  await runDoorbell({ STATE_DIR: dir, NOW: '2026-10-18T10:00:00Z' });
  const content = readFileSync(join(dir, 'knowledge', 'test.md'), 'utf8');
  assert.equal(content, 'knowledge content');
});

// 12a: NOW determinism — same NOW produces identical doorbell_at
test('runDoorbell with same NOW produces identical doorbell_at', async (t) => {
  const dir1 = freshDir();
  const dir2 = freshDir();
  t.after(() => { rmSync(dir1, { recursive: true, force: true }); rmSync(dir2, { recursive: true, force: true }); });

  write(dir1, 'inbox-watch.log', '2026-10-18T07:25:45Z new: fileA.md (100 bytes)\n');
  write(dir1, 'fastpoll.log', '');
  write(dir2, 'inbox-watch.log', '2026-10-18T07:25:45Z new: fileA.md (100 bytes)\n');
  write(dir2, 'fastpoll.log', '');

  const result1 = await runDoorbell({ STATE_DIR: dir1, NOW: '2026-10-18T10:00:00Z' });
  const result2 = await runDoorbell({ STATE_DIR: dir2, NOW: '2026-10-18T10:00:00Z' });

  assert.equal(result1.emitted[0].doorbell_at, result2.emitted[0].doorbell_at);
});
