// Phase 6B shortcomings ledger (scripts/shortcomings-ledger.mjs, shortcoming-events.mjs, `brain shortcomings`). Node builtins only;
// throwaway fixture brains. Deterministic under BRAIN_NOW. The REAL repo's core/ and .brain/ are hash-guarded before/after.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { NOW, REPO } from './helpers/fixture.mjs';
import { EVENTS } from '../scripts/node-lifecycle.mjs';
import { SHORTCOMING_EVENTS } from '../scripts/shortcoming-events.mjs';
import {
  sig, questionTopicKey, scanShortcomings, verdictShortcoming, resolveShortcoming, readShortcomings, listShortcomings,
  topicDisplay, STOPWORDS, MAX_ENTRIES,
} from '../scripts/shortcomings-ledger.mjs';

const treeHash = (dir) => {
  const h = createHash('sha256');
  const walk = (d) => { if (!existsSync(d)) return; for (const f of readdirSync(d).sort()) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else h.update(`${relative(REPO, p)}\0${readFileSync(p)}\n`); } };
  walk(dir);
  return h.digest('hex');
};
const GUARDED = ['core', '.brain'].map((d) => join(REPO, d));
let before0;
before(() => { before0 = GUARDED.map(treeHash); process.env.BRAIN_NOW = NOW; });
after(() => { assert.deepEqual(GUARDED.map(treeHash), before0, 'real repo core/ and .brain/ must be untouched'); delete process.env.BRAIN_NOW; });

const withNow = (iso, fn) => { const prev = process.env.BRAIN_NOW; process.env.BRAIN_NOW = iso; try { return fn(); } finally { process.env.BRAIN_NOW = prev; } };
const sha = (t) => createHash('sha256').update(t).digest('hex');
const HEADER = readFileSync(join(REPO, '.brain', 'reflexion-notes.md'), 'utf8'); // the real G2 header; the live file has zero entries
const Q = (n, question, o = {}) => ({
  id: `Q-${String(n).padStart(4, '0')}`, question, answer: null, asked_to: 'max', priority: 'normal', state: 'queued', ttl_days: 14,
  created_at: '2026-10-03T12:00:00.000Z', answered_at: null, linked_demand_id: null, ev: [], class: 'general', source: 'max',
  history: [{ state: 'queued', at: '2026-10-03T12:00:00.000Z', note: 'filed' }], ...o,
});
const QUESTIONS = [
  Q(1, 'Why does my sync pipeline keep failing on photos?', { created_at: '2026-09-01T12:00:00.000Z' }), // asked_to=max, stale (33d > 14)
  Q(2, 'Does sync keep failing on photos pipeline?', { asked_to: 'self' }), // asked_to=self, unanswered -> origin questions-self
  Q(3, 'Why not?', { asked_to: 'self' }), // too short to cluster
  Q(4, 'Does sync keep failing on photos pipeline?', { asked_to: 'self', state: 'answered', answer: 'yes', answered_at: '2026-10-03T13:00:00.000Z', history: [{ state: 'queued', at: '2026-10-03T12:00:00.000Z', note: 'filed' }, { state: 'answered', at: '2026-10-03T13:00:00.000Z', note: 'answered' }] }), // non-revealing
  Q(5, 'Does sync keep failing on photos pipeline?', { asked_to: 'max' }), // asked_to=max, not stale -> excluded
];
const rline = (date, file, shaShort, code) => `- ${date} PROCESS reject raw=${file} sha=${shaShort} reason=${code} class=personal | adjust it\n`;
const REFLEX = HEADER + rline('2026-10-10', 'a.md', 'aaaaaaaaaaaa', 'SCHEMA_FAIL') + rline('2026-10-12', 'b.md', 'bbbbbbbbbbbb', 'SCHEMA_FAIL')
  + rline('2026-10-11', 'c.md', 'cccccccccccc', 'RAW_MUTATED') + rline('2026-10-11', 'c.md', 'cccccccccccc', 'RAW_MUTATED') + '- this line is garbage\n- 2026-13-45 PROCESS reject raw=x.md sha=dddddddddddd reason=BAD_DATE class=personal | x\n';

