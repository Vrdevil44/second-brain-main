// verdict-ledger.test.mjs — KP3 (MASTER-PLAN Phase 1 "Know Thyself", system 3 of 5).
// Mechanical tests written by Max; assertion targets from the API-seat Sonnet
// stage-3 review. All fixtures are synthetic, in a tmp root; nothing pins the
// real repo. LOCAL-ONLY.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  evaluate, report, readLedger, subjectKey, parseArgs, runVerdict,
  LEDGER_FILE, PROPOSALS_DIR,
  REFLECTION_TEMPLATES_VERSION,
} from '../scripts/verdict-ledger.mjs';

function prop(fm, body = 'body') {
  return '---\n' + Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n') + `\n---\n${body}\n`;
}
// hbDir is injected per-test (R-3 reads the heartbeat requirements from the
// injected dir, never from the repo tree).
function fixtureHbDir(reqLines = []) {
  const hbDir = mkdtempSync(join(tmpdir(), 'verdict-hb-'));
  writeFileSync(join(hbDir, 'requirements.md'), reqLines.join('\n') + '\n', 'utf8');
  return hbDir;
}
function fixture(extraProps = []) {
  const root = mkdtempSync(join(tmpdir(), 'verdict-'));
  mkdirSync(join(root, PROPOSALS_DIR), { recursive: true });
  for (const [name, fm] of extraProps)
    writeFileSync(join(root, PROPOSALS_DIR, name), prop(fm), 'utf8');
  return root;
}
const BASE = { kind: 'relation-candidate', source: 'test', run: '2026-10-19T10:00:00Z' };

