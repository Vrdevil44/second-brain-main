// verdict-ledger-cloud-fixes.test.mjs — KP3 cloud-findings fixes:
// R-1 canonical-row repair, M5 verdict-unchanged skip, R-3 hbDir injection,
// CRLF tolerance, corrective rows for pre-fix poisoned R-1 rows.
// Drafted by the API seat (QA separation); mechanically repaired by Max against
// the real module contract (proposal-*.md gate, sync evaluate, kind gate,
// subjectKey computation, validRow reflection requirement).
// All fixtures synthetic tmp roots; nothing pins the real repo. LOCAL-ONLY.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import {
  evaluate, readLedger, parseFrontmatter, loadUnacceptableFids,
  PROPOSALS_DIR,
} from '../scripts/verdict-ledger.mjs';

function sha12(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12); }
function fixtureRoot() { return mkdtempSync(join(tmpdir(), 'verdict-')); }
function fixtureHbDir() { return mkdtempSync(join(tmpdir(), 'verdict-hb-')); }
function writeProposal(root, file, content) {
  mkdirSync(join(root, PROPOSALS_DIR), { recursive: true });
  writeFileSync(join(root, PROPOSALS_DIR, file), content, 'utf8');
}
function writeLedger(root, rows) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(join(root, '.brain/verdict-ledger.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}
function readLedgerFile(root) {
  return readFileSync(join(root, '.brain/verdict-ledger.jsonl'), 'utf8')
    .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}
// Hand-seeded ledger row. subject MUST equal subjectKey(fm) of the matching
// proposal (evidence F-ids -> 'facts:F-xxxx'), or M5/R-4 comparisons miss.
function seededRow({ proposalId, contentSha, file, verdict, rulesFired, subject, decidedAt, reflection }) {
  return {
    verdict_id: `V-${proposalId}-${decidedAt.slice(0, 10)}`,
    proposal_id: proposalId,
    content_sha: contentSha,
    filepath: PROPOSALS_DIR + '/' + file,
    kind: 'relation-candidate',
    verdict,
    rules_fired: rulesFired,
    reflection: reflection || 'seeded test row',
    reflection_template_version: 'v1',
    basis: { evidence_files: [] },
    subject,
    decided_at: decidedAt,
  };
}
const prop = (fm, body = 'body') =>
  '---\n' + Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n') + `\n---\n${body}\n`;
const KIND = 'relation-candidate';

describe('R-1 canonical repair + M5 verdict-unchanged', () => {
  it('re-file under NEW filename -> reject:R-1 fires; later re-eval writes nothing new', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Test', evidence: 'F-0001' }, 'Body text');
    const id = 'P-' + sha12(content);

    // Day 1: A filed -> clean needs-more.
    writeProposal(root, 'proposal-a.md', content);
    const r1 = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(r1.ok, true);
    assert.equal(r1.evaluated, 1);
    assert.equal(r1.byVerdict['needs-more'], 1);
    let rows = readLedgerFile(root);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].proposal_id, id);
    assert.equal(rows[0].filepath, PROPOSALS_DIR + '/proposal-a.md');
    assert.equal(rows[0].verdict, 'needs-more');
    const verdictIdA = rows[0].verdict_id;

    // Day 2: same content re-filed as proposal-b.md -> R-1 fires.
    writeProposal(root, 'proposal-b.md', content);
    const r2 = evaluate({ root, limit: 10, now: '2025-01-02T12:00:00Z', hbDir });
    assert.equal(r2.evaluated, 1);
    assert.equal(r2.byVerdict.reject, 1);
    rows = readLedgerFile(root);
    assert.equal(rows.length, 2);
    const rowB = rows.find((x) => x.filepath === PROPOSALS_DIR + '/proposal-b.md');
    assert.equal(rowB.verdict, 'reject');
    assert.deepEqual(rowB.rules_fired, ['R-1']);
    // Reflection names the earlier verdict id; ledger_entries points at it.
    assert.ok(rowB.basis.ledger_entries.includes(verdictIdA));
    assert.match(rowB.reflection, /re-filing without new evidence/);
    assert.ok(rowB.reflection.includes(verdictIdA));

    // Day 3: re-evaluate both -> no R-1 re-fire, nothing new written.
    const r3 = evaluate({ root, limit: 10, now: '2025-01-03T12:00:00Z', hbDir });
    assert.equal(r3.evaluated, 0);
    assert.equal(r3.skipped, 2);
    rows = readLedgerFile(root);
    assert.equal(rows.length, 2, 'ledger row count unchanged');
    assert.equal(rows.filter((x) => x.rules_fired.includes('R-1')).length, 1);
  });

  it('canonical = first non-R-1 row in file order; A never R-1s against B\'s poisoned row', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Canon', evidence: 'F-0002' }, 'Body');
    const id = 'P-' + sha12(content);

    writeProposal(root, 'proposal-a.md', content);
    evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    writeProposal(root, 'proposal-b.md', content);
    evaluate({ root, limit: 10, now: '2025-01-02T12:00:00Z', hbDir });
    // Day 3: A must resolve against its OWN row (canonical), never B's R-1 row.
    const r3 = evaluate({ root, limit: 10, now: '2025-01-03T12:00:00Z', hbDir });
    assert.equal(r3.evaluated, 0);
    const rows = readLedgerFile(root);
    assert.equal(rows.length, 2);
    const rowA = rows.find((x) => x.filepath === PROPOSALS_DIR + '/proposal-a.md');
    const rowB = rows.find((x) => x.filepath === PROPOSALS_DIR + '/proposal-b.md');
    assert.equal(rowA.verdict, 'needs-more');
    assert.ok(!rowA.rules_fired.includes('R-1'));
    // B's poisoned row is unchanged: exactly one R-1 row in the ledger.
    assert.equal(rowB.verdict, 'reject');
    assert.deepEqual(rowB.rules_fired, ['R-1']);
    assert.equal(rows.filter((x) => x.rules_fired.includes('R-1')).length, 1);
    void id;
  });

  it('same-day collision: two identical files in one run -> exactly ONE row', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Dup', evidence: 'F-0003' }, 'Body');
    writeProposal(root, 'proposal-dup1.md', content);
    writeProposal(root, 'proposal-dup2.md', content);
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.evaluated, 1);
    assert.equal(res.skipped, 1);
    const rows = readLedgerFile(root);
    assert.equal(rows.length, 1);
    // Shared verdict id across the same-day collision.
    assert.equal(rows[0].verdict_id, 'V-P-' + sha12(content) + '-2025-01-01');
    assert.equal(rows[0].verdict, 'needs-more');
  });

  it('golden: earlier accept is never overturned by R-1 on re-evaluation', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Golden', run: '2025-01-01T10:00:00Z', evidence: 'F-0042' }, 'Good');
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    const subject = 'facts:F-0042';
    writeProposal(root, 'proposal-gold.md', content);
    // Seeded accept (R-4 style) + an independent corroborating sighting in-window.
    const corrId = 'P-' + sha12('corroborator');
    writeLedger(root, [
      seededRow({ proposalId, contentSha, file: 'proposal-gold.md', verdict: 'accept', rulesFired: ['R-4'], subject, decidedAt: '2025-01-01T10:00:00Z' }),
      seededRow({ proposalId: corrId, contentSha: sha12('corroborator'), file: 'proposal-corr.md', verdict: 'accept', rulesFired: ['R-4'], subject, decidedAt: '2025-01-01T11:00:00Z' }),
    ]);
    const res = evaluate({ root, limit: 10, now: '2025-01-02T12:00:00Z', hbDir });
    assert.equal(res.evaluated, 0);
    assert.equal(res.skipped, 1);
    const rows = readLedgerFile(root);
    assert.equal(rows.length, 2, 'no new row: accept reproduces, verdict-unchanged skips the write');
    assert.ok(!rows.some((x) => x.filepath === PROPOSALS_DIR + '/proposal-gold.md' && x.rules_fired.includes('R-1')),
      'no R-1 row for the gold file');
    const gold = rows.find((x) => x.filepath === PROPOSALS_DIR + '/proposal-gold.md');
    assert.equal(gold.verdict, 'accept');
  });
});

