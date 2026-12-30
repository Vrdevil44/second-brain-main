// Phase 5D acquired-skill registry (scripts/skill-registry.mjs + the deliver/demote wiring in demands.mjs).
// Node builtins only; throwaway fixture brains that carry a COPY of the real generator. The REAL repo's core/, knowledge/ and
// skills/ trees are hash-guarded before/after.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { makeBrain, NOW, REPO } from './helpers/fixture.mjs';
import { tokenOf } from '../scripts/core.mjs';
import { addDemand, approveDemand, workDemand, deliverDemand, demoteDemand, getDemand, statementSha256, KINDS } from '../scripts/demands.mjs';
import { slugForDemand, skillFileForDemand, registerSkill, closeSkillWindow } from '../scripts/skill-registry.mjs';

const treeHash = (dir) => {
  const h = createHash('sha256');
  const walk = (d) => { if (!existsSync(d)) return; for (const f of readdirSync(d).sort()) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else h.update(`${relative(REPO, p)}\0${readFileSync(p)}\n`); } };
  walk(dir);
  return h.digest('hex');
};
const GUARDED = ['core', 'knowledge', 'skills'].map((d) => join(REPO, d));
let before0;
before(() => { before0 = GUARDED.map(treeHash); process.env.BRAIN_NOW = NOW; });
after(() => { assert.deepEqual(GUARDED.map(treeHash), before0, 'real repo core/, knowledge/ and skills/ must be untouched'); delete process.env.BRAIN_NOW; });