// Light fixture (scripts copy + empty core/ and .brain/) — makeBrain() runs a full index build per brain, far too slow for ~35 brains.
function brain(t, { questions = QUESTIONS, reflexion = REFLEX } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'brain-6b-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'work');
  for (const d of ['scripts', 'adapters', 'schema']) cpSync(join(REPO, d), join(root, d), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true }); mkdirSync(join(root, '.brain'), { recursive: true });
  const b = {
    root,
    read: (rel) => readFileSync(join(root, rel), 'utf8'),
    exists: (rel) => existsSync(join(root, rel)),
    write(rel, c) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), c); },
    node(script, args = []) {
      const p = spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root, BRAIN_NOW: NOW } });
      return { code: p.status, out: p.stdout || '', err: p.stderr || '' };
    },
  };
  if (questions) b.write('core/demand-questions.jsonl', questions.map((q) => JSON.stringify(q)).join('\n') + '\n');
  if (reflexion !== null) b.write('.brain/reflexion-notes.md', reflexion);
  return b;
}
const scan = (b) => scanShortcomings(b.root, process.env);
const store = (b) => (b.exists('core/shortcomings.jsonl') ? b.read('core/shortcomings.jsonl') : null);
const rows = (b) => readShortcomings(b.root);
const ledgerEvents = (b) => (b.exists('core/staging/ledger.jsonl') ? b.read('core/staging/ledger.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const srow = (n, o = {}) => ({
  id: `S-${String(n).padStart(4, '0')}`, topic_kind: 'pipeline', topic_key: `r:C${n}`, origin: 'pipeline', summary: 'seed row',
  sources: { question_ids: [], reflexion_codes: [`C${n}`] }, status: 'candidate', his_verdict_at: null, resolved_at: null, resolved_ref: null,
  created_at: '2026-10-01T00:00:00.000Z', history: [{ state: 'candidate', at: '2026-10-01T00:00:00.000Z', note: 'filed by scan' }], ...o,
});
const seed = (b, rs) => b.write('core/shortcomings.jsonl', rs.map((r) => JSON.stringify(r)).join('\n') + '\n');

describe('signature', () => {
  test('stopword list is the fixed one (68 words incl. every pinned member)', () => {
    assert.equal(STOPWORDS.size, 68);
    for (const w of ['why', 'does', 'my', 'on', 'the', 'about']) assert.ok(STOPWORDS.has(w));
  });
  // SPEC CORRECTION (reported): the packet pins "failing|photos|pipeline", but with the EXACT stopword list "keep" is a content
  // token and sorts before "photos", so the correct output is "failing|keep|photos". The list is left exact; the pin is the computed value.
  test('RC-9 pin: all-frequency-1 question -> alphabetical top 3', () => {
    assert.equal(sig('Why does my sync pipeline keep failing on photos?'), 'failing|keep|photos');
    assert.notEqual(sig('Why does my sync pipeline keep failing on photos?'), 'failing|photos|pipeline');
  });
  test('frequency beats alphabet; fewer than 3 distinct content tokens -> null', () => {
    assert.equal(sig('zebra zebra apple banana cherry'), 'zebra|apple|banana');
    assert.equal(sig('Why not?'), null);
    assert.equal(sig('sync sync sync'), null);
  });
  test('topic key is a hash — no question words persist', () => {
    const k = questionTopicKey('failing|keep|photos');
    assert.match(k, /^q:[0-9a-f]{16}$/);
    assert.ok(!/failing|photos|keep/.test(k));
  });
});