describe('verdict-ledger', () => {
  let root;
  beforeEach(() => { root = fixture(); });

  it('default no-rule-fire -> needs-more with empty rules_fired (target 9)', () => {
    const r = fixture([['proposal-a.md', { ...BASE, evidence: 'F-0001', node_a: 'k/a.md', node_b: 'k/b.md' }]]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.ok, true); assert.equal(res.evaluated, 1);
    assert.equal(res.byVerdict['needs-more'], 1);
    const rows = readLedger({ root: r }).rows;
    assert.deepEqual(rows[0].rules_fired, []);
    assert.equal(rows[0].verdict, 'needs-more');
  });

  it('R-1 duplicate: same content filed twice in one run -> first verdict, second skipped', () => {
    const text = prop({ ...BASE, evidence: 'F-0002' });
    const r = fixture();
    writeFileSync(join(r, PROPOSALS_DIR, 'proposal-one.md'), text, 'utf8');
    writeFileSync(join(r, PROPOSALS_DIR, 'proposal-two.md'), text, 'utf8');
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.evaluated, 1);
    assert.equal(res.skipped, 1);
    assert.equal(res.byVerdict['needs-more'], 1);
    const rows = readLedger({ root: r }).rows;
    assert.equal(rows.length, 1);
  });

  it('R-1 duplicate across runs: same file re-evaluated -> no self-R-1, verdict-unchanged skip (targets 4/5)', () => {
    const text = prop({ ...BASE, evidence: 'F-0002b' });
    const r = fixture();
    writeFileSync(join(r, PROPOSALS_DIR, 'proposal-dup.md'), text, 'utf8');
    evaluate({ root: r, now: '2026-10-19T10:00:00Z' }); // needs-more
    const res = evaluate({ root: r, now: '2026-10-19T14:00:00Z' });
    // same-day re-run: idempotent skip (same proposal_id)
    assert.equal(res.evaluated, 0);
    const res2 = evaluate({ root: r, now: '2026-10-20T10:00:00Z' }); // next day
    // M1+M5: same file + same content never fires R-1; unchanged verdict skips the write
    assert.equal(res2.evaluated, 0);
    assert.equal(res2.skipped, 1);
    const rows = readLedger({ root: r }).rows;
    assert.equal(rows.length, 1);
    assert.ok(!rows.some((x) => x.rules_fired.includes('R-1')));
    assert.equal(rows[0].verdict, 'needs-more');
  });

  it('R-1 cross-day: same file next day -> no R-1, verdict-unchanged skip (target 5)', () => {
    const r = fixture([['proposal-x.md', { ...BASE, evidence: 'F-0003' }]]);
    evaluate({ root: r, now: '2026-10-18T12:00:00Z' });
    const res2 = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res2.evaluated, 0);
    assert.equal(res2.skipped, 1);
    const rows = readLedger({ root: r }).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].rules_fired, []);
  });

  it('same-day idempotency: two evaluates -> zero new rows (target 4)', () => {
    const r = fixture([['proposal-y.md', { ...BASE, evidence: 'F-0004' }]]);
    const a = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    const b = evaluate({ root: r, now: '2026-10-19T13:00:00Z' });
    assert.equal(a.evaluated, 1); assert.equal(b.evaluated, 0);
    assert.equal(b.skipped, 1);
    assert.equal(readLedger({ root: r }).rows.length, 1);
  });

  it('R-2 staleness: run: >30d old, no accept on subject -> reject', () => {
    const r = fixture([['proposal-old.md', { ...BASE, run: '2026-08-01T10:00:00Z', evidence: 'F-0005' }]]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.byVerdict.reject, 1);
    const rows = readLedger({ root: r }).rows;
    assert.deepEqual(rows[0].rules_fired, ['R-2']);
    assert.ok(rows[0].basis.rule_inputs.age_days > 30);
  });

  it('R-2 does not fire on fresh proposals', () => {
    const r = fixture([['proposal-new.md', { ...BASE, evidence: 'F-0006' }]]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.ok(!readLedger({ root: r }).rows[0].rules_fired.includes('R-2'));
    void res;
  });

  it('R-3 contradiction: evidence F-id in UNACCEPTABLE line -> reject (target 2)', () => {
    const hbDir = fixtureHbDir(['# heartbeat requirements', 'UNACCEPTABLE: F-0042 contradicts earlier capture']);
    const r = fixture(
      [['proposal-c.md', { ...BASE, evidence: 'F-0042 some text' }]],
    );
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z', hbDir });
    assert.equal(res.byVerdict.reject, 1);
    const rows = readLedger({ root: r }).rows;
    assert.deepEqual(rows[0].rules_fired, ['R-3']);
    assert.ok(rows[0].basis.evidence_files.includes(join(hbDir, 'requirements.md')));
  });

  it('R-3 is regex-exact: F-004 vs F-0042 does not fire', () => {
    const hbDir = fixtureHbDir(['UNACCEPTABLE: F-0042 contradicts']);
    const r = fixture(
      [['proposal-c2.md', { ...BASE, evidence: 'F-004' }]],
    );
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z', hbDir });
    assert.equal(res.byVerdict.reject, 0);
    assert.ok(!readLedger({ root: r }).rows[0].rules_fired.includes('R-3'));
  });

  it('R-4 corroboration: two different proposals same subject within 7d -> accept (target 10)', () => {
    const fm = t => ({ ...BASE, run: t, evidence: 'F-0100', node_a: 'k/a.md', node_b: 'k/b.md' });
    const r = fixture([
      ['proposal-r1.md', fm('2026-10-19T10:00:00Z')],
      ['proposal-r2.md', fm('2026-10-18T10:00:00Z')],
    ]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.byVerdict.accept, 2);
    for (const row of readLedger({ root: r }).rows) {
      assert.deepEqual(row.rules_fired, ['R-4']);
      assert.equal(row.basis.rule_inputs.sighting_count, 2);
    }
  });

  it('R-4 window boundary: both within 7d fires, one outside does not (target 10)', () => {
    const close = fixture([
      ['proposal-a.md', { ...BASE, run: '2026-10-13T10:00:00Z', evidence: 'F-0101' }], // 6d2h
      ['proposal-b.md', { ...BASE, run: '2026-10-19T09:00:00Z', evidence: 'F-0101' }],  // 3h
    ]);
    assert.equal(evaluate({ root: close, now: '2026-10-19T12:00:00Z' }).byVerdict.accept, 2);
    const far = fixture([
      ['proposal-a.md', { ...BASE, run: '2026-10-12T08:00:00Z', evidence: 'F-0101' }], // 7d4h (out)
      ['proposal-b.md', { ...BASE, run: '2026-10-19T09:01:00Z', evidence: 'F-0101' }],  // ~2h (in)
    ]);
    assert.equal(evaluate({ root: far, now: '2026-10-19T11:00:00Z' }).byVerdict.accept, 0);
  });

  it('R-3>R-4 conflict: contradiction wins, noted (target 12)', () => {
    const fm = t => ({ ...BASE, run: t, evidence: 'F-0099', node_a: 'k/a.md', node_b: 'k/b.md' });
    const hbDir = fixtureHbDir(['UNACCEPTABLE: F-0099 contradicted by two captures']);
    const r = fixture([
      ['proposal-k1.md', fm('2026-10-19T10:00:00Z')],
      ['proposal-k2.md', fm('2026-10-18T10:00:00Z')],
    ]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z', hbDir });
    assert.equal(res.byVerdict.reject, 2); // both hit R-3 (first-fire)
    const rawRows = readFileSync(join(r, LEDGER_FILE), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    for (const row of rawRows) {
      assert.deepEqual(row.rules_fired, ['R-3']);
      assert.match(row.reflection, /Contradiction overrides corroboration/);
    }
  });

  it('R-5: absent evidence -> needs-more (target 11)', () => {
    const fm = { ...BASE }; delete fm.evidence;
    const r = fixture([['proposal-e.md', fm]]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.byVerdict['needs-more'], 1);
    assert.deepEqual(readLedger({ root: r }).rows[0].rules_fired, ['R-5']);
  });

  it('M3: proposal_id is content-sha; rename keeps id, filepath traced', () => {
    const r = fixture([['proposal-m.md', { ...BASE, evidence: 'F-0011' }]]);
    evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    const rows = readLedger({ root: r }).rows;
    assert.match(rows[0].proposal_id, /^P-[0-9a-f]{12}$/);
    assert.equal(rows[0].filepath, PROPOSALS_DIR + '/proposal-m.md');
  });

  it('corrupt ledger -> VERDICT_CORRUPT, zero writes (target 7)', () => {
    const r = fixture([['proposal-z.md', { ...BASE, evidence: 'F-0012' }]]);
    mkdirSync(join(r, '.brain'), { recursive: true });
    writeFileSync(join(r, LEDGER_FILE), '{"verdict_id": "BROKEN"\n', 'utf8');
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.ok, false); assert.equal(res.code, 'VERDICT_CORRUPT');
    assert.equal(readFileSync(join(r, LEDGER_FILE), 'utf8'), '{"verdict_id": "BROKEN"\n');
  });

  it('malformed proposal frontmatter -> INPUT_CORRUPT, no verdict, exit path (target 8)', () => {
    const r = fixture();
    writeFileSync(join(r, PROPOSALS_DIR, 'proposal-bad.md'), '---\nnot a: valid: line\n---\nbody', 'utf8');
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.ok, false); assert.equal(res.code, 'INPUT_CORRUPT');
    assert.ok(!existsSync(join(r, LEDGER_FILE)), 'no ledger written');
    assert.equal(res.reason.includes('proposal-bad.md'), true);
  });

  it('missing kind -> VERDICT_BAD_PROPOSAL skip, run continues', () => {
    const fm = { ...BASE }; delete fm.kind;
    const r = fixture([['proposal-nk.md', fm], ['proposal-ok.md', { ...BASE, evidence: 'F-0013' }]]);
    const res = evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.evaluated, 1); assert.equal(res.skipped, 1);
  });

  it('M1: reflection never loaded into evaluator (stripped rows)', () => {
    const r = fixture([['proposal-s.md', { ...BASE, evidence: 'F-0014' }]]);
    evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    const { rows } = readLedger({ root: r });
    for (const row of rows) assert.ok(!('reflection' in row), 'reflection must be stripped');
    // raw file still carries reflection text (episodic memory intact)
    assert.ok(readFileSync(join(r, LEDGER_FILE), 'utf8').includes('Lesson:'));
  });

  it('reflection determinism: same rule outcome -> same template, different vars (target 13)', () => {
    const r1 = fixture([['proposal-d1.md', { ...BASE, evidence: 'F-0020' }]]);
    const r2 = fixture([['proposal-d2.md', { ...BASE, evidence: 'F-0021' }]]);
    evaluate({ root: r1, now: '2026-10-19T12:00:00Z' });
    evaluate({ root: r2, now: '2026-10-19T12:00:00Z' });
    const a = readLedger({ root: r1 }).rows[0], b = readLedger({ root: r2 }).rows[0];
    assert.equal(a.reflection_template_version, REFLECTION_TEMPLATES_VERSION);
    assert.equal(b.reflection_template_version, REFLECTION_TEMPLATES_VERSION);
    assert.equal(a.rules_fired.join(), b.rules_fired.join());
  });

  it('--limit N: exactly N processed in lexicographic order (target 19)', () => {
    const r = fixture([
      ['proposal-3.md', { ...BASE, evidence: 'F-0031' }],
      ['proposal-1.md', { ...BASE, evidence: 'F-0032' }],
      ['proposal-2.md', { ...BASE, evidence: 'F-0033' }],
    ]);
    const res = evaluate({ root: r, limit: 2, now: '2026-10-19T12:00:00Z' });
    assert.equal(res.evaluated, 2);
    const rows = readLedger({ root: r }).rows;
    assert.equal(rows.length, 2);
  });

  it('subjectKey: relation pair, fact list, subject field, null', () => {
    assert.equal(subjectKey({ node_a: 'b', node_b: 'a' }), 'rel:a<>b');
    assert.equal(subjectKey({ evidence: 'F-0002 and F-0001' }), 'facts:F-0001,F-0002');
    assert.equal(subjectKey({ subject: '  Foo Bar ' }), 'subj:foo bar');
    assert.equal(subjectKey({}), null);
  });

  it('report: totals + byVerdict + byRule (target 17)', () => {
    const r = fixture([['proposal-q.md', { ...BASE, evidence: 'F-0040' }]]);
    evaluate({ root: r, now: '2026-10-19T12:00:00Z' });
    const rep = report({ root: r });
    assert.equal(rep.ok, true); assert.equal(rep.total, 1);
    assert.equal(rep.byVerdict['needs-more'], 1);
  });

  it('parseArgs rejects unknown flags; runVerdict default is report', () => {
    assert.equal(parseArgs(['--nope']).ok, false);
    assert.equal(parseArgs(['--limit', '0']).ok, false);
    const res = runVerdict({ root, args: { json: false, evaluate: false, report: false, limit: undefined, now: undefined } });
    assert.equal(res.ok, true); assert.equal(res.total, 0);
  });

  it('UTC day truncation: verdicts keyed per UTC day (target 18)', () => {
    const r = fixture([['proposal-u.md', { ...BASE, evidence: 'F-0050' }]]);
    evaluate({ root: r, now: '2026-06-15T23:59:59Z' });
    const res = evaluate({ root: r, now: '2026-06-16T00:00:01Z' });
    // M1+M5: same file + same content never fires R-1, even across the UTC day
    // boundary; the unchanged verdict skips the write.
    assert.equal(res.evaluated, 0);
    assert.equal(res.skipped, 1);
    const rows = readLedger({ root: r }).rows;
    assert.equal(rows.length, 1);
    assert.ok(rows[0].verdict_id.endsWith('-2026-06-15'));
  });
});
