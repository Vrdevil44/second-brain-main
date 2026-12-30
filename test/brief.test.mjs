// Tests for scripts/brief.mjs. node --test test/brief.test.mjs
// Runs against a temp BRAIN_ROOT with a fixed BRAIN_NOW; never calls gh (--no-gh / BRIEF_ISSUES_JSON fixture).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BRIEF = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'brief.mjs');
const NOW = '2026-10-04T12:00:00Z'; // 05:00 PDT

let root;
const w = (rel, t) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), t); };
const run = (args = [], env = {}) => spawnSync('node', [BRIEF, '--no-gh', ...args], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root, BRAIN_NOW: NOW, ...env } });

const env = (id, at, text) => `---\nid: ${id}\ncaptured_at: ${at}\nsource: shortcut\n---\n> ${text}\n`;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-'));
  w('knowledge/person-father.md', '---\nid: person-father\ntitle: Father\ntags: [person, family]\n---\n');
  w('knowledge/topic-money.md', '---\nid: topic-money\ntitle: Money\ntags: [money, finance]\n---\n');
  w('knowledge/topic-health.md', '---\nid: topic-health\ntitle: Health\ntags: [health]\n---\n');
  w('core/now.md', [
    '# now', '',
    '- **Money:** card debt ≈$5,424 (WS $4,333). Pay before Oct 6.',
    '- **Health:** itraconazole daily; gym 4x/week.',
    '- **Car:** Cartech on-site Fri Oct 9 ~3:45 PM PT. Bring papers.',
    '- **Dream brain:** Round 2 drafted. Next is Week 7.',
    '- **Family:** call dad about the visit.',
  ].join('\n'));
  w('core/hot.md', '# hot\n\n- WS Visa statement closes **Oct 6** — pay $1,157 before closing.\n- Calendar demo Oct 20.\n');
  w('daily-dump/2026-10-03.md', env('A1', '2026-10-03T20:00:00Z', 'Remember to wire my father 500 dollars') + env('A2', '2026-10-04T03:00:00Z', 'Idea: voice capture shortcut should confirm with a haptic'));
  w('daily-dump/2026-10-04.md', env('A2', '2026-10-04T03:00:00Z', 'Idea: voice capture shortcut should confirm with a haptic') + env('A3', '2026-10-04T05:00:00Z', 'Gym: bench 80 kg felt easy'));
  w('inbox/2026-10-03-0900-muse-debt-plan.md', '---\ntarget: topic-money\n---\nrecorded:2026-10-03 | Amex $1,091 gone | src:muse\n');
  w('inbox/2026-10-04-0100-muse-shortcut-idea.md', '---\ntarget: topic-shortcuts\n---\nrecorded:2026-10-04 | Haptic confirm | src:muse\n');
  w('.brain/last-merge.json', JSON.stringify({ at: '2026-10-04T08:00:00Z', merged: 2, rejected: 0, duplicates: 0, ids: [] }));
});
after(() => rmSync(root, { recursive: true, force: true }));