describe('scan', () => {
  test('files exactly the expected candidates; excludes non-revealing; counts tooShort and malformed', (t) => {
    const b = brain(t);
    const r = scan(b);
    assert.equal(r.ok, true);
    assert.equal(r.tooShort, 1);
    assert.equal(r.malformedReflexionLines, 2); // garbage line + invalid-date line; header lines ignored
    assert.equal(r.capHit, false);
    assert.equal(r.added.length, 2);
    const rs = rows(b);
    const qrow = rs.find((x) => x.topic_kind === 'questions');
    assert.equal(qrow.origin, 'questions-self');
    assert.deepEqual(qrow.sources.question_ids, ['Q-0001', 'Q-0002']); // Q-0004 answered, Q-0005 max+fresh: excluded
    assert.equal(qrow.topic_key, questionTopicKey('failing|keep|photos'));
    assert.equal(qrow.summary, 'recurring self-asked topic: 2 questions, 1 stale, first 2026-09-01');
    assert.equal(qrow.status, 'candidate');
    const prow = rs.find((x) => x.topic_kind === 'pipeline');
    assert.equal(prow.topic_key, 'r:SCHEMA_FAIL'); // RAW_MUTATED: the same sha twice is ONE distinct input -> no candidate
    assert.equal(prow.summary, 'pipeline rejection code SCHEMA_FAIL seen 2 distinct inputs, last 2026-10-12');
    assert.deepEqual(prow.sources, { question_ids: [], reflexion_codes: ['SCHEMA_FAIL'] });
    assert.ok(!rs.some((x) => x.topic_key === 'r:RAW_MUTATED'));
    assert.ok(!store(b).includes('sync'), 'no question words in the store');
  });
  test('stale asked_to=max pair alone is origin questions-stale', (t) => {
    const b = brain(t, { questions: [QUESTIONS[0], Q(6, 'Does sync keep failing on photos pipeline?', { created_at: '2026-09-02T12:00:00.000Z' })], reflexion: null });
    const r = scan(b);
    assert.equal(r.added.length, 1);
    assert.equal(rows(b)[0].origin, 'questions-stale');
  });
  test('header-only reflexion file: malformed stays 0, no pipeline candidates', (t) => {
    const b = brain(t, { questions: null, reflexion: HEADER });
    const r = scan(b);
    assert.equal(r.malformedReflexionLines, 0);
    assert.deepEqual(r.added, []);
    assert.equal(store(b), null);
  });
  test('scan twice -> byte-identical store; second scan adds nothing', (t) => {
    const b = brain(t);
    scan(b);
    const first = store(b);
    const r2 = scan(b);
    assert.deepEqual(r2.added, []);
    assert.equal(store(b), first);
  });
  test('ledger rows ids + fixed note only; written after the store', (t) => {
    const b = brain(t);
    scan(b);
    const ev = ledgerEvents(b).filter((e) => e.event === 'shortcoming-candidate');
    assert.equal(ev.length, 2);
    for (const e of ev) { assert.equal(e.note, 'candidate filed'); assert.match(e.ids[0], /^S-\d{4}$/); }
  });
  test('absent question file, absent reflexion notes, present-but-empty question file -> empty feed', (t) => {
    for (const o of [{ questions: null, reflexion: null }, { questions: [], reflexion: null }]) {
      const b = brain(t, o);
      if (o.questions) b.write('core/demand-questions.jsonl', '');
      const r = scan(b);
      assert.equal(r.ok, true); assert.deepEqual(r.added, []); assert.equal(r.tooShort, 0);
    }
  });
  test('corrupt question row -> STORE_CORRUPT, nothing written (no store, no counter, no ledger)', (t) => {
    const b = brain(t);
    b.write('core/demand-questions.jsonl', JSON.stringify(QUESTIONS[0]) + '\n{not json\n');
    const r = scan(b);
    assert.equal(r.ok, false); assert.equal(r.code, 'STORE_CORRUPT');
    assert.equal(store(b), null);
    assert.ok(!b.exists('.brain/next-shortcoming-id'));
    assert.equal(ledgerEvents(b).filter((e) => e.event.startsWith('shortcoming-')).length, 0);
  });
  test('scan never modifies demand-questions.jsonl or reflexion-notes.md (hash-unchanged)', (t) => {
    const b = brain(t);
    const h = () => [b.read('core/demand-questions.jsonl'), b.read('.brain/reflexion-notes.md')].map(sha);
    const before1 = h();
    scan(b); scan(b);
    assert.deepEqual(h(), before1);
  });
  test('CAP: 199 open rows -> 200th added, 201st suppressed, capHit; resolved/rejected do not count', (t) => {
    const b = brain(t);
    const rs = [];
    for (let n = 1; n <= 199; n++) rs.push(srow(n));
    seed(b, rs);
    const r = scan(b);
    assert.equal(r.capHit, true);
    assert.equal(r.added.length, 1);
    assert.equal(rows(b).filter((x) => x.status === 'candidate').length, MAX_ENTRIES);
    assert.equal(rows(b).find((x) => x.id === r.added[0]).topic_kind, 'questions'); // earliest evidence first
    const b2 = brain(t);
    const hist = [];
    for (let n = 1; n <= 199; n++) hist.push(srow(n, n % 2 ? { status: 'rejected', his_verdict_at: '2026-10-02T00:00:00.000Z' } : { status: 'resolved', his_verdict_at: '2026-10-02T00:00:00.000Z', resolved_at: '2026-10-03T00:00:00.000Z', resolved_ref: 'done' }));
    seed(b2, hist);
    const r2 = scan(b2);
    assert.equal(r2.capHit, false); assert.equal(r2.added.length, 2);
  });
  test('counter heal: counter behind max id -> next id = max+1; counter written after', (t) => {
    const b = brain(t);
    seed(b, [srow(7, { topic_key: 'r:OTHER', sources: { question_ids: [], reflexion_codes: ['OTHER'] } })]);
    b.write('.brain/next-shortcoming-id', 'S-0002\n');
    const r = scan(b);
    assert.deepEqual(r.added, ['S-0008', 'S-0009']);
    assert.equal(b.read('.brain/next-shortcoming-id'), 'S-0010\n');
  });
  test('garbled counter -> COUNTER_CORRUPT, nothing written', (t) => {
    const b = brain(t);
    b.write('.brain/next-shortcoming-id', 'garbage');
    const r = scan(b);
    assert.equal(r.code, 'COUNTER_CORRUPT');
    assert.equal(store(b), null);
  });
  test('corrupt shortcomings.jsonl row -> refuse on read, never skipped', (t) => {
    const b = brain(t);
    b.write('core/shortcomings.jsonl', JSON.stringify(srow(1)) + '\n{"id":"S-0002"}\n');
    assert.throws(() => readShortcomings(b.root), (e) => e.code === 'STORE_CORRUPT');
    assert.equal(scan(b).code, 'STORE_CORRUPT');
    assert.equal(listShortcomings(b.root).code, 'STORE_CORRUPT');
  });
  test('lock held -> SHORTCOMING_LOCK_HELD, nothing written', (t) => {
    const b = brain(t);
    b.write('.brain/shortcomings.lock', '');
    const r = scan(b);
    assert.equal(r.code, 'SHORTCOMING_LOCK_HELD');
    assert.equal(store(b), null);
  });
});