describe('R-2 staleness + M5 verdict-unchanged', () => {
  it('needs-more 31d old -> reject:R-2 with EXACTLY one new row', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Stale', run: '2025-01-01T10:00:00Z', evidence: 'F-0001' }, 'Old');
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    writeProposal(root, 'proposal-stale.md', content);
    writeLedger(root, [
      seededRow({ proposalId, contentSha, file: 'proposal-stale.md', verdict: 'needs-more', rulesFired: [], subject: 'facts:F-0001', decidedAt: '2025-01-01T10:00:00Z' }),
    ]);
    const res = evaluate({ root, limit: 10, now: '2025-02-01T12:00:00Z', hbDir });
    assert.equal(res.evaluated, 1);
    assert.equal(res.byVerdict.reject, 1);
    const rows = readLedgerFile(root);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1].rules_fired, ['R-2']);
    assert.equal(rows[1].verdict, 'reject');
    assert.equal(rows[1].basis.rule_inputs.age_days, 31);
  });

  it('day-32 re-run -> verdict-unchanged skip, zero new rows', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Stale', run: '2025-01-01T10:00:00Z', evidence: 'F-0001' }, 'Old');
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    writeProposal(root, 'proposal-stale.md', content);
    writeLedger(root, [
      seededRow({ proposalId, contentSha, file: 'proposal-stale.md', verdict: 'needs-more', rulesFired: [], subject: 'facts:F-0001', decidedAt: '2025-01-01T10:00:00Z' }),
    ]);
    evaluate({ root, limit: 10, now: '2025-02-01T12:00:00Z', hbDir }); // writes reject:R-2
    const res = evaluate({ root, limit: 10, now: '2025-02-02T12:00:00Z', hbDir });
    assert.equal(res.evaluated, 0);
    assert.equal(res.skipped, 1);
    assert.equal(readLedgerFile(root).length, 2, 'no new row on verdict-unchanged');
  });

  it('accept + corroboration at day 40 -> no new row, no R-1', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Old Accept', run: '2025-02-09T10:00:00Z', evidence: 'F-0043' }, 'Good');
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    const subject = 'facts:F-0043';
    writeProposal(root, 'proposal-old-accept.md', content);
    const corrId = 'P-' + sha12('corroborator-40');
    writeLedger(root, [
      seededRow({ proposalId, contentSha, file: 'proposal-old-accept.md', verdict: 'accept', rulesFired: ['R-4'], subject, decidedAt: '2025-02-09T10:00:00Z' }),
      seededRow({ proposalId: corrId, contentSha: sha12('corroborator-40'), file: 'proposal-corr40.md', verdict: 'accept', rulesFired: ['R-4'], subject, decidedAt: '2025-02-09T12:00:00Z' }),
    ]);
    const res = evaluate({ root, limit: 10, now: '2025-02-10T12:00:00Z', hbDir });
    assert.equal(res.evaluated, 0);
    assert.equal(res.skipped, 1);
    const rows = readLedgerFile(root);
    assert.equal(rows.length, 2, 'no new row for an unchanged accept');
    assert.ok(!rows.some((x) => x.rules_fired.includes('R-1')));
  });
});

