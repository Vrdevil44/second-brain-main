// node-summary.test.mjs — NODE CONTENT lane (Phase 1): the maintained
// summary block for knowledge pages (design:
// hidden_files/node-content-design-2026-11-15.md, SYNC.md §9).
// QA separation: these tests were written by the coordinator BEFORE the
// build; the builder (Claude Code) may not edit them in the same change
// as the feature. The contract they pin:
//   scripts/node-summary-check.mjs  — stamp, verify, list-stale, census
//   scripts/refresh-node-summaries.mjs — spliceBlock, isMergeActive
// Parser inertness is pinned against the real build-graph parseFacts:
// a summary block must never change the facts a page yields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import * as chk from '../scripts/node-summary-check.mjs';
import * as ref from '../scripts/refresh-node-summaries.mjs';
import { scanCorpus } from '../scripts/semantic-retrieval.mjs';
import { parseFacts } from '../scripts/build-graph.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const CHECK = join(REPO, 'scripts', 'node-summary-check.mjs');
const TODAY = '2026-11-15';

// ---------- fixtures ----------
// A father-like page: no prose intro, no ## Facts heading, active +
// superseded facts, one superseded fact whose successor lives on
// ANOTHER page (cross-page successor stamp input).
const PAGE_A = `---
id: person-sample
title: Sample Person
updated: 2026-11-01
tags: [person]
kind: person
state: active
---
# Sample Person
[F-1001] recorded:2026-10-01 valid:2026-10-01..none status:superseded superseded_by:F-1003 | Old note about the sample person | src:muse conf:observed key:sample-old ev:chat
[F-1002] recorded:2026-10-02 valid:2026-10-02..none status:active | Sample person lives in Burnaby and works at F12 | src:muse conf:stated key:sample-lives ev:chat
[F-1003] recorded:2026-10-03 valid:2026-10-03..none status:active | Sample person born 15 July 1958, alone in India; saving for him is the top goal | src:muse conf:stated key:sample-born ev:chat
[F-1004] recorded:2026-10-04 valid:2026-10-04..none status:superseded superseded_by:F-2001 | Sample person planned a June trip | src:muse conf:stated key:sample-trip-old ev:chat
`;
// F-2001 lives on another page; it is F-1004's successor.
const PAGE_B = `---
id: topic-sample
title: Sample Topic
updated: 2026-11-01
tags: [topic]
kind: topic
state: active
---
# Sample Topic
[F-2001] recorded:2026-10-05 valid:2026-10-05..none status:active | Sample person trip moved to January, budget dependent | src:muse conf:stated key:sample-trip ev:chat
`;
const FACT_MAP = new Map();
for (const t of [PAGE_A, PAGE_B]) for (const l of chk.factLinesOf(t)) FACT_MAP.set(chk.parseFactLine(l).id, l);

// A place-like page: intro prose, ## Facts heading, meta/scaffolding
// facts (wiring provenance, parent chain, internal mentions) that must
// be excluded from coverage and never cited as content.
const PAGE_C = `---
id: place-sample
title: Sampletown
updated: 2026-11-15
tags: [places, city]
kind: place
state: active
parent: place-sampleland
---

# Sampletown

His town. He grew up here.

## Facts

[F-3001] recorded:2026-11-15 valid:2026-11-15..none status:active | Wiring capture: provenance for this page's mention wiring | src:muse conf:observed key:wiring-place-sample-provenance ev:knowledge-grep
[F-3002] recorded:2026-11-15 valid:2026-11-15..none status:active | Sampletown is a city on the Yamuna River in Uttar Pradesh | src:muse conf:observed key:sampletown-river ev:https://en.wikipedia.org/wiki/Sampletown
[F-3003] recorded:2026-11-15 valid:2026-11-15..none status:active | Sampletown's population was 256,838 in the 2011 census | src:muse conf:observed key:sampletown-population ev:https://en.wikipedia.org/wiki/Sampletown
[F-3004] recorded:2026-11-15 valid:2026-11-15..none status:active | Internal structure: place-sample sits in the chain place-sample → place-sampleland | src:muse conf:observed key:sampletown-parent-chain ev:place-page-frontmatter
[F-3005] recorded:2026-11-15 valid:2026-11-15..none status:active | Internal cross-links: Sampletown is mentioned on 9 lines across 4 files | src:muse conf:observed key:sampletown-internal-mentions ev:knowledge-grep
[F-3006] recorded:2026-11-15 valid:2026-11-15..none status:active | Moved: see the canonical record | src:muse conf:observed key:sampletown-moved ev:legacy
`;