describe('brief.mjs', () => {
  test('dry-run is default, exits 0, <=250 words', () => {
    const r = run();
    assert.equal(r.status, 0);
    const body = r.stdout;
    assert.ok(body.startsWith('Morning brief — 2026-10-04'));
    const n = body.replace(/[—–\-•*#`]+/g, ' ').split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x)).length;
    assert.ok(n <= 250, `words=${n}`);
  });

  test('PRIVACY (acceptance 21): sensitive content never appears, only counts + pointers', () => {
    const r = run();
    const j = run(['--json']).stdout;
    for (const out of [r.stdout, j]) {
      for (const leak of ['5,424', '4,333', '1,157', '1,091', '500 dollars', 'itraconazole', 'bench', '80 kg', 'wire my father', 'call dad', 'statement closes', 'Amex']) {
        assert.ok(!out.includes(leak), `leaked: ${leak}`);
      }
    }
    assert.match(r.stdout, /personal items?/);
    assert.match(r.stdout, /see knowledge\/topic-money\.md/);
    assert.match(r.stdout, /knowledge\/person-father\.md/);
    assert.match(r.stdout, /knowledge\/topic-health\.md/);
  });

  test('non-sensitive items are shown; captures dedupe across the two dump files', () => {
    const r = run().stdout;
    assert.match(r, /Overnight captures \(3\)/); // A1, A2, A3 (A2 appears in both files)
    assert.match(r, /voice capture shortcut/);
    assert.match(r, /Car: Cartech on-site Fri Oct 9/);
    assert.match(r, /Dream brain: Round 2 drafted/);
    assert.match(r, /topic-shortcuts \(2026-10-04\)/);
  });

  test('pending proposals: sensitive proposal counted, target hidden', () => {
    const r = run().stdout;
    assert.match(r, /Pending proposals \(2\)/);
    assert.ok(!r.includes('debt-plan'));
    assert.match(r, /1 personal proposal/);
    assert.match(r, /Last merge: 2 merged, 0 rejected/);
  });

  test('attention: sensitive deadline within 3 days is a pointer, not content', () => {
    const j = JSON.parse(run(['--json']).stdout);
    assert.equal(j.attention.kind, 'stale-inbox'); // oldest pending is 2026-10-03, which outranks hot.md
    assert.ok(!/\$|Oct 6/.test(j.attention.text));
  });

  test('attention: hot.md sensitive item -> pointer only', () => {
    rmSync(join(root, 'inbox', '2026-10-03-0900-muse-debt-plan.md'));
    const j = JSON.parse(run(['--json']).stdout);
    assert.equal(j.attention.kind, 'hot-sensitive');
    assert.match(j.attention.text, /see core\/hot\.md/);
    assert.ok(!/\$|1,157/.test(j.attention.text));
  });

  test('attention: open alarm issue wins; stuck capture issues reported', () => {
    w('issues.json', JSON.stringify([{ number: 7, title: 'ALARM: nightly consolidation has not reported in over 30h', labels: [{ name: 'alarm' }] }, { number: 8, title: 'raw capture text $999', labels: [{ name: 'capture' }] }, { number: 3, title: 'Daily briefing', labels: [{ name: 'briefing' }] }]));
    const r = spawnSync('node', [BRIEF, '--json'], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root, BRAIN_NOW: NOW, BRIEF_ISSUES_JSON: join(root, 'issues.json') } });
    const j = JSON.parse(r.stdout);
    assert.equal(j.attention.kind, 'alarm');
    assert.equal(j.open_issues, 2); // briefing issue excluded
    assert.ok(!r.stdout.includes('$999'), 'raw issue titles other than alarms must not be echoed');
  });

  test('empty repo: no crash, valid output', () => {
    const empty = mkdtempSync(join(tmpdir(), 'brief-empty-'));
    const r = spawnSync('node', [BRIEF, '--no-gh'], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: empty, BRAIN_NOW: NOW } });
    rmSync(empty, { recursive: true, force: true });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Overnight captures \(0\)/);
    assert.match(r.stdout, /Nothing urgent/);
  });

  test('word cap holds under many captures and proposals', () => {
    let many = ''; for (let i = 0; i < 40; i++) many += env(`B${i}`, '2026-10-04T04:00:00Z', `Idea number ${i} about a long rambling thing that keeps going and going for quite a while`);
    w('daily-dump/2026-10-04.md', many);
    const j = JSON.parse(run(['--json']).stdout);
    assert.ok(j.words <= 250, `words=${j.words}`);
    assert.equal(j.captures.total, 42); // 40 new + A1,A2 on 2026-10-03
  });

  test('--post and --dry-run together is a usage error', () => {
    const r = run(['--post', '--dry-run']);
    assert.equal(r.status, 2);
  });
});