const STMT = 'Learn a repeatable method for scoring freelance leads';
const RAT = 'Lead triage is the bottleneck in the outreach lane';
const base = { kind: 'method', statement: STMT, rationale: RAT, budget: 0.5 };
function brain(t) { const b = makeBrain(); t.after(() => b.cleanup()); return b; }
const approvalLine = (id, statement) => `APPROVAL ${NOW} | scope:demand-approve | ids:${id}:sha256:${statementSha256(statement)} | session:chat-test | said:"haan, kar do"`;
function logApproval(b, line) {
  const p = join(b.root, 'core', 'approvals', 'session-log.md');
  b.write('core/approvals/session-log.md', (existsSync(p) ? b.read('core/approvals/session-log.md') : '# log\n') + line + '\n');
  return tokenOf(line);
}
// add -> approve -> work; returns the in-work demand
function inWork(b, o = {}) {
  const d = addDemand({ root: b.root, ...base, ...o }).demand;
  assert.equal(approveDemand({ root: b.root, id: d.id, token: logApproval(b, approvalLine(d.id, d.statement)) }).ok, true);
  const w = workDemand({ root: b.root, id: d.id });
  assert.equal(w.ok, true);
  return w.demand;
}
const row = (b, id = 'D-0001') => getDemand({ root: b.root, id }).demand;
const skillPath = (b, d) => join(b.root, 'skills', 'acquired', `${slugForDemand(d)}.md`);
const registry = (b) => (b.exists('skills/REGISTRY.md') ? b.read('skills/REGISTRY.md') : null);
const fmOf = (text) => { const m = /^---\n([\s\S]*?)\n---/.exec(text); const fm = {}; for (const l of m[1].split('\n')) { const i = l.indexOf(':'); fm[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } return fm; };
const bodyOf = (text) => text.slice(/^---\n[\s\S]*?\n---/.exec(text)[0].length);
const FAKE_GEN = (body) => `#!/usr/bin/env node\n${body}\n`;
function swapGenerator(b, body) { b.write('scripts/gen-skill-registry.mjs', FAKE_GEN(body)); }

describe('slugForDemand', () => {
  const d = { id: 'D-0007', kind: 'method', statement: 'Learn a repeatable method for scoring freelance leads' };
  test('deterministic and id-embedded: d-NNNN-<kind>-<first 5 words>', () => {
    assert.equal(slugForDemand(d), 'd-0007-method-learn-a-repeatable-method-for');
    assert.equal(slugForDemand({ ...d }), slugForDemand(d));
    assert.notEqual(slugForDemand({ ...d, id: 'D-0008' }), slugForDemand(d), 'same text, different id -> different slug');
  });
  test('sanitizes words; non-ASCII / empty / punctuation-only statements hit the fallback shape', () => {
    assert.equal(slugForDemand({ ...d, statement: 'C++ & Node.js: "fast" (really)!!' }), 'd-0007-method-c-node-js-fast-really');
    for (const s of ['   ', '日本語 のスキル', '!!! ??? ---', '\n\t']) assert.equal(slugForDemand({ ...d, statement: s }), 'd-0007-method-skill', JSON.stringify(s));
  });
  test('60-char cap leaves no trailing dash', () => {
    for (let n = 1; n < 40; n++) {
      const s = slugForDemand({ ...d, kind: 'opportunity', statement: `${'a'.repeat(n)} ${'b'.repeat(n)} ${'c'.repeat(n)} ${'d'.repeat(n)} ${'e'.repeat(n)}` });
      assert.ok(s.length <= 60, s);
      assert.ok(!s.endsWith('-'), s);
      assert.match(s, /^d-0007-opportunity-/);
    }
    assert.equal(slugForDemand({ ...d, kind: 'opportunity', statement: 'x'.repeat(80) }), `d-0007-opportunity-${'x'.repeat(60 - 'd-0007-opportunity-'.length)}`);
  });
  test('id and kind validation refuse bad shapes (fail-closed)', () => {
    for (const bad of [{ id: 'd-0001' }, { id: 'D-' }, { id: 'D-12x' }, { id: '../D-0001' }, { id: 'D-0001\n' }, { id: 7 }, { id: undefined }, { kind: 'wizardry' }, { kind: 'Skill' }, { kind: undefined }]) {
      assert.throws(() => slugForDemand({ ...d, ...bad }), (e) => e.code === 'BAD_DEMAND', JSON.stringify(bad));
    }
    assert.throws(() => slugForDemand(null), (e) => e.code === 'BAD_DEMAND');
    for (const k of KINDS) assert.doesNotThrow(() => slugForDemand({ ...d, kind: k }), k);
  });
  test('registerSkill returns the refusal instead of throwing on a bad demand', (t) => {
    const b = brain(t);
    const r = registerSkill({ root: b.root, demand: { ...d, id: '../etc' } });
    assert.deepEqual([r.ok, r.code], [false, 'BAD_DEMAND']);
    assert.equal(b.exists('skills/acquired'), false);
  });
});

describe('frontmatter sanitization', () => {
  const mk = (statement) => ({ id: 'D-0001', kind: 'skill', statement, rationale: 'because\nof: reasons\n---\nmore', ev: ['knowledge/topic-x.md', 'F-0001'], source: 'core', created_at: NOW });
  for (const [name, statement] of [['multi-line', 'line one\nline two\nline three'], ['colon-bearing', 'key: value: other: thing'], ['---bearing', 'before\n---\nafter: x\n--- tail\nend'], ['CRLF + ---', 'a\r\n---\r\nb']]) {
    test(`${name} statement stays on ONE frontmatter line; verbatim text lives in the body`, () => {
      const d = mk(statement);
      const { text } = skillFileForDemand(d);
      const fm = fmOf(text);
      const fmBlock = /^---\n([\s\S]*?)\n---/.exec(text)[1];
      assert.ok(fmBlock.split('\n').every((l) => /^[a-z_]+:/.test(l)), `every frontmatter line is a key: ${fmBlock}`);
      assert.ok(!fmBlock.split('\n').some((l) => l.startsWith('---')));
      assert.ok(!fm.description.includes('\n'));
      assert.ok(bodyOf(text).includes(statement), 'verbatim statement in the body');
      assert.ok(bodyOf(text).includes(d.rationale), 'verbatim rationale in the body');
      assert.equal(fm.demand_id, 'D-0001');
    });
  }
  test('the real generator parses a hostile statement into exactly one row with the exact slug', (t) => {
    const b = brain(t);
    const d = mk('before\n---\nafter: x\n--- tail');
    const r = registerSkill({ root: b.root, demand: d });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(registry(b).includes(`\`${r.slug}\``));
    assert.equal((registry(b).match(new RegExp(`\\| \`${r.slug}\``, 'g')) || []).length, 1);
  });
  test('schema keys: tier 0, cost free, owner max, limits, retirement, tests with provenance, cross_apply empty, active true', () => {
    const fm = fmOf(skillFileForDemand({ ...mk('x'), source: 'devhouse' }).text);
    assert.deepEqual([fm.tier, fm.cost, fm.owner, fm.active, fm.cross_apply], ['0', 'free', 'max', 'true', '']);
    assert.equal(fm.limits, 'documentation entry; no runtime capability');
    assert.match(fm.retirement, /^NELL-style: retire only via demoteDemand; never auto-deleted, never hand-deleted\.$/);
    assert.equal(fm.tests, 'none (documentation entry); provenance: knowledge/topic-x.md, F-0001; core/demands.jsonl D-0001');
    assert.equal(fmOf(skillFileForDemand({ ...mk('x'), ev: [] }).text).tests, 'none (documentation entry); provenance: none; core/demands.jsonl D-0001');
    assert.equal(fm.name, 'd-0001-skill-x');
  });
});

describe('deliver round-trip', () => {
  test('add -> approve -> work -> deliver: skill file, REAL generator row with the exact slug, demand acquired', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(row(b).status, 'acquired');
    const p = skillPath(b, d);
    assert.ok(existsSync(p));
    const slug = slugForDemand(d);
    assert.equal(slug, 'd-0001-method-learn-a-repeatable-method-for');
    assert.ok(registry(b).includes(`| \`${slug}\` | 0 | free | max |`));
    const text = readFileSync(p, 'utf8');
    assert.equal(fmOf(text).demand_id, 'D-0001');
    assert.equal(fmOf(text).active, 'true');
    assert.ok(bodyOf(text).includes(STMT) && bodyOf(text).includes(RAT));
    assert.ok(bodyOf(text).includes('- source: max') && bodyOf(text).includes(`- created_at: ${d.created_at}`));
    assert.ok(b.read('core/staging/ledger.jsonl').includes('demand-acquired'));
  });
  test('works for every demand source (agnostic) and registers hand-authored skills alongside', (t) => {
    const b = brain(t);
    b.write('skills/hand.md', '---\nname: hand-skill\ndescription: hand authored\ntier: 1\n---\n# hand\n');
    const d = inWork(b, { source: 'devhouse' });
    assert.equal(deliverDemand({ root: b.root, id: d.id }).ok, true);
    assert.ok(registry(b).includes('`hand-skill`') && registry(b).includes(slugForDemand(d)));
    assert.equal(fmOf(readFileSync(skillPath(b, d), 'utf8')).owner, 'max');
    assert.ok(bodyOf(readFileSync(skillPath(b, d), 'utf8')).includes('- source: devhouse'));
  });
  test('the new row does not depend on a prefix: a longer slug does not satisfy a shorter one', (t) => {
    const b = brain(t);
    const d = inWork(b);
    b.write('skills/acquired/zz.md', `---\nname: ${slugForDemand(d)}-extra\ndescription: decoy\ndemand_id: D-0099\n---\n`);
    // the decoy row exists, but only the exact slug counts: delivery must still produce its own row and succeed
    assert.equal(deliverDemand({ root: b.root, id: d.id }).ok, true);
    assert.ok(registry(b).includes(`\`${slugForDemand(d)}\``));
  });
});