const GOOD_BLOCK_A = `## Summary

Sample person, born 15 July 1958, lives alone in India; saving for him is the top goal, and he also lives in Burnaby and works at F12 in the current record. (F-1002, F-1003)

### The trip

- An earlier plan had the trip in June. (F-1004)`;

const GOOD_BLOCK_C = `## Summary

Sampletown is a city on the Yamuna River in Uttar Pradesh; his town, where he grew up. (F-3002)

### The city

- Population was 256,838 in the 2011 census. (F-3003)`;

function withBlock(page, inner, attrs) {
  const facts = chk.factLinesOf(page).filter((l) => chk.parseFactLine(l).status === 'active').length;
  const stamp = chk.computeStamp(page, FACT_MAP);
  const a = attrs || { facts, stamp, refreshed: TODAY };
  const block = `<!-- node-summary v1 facts=${a.facts} stamp=${a.stamp} refreshed=${a.refreshed} -->\n${inner}\n<!-- /node-summary -->`;
  // insert before the first fact line (fixtures keep it simple)
  const idx = page.indexOf('[F-');
  return page.slice(0, idx) + block + '\n' + page.slice(idx);
}

// ---------- fact parsing + meta exclusion ----------
test('parseFactLine reads id, status, key, text, successor', () => {
  const f = chk.parseFactLine(chk.factLinesOf(PAGE_A)[0]);
  assert.equal(f.id, 'F-1001');
  assert.equal(f.status, 'superseded');
  assert.equal(f.supersededBy, 'F-1003');
  assert.equal(f.key, 'sample-old');
  assert.match(f.text, /Old note about the sample person/);
});

test('isMetaFact excludes wiring, provenance, gap, parent-chain, mention indexes and stubs', () => {
  const facts = chk.factLinesOf(PAGE_C).map((l) => chk.parseFactLine(l));
  const byId = Object.fromEntries(facts.map((f) => [f.id, f]));
  assert.equal(chk.isMetaFact(byId['F-3001']), true, 'wiring provenance is meta');
  assert.equal(chk.isMetaFact(byId['F-3004']), true, 'parent chain is meta');
  assert.equal(chk.isMetaFact(byId['F-3005']), true, 'internal mentions is meta');
  assert.equal(chk.isMetaFact(byId['F-3006']), true, 'Moved: stub is meta');
  assert.equal(chk.isMetaFact(byId['F-3002']), false, 'city fact is content');
  assert.equal(chk.isMetaFact(byId['F-3003']), false, 'population fact is content');
  const gap = chk.parseFactLine('[F-3007] recorded:2026-10-15 valid:2026-10-15..none status:dormant | Sampletown: mentioned but had no node | src:muse conf:observed key:gap-place-sample ev:scan');
  assert.equal(chk.isMetaFact(gap), true, 'gap record is meta');
});

// ---------- the stamp ----------
test('stamp is stable for identical input and 8 hex chars', () => {
  const s1 = chk.computeStamp(PAGE_A, FACT_MAP);
  assert.equal(s1, chk.computeStamp(PAGE_A, FACT_MAP));
  assert.match(s1, /^[0-9a-f]{8}$/);
});

