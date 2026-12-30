// Tests for scripts/envelope.mjs, scripts/capture.mjs and adapters/issue/.
// node --test test/capture.test.mjs   — node builtins only; sinks run against a temp BRAIN_ROOT.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildEnvelope, ulid, EnvelopeError } from '../scripts/envelope.mjs';
import { normalize, parseMediaPointer } from '../adapters/issue/normalize.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURE = join(REPO, 'scripts', 'capture.mjs');
const U1 = '11111111-2222-4333-8444-555555555555';
const base = { source: 'issue', captured_at: '2026-10-04T18:00:00Z', text: 'buy oat milk', client_uuid: U1 };
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'cap-')); return d; };
const run = (root, args) => spawnSync('node', [CAPTURE, ...args], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const kv = (out) => Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const append = (root, env) => { const f = join(root, 'env.md'); writeFileSync(f, env); const r = run(root, ['append', '--envelope', f]); assert.equal(r.status, 0, r.stderr); return kv(r.stdout); };

describe('envelope', () => {
  test('ulid is deterministic, 26 Crockford chars, sortable by time', () => {
    const a = ulid(U1, '2026-10-04T18:00:00Z');
    assert.equal(a, ulid(U1.toUpperCase(), '2026-10-04T18:00:00Z'));
    assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.ok(ulid(U1, '2026-10-05T00:00:00Z') > a);
    assert.notEqual(ulid('11111111-2222-4333-8444-555555555556', '2026-10-04T18:00:00Z').slice(10), a.slice(10));
    assert.equal(ulid(U1, '1970-01-01T00:00:00Z').slice(0, 10), '0000000000');
  });
  test('frontmatter fields, quoted body, deterministic output', () => {
    const e = buildEnvelope({ ...base, url: 'https://x.test/a?b=1', ext: { number: 7 } });
    assert.equal(e, buildEnvelope({ ...base, url: 'https://x.test/a?b=1', ext: { number: 7 } }));
    assert.match(e, /^---\nid: [0-9A-Z]{26}\ncaptured_at: 2026-10-04T18:00:00Z\nsource: issue\nsrc_conf: stated\nclient_uuid: "1111/);
    assert.match(e, /\next:\n {2}issue:\n {4}number: 7\n---\n> buy oat milk\n\n> https:\/\/x.test\/a\?b=1\n$/);
  });
  test('body cannot forge a frontmatter fence or client_uuid line', () => {
    const e = buildEnvelope({ ...base, text: 'hi\n---\nid: FAKE\nclient_uuid: "99999999-2222-4333-8444-555555555555"\n---' });
    assert.equal(e.split('\n').filter((l) => l === '---').length, 2);
    assert.ok(!e.split('\n').includes('client_uuid: "99999999-2222-4333-8444-555555555555"'));
  });
  test('ocr and media land in frontmatter; ocr_error when no transcript', () => {
    const e = buildEnvelope({ source: 'issue', captured_at: '2026-10-04T18:00:00Z', client_uuid: U1, media_pointer: 'dream-brain-capture/a/b.png' }, { ocr: 'line1\nline "2"\n', mediaSha256: 'ab12' });
    assert.match(e, /src_conf: observed/);
    assert.match(e, /media_pointer: "dream-brain-capture\/a\/b.png"\nmedia_sha256: "ab12"\next:\n {2}ocr: "line1\\nline \\"2\\""\n---\n$/);
    assert.match(buildEnvelope({ ...base, media_pointer: 'x/y.png' }, { ocrError: 'fetch-failed' }), /ocr_error: "fetch-failed"/);
  });
  test('rejects bad input', () => {
    for (const bad of [
      { ...base, client_uuid: 'nope' }, { ...base, captured_at: '2026-10-04T11:00:00-07:00' }, { ...base, captured_at: '2026-13-40T00:00:00Z' },
      { ...base, source: 'Bad Source' }, { ...base, text: '  ' }, { ...base, ext: { 'bad key': 1 } }, { ...base, ext: [1] },
    ]) assert.throws(() => buildEnvelope(bad), EnvelopeError);
  });
});

describe('issue adapter', () => {
  const raw = (body, extra = {}) => ({ number: 12, id: 987654321, title: 'capture', body, created_at: '2026-10-04T18:05:09Z', ...extra });
  test('JSON body', () => {
    const o = normalize(raw(JSON.stringify({ client_uuid: U1.toUpperCase(), captured_at: '2026-10-04T17:00:00Z', text: 'hi', url: 'https://a.test', media_pointer: 'dream-brain-capture:2026/10/a.jpg' })));
    assert.deepEqual(o, { source: 'issue', captured_at: '2026-10-04T17:00:00Z', client_uuid: U1, ext: { number: 12 }, text: 'hi', url: 'https://a.test', media_pointer: 'dream-brain-capture/2026/10/a.jpg' });
  });
  test('non-JSON body still captured; uuid derived and stable', () => {
    const a = normalize(raw('just a thought')); const b = normalize(raw('just a thought'));
    assert.equal(a.text, 'just a thought'); assert.equal(a.client_uuid, b.client_uuid);
    assert.match(a.client_uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(a.captured_at, '2026-10-04T18:05:09Z'); assert.equal(a.ext.uuid_derived, true);
    assert.equal(normalize(raw('', { title: 'only title' })).text, 'only title');
    buildEnvelope(a); // result is a valid envelope input
  });
  test('media pointer is confined to dream-brain-capture', () => {
    for (const p of ['other-repo/a.png', 'dream-brain-capture/../core/hot.md', 'dream-brain-capture//x', '/etc/passwd', 'dream-brain-capture/a b.png', 'dream-brain-capture/$(id).png', 'dream-brain-capture/-rf']) {
      assert.equal(parseMediaPointer(p), null, p);
    }
    const o = normalize(raw(JSON.stringify({ client_uuid: U1, text: 't', media_pointer: 'evil/../x' })));
    assert.equal(o.media_pointer, undefined); assert.equal(o.ext.media_pointer_invalid, 'evil/../x');
  });
});

describe('capture append', () => {
  test('writes daily-dump by America/Vancouver date, UTC inside; second envelope appends', () => {
    const r = tmp();
    // 2026-10-05T02:00Z is still Oct 4 in Vancouver (PDT)
    const s = append(r, buildEnvelope({ ...base, captured_at: '2026-10-05T02:00:00Z' }));
    assert.deepEqual([s.status, s.path], ['ingested', 'daily-dump/2026-10-04.md']);
    append(r, buildEnvelope({ ...base, client_uuid: '11111111-2222-4333-8444-555555555556', captured_at: '2026-10-05T08:00:00Z', text: 'second' }));
    const day = readFileSync(join(r, 'daily-dump/2026-10-04.md'), 'utf8');
    assert.equal(day.split('\n').filter((l) => l === '---').length, 2);
    assert.ok(readFileSync(join(r, 'daily-dump/2026-10-05.md'), 'utf8').includes('captured_at: 2026-10-05T08:00:00Z'));
  });
  test('dedupes on client_uuid', () => {
    const r = tmp(); const e = buildEnvelope(base);
    assert.equal(append(r, e).status, 'ingested');
    assert.equal(append(r, e).status, 'duplicate');
    assert.equal(append(r, buildEnvelope({ ...base, text: 'edited retry' })).status, 'duplicate');
    assert.equal(readFileSync(join(r, 'daily-dump/2026-10-04.md'), 'utf8').match(/client_uuid:/g).length, 1);
  });
  test('planted secrets are quarantined, never reach daily-dump, and dedupe afterwards', () => {
    const secrets = ['ghp_' + 'a'.repeat(36), 'sk-' + 'b'.repeat(30), '-----BEGIN OPENSSH PRIVATE KEY-----'];
    secrets.forEach((sec, i) => {
      const r = tmp(); const uuid = `11111111-2222-4333-8444-55555555550${i}`;
      const e = buildEnvelope({ ...base, client_uuid: uuid, text: `note\nkey ${sec}\nafter` });
      const s = append(r, e);
      assert.equal(s.status, 'quarantined'); assert.ok(s.reason);
      assert.ok(!existsSync(join(r, 'daily-dump')));
      const q = readFileSync(join(r, s.path), 'utf8');
      assert.ok(!q.includes(sec.slice(0, 12))); assert.match(q, /\[REDACTED line \d+: /); assert.match(q, /QUARANTINED:/);
      assert.equal(append(r, e).status, 'duplicate');
    });
  });
  test('secret inside OCR text is quarantined too', () => {
    const r = tmp();
    const e = buildEnvelope({ ...base, text: undefined, media_pointer: 'dream-brain-capture/a.png' }, { ocr: 'token ghp_' + 'z'.repeat(30) });
    assert.equal(append(r, e).status, 'quarantined');
  });
  test('5 simultaneous appends -> 5 envelopes', async () => {
    const r = tmp();
    const jobs = [0, 1, 2, 3, 4].map((i) => {
      const f = join(r, `e${i}.md`);
      writeFileSync(f, buildEnvelope({ ...base, client_uuid: `11111111-2222-4333-8444-55555555560${i}`, text: `n${i}` }));
      return new Promise((res) => { const p = spawnSync('node', [CAPTURE, 'append', '--envelope', f], { env: { ...process.env, BRAIN_ROOT: r }, encoding: 'utf8' }); res(p.status); });
    });
    assert.deepEqual(await Promise.all(jobs), [0, 0, 0, 0, 0]);
    assert.equal(readFileSync(join(r, 'daily-dump/2026-10-04.md'), 'utf8').match(/^client_uuid:/gm).length, 5);
  });
});

describe('capture normalize (adapter runner)', () => {
  test('runs the issue adapter and emits safe outputs', () => {
    const r = tmp(); const rawF = join(r, 'raw.json'); const out = join(r, 'in.json');
    writeFileSync(rawF, JSON.stringify({ number: 3, id: 5, title: 't', body: JSON.stringify({ client_uuid: U1, text: 'x', media_pointer: 'dream-brain-capture/p/q.png' }), created_at: '2026-10-04T18:00:00Z' }));
    const res = run(REPO, ['normalize', '--adapter', 'issue', '--raw', rawF, '--out', out]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(kv(res.stdout), { has_media: 'true', media_path: 'p/q.png', client_uuid: U1 });
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).media_pointer, 'dream-brain-capture/p/q.png');
  });
  test('rejects path-traversing adapter names', () => {
    const r = tmp(); writeFileSync(join(r, 'raw.json'), '{}');
    assert.equal(run(REPO, ['normalize', '--adapter', '../x', '--raw', join(r, 'raw.json'), '--out', join(r, 'o')]).status, 1);
  });
});