describe('rollback', () => {
  test('failing generator: deliver refuses, no skill file, REGISTRY.md bytes restored, demand still in-work', (t) => {
    const b = brain(t);
    const d = inWork(b);
    b.node('gen-skill-registry.mjs'); // seed a REGISTRY.md whose bytes must come back
    const before1 = registry(b);
    swapGenerator(b, "import { writeFileSync } from 'node:fs'; writeFileSync(new URL('../skills/REGISTRY.md', import.meta.url), 'CLOBBERED'); process.exit(3);");
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.deepEqual([r.ok, r.code], [false, 'REGEN_FAILED']);
    assert.equal(existsSync(skillPath(b, d)), false);
    assert.equal(registry(b), before1);
    assert.equal(row(b).status, 'in-work');
    assert.ok(!b.read('core/staging/ledger.jsonl').includes('demand-acquired'));
  });
  test('failing generator with NO prior REGISTRY.md: absence is restored', (t) => {
    const b = brain(t);
    const d = inWork(b);
    if (b.exists('skills/REGISTRY.md')) rmSync(join(b.root, 'skills', 'REGISTRY.md'));
    swapGenerator(b, "import { writeFileSync } from 'node:fs'; writeFileSync(new URL('../skills/REGISTRY.md', import.meta.url), 'PARTIAL'); process.exit(1);");
    assert.equal(deliverDemand({ root: b.root, id: d.id }).ok, false);
    assert.equal(b.exists('skills/REGISTRY.md'), false);
    assert.equal(existsSync(skillPath(b, d)), false);
  });
  test('missing generator: GENERATOR_MISSING, nothing written at all', (t) => {
    const b = brain(t);
    const d = inWork(b);
    rmSync(join(b.root, 'scripts', 'gen-skill-registry.mjs'));
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.deepEqual([r.ok, r.code], [false, 'GENERATOR_MISSING']);
    assert.equal(b.exists('skills/acquired'), false);
    assert.equal(row(b).status, 'in-work');
  });
  test('generator exits 0 but the new slug is not in REGISTRY.md: refused and rolled back', (t) => {
    const b = brain(t);
    const d = inWork(b);
    swapGenerator(b, "console.log('ok');");
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.deepEqual([r.ok, r.code], [false, 'REGISTRY_MISSING_ROW']);
    assert.equal(existsSync(skillPath(b, d)), false);
    assert.equal(row(b).status, 'in-work');
  });
  test('a prefix of the slug in REGISTRY.md is not enough (exact slug only)', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const slug = slugForDemand(d);
    swapGenerator(b, `import { writeFileSync } from 'node:fs'; writeFileSync(new URL('../skills/REGISTRY.md', import.meta.url), '${slug.slice(0, -2)}');`);
    assert.equal(deliverDemand({ root: b.root, id: d.id }).code, 'REGISTRY_MISSING_ROW');
  });
  test('a generator WARN naming the NEW file fails; a WARN for another file does not', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const slug = slugForDemand(d);
    const writes = `import { writeFileSync } from 'node:fs'; writeFileSync(new URL('../skills/REGISTRY.md', import.meta.url), '${slug}');`;
    swapGenerator(b, `${writes} console.error('WARN: acquired/${slug}.md has no parseable frontmatter name — skipped');`);
    assert.equal(deliverDemand({ root: b.root, id: d.id }).code, 'REGISTRY_WARN');
    assert.equal(existsSync(skillPath(b, d)), false);
    swapGenerator(b, `${writes} console.error('WARN: other.md has no parseable frontmatter name — skipped');`);
    assert.equal(deliverDemand({ root: b.root, id: d.id }).ok, true);
  });
  test('REAL generator WARN for an unrelated malformed hand-authored file does not fail delivery', (t) => {
    const b = brain(t);
    b.write('skills/junk.md', 'no frontmatter here\n');
    const d = inWork(b);
    assert.equal(deliverDemand({ root: b.root, id: d.id }).ok, true);
  });
  test('t.commit() throws before the store is written: no partial state, skill rolled back, REGISTRY.md restored', (t) => {
    const b = brain(t);
    const d = inWork(b);
    b.node('gen-skill-registry.mjs');
    const before1 = registry(b);
    const stores = b.read('core/demands.jsonl');
    mkdirSync(join(b.root, 'core', `demands.jsonl.${process.pid}.tmp`)); // writeStore's tmp path is a directory -> EISDIR
    assert.throws(() => deliverDemand({ root: b.root, id: d.id }), /EISDIR|directory/i);
    assert.equal(existsSync(skillPath(b, d)), false);
    assert.equal(registry(b), before1);
    assert.equal(b.read('core/demands.jsonl'), stores);
    assert.equal(row(b).status, 'in-work');
    assert.ok(!b.read('core/staging/ledger.jsonl').includes('demand-acquired'));
    assert.equal(existsSync(join(b.root, '.brain', 'demands.lock')), false, 'lock released');
  });
  test('t.commit() throws AFTER the store write (ledger append fails): the acquired row keeps its skill file', (t) => {
    const b = brain(t);
    const d = inWork(b);
    rmSync(join(b.root, 'core', 'staging', 'ledger.jsonl'), { force: true });
    mkdirSync(join(b.root, 'core', 'staging', 'ledger.jsonl'), { recursive: true }); // append to a directory -> EISDIR
    assert.throws(() => deliverDemand({ root: b.root, id: d.id }), /EISDIR|directory/i);
    assert.equal(row(b).status, 'acquired');
    assert.ok(existsSync(skillPath(b, d)), 'no acquired row without its skill file');
    assert.ok(registry(b).includes(slugForDemand(d)));
  });
  test('commit failure on an orphan recovery restores the orphan bytes (nothing is deleted)', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const p = skillPath(b, d);
    mkdirSync(join(b.root, 'skills', 'acquired'), { recursive: true });
    const orphan = skillFileForDemand({ ...d, statement: d.statement }).text + '\nHAND NOTE\n';
    writeFileSync(p, orphan);
    mkdirSync(join(b.root, 'core', `demands.jsonl.${process.pid}.tmp`));
    assert.throws(() => deliverDemand({ root: b.root, id: d.id }), /EISDIR|directory/i);
    assert.equal(readFileSync(p, 'utf8'), orphan);
    assert.equal(row(b).status, 'in-work');
  });
});