test('stamp changes when a fact line, the parent, or the intro changes', () => {
  const base = chk.computeStamp(PAGE_C, FACT_MAP);
  const factChanged = PAGE_C.replace('256,838', '256,839');
  assert.notEqual(chk.computeStamp(factChanged, FACT_MAP), base, 'fact line change');
  const parentChanged = PAGE_C.replace('parent: place-sampleland', 'parent: place-otherland');
  assert.notEqual(chk.computeStamp(parentChanged, FACT_MAP), base, 'parent change');
  const introChanged = PAGE_C.replace('He grew up here.', 'He grew up here, mostly.');
  assert.notEqual(chk.computeStamp(introChanged, FACT_MAP), base, 'intro change');
});

test('stamp follows cross-page successors and ignores block content', () => {
  const base = chk.computeStamp(PAGE_A, FACT_MAP);
  const succChanged = new Map(FACT_MAP);
  succChanged.set('F-2001', chk.factLinesOf(PAGE_B)[0].replace('January', 'February'));
  assert.notEqual(chk.computeStamp(PAGE_A, succChanged), base, 'successor line is a stamp input');
  const blocked = withBlock(PAGE_A, GOOD_BLOCK_A);
  assert.equal(chk.computeStamp(blocked, FACT_MAP), base, 'the block itself is not a stamp input');
});