describe('R-3 via hbDir injection', () => {
  it('UNACCEPTABLE fid in hbDir requirements -> reject:R-3; evidence_files carries the resolved path', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const reqPath = join(hbDir, 'requirements.md');
    writeFileSync(reqPath, '# heartbeat requirements\nUNACCEPTABLE: F-0042 contradicts earlier capture\n', 'utf8');
    writeProposal(root, 'proposal-c.md', prop({ kind: KIND, subject: 'Bad', evidence: 'F-0042 some text' }, 'Body'));
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.byVerdict.reject, 1);
    const rows = readLedger({ root }).rows;
    assert.deepEqual(rows[0].rules_fired, ['R-3']);
    assert.ok(rows[0].basis.evidence_files.includes(reqPath));
  });

  it('absent requirements file -> R-3 cleanly silent (no crash, no INPUT_CORRUPT)', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir(); // no requirements.md written
    writeProposal(root, 'proposal-ok.md', prop({ kind: KIND, subject: 'Fine', evidence: 'F-0001' }, 'Body'));
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.ok, true);
    assert.equal(res.evaluated, 1);
    const rows = readLedger({ root }).rows;
    assert.ok(!rows[0].rules_fired.includes('R-3'));
    assert.equal(rows[0].verdict, 'needs-more');
  });
});

describe('loadUnacceptableFids', () => {
  it('returns a Set of F-ids from UNACCEPTABLE lines', () => {
    const hbDir = fixtureHbDir();
    writeFileSync(join(hbDir, 'requirements.md'),
      '# reqs\nUNACCEPTABLE: F-0001 violates core\nsome other line\nUNACCEPTABLE: F-0002 and F-0003 clash\n', 'utf8');
    const out = loadUnacceptableFids({ hbDir });
    assert.ok(out instanceof Set);
    assert.ok(out.has('F-0001') && out.has('F-0002') && out.has('F-0003'));
    assert.equal(out.size, 3);
  });

  it('strips a trailing \\r per line', () => {
    const hbDir = fixtureHbDir();
    writeFileSync(join(hbDir, 'requirements.md'), 'UNACCEPTABLE: F-0777 bad\r\n', 'utf8');
    const out = loadUnacceptableFids({ hbDir });
    assert.ok(out.has('F-0777'));
  });

  it('absent requirements file -> { ok:false, code:"INPUT_CORRUPT" }', () => {
    const hbDir = fixtureHbDir();
    const out = loadUnacceptableFids({ hbDir });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'INPUT_CORRUPT');
  });
});