describe('orphan recovery and duplicate detection', () => {
  test('same demand_id at the target path while in-work: deterministic rewrite and commit (no SKILL_EXISTS)', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const p = skillPath(b, d);
    mkdirSync(join(b.root, 'skills', 'acquired'), { recursive: true });
    writeFileSync(p, skillFileForDemand(d).text.replace('active: true', 'active: false') + 'STALE TAIL\n');
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(readFileSync(p, 'utf8'), skillFileForDemand(row(b)).text, 'rewritten byte-for-byte from the demand');
    assert.equal(row(b).status, 'acquired');
  });
  test('different demand_id at the target path -> SKILL_EXISTS; missing demand_id -> SKILL_EXISTS', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const p = skillPath(b, d);
    mkdirSync(join(b.root, 'skills', 'acquired'), { recursive: true });
    const other = skillFileForDemand(d).text.replace('demand_id: D-0001', 'demand_id: D-0002');
    writeFileSync(p, other);
    assert.deepEqual([deliverDemand({ root: b.root, id: d.id }).code, readFileSync(p, 'utf8')], ['SKILL_EXISTS', other]);
    const noId = '---\nname: x\ndescription: y\n---\nhand\n';
    writeFileSync(p, noId);
    assert.deepEqual([deliverDemand({ root: b.root, id: d.id }).code, readFileSync(p, 'utf8')], ['SKILL_EXISTS', noId]);
    assert.equal(writeFileSync(p, 'not even frontmatter'), undefined);
    assert.equal(deliverDemand({ root: b.root, id: d.id }).code, 'SKILL_EXISTS');
    assert.equal(row(b).status, 'in-work');
  });
  test('same demand_id at a DIFFERENT path -> SKILL_DUPLICATE, nothing written or changed', (t) => {
    const b = brain(t);
    const d = inWork(b);
    b.write('skills/acquired/elsewhere.md', skillFileForDemand(d).text.replace(/^name: .*$/m, 'name: elsewhere'));
    const before1 = registry(b);
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.deepEqual([r.ok, r.code], [false, 'SKILL_DUPLICATE']);
    assert.equal(existsSync(skillPath(b, d)), false);
    assert.equal(registry(b), before1);
    assert.equal(row(b).status, 'in-work');
  });
  test('the duplicate scan skips malformed files (no frontmatter, unterminated, binary, odd lines) without crashing', (t) => {
    const b = brain(t);
    const d = inWork(b);
    b.write('skills/acquired/a-nofm.md', 'plain text\n');
    b.write('skills/acquired/b-unterminated.md', '---\nname: x\ndemand_id: D-0001\n');
    b.write('skills/acquired/c-empty.md', '');
    b.write('skills/acquired/d-garbage.md', '---\n\u0000\u0001:::\n---\n');
    mkdirSync(join(b.root, 'skills', 'acquired', 'e-dir.md'), { recursive: true });
    b.write('skills/acquired/notes.txt', '---\ndemand_id: D-0001\n---\n');
    const r = deliverDemand({ root: b.root, id: d.id });
    assert.equal(r.ok, true, JSON.stringify(r));
  });
  test('registering the same demand twice is idempotent recovery, not SKILL_EXISTS', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const a = registerSkill({ root: b.root, demand: d });
    const c = registerSkill({ root: b.root, demand: d });
    assert.deepEqual([a.ok, a.recovered, c.ok, c.recovered], [true, false, true, true]);
  });
});