describe('verdicts and verdict memory', () => {
  const filed = (t) => { const b = brain(t); scan(b); return b; };
  test('accept needs a note; carries the transcribed marker and his_verdict_at', (t) => {
    const b = filed(t);
    const id = rows(b)[0].id;
    assert.equal(verdictShortcoming({ root: b.root, id, accept: true }).code, 'INVALID');
    assert.equal(verdictShortcoming({ root: b.root, id, accept: true, note: '   ' }).code, 'INVALID');
    assert.equal(rows(b)[0].status, 'candidate');
    const r = verdictShortcoming({ root: b.root, id, accept: true, note: 'yes, real gap' });
    assert.equal(r.ok, true);
    assert.equal(r.shortcoming.status, 'accepted');
    assert.equal(r.shortcoming.his_verdict_at, '2026-10-04T18:00:00.000Z');
    assert.equal(r.shortcoming.history.at(-1).note, 'transcribed via CLI: yes, real gap');
    assert.ok(ledgerEvents(b).some((e) => e.event === 'shortcoming-accepted' && e.note === 'accepted' && e.ids[0] === id));
  });
  test('reject needs no note; double verdict and unknown id refuse', (t) => {
    const b = filed(t);
    const [a, c] = rows(b);
    assert.equal(verdictShortcoming({ root: b.root, id: a.id, accept: false }).shortcoming.status, 'rejected');
    assert.equal(verdictShortcoming({ root: b.root, id: a.id, accept: false }).code, 'BAD_TRANSITION');
    verdictShortcoming({ root: b.root, id: c.id, accept: true, note: 'ok' });
    assert.equal(verdictShortcoming({ root: b.root, id: c.id, accept: false }).code, 'BAD_TRANSITION');
    assert.equal(verdictShortcoming({ root: b.root, id: 'S-9999', accept: true, note: 'x' }).code, 'NOT_FOUND');
    assert.ok(ledgerEvents(b).some((e) => e.event === 'shortcoming-rejected'));
  });
  test('resolve: accepted -> resolved with D-NNNN and with a note; everything else BAD_TRANSITION; note required', (t) => {
    const b = filed(t);
    const [a, c] = rows(b);
    assert.equal(resolveShortcoming({ root: b.root, id: a.id, ref: 'D-0001' }).code, 'BAD_TRANSITION'); // candidate
    verdictShortcoming({ root: b.root, id: a.id, accept: true, note: 'yes' });
    verdictShortcoming({ root: b.root, id: c.id, accept: false });
    assert.equal(resolveShortcoming({ root: b.root, id: c.id, ref: 'D-0001' }).code, 'BAD_TRANSITION'); // rejected
    assert.equal(resolveShortcoming({ root: b.root, id: a.id, ref: '' }).code, 'INVALID');
    assert.equal(resolveShortcoming({ root: b.root, id: a.id, ref: 'x'.repeat(121) }).code, 'INVALID');
    const r = resolveShortcoming({ root: b.root, id: a.id, ref: 'D-0042' });
    assert.equal(r.shortcoming.status, 'resolved'); assert.equal(r.shortcoming.resolved_ref, 'D-0042'); assert.equal(r.shortcoming.resolved_at, '2026-10-04T18:00:00.000Z');
    assert.equal(resolveShortcoming({ root: b.root, id: a.id, ref: 'D-0043' }).code, 'BAD_TRANSITION'); // double resolve
    assert.ok(ledgerEvents(b).some((e) => e.event === 'shortcoming-resolved'));
    const b2 = filed(t);
    const id2 = rows(b2)[0].id;
    verdictShortcoming({ root: b2.root, id: id2, accept: true, note: 'yes' });
    assert.equal(resolveShortcoming({ root: b2.root, id: id2, ref: 'added a photo retry step' }).shortcoming.resolved_ref, 'added a photo retry step');
  });
  test('rejected topics never auto-re-candidate; growth since verdict is reported', (t) => {
    const b = filed(t);
    const q = rows(b).find((x) => x.topic_kind === 'questions');
    withNow('2026-10-04T10:00:00Z', () => verdictShortcoming({ root: b.root, id: q.id, accept: false })); // verdict BEFORE the new question
    const more = [...QUESTIONS, Q(8, 'Does sync keep failing on photos pipeline?', { asked_to: 'self', created_at: '2026-10-04T17:00:00.000Z' })];
    b.write('core/demand-questions.jsonl', more.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const r = scan(b);
    assert.deepEqual(r.added, []);
    assert.equal(r.suppressedRejected, 1);
    assert.deepEqual(r.growthSinceVerdict[q.topic_key], ['Q-0008']);
    assert.equal(rows(b).filter((x) => x.topic_key === q.topic_key).length, 1);
  });
  test('resolved topic re-files ONLY on evidence newer than resolved_at', (t) => {
    const b = filed(t);
    const q = rows(b).find((x) => x.topic_kind === 'questions');
    verdictShortcoming({ root: b.root, id: q.id, accept: true, note: 'yes' });
    resolveShortcoming({ root: b.root, id: q.id, ref: 'fixed' });
    assert.deepEqual(scan(b).added, []); // nothing newer than resolved_at
    const later = '2026-10-05T12:00:00.000Z';
    const more = [...QUESTIONS, Q(9, 'Does sync keep failing on photos pipeline?', { asked_to: 'self', created_at: later })];
    b.write('core/demand-questions.jsonl', more.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const r = scanShortcomings(b.root, { ...process.env, BRAIN_NOW: '2026-10-05T18:00:00Z' });
    assert.equal(r.added.length, 1);
    assert.equal(rows(b).filter((x) => x.topic_key === q.topic_key).length, 2);
  });
  test('open (candidate/accepted) topics are never duplicated', (t) => {
    const b = filed(t);
    const q = rows(b).find((x) => x.topic_kind === 'questions');
    verdictShortcoming({ root: b.root, id: q.id, accept: true, note: 'yes' });
    assert.deepEqual(scan(b).added, []);
  });
});

describe('display', () => {
  test('topicDisplay re-runs sig over source questions; falls back to q:<hash12>; pipeline shows the CODE', (t) => {
    const b = brain(t); scan(b);
    const qr = rows(b).find((x) => x.topic_kind === 'questions');
    assert.equal(topicDisplay(qr, QUESTIONS), 'failing|keep|photos');
    assert.equal(topicDisplay(qr, []), `q:${qr.topic_key.slice(2, 14)}`);
    assert.equal(topicDisplay(rows(b).find((x) => x.topic_kind === 'pipeline'), []), 'SCHEMA_FAIL');
  });
  test('list: awaiting-his-verdict uses the 14d pending TTL; recently-resolved window; cap warning', (t) => {
    const b = brain(t); scan(b);
    const young = listShortcomings(b.root, { BRAIN_NOW: '2026-10-17T18:00:00Z' }); // 13d
    assert.deepEqual(young.awaitingVerdict, []);
    const old = listShortcomings(b.root, { BRAIN_NOW: '2026-10-19T18:00:00Z' }); // 15d
    assert.equal(old.awaitingVerdict.length, 2);
    assert.equal(old.capWarning, false);
    const b2 = brain(t); seed(b2, Array.from({ length: 200 }, (_, i) => srow(i + 1)));
    assert.equal(listShortcomings(b2.root, process.env).capWarning, true);
  });
});

describe('CLI', () => {
  const cli = (b, ...a) => b.node('brain.mjs', ['shortcomings', ...a]);
  test('text and --json render the same summary; list is read-only', (t) => {
    const b = brain(t); scan(b);
    const before1 = store(b);
    const text = cli(b);
    const json = JSON.parse(cli(b, '--json').out);
    assert.equal(text.code, 0);
    for (const r of json.rows) assert.ok(text.out.includes(`${r.id} [${r.status}] ${r.topic} :: ${r.questions} questions, codes ${r.codes.length ? r.codes.join(',') : 'none'}`));
    assert.equal(json.rows.length, 2);
    assert.equal(store(b), before1);
  });
  test('scan: exit 0 with candidates and with none; text and --json agree', (t) => {
    const b = brain(t);
    const a = cli(b, 'scan'); assert.equal(a.code, 0); assert.match(a.out, /added: S-0001, S-0002/);
    const j = JSON.parse(cli(b, 'scan', '--json').out); assert.deepEqual(j.added, []); assert.equal(cli(b, 'scan').code, 0);
  });
  test('scan: exit 1 on capHit and on corrupt funnel; exit 3 when lock held', (t) => {
    const b = brain(t); seed(b, Array.from({ length: 199 }, (_, i) => srow(i + 1)));
    const c = cli(b, 'scan'); assert.equal(c.code, 1); assert.match(c.err, /capHit/);
    const b2 = brain(t); b2.write('core/demand-questions.jsonl', 'nope\n');
    assert.equal(cli(b2, 'scan').code, 1);
    const b3 = brain(t); b3.write('.brain/shortcomings.lock', '');
    assert.equal(cli(b3, 'scan').code, 3);
  });
  test('verdict / resolve through the CLI; usage errors exit 2', (t) => {
    const b = brain(t); cli(b, 'scan');
    assert.equal(cli(b, 'verdict', '--id', 'S-0001', '--accept').code, 2); // note required
    assert.equal(cli(b, 'verdict', '--id', 'S-0001').code, 2); // neither
    assert.equal(cli(b, 'verdict', '--id', 'S-0001', '--accept', '--reject', '--note', 'x').code, 2); // both
    assert.equal(cli(b, 'verdict', '--id', 'bogus', '--reject').code, 2); // malformed id
    assert.equal(cli(b, 'resolve', '--id', 'S-0001').code, 2); // --by missing
    assert.equal(cli(b, 'frobnicate').code, 2);
    assert.equal(cli(b, 'verdict', '--id', 'S-0001', '--accept', '--note', 'he said yes').code, 0);
    assert.equal(cli(b, 'verdict', '--id', 'S-0001', '--reject').code, 1); // BAD_TRANSITION
    assert.equal(cli(b, 'verdict', '--id', 'S-0099', '--reject').code, 1); // NOT_FOUND
    assert.equal(cli(b, 'resolve', '--id', 'S-0001', '--by', 'D-0007').code, 0);
    assert.equal(rows(b)[0].resolved_ref, 'D-0007');
  });
  test('list exits 1 when core/ is missing or a row is corrupt', (t) => {
    const b = brain(t); b.write('core/shortcomings.jsonl', '{bad\n');
    assert.equal(cli(b).code, 1);
  });
});

describe('invariants (grep-as-tests)', () => {
  const src = (f) => readFileSync(join(REPO, 'scripts', f), 'utf8');
  const NEW = ['shortcomings-ledger.mjs', 'shortcoming-events.mjs'];
  test('EVENTS contains the four shortcoming-* names', () => {
    assert.deepEqual(SHORTCOMING_EVENTS, ['shortcoming-candidate', 'shortcoming-accepted', 'shortcoming-rejected', 'shortcoming-resolved']);
    for (const e of SHORTCOMING_EVENTS) assert.ok(EVENTS.includes(e));
  });
  test('exact single question-store import; no funnel writer imported', () => {
    const s = src('shortcomings-ledger.mjs');
    assert.ok(s.includes("import { readQuestions } from './question-store.mjs'"));
    assert.ok(!s.includes('writeQuestions'));
    assert.equal(s.split('\n')[0], '// shortcomings-ledger.mjs — P6-T4 (6B). LOCAL-ONLY: capability-gap operational data shown here, never sent to portal/ or any model/API sink.');
  });
  test('no network / subprocess / key strings in the new scripts', () => {
    for (const f of NEW) {
      const s = src(f);
      assert.ok(!/fetch\(|http\(|https?:\/\/|child_process|spawn|execSync|execFile|api[_-]?key|ANTHROPIC|OPENAI/i.test(s), f);
    }
  });
  test('only node: builtins and sibling scripts are imported; never imported by tick/sync', () => {
    for (const m of src('shortcomings-ledger.mjs').matchAll(/from '([^']+)'/g)) assert.ok(m[1].startsWith('node:') || m[1].startsWith('./'), m[1]);
    for (const f of readdirSync(join(REPO, 'scripts')).filter((x) => /^(tick|sync-report|process-intake|pull-.*|consolidate|brief)\.mjs$/.test(x))) assert.ok(!/shortcomings-ledger/.test(src(f)), f);
    assert.ok(!/shortcomings-ledger/.test(readFileSync(join(REPO, '.github', 'workflows', 'sync.yml'), 'utf8')));
  });
  test('no "shortcomings" references in portal/ or .github/', () => {
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    // Generated portal data carries governed fact text, and the word can appear inside a fact; the invariant is about
    // ledger references leaking into portal code/workflows, not the word inside facts — so the data files are excluded.
    const GENERATED_DATA = new Set(['portal/graph.json', 'portal/census.json', 'portal/graph-relations.jsonl'].map((f) => join(REPO, f)));
    for (const f of [...walk(join(REPO, 'portal')), ...walk(join(REPO, '.github'))]) {
      if (GENERATED_DATA.has(f)) continue;
      if (/\.(png|jpg|jpeg|gif|ico|woff2?|ttf|mp4|webp)$/i.test(f)) continue;
      assert.ok(!/shortcomings/i.test(readFileSync(f, 'utf8')), relative(REPO, f));
    }
  });
  test('portal build does not glob core/*.jsonl', () => {
    const g = readFileSync(join(REPO, 'scripts', 'build-graph.mjs'), 'utf8');
    assert.ok(!/core\/\*|readdirSync\(join\([^)]*'core'\)/.test(g));
    assert.ok(!/core\/\*/.test(readFileSync(join(REPO, '.github', 'workflows', 'publish-portal.yml'), 'utf8')));
  });
});
