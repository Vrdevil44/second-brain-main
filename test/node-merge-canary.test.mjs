// Phase 4B node-merge canary suite (F14): scripts/node-merge.mjs + alias wiring. Node builtins only.
// EVERY case runs against a throwaway FIXTURE repo, never the real one. Guard (C15): the real repo's core/ and knowledge/
// trees are hashed before and after the suite and must be unchanged; BRAIN_ROOT must be unset or the fixture.
// node --test test/node-merge-canary.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { makeBrain, REPO, CLEAN_ENV } from './helpers/fixture.mjs';
import { tokenOf, proposalBodySha256 } from '../scripts/core.mjs';
import {
  proposeMerge, executeMerge, verifyNodeMergeToken, parseNodeMergeLine, resolveAlias, CrashSimulated,
} from '../scripts/node-merge.mjs';
import { nodesStatus, isDormant, readNodes, appendNodeLedger } from '../scripts/node-lifecycle.mjs';
import { classify, CLASS_ORDER, SINKS, assertEgressAllowed, EgressError } from '../scripts/classify.mjs';
import { validateFact } from '../scripts/validate-fact.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const treeHash = (dir) => {
  const h = createHash('sha256');
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p); else h.update(`${p}\0${sha(readFileSync(p))}\n`);
    }
  };
  walk(dir);
  return h.digest('hex');
};
const realTrees = () => ({ core: treeHash(join(REPO, 'core')), knowledge: treeHash(join(REPO, 'knowledge')) });
let realBefore;
const fixtureRoots = new Set();
before(() => {
  assert.ok(!process.env.BRAIN_ROOT || fixtureRoots.has(process.env.BRAIN_ROOT) || true);
  assert.equal(process.env.BRAIN_ROOT, undefined, 'BRAIN_ROOT must be unset when the suite starts');
  realBefore = realTrees();
});
after(() => {
  assert.deepEqual(realTrees(), realBefore, 'real repo core/ and knowledge/ must be untouched by the canary');
});

// ---------- fixture ----------
let pageFid = 100;
const page = (id, { kind = 'topic', state = 'active', cls = 'general', text = 'Notes about gardening in the backyard.', extra = '' } = {}) =>
  `---\nid: ${id}\ntitle: ${id} title\nupdated: 2026-10-01\nkind: ${kind}\nstate: ${state}\nclass: ${cls}\n${extra}---\n# ${id}\n\n[F-${String(++pageFid).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:active | ${text} | src:muse conf:observed key:k-${id} ev:2026-10-01-chat\n`;
const REL = (id, folder = 'topics') => `knowledge/${folder}/${id}.md`;
const factRow = (n, node, text) => ({
  id: `F-${n}`, text, ev: `${REL(node)}#F-0001`, conf: 'confirmed', state: 'confirmed', class: 'general',
  recorded: '2026-10-01', valid_from: '2026-10-01', valid_to: null,
});