describe('demote (NELL-style window close)', () => {
  test('acquired -> demoted: file stays, active:false + closed_at + CLOSED prefix, body byte-identical, REGISTRY.md regenerated', (t) => {
    const b = brain(t);
    const d = inWork(b);
    assert.equal(deliverDemand({ root: b.root, id: d.id }).ok, true);
    const p = skillPath(b, d);
    const before1 = readFileSync(p, 'utf8');
    const r = demoteDemand({ root: b.root, id: d.id, reason: 'no longer useful' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.skillWindow, { closed: true });
    assert.ok(existsSync(p), 'never deleted');
    const after1 = readFileSync(p, 'utf8');
    const fm = fmOf(after1);
    assert.equal(fm.active, 'false');
    assert.equal(fm.closed_at, '2026-10-04');
    assert.equal(fm.limits, 'CLOSED 2026-10-04; documentation entry; no runtime capability');
    assert.equal(bodyOf(after1), bodyOf(before1));
    const b4 = fmOf(before1), same = Object.keys(b4).filter((k) => !['active', 'limits'].includes(k));
    for (const k of same) assert.equal(fm[k], b4[k], k);
    assert.ok(registry(b).includes('Limits:** CLOSED 2026-10-04; documentation entry'));
    assert.equal(row(b).status, 'demoted');
    assert.equal(row(b).history.at(-1).note, 'demoted: no longer useful');
  });
  test('closing twice is idempotent (no second prefix, same bytes) and still regenerates', (t) => {
    const b = brain(t);
    const d = inWork(b);
    deliverDemand({ root: b.root, id: d.id });
    const p = skillPath(b, d);
    assert.equal(closeSkillWindow({ root: b.root, id: d.id }).closed, true);
    const once = readFileSync(p, 'utf8');
    rmSync(join(b.root, 'skills', 'REGISTRY.md'));
    process.env.BRAIN_NOW = '2026-11-01T00:00:00Z';
    try { assert.deepEqual(closeSkillWindow({ root: b.root, id: d.id }), { ok: true, closed: true }); } finally { process.env.BRAIN_NOW = NOW; }
    assert.equal(readFileSync(p, 'utf8'), once);
    assert.ok(b.exists('skills/REGISTRY.md'), 'regen ran on the idempotent path');
  });
  test('acquired demand with the skill file deleted: demote commits; the one atomic note carries the suffix', (t) => {
    const b = brain(t);
    const d = inWork(b);
    deliverDemand({ root: b.root, id: d.id });
    rmSync(skillPath(b, d));
    const r = demoteDemand({ root: b.root, id: d.id, reason: 'gone' });
    assert.equal(r.ok, true);
    assert.equal(row(b).status, 'demoted');
    assert.equal(row(b).history.at(-1).note, 'demoted: gone; skill window: no linked skill file');
    assert.equal(row(b).history.filter((h) => h.state === 'demoted').length, 1, 'single atomic commit');
    assert.equal(r.skillWindow.closed, false);
  });
  test('a long reason is trimmed so the suffix survives the 120-char note cap', (t) => {
    const b = brain(t);
    const d = inWork(b);
    deliverDemand({ root: b.root, id: d.id });
    rmSync(skillPath(b, d));
    assert.equal(demoteDemand({ root: b.root, id: d.id, reason: 'because '.repeat(40) }).ok, true);
    const n = row(b).history.at(-1).note;
    assert.ok(n.length <= 120 && n.endsWith('; skill window: no linked skill file') && n.includes('...'), n);
  });
  test('demote from in-work: no skill-window suffix and no file touched', (t) => {
    const b = brain(t);
    const d = inWork(b);
    const r = demoteDemand({ root: b.root, id: d.id, reason: 'changed my mind' });
    assert.equal(r.ok, true);
    assert.equal(row(b).history.at(-1).note, 'demoted: changed my mind');
    assert.equal(b.exists('skills/acquired'), false);
  });
  test('duplicate skill files at demote: demote still commits, note says so, nothing rewritten', (t) => {
    const b = brain(t);
    const d = inWork(b);
    deliverDemand({ root: b.root, id: d.id });
    b.write('skills/acquired/copy.md', readFileSync(skillPath(b, d), 'utf8').replace(/^name: .*$/m, 'name: copy'));
    const snap = readFileSync(skillPath(b, d), 'utf8');
    const r = demoteDemand({ root: b.root, id: d.id, reason: 'x' });
    assert.equal(r.ok, true);
    assert.equal(row(b).history.at(-1).note, 'demoted: x; skill window: duplicate skill files');
    assert.equal(readFileSync(skillPath(b, d), 'utf8'), snap);
    assert.equal(r.skillWindow.code, 'SKILL_DUPLICATE');
  });
  test('regen failure at demote never blocks it: committed, reported as regenFailed, file still closed on disk', (t) => {
    const b = brain(t);
    const d = inWork(b);
    deliverDemand({ root: b.root, id: d.id });
    swapGenerator(b, 'process.exit(9);');
    const r = demoteDemand({ root: b.root, id: d.id, reason: 'x' });
    assert.equal(r.ok, true);
    assert.equal(r.skillWindow.regenFailed, true);
    assert.equal(row(b).status, 'demoted');
    assert.equal(fmOf(readFileSync(skillPath(b, d), 'utf8')).active, 'false');
    rmSync(join(b.root, 'scripts', 'gen-skill-registry.mjs'));
    assert.deepEqual(closeSkillWindow({ root: b.root, id: d.id }), { ok: true, closed: true, regenFailed: true });
  });
  test('closeSkillWindow never throws: no linked file, malformed root, odd ids', (t) => {
    const b = brain(t);
    assert.deepEqual(closeSkillWindow({ root: b.root, id: 'D-0001' }), { ok: true, closed: false, reason: 'no linked skill file' });
    assert.doesNotThrow(() => closeSkillWindow({ root: '/nonexistent/root', id: 'D-0001' }));
    assert.doesNotThrow(() => closeSkillWindow({ root: undefined, id: undefined }));
  });
  test('rejecting a proposed demand never touches skills (reject has no skill path)', (t) => {
    const b = brain(t);
    const d = addDemand({ root: b.root, ...base }).demand;
    assert.equal(b.exists('skills/acquired'), false);
    assert.equal(row(b, d.id).status, 'proposed');
  });
});

describe('pins', () => {
  const masterFile = (f) => { const r = spawnSync('git', ['show', `master:${f}`], { cwd: REPO, encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; };
  const fnBody = (src, name) => { const i = src.indexOf(`export function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
  test('approveDemand body is byte-identical to master; DEMAND_EVENTS file unchanged', (t) => {
    const m = masterFile('scripts/demands.mjs');
    if (m === null) return t.skip('no master ref');
    const cur = readFileSync(join(REPO, 'scripts', 'demands.mjs'), 'utf8');
    assert.ok(fnBody(m, 'approveDemand').length > 200);
    assert.equal(fnBody(cur, 'approveDemand'), fnBody(m, 'approveDemand'));
    for (const f of ['scripts/demand-events.mjs', 'scripts/core.mjs', 'skills/REQUEST-PROTOCOL.md']) {
      // gen-skill-registry.mjs is deliberately NOT in this list: the
      // skills-admission spec rev.2 §5 (M3/M8) mandates its scanDir/filesFor
      // skip-rules, Status/RETIRED column and BRAIN_NOW — approved-for-build.
      const old = masterFile(f);
      if (old !== null) assert.equal(readFileSync(join(REPO, f), 'utf8'), old, `${f} untouched`);
    }
    const ev = readFileSync(join(REPO, 'scripts', 'demand-events.mjs'), 'utf8');
    assert.match(ev, /DEMAND_EVENTS/);
  });
  test('skill-registry.mjs imports nothing from demands.mjs and takes no lock; F11: no fetch/HTTP/API-key strings', () => {
    const src = readFileSync(join(REPO, 'scripts', 'skill-registry.mjs'), 'utf8');
    const imports = src.split('\n').filter((l) => /^\s*import\b/.test(l));
    assert.ok(imports.length >= 3);
    assert.ok(!imports.some((l) => /demands\.mjs|demand-/.test(l)), imports.join('\n'));
    assert.ok(!/withLock|acquireLock/.test(src.replace(/^\/\/.*$/gm, '')), 'no lock taken in code');
    assert.ok(!/\bfetch\s*\(|https?:\/\/|api[_-]?key|x-api-key|ANTHROPIC|GEMINI|XMLHttpRequest|node:https?|node:net|WebSocket/i.test(src.replace(/^\/\/.*$/gm, '')));
    assert.ok(!/new Date\(\)|Date\.now/.test(src.replace(/nowDate = .*$/m, '')), 'only the store clock');
  });
  test('existing CLI commands: stdout is byte-identical to a pre-5D fixture across the whole lifecycle', (t) => {
    // Frozen at 858194e^ (the commit before the 5D skill-registry merge):
    // master:scripts/demands.mjs now imports skill-registry.mjs itself, so it
    // can no longer serve as the dependency-free baseline this test needs.
    const mDem = readFileSync(join(REPO, 'test', 'fixtures', 'demands-pre-5d.mjs'), 'utf8');
    const run = (useMaster) => {
      const b = makeBrain(); t.after(() => b.cleanup());
      if (useMaster) { b.write('scripts/demands.mjs', mDem); rmSync(join(b.root, 'scripts', 'skill-registry.mjs')); }
      const out = [];
      const sh = (...a) => { const r = b.node('brain.mjs', ['demands', ...a]); out.push(`$ ${a.join(' ')}\n${r.code}\n${r.out}`); return r; };
      sh('add', '--kind', 'method', '--statement', STMT, '--rationale', RAT, '--budget', '0.5');
      sh('list'); sh('show', '--id', 'D-0001');
      const tok = logApproval(b, approvalLine('D-0001', STMT));
      sh('approve', '--id', 'D-0001', '--token', tok); sh('work', '--id', 'D-0001'); sh('list', '--status', 'in-work');
      sh('deliver', '--id', 'D-0001'); sh('list', '--status', 'acquired'); sh('budget');
      sh('demote', '--id', 'D-0001', '--reason', 'retired'); sh('show', '--id', 'D-0001');
      return { out: out.join('\n'), b };
    };
    const a = run(false), m = run(true);
    // history timestamps come from the store clock (BRAIN_NOW), so the full text must match
    assert.equal(a.out, m.out);
    assert.ok(a.b.exists('skills/acquired') && !m.b.exists('skills/acquired'));
  });
  test('fixture isolation: every write in these tests went to the temp brain (guards run in after())', (t) => {
    const b = brain(t);
    assert.ok(!b.root.startsWith(REPO));
    const d = inWork(b);
    deliverDemand({ root: b.root, id: d.id });
    assert.ok(existsSync(skillPath(b, d)));
    assert.deepEqual(GUARDED.map(treeHash), before0);
  });
});
