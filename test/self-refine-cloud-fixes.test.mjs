// self-refine-cloud-fixes.test.mjs — KP3 cloud-findings fix (M2/M3):
// a ledgered original with an unchanged file no longer takes the "inherit R-1"
// branch, and buildSnapshot carries the hbDir-injected unacceptable fids.
// Drafted by the API seat (QA separation); mechanically repaired by Max.
// LOCAL-ONLY.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import { buildSnapshot } from '../scripts/self-refine-pass.mjs';
import { evaluateOne, loadUnacceptableFids } from '../scripts/verdict-ledger.mjs';

function sha12(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12); }
const PROPOSALS_DIR = 'inbox/proposals';

describe('self-refine M2: ledgered original no longer inherits R-1', () => {
  it('original with unchanged file -> evaluateOne does not fire R-1; snapshot carries hbDir fids', () => {
    const root = mkdtempSync(join(tmpdir(), 'refine-'));
    const hbDir = mkdtempSync(join(tmpdir(), 'refine-hb-'));
    const content = '---\nkind: relation-candidate\nsubject: Original\nevidence: F-0001\n---\nGood proposal\n';
    const proposalId = 'P-' + sha12(content);
    const contentSha = sha12(content);
    mkdirSync(join(root, PROPOSALS_DIR), { recursive: true });
    writeFileSync(join(root, PROPOSALS_DIR, 'proposal-original.md'), content, 'utf8');
    // Ledgered accept row for the SAME file+content.
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain/verdict-ledger.jsonl'), JSON.stringify({
      verdict_id: `V-${proposalId}-2025-01-01`,
      proposal_id: proposalId,
      content_sha: contentSha,
      filepath: PROPOSALS_DIR + '/proposal-original.md',
      kind: 'relation-candidate',
      verdict: 'accept',
      rules_fired: [],
      reflection: 'seeded accept row',
      reflection_template_version: 'v1',
      basis: { evidence_files: [] },
      subject: 'facts:F-0001',
      decided_at: '2025-01-01T10:00:00Z',
    }) + '\n', 'utf8');
    // hbDir requirements with one UNACCEPTABLE fid.
    writeFileSync(join(hbDir, 'requirements.md'), 'UNACCEPTABLE: F-9999 hard constraint\n', 'utf8');

    const unacceptable = loadUnacceptableFids({ hbDir });
    assert.ok(unacceptable instanceof Set);
    assert.ok(unacceptable.has('F-9999'));

    const snapshot = buildSnapshot({ root, nowMs: Date.parse('2025-01-02T12:00:00Z'), hbDir });
    assert.ok(snapshot.unacceptableFids instanceof Set);
    assert.ok(snapshot.unacceptableFids.has('F-9999'), 'snapshot carries the hbDir-injected fids');

    // The "inherit R-1" branch keys off evaluateOne on the original: post-fix
    // the original matches only its OWN row (same filepath) -> R-1 must not fire.
    const proposal = {
      file: 'proposal-original.md', proposalId, contentSha,
      subject: 'facts:F-0001', text: content,
      fm: { kind: 'relation-candidate', subject: 'Original', evidence: 'F-0001' },
    };
    const one = evaluateOne({ proposal, ledgerRows: snapshot.ledgerRows, unacceptableFids: snapshot.unacceptableFids, nowMs: snapshot.nowMs, root, peers: [] });
    assert.ok(!one.rules_fired.includes('R-1'), 'ledgered original with unchanged file must not fire R-1');
  });
});