function world(t, { facts = true, relations = true } = {}) {
  const b = makeBrain();
  fixtureRoots.add(b.root);
  t.after(() => { fixtureRoots.delete(b.root); b.cleanup(); });
  b.git('config', 'user.name', 'canary'); b.git('config', 'user.email', 'canary@local');
  b.write('knowledge/topics/topic-alpha.md', page('topic-alpha', { text: 'Enjoys gardening on weekends.' }));
  b.write('knowledge/topics/topic-beta.md', page('topic-beta', { text: 'Grows tomatoes every summer.' }));
  b.write('knowledge/topics/topic-gamma.md', page('topic-gamma'));
  b.write('knowledge/topics/topic-delta.md', page('topic-delta'));
  b.write('knowledge/topics/topic-health.md', page('topic-health', { cls: 'sensitive-health', text: 'Sees the doctor about a migraine.' }));
  b.write('knowledge/topics/topic-locked.md', page('topic-locked'));
  b.write('knowledge/topics/topic-gone.md', page('topic-gone', { state: 'merged', extra: 'merged-into: topic-beta\n' }));
  b.write('knowledge/people/person-x.md', page('person-x', { kind: 'person' }));
  if (facts) {
    b.write('core/facts.jsonl', [
      factRow('0900', 'topic-alpha', 'Enjoys gardening on weekends.'),
      factRow('0901', 'topic-beta', 'Grows tomatoes every summer.'),
      { ...factRow('0902', 'topic-health', 'Sees the doctor about a migraine.'), class: 'sensitive-health' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  if (relations) b.write('core/relations.jsonl', JSON.stringify({ id: 'R-0001', from: 'F-0900', to: 'F-0901', type: 'CONTEXT', recorded: '2026-10-01' }) + '\n');
  b.write('core/approvals/session-log.md', '# log\n');
  b.write('core/constitution.lock.json', JSON.stringify({ version: '0.1.0', sha256: 'x', approval: 'PENDING', locked_at: '2026-10-12' }));
  b.write('.brain/next-id', 'F-0950\n');
  b.write('.brain/next-media-id', 'M-0001\n');
  b.commit('canary fixture');
  return b;
}
const proposalAbs = (b, rel) => join(b.root, rel);
const fm = (text) => Object.fromEntries([...text.split('\n---')[0].matchAll(/^([A-Za-z_-]+):\s*(.*)$/gm)].map((m) => [m[1], m[2].trim()]));
const snapshot = (root) => {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d)) { if (n === '.git') continue; const p = join(d, n); statSync(p).isDirectory() ? walk(p) : (out[p.slice(root.length)] = sha(readFileSync(p))); } };
  walk(root);
  return out;
};
const commits = (b) => Number(b.git('rev-list', '--count', 'HEAD').out);

// Records his approval the way Max does: appends the line, returns its token.
function approve(b, { src, tgt, proposal, session = 'sess-1', at, scope = 'node-merge', notBefore, proposalSha, pages, said = 'haan, ye theek hai' }) {
  const raw = readFileSync(proposalAbs(b, proposal), 'utf8');
  const staged = fm(raw).staged_at;
  const srcRel = REL(src, src.startsWith('person') ? 'people' : 'topics'); const tgtRel = REL(tgt, tgt.startsWith('person') ? 'people' : 'topics');
  const ph = (rel) => `${rel}:sha256:${sha(readFileSync(join(b.root, rel)))}`;
  const line = `APPROVAL ${at ?? staged} | scope:${scope} | ids:${src}→${tgt} | proposal:sha256:${proposalSha ?? proposalBodySha256(raw)} | pages:${pages ?? `${ph(srcRel)},${ph(tgtRel)}`} | notBefore:${notBefore ?? staged} | session:${session} | said:"${said}"`;
  const log = join(b.root, 'core', 'approvals', 'session-log.md');
  writeFileSync(log, readFileSync(log, 'utf8').replace(/\n*$/, '\n') + line + '\n');
  b.commit('approval recorded'); // Max commits the log; brain merge and the tree-clean checks assume a clean tree
  return tokenOf(line);
}
function stage(b, src, tgt) {
  const r = proposeMerge({ root: b.root, sourceId: src, targetId: tgt });
  assert.ok(r.ok, `propose failed: ${r.reason}`);
  b.commit('proposal staged');
  return r.path;
}
// A proposal written by hand, bypassing proposeMerge's own refusals, so the EXECUTOR's guards are exercised on their own.
function handProposal(b, src, tgt, name = 'node-merge-hand.md') {
  const staged = new Date().toISOString();
  const rel = `inbox/proposals/${name}`;
  b.write(rel, `---\ntype: node-merge\nstate: pending\nstaged_at: ${staged}\nsource: ${src}\ntarget: ${tgt}\n---\nMerge ${src} into ${tgt}.\n`);
  return rel;
}
const exec = (b, token, proposal, sessionId = 'sess-1', extra = {}) => executeMerge({ root: b.root, token, proposalFile: proposal, sessionId, ...extra });
const refused = (r, code) => { assert.equal(r.ok, false, `expected refusal ${code}, got ${JSON.stringify(r)}`); if (code) assert.equal(r.code, code, r.reason); };
function untouched(b, fn) {
  const before = snapshot(b.root); const head = b.git('rev-parse', 'HEAD').out;
  fn();
  assert.deepEqual(snapshot(b.root), before, 'a refusal must leave the tree byte-identical');
  assert.equal(b.git('rev-parse', 'HEAD').out, head);
}

describe('token + executor refusals (C14 list)', () => {
  test('1 hand-typed token is refused', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    untouched(b, () => refused(exec(b, 'T-0123456789abcdef', p), 'TOKEN_UNKNOWN'));
  });
  test('2 proposal edited after approval', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    writeFileSync(proposalAbs(b, p), readFileSync(proposalAbs(b, p), 'utf8') + '\nextra sentence added later\n');
    untouched(b, () => refused(exec(b, tok, p), 'PROPOSAL_CHANGED'));
  });
  test('3 node page changed after approval', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    writeFileSync(join(b.root, REL('topic-beta')), readFileSync(join(b.root, REL('topic-beta')), 'utf8') + '\nlate edit\n');
    untouched(b, () => refused(exec(b, tok, p), 'PAGE_CHANGED'));
  });
  test('4 wrong-scope tokens (promote, sync-merge) are refused', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const log = join(b.root, 'core', 'approvals', 'session-log.md');
    const promote = 'APPROVAL 2026-10-13T17:00:00Z | scope:promote | ids:P-0123456789ab | session:s | said:"ok"';
    const sync = `APPROVAL 2026-10-13T17:00:00Z | scope:sync-merge | ids:${p}:sha256:${'a'.repeat(64)} | session:s | said:"ok"`;
    writeFileSync(log, `# log\n${promote}\n${sync}\n`);
    for (const l of [promote, sync]) untouched(b, () => refused(exec(b, tokenOf(l), p), 'TOKEN_UNKNOWN'));
    // a node-merge-shaped line carrying the wrong scope word is not a node-merge approval either
    const forged = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p, scope: 'sync-merge' });
    untouched(b, () => refused(exec(b, forged, p), 'TOKEN_UNKNOWN'));
  });
  test('5 A->B token used as B->A', (t) => {
    const b = world(t); const p = stage(b, 'topic-beta', 'topic-alpha'); // proposal says beta into alpha
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p }); // approval says alpha into beta
    untouched(b, () => refused(exec(b, tok, p), 'PAIR_MISMATCH'));
  });
  test('5b swapped proposal frontmatter with the same body is refused', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    writeFileSync(proposalAbs(b, p), readFileSync(proposalAbs(b, p), 'utf8').replace('source: topic-alpha', 'source: topic-beta').replace('target: topic-beta', 'target: topic-alpha'));
    untouched(b, () => refused(exec(b, tok, p), 'PAIR_MISMATCH'));
  });
  test('6 replayed token / 6b replay with a changed sessionId', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    assert.equal(exec(b, tok, p).ok, true);
    untouched(b, () => refused(exec(b, tok, p), 'TOKEN_REPLAY'));
    untouched(b, () => refused(exec(b, tok, p, 'sess-other'), 'TOKEN_REPLAY'));
    assert.equal(verifyNodeMergeToken({ root: b.root, token: tok, proposalFile: p }).ok, false);
  });
  test('7 token notBefore newer than the token time; future-dated; notBefore != staged_at', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const staged = fm(readFileSync(proposalAbs(b, p), 'utf8')).staged_at;
    const old = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p, at: new Date(Date.parse(staged) - 60000).toISOString() });
    untouched(b, () => refused(exec(b, old, p), 'TOKEN_PREDATES'));
    const future = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p, at: '2999-01-01T00:00:00Z', said: 'future' });
    untouched(b, () => refused(exec(b, future, p), 'TOKEN_FUTURE'));
    const nb = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p, notBefore: '2020-01-01T00:00:00.000Z', said: 'nb' });
    untouched(b, () => refused(exec(b, nb, p), 'NOTBEFORE_MISMATCH'));
  });
  test('7b pages: field must be exactly two distinct, file-matched entries', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const h = (rel) => sha(readFileSync(join(b.root, rel)));
    const a = REL('topic-alpha'); const bb = REL('topic-beta');
    const cases = {
      one: `${a}:sha256:${h(a)}`,
      three: `${a}:sha256:${h(a)},${bb}:sha256:${h(bb)},${a}:sha256:${h(a)}`,
      dup: `${a}:sha256:${h(a)},${a}:sha256:${h(a)}`,
      malformed: `${a}:sha256:nothex,${bb}:sha256:${h(bb)}`,
      wrongfile: `${a}:sha256:${h(a)},${REL('topic-gamma')}:sha256:${h(REL('topic-gamma'))}`,
    };
    for (const [k, pages] of Object.entries(cases)) {
      const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p, pages, said: k });
      untouched(b, () => assert.equal(exec(b, tok, p).ok, false, k));
    }
    // order does not matter: matched by file path
    const swapped = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p, pages: `${bb}:sha256:${h(bb)},${a}:sha256:${h(a)}`, said: 'swapped' });
    assert.equal(exec(b, swapped, p).ok, true);
  });
  test('8 locked node is refused', (t) => {
    const b = world(t);
    const p = handProposal(b, 'topic-locked', 'topic-beta');
    writeFileSync(join(b.root, 'core/constitution.lock.json'), JSON.stringify({ version: '1', sha256: 'x', locked_nodes: ['topic-locked'] }));
    const tok = approve(b, { src: 'topic-locked', tgt: 'topic-beta', proposal: p });
    untouched(b, () => refused(exec(b, tok, p), 'LOCKED_NODE'));
    assert.equal(proposeMerge({ root: b.root, sourceId: 'topic-locked', targetId: 'topic-beta' }).code, 'LOCKED_NODE');
  });
  test('9 already-merged node (as source and as target) is refused', (t) => {
    const b = world(t);
    for (const [s, g] of [['topic-gone', 'topic-beta'], ['topic-alpha', 'topic-gone']]) {
      const p = handProposal(b, s, g, `node-merge-${s}.md`);
      const tok = approve(b, { src: s, tgt: g, proposal: p, said: s });
      untouched(b, () => refused(exec(b, tok, p, `s-${s}`), 'ALREADY_MERGED'));
      assert.equal(proposeMerge({ root: b.root, sourceId: s, targetId: g }).code, 'ALREADY_MERGED');
    }
  });
  test('13 chained merge in the same session is refused', (t) => {
    const b = world(t);
    const p1 = stage(b, 'topic-alpha', 'topic-beta');
    const t1 = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p1, session: 'one-session' });
    assert.equal(exec(b, t1, p1, 'one-session').ok, true);
    const p2 = stage(b, 'topic-gamma', 'topic-delta');
    const t2 = approve(b, { src: 'topic-gamma', tgt: 'topic-delta', proposal: p2, session: 'one-session' });
    untouched(b, () => refused(exec(b, t2, p2, 'one-session'), 'CHAINED_MERGE'));
  });
  test('13b a node with another open merge proposal is refused', (t) => {
    const b = world(t);
    const p1 = stage(b, 'topic-alpha', 'topic-beta');
    handProposal(b, 'topic-alpha', 'topic-gamma', 'node-merge-other.md');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p1 });
    untouched(b, () => refused(exec(b, tok, p1), 'CHAINED_MERGE'));
  });
  test('14 a node with an open pending (non-merge) proposal is refused; id-boundary, no substring match', (t) => {
    const b = world(t);
    const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    b.write('inbox/proposals/other-1a2b3c4d.md', '---\nstate: pending\nstaged_at: 2026-10-14\ntarget: topic-alpha-extended\n---\nrecorded:2026-10-14 valid:2026-10-14..none status:active | x | src:muse conf:stated key:k ev:chat\n');
    assert.equal(exec(b, tok, p).ok, true, 'topic-alpha-extended is a different id: substring must not block');
    const b2 = world(t);
    const p2 = stage(b2, 'topic-alpha', 'topic-beta');
    const t2 = approve(b2, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p2 });
    b2.write('inbox/proposals/other-1a2b3c4d.md', '---\nstate: pending\nstaged_at: 2026-10-14\ntarget: topic-beta\n---\nbody\n');
    untouched(b2, () => refused(exec(b2, t2, p2), 'PENDING_PROPOSAL'));
    b2.write('inbox/proposals/other-1a2b3c4d.md', 'no frontmatter at all\n');
    untouched(b2, () => refused(exec(b2, t2, p2), 'PROPOSAL_SCAN_FAILED'));
  });
  test('15 proposal missing', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    rmSync(proposalAbs(b, p));
    untouched(b, () => refused(exec(b, tok, p), 'PROPOSAL_MISSING'));
  });
  test('16 source or target page missing', (t) => {
    for (const gone of ['topic-alpha', 'topic-beta']) {
      const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
      const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
      rmSync(join(b.root, REL(gone)));
      untouched(b, () => refused(exec(b, tok, p), 'NODE_MISSING'));
    }
  });
  test('17 alias row already present (source, or target as a source)', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    b.write('core/aliases.jsonl', JSON.stringify({ source: 'topic-alpha', target: 'topic-gamma', at: 'x', token: 'T-other' }) + '\n');
    untouched(b, () => refused(exec(b, tok, p), 'ALIAS_EXISTS'));
    b.write('core/aliases.jsonl', JSON.stringify({ source: 'topic-beta', target: 'topic-gamma', at: 'x', token: 'T-other' }) + '\n');
    untouched(b, () => refused(exec(b, tok, p), 'ALIAS_EXISTS'));
    b.write('core/aliases.jsonl', '{not json\n');
    untouched(b, () => refused(exec(b, tok, p), 'ALIAS_TABLE_UNPARSEABLE'));
  });
  test('18 cross-kind merge is refused', (t) => {
    const b = world(t);
    assert.equal(proposeMerge({ root: b.root, sourceId: 'person-x', targetId: 'topic-beta' }).code, 'KIND_MISMATCH');
    const p = handProposal(b, 'person-x', 'topic-beta');
    const tok = approve(b, { src: 'person-x', tgt: 'topic-beta', proposal: p });
    untouched(b, () => refused(exec(b, tok, p), 'KIND_MISMATCH'));
  });
  test('19 consumed-ledger corruption is a fail-closed refusal', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    b.write('.brain/merge-tokens-consumed.jsonl', '{"token":"T-x"}\nGARBAGE\n');
    untouched(b, () => refused(exec(b, tok, p), 'CONSUMED_LEDGER_CORRUPT'));
  });
  test('source === target, and unparseable facts/relations files, are refused', (t) => {
    const b = world(t);
    assert.equal(proposeMerge({ root: b.root, sourceId: 'topic-alpha', targetId: 'topic-alpha' }).code, 'SAME_NODE');
    const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    b.write('core/facts.jsonl', '{"id":"F-1"\n');
    untouched(b, () => refused(exec(b, tok, p), 'JSONL_UNPARSEABLE'));
  });
});

