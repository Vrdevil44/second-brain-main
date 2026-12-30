// Wiring lane (2026-11-15): dictionaries become THINGS once their terms land as
// governed fact lines on the dictionary page itself (owner decision reversing
// the Births-1 "definitions never enter the graph" projection-only design).
// Written by the coordinator BEFORE the build (QA separation).
// Contracts pinned here:
//  - loadFiles must load knowledge/library/dictionaries/*.md as library files
//    with their real subpath, so merged term facts form the dict thing.
//  - A dictionary page with NO fact lines keeps the legacy projection node.
//  - loadDictionaries term counts ignore appended fact lines.
//  - parseRegistry picks the description from the "What it does" column BY
//    HEADER NAME (6-, 7- and 8-column tables), falling back to the last cell
//    when the header is absent.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseRegistry, loadDictionaries } from '../scripts/build-graph.mjs';

const REPO = join(fileURLToPath(import.meta.url), '..', '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');

const factLine = (n, text) => `[F-${String(n).padStart(4, '0')}] recorded:2026-11-15 valid:2026-11-15..none status:active | ${text} | src:muse conf:observed key:k${n} ev:knowledge/library/dictionaries/d1.md`;
const DICT_HEAD = ['---', 'id: dict-d1', 'title: D1 Test Dictionary', 'updated: 2026-11-15', 'tags: [dictionary]', 'kind: library', 'state: active', '---', '', '# D1 Test Dictionary', '', '## Alpha', 'the first term definition', '', '## Beta', 'the second term definition', ''].join('\n');

function fixture({ withFacts }) {
  const root = mkdtempSync(join(tmpdir(), 'wire-dict-'));
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'),
    `[F-0001] recorded:2026-11-15 valid:2026-11-15..none status:active | a plain topic fact | src:test conf:observed key:ka ev:none\n`);
  mkdirSync(join(root, 'knowledge', 'library', 'dictionaries'), { recursive: true });
  let body = DICT_HEAD;
  if (withFacts) {
    body += factLine(2, 'Alpha: the first term definition') + '\n' + factLine(3, 'Beta: the second term definition') + '\n';
  }
  writeFileSync(join(root, 'knowledge', 'library', 'dictionaries', 'd1.md'), body);
  return root;
}
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const graph = (root) => JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));

describe('wiring: dictionary things', () => {
  test('a dictionary page carrying fact lines becomes a THING with the facts inside', () => {
    const root = fixture({ withFacts: true });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const matches = g.nodes.filter((n) => n.id === 'dict-d1');
    assert.equal(matches.length, 1, 'exactly one dict-d1 node (thing replaces projection)');
    const d = matches[0];
    assert.ok(Array.isArray(d.facts), 'dict node carries a facts array');
    assert.equal(d.facts.length, 2);
    assert.equal(d.factCount, 2);
    assert.equal(d.path, 'knowledge/library/dictionaries/d1.md');
    assert.equal(d.label, 'D1 Test Dictionary');
    assert.ok(d.facts.some((f) => f.id === 'F-0002' && /Alpha/.test(f.text)), 'term fact F-0002 inside');
    assert.ok(d.facts.some((f) => f.id === 'F-0003' && /Beta/.test(f.text)), 'term fact F-0003 inside');
  });

  test('a dictionary page with NO fact lines keeps the projection node', () => {
    const root = fixture({ withFacts: false });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const d = g.nodes.find((n) => n.id === 'dict-d1');
    assert.ok(d, 'projection node exists');
    assert.ok(!Array.isArray(d.facts), 'projection carries no facts array');
    assert.match(d.label, /2 terms/);
  });

  test('loadDictionaries term count ignores appended fact lines', () => {
    const root = fixture({ withFacts: true });
    const dicts = loadDictionaries(root);
    const d = dicts.find((x) => x.id === 'dict-d1');
    assert.ok(d);
    assert.equal(d.terms, 2);
  });
});

describe('wiring: parseRegistry description column by header name', () => {
  const row = (cells) => `| ${cells.join(' | ')} |`;
  const table = (header, rows) => ['# Skills Registry', '', row(header), row(header.map(() => '---')), ...rows.map(row), ''].join('\n');

  test('6-column legacy table', () => {
    const out = parseRegistry(table(
      ['Skill', 'Tier', 'Cost', 'Owner', 'Last run', 'What it does'],
      [['`s1`', '0', 'free', 'max', 'never', 'Does things.']],
    ), () => {});
    assert.equal(out.length, 1);
    assert.equal(out[0].what, 'Does things.');
  });

  test('7-column table with Status last: description is NOT the status', () => {
    const out = parseRegistry(table(
      ['Skill', 'Tier', 'Cost', 'Owner', 'Last run', 'What it does', 'Status'],
      [['`s1`', '2', 'api', 'max', 'never', 'Does things.', 'active']],
    ), () => {});
    assert.equal(out.length, 1);
    assert.equal(out[0].what, 'Does things.');
  });

  test('8-column table with an extra column after What it does', () => {
    const out = parseRegistry(table(
      ['Skill', 'Tier', 'Cost', 'Owner', 'Last run', 'What it does', 'Status', 'Runner'],
      [['`s1`', '0', 'free', 'max', 'never', 'Does things.', 'active', 'cli']],
    ), () => {});
    assert.equal(out.length, 1);
    assert.equal(out[0].what, 'Does things.');
  });

  test('no What-it-does header: falls back to the last cell', () => {
    const out = parseRegistry(table(
      ['Skill', 'Tier', 'Cost', 'Owner', 'Last run', 'Notes'],
      [['`s1`', '0', 'free', 'max', 'never', 'Legacy note.']],
    ), () => {});
    assert.equal(out.length, 1);
    assert.equal(out[0].what, 'Legacy note.');
  });

  test('escaped pipe inside the description still parses as one cell', () => {
    const content = ['# Skills Registry', '',
      '| Skill | Tier | Cost | Owner | Last run | What it does | Status |',
      '|---|---|---|---|---|---|---|',
      '| `s1` | 1 | free | max | never | Reads a \\| b and merges. | active |', ''].join('\n');
    const out = parseRegistry(content, () => {});
    assert.equal(out.length, 1);
    assert.equal(out[0].what, 'Reads a | b and merges.');
  });
});