// ---------- block extraction ----------
test('extractBlock parses marker attrs and inner text; none when absent', () => {
  assert.equal(chk.extractBlock(PAGE_A), null);
  const b = chk.extractBlock(withBlock(PAGE_A, GOOD_BLOCK_A));
  assert.equal(b.attrs.facts, 2);
  assert.equal(b.attrs.refreshed, TODAY);
  assert.match(b.inner, /## Summary/);
});

test('extractBlock reports an error on a double block (double-insert guard)', () => {
  const once = withBlock(PAGE_A, GOOD_BLOCK_A);
  const twice = withBlock(once, GOOD_BLOCK_A);
  const b = chk.extractBlock(twice);
  assert.ok(b && b.error, 'two blocks must be an error, never silently read');
});

// ---------- verify ----------
test('verify passes a well-formed block (thin tier, full coverage)', () => {
  assert.deepEqual(chk.verifyBlock(withBlock(PAGE_A, GOOD_BLOCK_A), FACT_MAP), []);
  assert.deepEqual(chk.verifyBlock(withBlock(PAGE_C, GOOD_BLOCK_C), FACT_MAP), []);
});

test('verify fails a citation to a fact that is not on the page', () => {
  const bad = GOOD_BLOCK_A.replace('(F-1004)', '(F-9999)');
  const problems = chk.verifyBlock(withBlock(PAGE_A, bad), FACT_MAP);
  assert.ok(problems.some((p) => /F-9999/.test(p)), problems.join('; '));
});

test('verify fails a citation to a real fact that lives on another page', () => {
  // F-1002 exists in the tree (on PAGE_A) but not on PAGE_C, and it is
  // not the successor of any PAGE_C fact: citations are page-local.
  const bad = GOOD_BLOCK_C.replace('(F-3003)', '(F-1002)');
  const problems = chk.verifyBlock(withBlock(PAGE_C, bad), FACT_MAP);
  assert.ok(problems.some((p) => /F-1002/.test(p)), problems.join('; '));
});

test('verify fails when an active non-meta fact is left uncited (coverage)', () => {
  const bad = GOOD_BLOCK_C.replace('\n\n### The city\n\n- Population was 256,838 in the 2011 census. (F-3003)', '');
  const problems = chk.verifyBlock(withBlock(PAGE_C, bad), FACT_MAP);
  assert.ok(problems.some((p) => /F-3003/.test(p)), problems.join('; '));
});

test('verify fails parser-poison lines: line-initial [F-, relation arrow, em-dash', () => {
  const arrow = GOOD_BLOCK_C.replace('is a city', 'is a city → CONTEXT [F-3003] and a city');
  assert.ok(chk.verifyBlock(withBlock(PAGE_C, arrow), FACT_MAP).length > 0, 'arrow must fail');
  const dash = GOOD_BLOCK_C.replace('Uttar Pradesh; his town', 'Uttar Pradesh — his town');
  assert.ok(chk.verifyBlock(withBlock(PAGE_C, dash), FACT_MAP).length > 0, 'em-dash must fail');
  const bracket = GOOD_BLOCK_A + '\n- [F-1002] repeated as a line start';
  assert.ok(chk.verifyBlock(withBlock(PAGE_A, bracket), FACT_MAP).length > 0, 'line-initial bracket must fail');
});

test('lexical guard: a number or name the cited facts do not carry fails', () => {
  const badNum = GOOD_BLOCK_A.replace('15 July 1958', '15 July 1959');
  assert.ok(chk.verifyBlock(withBlock(PAGE_A, badNum), FACT_MAP).some((p) => /1959|lexical/i.test(p)));
  const badName = GOOD_BLOCK_A.replace('Burnaby', 'Kelowna');
  assert.ok(chk.verifyBlock(withBlock(PAGE_A, badName), FACT_MAP).some((p) => /Kelowna|lexical/i.test(p)));
});

test('lexical guard: a capitalised word starting a sentence mid-line is sentence case, not a name', () => {
  const block = GOOD_BLOCK_A.replace('- An earlier plan had the trip in June. (F-1004)',
    '- He lives in Burnaby now. This is the current record. (F-1002)');
  assert.deepEqual(chk.verifyBlock(withBlock(PAGE_A, block), FACT_MAP), [],
    'mid-line sentence starts are exempt; only true names are checked');
});

test('status guard: citing a superseded fact needs history framing', () => {
  const unframed = GOOD_BLOCK_A.replace('- An earlier plan had the trip in June. (F-1004)',
    '- The June trip is settled and final. (F-1004)');
  assert.ok(chk.verifyBlock(withBlock(PAGE_A, unframed), FACT_MAP).length > 0, 'superseded cite without framing must fail');
  assert.deepEqual(chk.verifyBlock(withBlock(PAGE_A, GOOD_BLOCK_A), FACT_MAP), [], 'the history-framed superseded cite in the good block passes');
});

test('verify fails a stale marker (facts count or stamp mismatch)', () => {
  const page = withBlock(PAGE_A, GOOD_BLOCK_A, { facts: 99, stamp: chk.computeStamp(PAGE_A, FACT_MAP), refreshed: TODAY });
  assert.ok(chk.verifyBlock(page, FACT_MAP).some((p) => /stale|facts/i.test(p)));
});

test('verify fails a summary paragraph over 60 words and a sub-note over 40', () => {
  const longPara = '## Summary\n\n' + 'word '.repeat(61).trim() + ' (F-3002)\n\n### The city\n\n- Population was 256,838 in the 2011 census. (F-3003)';
  assert.ok(chk.verifyBlock(withBlock(PAGE_C, longPara), FACT_MAP).length > 0, 'long paragraph must fail');
  const longNote = GOOD_BLOCK_C.replace('Population was 256,838 in the 2011 census.', 'Population ' + 'counted carefully '.repeat(18) + 'was 256,838 in the 2011 census.');
  assert.ok(chk.verifyBlock(withBlock(PAGE_C, longNote), FACT_MAP).length > 0, 'long sub-note must fail');
});

test('verify fails a block carrying a secret-shaped string', () => {
  const bad = GOOD_BLOCK_C + '\n- Note: token ghp_1234567890abcdefghijklmnopqrstuv here. (F-3002)';
  assert.ok(chk.verifyBlock(withBlock(PAGE_C, bad), FACT_MAP).some((p) => /secret/i.test(p)));
});

// ---------- whole-file guard ----------
test('wholeFileGuard allows only the block, the updated bump and an added Facts heading', () => {
  const after = ref.spliceBlock(PAGE_A, GOOD_BLOCK_A, { today: TODAY, factLineById: FACT_MAP });
  assert.deepEqual(chk.wholeFileGuard(PAGE_A, after), []);
  const tampered = after.replace('key:sample-born', 'key:sample-b0rn');
  assert.ok(chk.wholeFileGuard(PAGE_A, tampered).length > 0, 'a changed fact line must fail the guard');
});

// ---------- splice (refresher core) ----------
test('spliceBlock inserts after the intro, before ## Facts, and stamps the marker', () => {
  const out = ref.spliceBlock(PAGE_C, GOOD_BLOCK_C, { today: TODAY, factLineById: FACT_MAP });
  const bi = out.indexOf('<!-- node-summary');
  assert.ok(bi > out.indexOf('His town.'), 'block sits after the intro');
  assert.ok(bi < out.indexOf('## Facts'), 'block sits above the Facts heading');
  assert.match(out, new RegExp(`<!-- node-summary v1 facts=6 stamp=${chk.computeStamp(PAGE_C, FACT_MAP)} refreshed=${TODAY} -->`));
  assert.ok(out.includes(`updated: ${TODAY}`), 'frontmatter updated bumped');
  assert.deepEqual(chk.verifyBlock(out, FACT_MAP), [], 'spliced page verifies');
});

test('spliceBlock adds a ## Facts heading when the page has facts but none', () => {
  const out = ref.spliceBlock(PAGE_A, GOOD_BLOCK_A, { today: TODAY, factLineById: FACT_MAP });
  assert.ok(out.includes('## Facts'), 'heading added');
  assert.ok(out.indexOf('<!-- /node-summary -->') < out.indexOf('## Facts'), 'block above the heading');
  assert.ok(out.indexOf('## Facts') < out.indexOf('[F-1001]'), 'heading above the fact lines');
});

test('spliceBlock refreshes in place: still exactly one block, new content', () => {
  const once = ref.spliceBlock(PAGE_C, GOOD_BLOCK_C, { today: TODAY, factLineById: FACT_MAP });
  const changed = GOOD_BLOCK_C.replace('256,838', '256,838');
  const twice = ref.spliceBlock(once, changed, { today: TODAY, factLineById: FACT_MAP });
  assert.equal((twice.match(/<!-- node-summary/g) || []).length, 1, 'never two blocks');
  assert.deepEqual(chk.verifyBlock(twice, FACT_MAP), []);
});

test('spliceBlock leaves every fact line byte-identical', () => {
  const out = ref.spliceBlock(PAGE_C, GOOD_BLOCK_C, { today: TODAY, factLineById: FACT_MAP });
  assert.deepEqual(chk.factLinesOf(out), chk.factLinesOf(PAGE_C));
});

// ---------- parser inertness against the real build-graph ----------
test('a spliced block does not change what build-graph parses from a real page', () => {
  const real = readFileSync(join(REPO, 'knowledge', 'people', 'father.md'), 'utf8');
  const before = parseFacts(real).map((f) => `${f.id}:${f.status}`);
  const block = '## Summary\n\nA short summary paragraph with no citations needed for this inertness check.\n';
  const after = ref.spliceBlock(real, block, { today: TODAY, factLineById: new Map() });
  const parsed = parseFacts(after).map((f) => `${f.id}:${f.status}`);
  assert.deepEqual(parsed, before, 'fact ids and statuses must be identical');
});

// ---------- merge-active guard ----------
test('isMergeActive follows .brain/merge.lock liveness', () => {
  const root = mkdtempSync(join(tmpdir(), 'ns-lock-'));
  mkdirSync(join(root, '.brain'), { recursive: true });
  assert.equal(ref.isMergeActive(root), false, 'no lock, no merge');
  writeFileSync(join(root, '.brain', 'merge.lock'), `${process.pid} ${Date.now()}\n`);
  assert.equal(ref.isMergeActive(root), true, 'own live pid holds the lock');
  writeFileSync(join(root, '.brain', 'merge.lock'), `99999999 ${Date.now()}\n`);
  assert.equal(ref.isMergeActive(root), false, 'dead pid is not an active merge');
});

// ---------- CLI: list-stale + census on a fixture tree ----------
function fixtureTree() {
  const root = mkdtempSync(join(tmpdir(), 'ns-tree-'));
  mkdirSync(join(root, 'knowledge', 'people'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'places'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'people', 'sample.md'), PAGE_A);
  writeFileSync(join(root, 'knowledge', 'topics', 'sample.md'), PAGE_B);
  writeFileSync(join(root, 'knowledge', 'places', 'sampletown.md'), withBlock(PAGE_C, GOOD_BLOCK_C));
  writeFileSync(join(root, 'knowledge', 'places', 'empty.md'), `---\nid: place-empty\ntitle: Empty\nupdated: 2026-11-01\ntags: [places]\nkind: place\nstate: active\n---\n# Empty\n\nNothing here yet.\n\n## Facts\n`);
  return root;
}

test('CLI --list-stale lists the block-less page with facts, not the current or zero-fact page', () => {
  const root = fixtureTree();
  const r = spawnSync(process.execPath, [CHECK, '--list-stale', '--root', root, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const stale = JSON.parse(r.stdout);
  const pages = stale.map((s) => s.page);
  assert.ok(pages.some((p) => p.endsWith('people/sample.md')), 'page without a block is stale-listed');
  assert.ok(!pages.some((p) => p.endsWith('sampletown.md')), 'current block is not stale');
  assert.ok(!pages.some((p) => p.endsWith('empty.md')), 'zero-fact page is not listed');
});

test('corpus inertness: scanCorpus skips summary-block lines entirely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ns-corpus-'));
  mkdirSync(join(dir, 'knowledge', 'people'), { recursive: true });
  const page = ['---', 'id: person-corpus', 'title: Corpus Fixture', 'updated: 2026-11-15', '---', '# Corpus Fixture', '',
    '<!-- node-summary v1 facts=2 stamp=xxxxxxxx refreshed=2026-11-15 -->',
    '## Summary', '',
    'A corpus fixture person with two facts on record. (F-3001, F-3002)',
    '<!-- /node-summary -->', '',
    '## Facts', '',
    '[F-3001] recorded:2026-11-01 status:active | First real fact line | src:test key:corpus-one',
    '[F-3002] recorded:2026-11-01 status:active | Second real fact line | src:test key:corpus-two',
    ''].join('\n');
  writeFileSync(join(dir, 'knowledge', 'people', 'corpus.md'), page);
  const facts = scanCorpus(dir);
  assert.deepEqual(facts.map((f) => f.id), ['F-3001', 'F-3002'],
    'the retrieval corpus must contain exactly the real fact lines, never summary prose');
  assert.ok(facts.every((f) => f.text.startsWith('[F-')), 'corpus texts are the fact lines themselves');
});

test('CLI --census reports classes and the summary axis', () => {
  const root = fixtureTree();
  const r = spawnSync(process.execPath, [CHECK, '--census', '--root', root, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(r.stdout);
  assert.equal(c.totals.pages, 4);
  assert.equal(c.totals.summaryPresent, 1);
  assert.equal(c.totals.summaryCurrent, 1);
  assert.equal(c.totals.summaryMissing, 2, 'two pages with facts have no summary');
});

test('CLI --verify exits 0 on a good page and 1 on a bad one', () => {
  const root = fixtureTree();
  const good = spawnSync(process.execPath, [CHECK, '--verify', join(root, 'knowledge', 'places', 'sampletown.md'), '--root', root], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stdout + good.stderr);
  const bad = spawnSync(process.execPath, [CHECK, '--verify', join(root, 'knowledge', 'people', 'sample.md'), '--root', root], { encoding: 'utf8' });
  assert.equal(bad.status, 1, 'a page with facts and no block fails verify (missing summary)');
});