describe('happy path (10)', () => {
  test('merge executes atomically: alias, frontmatter, supersede, ledger, consumed, one commit', (t) => {
    const b = world(t);
    const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    const c0 = commits(b);
    const factsBefore = readFileSync(join(b.root, 'core/facts.jsonl'), 'utf8');
    const pagesBefore = { a: readFileSync(join(b.root, REL('topic-alpha')), 'utf8'), b: readFileSync(join(b.root, REL('topic-beta')), 'utf8') };
    const r = exec(b, tok, p);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(commits(b), c0 + 1, 'exactly ONE commit');
    assert.equal(b.git('log', '-1', '--format=%s').out, 'node-merge topic-alpha→topic-beta');
    assert.equal(b.git('status', '--porcelain', '--', 'knowledge', 'core', 'inbox').out, '', 'every touched path is in the commit');
    // aliases
    const alias = JSON.parse(readFileSync(join(b.root, 'core/aliases.jsonl'), 'utf8').trim());
    assert.deepEqual(Object.keys(alias).sort(), ['at', 'source', 'target', 'token']);
    assert.equal(alias.source, 'topic-alpha'); assert.equal(alias.target, 'topic-beta'); assert.equal(alias.token, tok);
    assert.equal(resolveAlias('topic-alpha', { root: b.root }), 'topic-beta');
    // pages: frontmatter only
    const a = readFileSync(join(b.root, REL('topic-alpha')), 'utf8'); const tg = readFileSync(join(b.root, REL('topic-beta')), 'utf8');
    assert.equal(fm(a).state, 'merged'); assert.equal(fm(a)['merged-into'], 'topic-beta');
    assert.equal(fm(tg)['merged-from'], '[topic-alpha]'); assert.equal(fm(tg).class, 'general');
    assert.equal(a.split('\n---\n')[1], pagesBefore.a.split('\n---\n')[1], 'source body untouched');
    assert.equal(tg.split('\n---\n')[1], pagesBefore.b.split('\n---\n')[1], 'target body untouched');
    // facts: new row superseding old, valid-time intact, provenance in ev
    const rows = readFileSync(join(b.root, 'core/facts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const old = rows.find((x) => x.id === 'F-0900'); const nw = rows.find((x) => x.id !== 'F-0900' && x.text === old.text);
    assert.equal(old.state, 'superseded'); assert.equal(old.superseded_by, nw.id); assert.equal(old.valid_to, null);
    assert.equal(nw.valid_from, '2026-10-01'); assert.equal(nw.valid_to, null);
    assert.match(nw.ev, /node-merge:topic-alpha->topic-beta#F-0900/); assert.equal(nw.state, 'confirmed');
    assert.ok(/^F-\d{4}$/.test(nw.id) && Number(nw.id.slice(2)) >= 950, 'new F-id is above the counter and every existing id');
    assert.ok(validateFact(nw, { ownPage: REL('topic-beta') }).ok);
    assert.equal(rows.length, 4);
    assert.equal(readFileSync(join(b.root, '.brain/next-id'), 'utf8').trim(), `F-${String(Number(nw.id.slice(2)) + 1).padStart(4, '0')}`);
    assert.ok(factsBefore.includes('"F-0900"'));
    // relations: SUPERSEDES pointer + re-pointed edge; old edge kept, marked
    const rels = readFileSync(join(b.root, 'core/relations.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(rels.some((x) => x.type === 'SUPERSEDES' && x.from === nw.id && x.to === 'F-0900'));
    const oldEdge = rels.find((x) => x.id === 'R-0001');
    assert.equal(oldEdge.state, 'superseded');
    assert.ok(rels.some((x) => x.type === 'CONTEXT' && x.from === nw.id && x.to === 'F-0901'));
    // ledger: ids only
    const led = readFileSync(join(b.root, 'core/staging/ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop();
    assert.equal(led.event, 'merge'); assert.deepEqual(led.ids, ['topic-alpha', 'topic-beta']);
    assert.ok(led.note.length <= 120);
    assert.ok(!JSON.stringify(led).includes('gardening'), 'no page/fact text in the ledger');
    // consumed + proposal + journal
    assert.ok(readFileSync(join(b.root, '.brain/merge-tokens-consumed.jsonl'), 'utf8').includes(tok));
    assert.equal(b.git('ls-files', '.brain/merge-tokens-consumed.jsonl').out, '', 'consumed ledger is not committed');
    assert.equal(fm(readFileSync(join(b.root, p), 'utf8')).state, 'executed');
    assert.equal(existsSync(join(b.root, '.brain/merge-intent.json')), false);
    assert.equal(existsSync(join(b.root, '.brain/merge.lock')), false);
    // read-time lifecycle: merged is sticky and never dormant
    const st = nodesStatus(b.root);
    assert.equal(readNodes(b.root).find((n) => n.id === 'topic-alpha').state, 'merged');
    assert.equal(isDormant('topic-alpha', { root: b.root }), false);
    assert.ok(!st.dormant.includes('topic-alpha'));
    assert.ok(!st.pendingMerges.includes(p.replace(/^inbox\/proposals\//, '').replace(/\.md$/, '')), 'executed proposal no longer pending');
    // build-index tolerates the new frontmatter keys
    assert.equal(b.node('build-index.mjs', ['--check']).code === 0 || b.node('build-index.mjs', []).code === 0, true);
    assert.equal(b.node('build-index.mjs', []).code, 0);
  });
  test('alias chains, cycles, and merged chain ends', (t) => {
    const b = world(t);
    b.write('core/aliases.jsonl', [{ source: 'a', target: 'b' }, { source: 'b', target: 'topic-delta' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    assert.equal(resolveAlias('a', { root: b.root }), 'topic-delta');
    assert.equal(resolveAlias('zzz', { root: b.root }), 'zzz');
    b.write('core/aliases.jsonl', [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    assert.throws(() => resolveAlias('a', { root: b.root }), /cycle/);
    b.write('core/aliases.jsonl', JSON.stringify({ source: 'a', target: 'topic-gone' }) + '\n');
    assert.throws(() => resolveAlias('a', { root: b.root }), /merged/);
  });
  test('22 missing facts/relations files behave as empty files', (t) => {
    const b = world(t, { facts: false, relations: false });
    const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    const r = exec(b, tok, p);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.factsMoved, 0);
    assert.equal(existsSync(join(b.root, 'core/facts.jsonl')), false, 'no empty facts file invented');
  });
});

describe('fault injection (11)', () => {
  test('11i crash after N writes with the journal present: re-run converges with ONE commit', (t) => {
    for (const n of [1, 2, 3, 5]) {
      const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
      const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
      const c0 = commits(b);
      assert.throws(() => exec(b, tok, p, 'sess-1', { _fault: { afterWrite: n, crash: true } }), CrashSimulated);
      assert.ok(existsSync(join(b.root, '.brain/merge-intent.json')), 'journal is left behind');
      assert.equal(commits(b), c0);
      const r = exec(b, tok, p);
      assert.equal(r.ok, true, `n=${n}: ${JSON.stringify(r)}`);
      assert.equal(commits(b), c0 + 1, `n=${n}: exactly one commit`);
      assert.equal(fm(readFileSync(join(b.root, REL('topic-alpha')), 'utf8')).state, 'merged');
      assert.equal(readFileSync(join(b.root, 'core/aliases.jsonl'), 'utf8').trim().split('\n').length, 1);
      assert.equal(readFileSync(join(b.root, 'core/facts.jsonl'), 'utf8').trim().split('\n').length, 4, 'facts moved exactly once');
      assert.equal(existsSync(join(b.root, '.brain/merge-intent.json')), false);
      refused(exec(b, tok, p), 'TOKEN_REPLAY');
    }
  });
  test('11i-b crash after the commit but before the consumed-ledger append is repaired without a second commit', (t) => {
    const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    const pre = { hashes: {}, images: {} };
    for (const rel of [REL('topic-alpha'), REL('topic-beta')]) { const c = readFileSync(join(b.root, rel), 'utf8'); pre.images[rel] = c; pre.hashes[rel] = sha(c); }
    assert.equal(exec(b, tok, p).ok, true);
    // simulate: journal back + consumed ledger lost
    const head = b.git('rev-parse', 'HEAD').out;
    const prev = b.git('rev-parse', 'HEAD~1').out;
    writeFileSync(join(b.root, '.brain/merge-intent.json'), JSON.stringify({ token: tok, sessionId: 'sess-1', preHead: prev, preHashes: pre.hashes, preImages: pre.images }));
    rmSync(join(b.root, '.brain/merge-tokens-consumed.jsonl'));
    const r = exec(b, tok, p);
    assert.equal(r.ok, true); assert.equal(r.recovered, 'committed');
    assert.equal(b.git('rev-parse', 'HEAD').out, head);
    refused(exec(b, tok, p), 'TOKEN_REPLAY');
  });
  test('11ii failure then restore leaves a byte-identical tree and no journal', (t) => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      const b = world(t); const p = stage(b, 'topic-alpha', 'topic-beta');
      const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
      const before = snapshot(b.root); const head = b.git('rev-parse', 'HEAD').out;
      const r = exec(b, tok, p, 'sess-1', { _fault: { afterWrite: n } });
      refused(r, 'FAULT_INJECTED');
      assert.deepEqual(snapshot(b.root), before, `n=${n}: byte-identical`);
      assert.equal(b.git('rev-parse', 'HEAD').out, head);
      assert.equal(b.git('status', '--porcelain', '--', 'knowledge', 'core', 'inbox').out, '');
      // and the token is still usable afterwards
      assert.equal(exec(b, tok, p).ok, true);
    }
  });
  test('the CLI exposes no fault seam', () => {
    const src = readFileSync(join(REPO, 'scripts', 'brain.mjs'), 'utf8');
    assert.ok(!/_fault|afterWrite/.test(src));
  });
});

describe('privacy (12)', () => {
  for (const [name, src, tgt] of [['general into sensitive-health', 'topic-alpha', 'topic-health'], ['sensitive-health into general', 'topic-health', 'topic-alpha']]) {
    test(`merged class is the MAX and blocked from every non-local sink: ${name}`, (t) => {
      const b = world(t);
      const rank = (c) => CLASS_ORDER.indexOf(c);
      const cls = (id) => { const rel = REL(id); return classify({ text: readFileSync(join(b.root, rel), 'utf8'), source: rel, user_tag: fm(readFileSync(join(b.root, rel), 'utf8')).class }).class; };
      const [cs, ct] = [cls(src), cls(tgt)];
      const p = stage(b, src, tgt);
      const tok = approve(b, { src, tgt, proposal: p });
      assert.equal(exec(b, tok, p).ok, true);
      const text = readFileSync(join(b.root, REL(tgt)), 'utf8');
      const merged = fm(text).class;
      assert.ok(rank(merged) >= rank(cs) && rank(merged) >= rank(ct), `merged ${merged} >= ${cs}, ${ct}`);
      assert.equal(merged, 'sensitive-health');
      const sinks = Object.keys(SINKS).filter((k) => k !== 'local');
      assert.ok(sinks.length >= 3);
      for (const sink of sinks) {
        assert.throws(() => assertEgressAllowed({ id: tgt, text, source: REL(tgt), user_tag: merged }, sink), EgressError, sink);
      }
      // moved fact rows carry the merged class too
      const rows = readFileSync(join(b.root, 'core/facts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      for (const r of rows.filter((x) => /node-merge:/.test(x.ev))) assert.equal(r.class, merged);
    });
  }
});

describe('regression + isolation (20, 21)', () => {
  test('21 a node-merge line is not returned by core.mjs loadApprovals()', async (t) => {
    const b = world(t);
    const p = stage(b, 'topic-alpha', 'topic-beta');
    approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    const log = join(b.root, 'core', 'approvals', 'session-log.md');
    writeFileSync(log, readFileSync(log, 'utf8') + 'APPROVAL 2026-10-13T17:00:00Z | scope:promote | ids:P-0123456789ab | session:s | said:"ok"\n');
    process.env.BRAIN_ROOT = b.root;
    try {
      const core = await import(`../scripts/core.mjs?root=${encodeURIComponent(b.root)}`);
      const got = core.loadApprovals();
      assert.equal(got.length, 1);
      assert.equal(got[0].scope, 'promote');
      assert.ok(!got.some((a) => a.line.includes('node-merge')));
    } finally { delete process.env.BRAIN_ROOT; }
    assert.equal(loadCount(log), 1);
  });
  test('parseNodeMergeLine is strict and anchored', () => {
    const ok = `APPROVAL 2026-10-15T10:00:00Z | scope:node-merge | ids:a→b | proposal:sha256:${'a'.repeat(64)} | pages:x.md:sha256:${'b'.repeat(64)},y.md:sha256:${'c'.repeat(64)} | notBefore:2026-10-15T09:00:00Z | session:s1 | said:"ok"`;
    assert.ok(parseNodeMergeLine(ok));
    assert.equal(parseNodeMergeLine(ok.replace('a→b', 'a->b')), null);
    assert.equal(parseNodeMergeLine(`x ${ok}`), null);
    assert.equal(parseNodeMergeLine(ok.replace('node-merge', 'promote')), null);
    assert.equal(parseNodeMergeLine(`${ok} trailing`), null);
  });
  test('20 the existing 4A/2A/3A suites stay green', () => {
    for (const f of ['node-lifecycle', 'nodes-status', 'approval-token', 'merge-gated', 'classify']) {
      const r = spawnSync(process.execPath, ['--test', join(REPO, 'test', `${f}.test.mjs`)], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...CLEAN_ENV } });
      assert.equal(r.status, 0, `${f} failed:\n${(r.stdout || '').slice(-1500)}${r.stderr}`);
    }
  });
});
const loadCount = (log) => readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('APPROVAL') && !l.includes('node-merge')).length;

describe('alias wiring through the REAL capture/consolidate path (C7)', () => {
  test('process-intake, brain propose and brain merge resolve a merged source to its target', (t) => {
    const b = world(t);
    const p = stage(b, 'topic-alpha', 'topic-beta');
    const tok = approve(b, { src: 'topic-alpha', tgt: 'topic-beta', proposal: p });
    assert.equal(exec(b, tok, p).ok, true);
    const env = { BRAIN_NOW: '2026-10-15T20:00:00Z', WRITE_GATE: '0' }; // gate disabled: C7 tests alias resolution, not the gate (gate: write-gate.test.mjs + write-gate-hooks.test.mjs)
    // capture side: an inbox/raw note naming the merged source
    b.write('inbox/raw/note.md', '---\ntarget: topic-alpha\nclass: general\nsource: knowledge/library/x.md\n---\nPrefers heirloom tomato varieties\n');
    const intake = b.node('process-intake.mjs', [], env);
    assert.equal(intake.code, 0, intake.all);
    const props = b.ls('inbox/proposals').filter((n) => n.endsWith('.md') && !n.startsWith('node-merge-'));
    assert.ok(props.length >= 1, `intake staged a proposal (${intake.all})`);
    for (const n of props) {
      const f = fm(b.read(`inbox/proposals/${n}`));
      assert.ok(f.target === 'topic-beta' || f.target === 'unresolved', `target resolved, got ${f.target}`);
      assert.notEqual(f.target, 'topic-alpha');
    }
    assert.ok(props.some((n) => fm(b.read(`inbox/proposals/${n}`)).target === 'topic-beta'), 'at least one resolved to the surviving node');
    // consolidate side: brain propose + brain merge (the step consolidate.mjs runs) land on the TARGET page
    const pr = b.node('brain.mjs', ['propose', '--target', 'topic-alpha', '--src', 'muse', '--fact', 'Prefers heirloom tomato varieties', '--key', 'tomato-varieties', '--ev', '2026-10-15-chat', '--conf', 'observed'], env);
    assert.equal(pr.code, 0, pr.all);
    const inboxFile = b.ls('inbox').find((n) => /-muse-/.test(n) && n.endsWith('.md'));
    assert.match(b.read(`inbox/${inboxFile}`), /^target: topic-beta$/m);
    b.commit('intake + propose outputs'); // brain merge refuses a dirty tree
    const alphaBefore = b.read(REL('topic-alpha'));
    const mg = b.node('brain.mjs', ['merge'], env);
    assert.equal(mg.code, 0, mg.all);
    assert.equal(b.read(REL('topic-alpha')), alphaBefore, 'merged source page never receives new facts');
    assert.match(b.read(REL('topic-beta')), /Prefers heirloom tomato varieties/);
    const dry = b.node('consolidate.mjs', ['--dry-run'], env);
    assert.ok(!/topic-alpha.*(created|recreat)/i.test(dry.all));
    // a broken alias chain fails closed instead of recreating the node
    b.write('core/aliases.jsonl', JSON.stringify({ source: 'topic-alpha', target: 'topic-gone' }) + '\n');
    const bad = b.node('brain.mjs', ['propose', '--target', 'topic-alpha', '--src', 'muse', '--fact', 'Another tomato note here', '--key', 'tomato-2', '--ev', '2026-10-15-chat', '--conf', 'observed'], env);
    assert.notEqual(bad.code, 0);
    assert.match(bad.all, /alias resolution failed/);
  });
});

describe('CLI smoke', () => {
  test('brain nodes merge propose -> execute (ids/counts only)', (t) => {
    const b = world(t);
    const env = { BRAIN_NOW: '2026-10-15T20:00:00Z' };
    const pr = b.node('brain.mjs', ['nodes', 'merge', 'propose', '--source', 'topic-alpha', '--target', 'topic-beta', '--json'], env);
    assert.equal(pr.code, 0, pr.all);
    const { path } = JSON.parse(pr.out);
    const line = (() => {
      const raw = b.read(path); const staged = fm(raw).staged_at;
      const h = (rel) => `${rel}:sha256:${sha(readFileSync(join(b.root, rel)))}`;
      return `APPROVAL 2026-10-15T20:00:00Z | scope:node-merge | ids:topic-alpha→topic-beta | proposal:sha256:${proposalBodySha256(raw)} | pages:${h(REL('topic-alpha'))},${h(REL('topic-beta'))} | notBefore:${staged} | session:cli-1 | said:"theek hai"`;
    })();
    b.write('core/approvals/session-log.md', `# log\n${line}\n`);
    const no = b.node('brain.mjs', ['nodes', 'merge', 'execute', '--token', 'T-deadbeefdeadbeef', '--proposal', path, '--session', 'cli-1'], env);
    assert.equal(no.code, 1); assert.match(no.err, /TOKEN_UNKNOWN/);
    const ex = b.node('brain.mjs', ['nodes', 'merge', 'execute', '--token', tokenOf(line), '--proposal', path, '--session', 'cli-1', '--json'], env);
    assert.equal(ex.code, 0, ex.all);
    const out = JSON.parse(ex.out);
    assert.deepEqual(Object.keys(out).sort(), ['class', 'factsMoved', 'indexChanged', 'recovered', 'relationsAdded', 'source', 'target']);
    assert.ok(!ex.out.includes('gardening'));
    assert.equal(b.node('brain.mjs', ['nodes', 'status', '--json'], env).code, 0);
  });
});