describe('CRLF tolerance', () => {
  it('CRLF proposal parses frontmatter and computes a verdict (no INPUT_CORRUPT)', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = '---\r\nkind: relation-candidate\r\nsubject: CRLF Test\r\nevidence: F-0001\r\n---\r\nBody line\r\n';
    writeProposal(root, 'proposal-crlf.md', content);
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.ok, true);
    assert.equal(res.evaluated, 1);
    assert.equal(res.byVerdict['needs-more'], 1);
    const parsed = parseFrontmatter(content, 'proposal-crlf.md');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.fm.subject, 'CRLF Test');
  });

  it('genuinely malformed line still -> INPUT_CORRUPT, zero writes', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = '---\r\nkind: relation-candidate\r\nsubject: Bad\r\nno-colon-here\r\n---\r\nBody\r\n';
    writeProposal(root, 'proposal-bad-crlf.md', content);
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INPUT_CORRUPT');
    assert.equal(existsSync(join(root, '.brain/verdict-ledger.jsonl')), false);
  });

  it('CRLF ledger line parses (trailing \\r is JSON whitespace)', () => {
    const root = fixtureRoot();
    const content = prop({ kind: KIND, subject: 'CRLFLedger', evidence: 'F-0001' }, 'Body');
    const proposalId = 'P-' + sha12(content);
    const row = seededRow({ proposalId, contentSha: sha12(content), file: 'proposal-x.md', verdict: 'needs-more', rulesFired: [], subject: 'facts:F-0001', decidedAt: '2025-01-01T10:00:00Z' });
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain/verdict-ledger.jsonl'), JSON.stringify(row) + '\r\n', 'utf8');
    const ledger = readLedger({ root });
    assert.equal(ledger.ok, true);
    assert.equal(ledger.rows.length, 1);
    assert.equal(ledger.rows[0].proposal_id, proposalId);
  });

  it('CRLF UNACCEPTABLE line in requirements fires R-3', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    writeFileSync(join(hbDir, 'requirements.md'), 'UNACCEPTABLE: F-0777 bad\r\n', 'utf8');
    writeProposal(root, 'proposal-crlf3.md', prop({ kind: KIND, subject: 'CRLF3', evidence: 'F-0777' }, 'Body'));
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.byVerdict.reject, 1);
    assert.deepEqual(readLedger({ root }).rows[0].rules_fired, ['R-3']);
  });
});

describe('corrective rows (pre-fix poisoned R-1)', () => {
  it('poisoned reject:R-1 newest -> exactly ONE corrective row; same-day re-run adds nothing', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Poisoned', evidence: 'F-0001' }, 'Content');
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    writeProposal(root, 'proposal-poisoned.md', content);
    writeLedger(root, [
      seededRow({ proposalId, contentSha, file: 'proposal-poisoned.md', verdict: 'reject', rulesFired: ['R-1'], subject: 'facts:F-0001', decidedAt: '2024-12-31T10:00:00Z', reflection: 'poisoned pre-fix row' }),
    ]);
    const r1 = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(r1.evaluated, 1);
    let rows = readLedgerFile(root);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].verdict, 'needs-more');
    assert.deepEqual(rows[1].rules_fired, []);
    // Second run same day: idempotent, nothing new.
    const r2 = evaluate({ root, limit: 10, now: '2025-01-01T13:00:00Z', hbDir });
    assert.equal(r2.evaluated, 0);
    assert.equal(r2.skipped, 1);
    rows = readLedgerFile(root);
    assert.equal(rows.length, 2, 'no new row on re-run');
  });

  it('accept then poisoned rows -> canonical is the accept; one corrective row, no R-1 fired', () => {
    const root = fixtureRoot();
    const hbDir = fixtureHbDir();
    const content = prop({ kind: KIND, subject: 'Double', evidence: 'F-0001' }, 'Content');
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    const subject = 'facts:F-0001';
    writeProposal(root, 'proposal-double.md', content);
    writeLedger(root, [
      seededRow({ proposalId, contentSha, file: 'proposal-double.md', verdict: 'accept', rulesFired: [], subject, decidedAt: '2024-12-30T10:00:00Z' }),
      seededRow({ proposalId, contentSha, file: 'proposal-double.md', verdict: 'reject', rulesFired: ['R-1'], subject, decidedAt: '2024-12-31T10:00:00Z', reflection: 'poisoned pre-fix row' }),
    ]);
    const res = evaluate({ root, limit: 10, now: '2025-01-01T12:00:00Z', hbDir });
    assert.equal(res.evaluated, 1);
    const rows = readLedgerFile(root);
    assert.equal(rows.length, 3, 'exactly one corrective row (verdict differs from poisoned row)');
    assert.equal(rows[2].verdict, 'needs-more');
    assert.deepEqual(rows[2].rules_fired, []);
    // The only R-1 row in the ledger is the pre-existing poisoned one.
    const r1rows = rows.filter((x) => x.rules_fired.includes('R-1'));
    assert.equal(r1rows.length, 1);
    assert.equal(r1rows[0].decided_at, '2024-12-31T10:00:00Z');
  });
});
