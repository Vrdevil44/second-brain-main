import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  EFFECTS,
  PARSER_INFO,
  DEFAULTS,
  buildFileMapFs,
  buildFileMapGit,
  selectFiles,
  inspect,
  answerCalls,
  answerContains,
  diffFileMaps,
  writeBundle,
} from '../scripts/self-inspect.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTree(filesObj) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-'));
  for (const [relpath, content] of Object.entries(filesObj)) {
    const fullpath = path.join(root, relpath);
    const dir = path.dirname(fullpath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fullpath, content);
  }
  return root;
}

function computeSha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

describe('inventory and selection', () => {
  it('fs inventory hashes every file and sets parseable flags', async () => {
    const root = makeTree({
      'mod.mjs': 'export const x = 1;',
      'doc.md': '# README',
      'nested/lib.js': 'module.exports = {};',
    });
    const map = await buildFileMapFs(root);
    assert.strictEqual(map.source, 'fs');
    assert.strictEqual(map.files.length, 3);
    // Check sorting by path
    assert.deepStrictEqual(
      map.files.map((f) => f.path),
      ['doc.md', 'mod.mjs', 'nested/lib.js']
    );
    // Check digests and parseable flags
    const docFile = map.files.find((f) => f.path === 'doc.md');
    const modFile = map.files.find((f) => f.path === 'mod.mjs');
    const libFile = map.files.find((f) => f.path === 'nested/lib.js');
    assert.strictEqual(
      docFile.digest,
      computeSha256(Buffer.from('# README'))
    );
    assert.strictEqual(docFile.parseable, false);
    assert.strictEqual(
      modFile.digest,
      computeSha256(Buffer.from('export const x = 1;'))
    );
    assert.strictEqual(modFile.parseable, true);
    assert.strictEqual(
      libFile.digest,
      computeSha256(Buffer.from('module.exports = {};'))
    );
    assert.strictEqual(libFile.parseable, true);
    // texts should only contain parseable files
    assert.strictEqual(map.texts.has('doc.md'), false);
    assert.strictEqual(map.texts.has('mod.mjs'), true);
    assert.strictEqual(map.texts.has('nested/lib.js'), true);
  });

  it('default selection excludes vendor/, archive/, and *.min.js', async () => {
    const root = makeTree({
      'src/app.mjs': 'export const app = 1;',
      'vendor/lib.mjs': 'export const lib = 1;',
      'archive/old.js': 'module.exports = {};',
      'src/bundle.min.js': 'var x=1;',
    });
    const map = await buildFileMapFs(root);
    const { selected, unselected } = selectFiles(map.files, null);
    assert.deepStrictEqual(selected, ['src/app.mjs']);
    assert.ok(unselected.includes('vendor/lib.mjs'));
    assert.ok(unselected.includes('archive/old.js'));
    assert.ok(unselected.includes('src/bundle.min.js'));
  });

  it('explicit select prefixes filter to parseable files under those prefixes', async () => {
    const root = makeTree({
      'src/a.mjs': 'export const a = 1;',
      'src/b.js': 'module.exports = {};',
      'lib/c.mjs': 'export const c = 1;',
      'lib/readme.md': '# lib',
    });
    const map = await buildFileMapFs(root);
    const { selected, unselected } = selectFiles(map.files, ['src/']);
    assert.deepStrictEqual(selected, ['src/a.mjs', 'src/b.js']);
    assert.ok(unselected.includes('lib/c.mjs'));
    assert.ok(unselected.includes('lib/readme.md'));
  });
});

describe('graph extraction', () => {
  it('parses all selected files with zero skips and coverage full', async () => {
    const root = makeTree({
      'src/a.mjs': `
import { x } from './b.mjs';
import def from './c.mjs';
import * as ns from './d.mjs';
export const mine = 1;
`,
      'src/b.mjs': `
export function x() {}
export const z = 2;
`,
      'src/c.mjs': 'export default function() {}',
      'src/d.mjs': 'export function y() {}',
      'src/e.mjs': `
function handler() {
  if (pathname === '/api/ping') {}
  const hello = 'hello-literal';
}
`,
      'src/f.mjs': `
await import('./b.mjs');
await import(someVar);
`,
      'src/g.mjs': `
const { x } = require('./b.mjs');
const str = \`require('./nope.mjs')\`;
`,
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    assert.strictEqual(inspection.skips.length, 0);
    assert.strictEqual(inspection.coverage, 'full');
  });

  it('module a has correct imports and calls edges', async () => {
    const root = makeTree({
      'src/a.mjs': `
import { x } from './b.mjs';
import def from './c.mjs';
import * as ns from './d.mjs';
x();
def();
ns.y();
export const mine = 1;
`,
      'src/b.mjs': 'export function x() {}',
      'src/c.mjs': 'export default function() {}',
      'src/d.mjs': 'export function y() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const modA = inspection.modules.get('src/a.mjs');
    assert.ok(modA);
    // Check imports
    const imports = modA.imports;
    assert.ok(imports.some((imp) => imp.to === 'src/b.mjs' && imp.kind === 'import'));
    assert.ok(imports.some((imp) => imp.to === 'src/c.mjs'));
    assert.ok(imports.some((imp) => imp.to === 'src/d.mjs'));
    // Check calls
    const calls = modA.calls;
    assert.ok(calls.some((c) => c.to === 'src/b.mjs' && c.name === 'x'));
    assert.ok(calls.some((c) => c.to === 'src/c.mjs' && c.name === 'default'));
    assert.ok(calls.some((c) => c.to === 'src/d.mjs' && c.name === 'y'));
  });

  it('module f has loads edge for literal import and unknowns for non-literal', async () => {
    const root = makeTree({
      'src/f.mjs': `
await import('./b.mjs');
await import(someVar);
`,
      'src/b.mjs': 'export function x() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const modF = inspection.modules.get('src/f.mjs');
    assert.ok(modF);
    // Check loads edge for literal
    assert.ok(modF.loads.some((load) => load.to === 'src/b.mjs'));
    // Check unknowns for non-literal
    assert.ok(modF.unknowns.some((u) => /dynamic|variable/.test(u)));
  });

  it('module g has require edge to b and no edge to nope', async () => {
    const root = makeTree({
      'src/g.mjs': `
const { x } = require('./b.mjs');
const str = \`require('./nope.mjs')\`;
`,
      'src/b.mjs': 'export function x() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const modG = inspection.modules.get('src/g.mjs');
    assert.ok(modG);
    // Check require edge to b
    assert.ok(modG.imports.some((imp) => imp.to === 'src/b.mjs' && imp.kind === 'require'));
    // Ensure no edge to nope
    assert.ok(!modG.imports.some((imp) => imp.to === 'src/nope.mjs'));
  });

  it('entry detection: shebang sets entry true, plain module sets entry false', async () => {
    const root = makeTree({
      'src/cli.mjs': `#!/usr/bin/env node
export const app = 1;
`,
      'src/lib.mjs': 'export const lib = 1;',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const modCli = inspection.modules.get('src/cli.mjs');
    const modLib = inspection.modules.get('src/lib.mjs');
    assert.strictEqual(modCli.entry, true);
    assert.strictEqual(modLib.entry, false);
  });
});

describe('ask calls', () => {
  it('answerCalls by module path names direct callers', async () => {
    const root = makeTree({
      'src/a.mjs': `
import { x } from './b.mjs';
x();
`,
      'src/b.mjs': 'export function x() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerCalls(inspection, 'src/b.mjs');
    assert.strictEqual(record.operation, 'calls');
    assert.strictEqual(record.target, 'src/b.mjs');
    assert.ok(
      record.observations.some((o) => o.includes('src/a.mjs'))
    );
  });

  it('answerCalls lists transitive callers as closure, distinct from direct', async () => {
    const root = makeTree({
      'src/h.mjs': `
import { mine } from './a.mjs';
mine();
`,
      'src/a.mjs': `
import { x } from './b.mjs';
x();
export const mine = 1;
`,
      'src/b.mjs': 'export function x() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerCalls(inspection, 'src/b.mjs');
    assert.ok(
      record.observations.some((o) => o.includes('src/a.mjs')),
      'direct caller a is named',
    );
    assert.ok(
      record.observations.some((o) => /closure/i.test(o) && o.includes('src/h.mjs')),
      'transitive caller h is named in a closure observation',
    );
  });

  it('answerCalls by exported name resolves to that module', async () => {
    const root = makeTree({
      'src/a.mjs': `
import { x } from './b.mjs';
x();
`,
      'src/b.mjs': 'export function x() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerCalls(inspection, 'x');
    assert.strictEqual(record.operation, 'calls');
    assert.ok(record.observations.some((o) => o.includes('src/a.mjs')));
  });

  it('answerCalls with ambiguous name marks coverage partial and lists candidates', async () => {
    const root = makeTree({
      'src/a.mjs': `
import { x } from './b.mjs';
x();
`,
      'src/b.mjs': 'export function x() {}',
      'src/b2.mjs': 'export function x() {}',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerCalls(inspection, 'x');
    assert.strictEqual(record.coverage, 'partial');
    assert.ok(record.unknowns.some((u) => /ambiguous/.test(u)));
    assert.ok(
      record.observations.some((o) => o.includes('src/b.mjs'))
    );
    assert.ok(
      record.observations.some((o) => o.includes('src/b2.mjs'))
    );
  });

  it('answerCalls not found returns coverage none with boundary', async () => {
    const root = makeTree({
      'src/a.mjs': 'export const a = 1;',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerCalls(inspection, 'src/zzz.mjs');
    assert.strictEqual(record.coverage, 'none');
    assert.ok(record.unknowns.length > 0);
    assert.ok(record.unknowns.some((u) => /\d/.test(u)));
  });

  it('answerCalls unknowns mention dynamic/spawn blind spots', async () => {
    const root = makeTree({
      'src/a.mjs': 'export const a = 1;',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerCalls(inspection, 'src/a.mjs');
    assert.ok(
      record.unknowns.some((u) => /dynamic|spawn|child_process/i.test(u))
    );
  });
});

describe('ask contains', () => {
  it('answerContains finds literal in pathname comparison and infers handler', async () => {
    const root = makeTree({
      'src/e.mjs': `
function handler() {
  if (pathname === '/api/ping') {
    // handler logic
  }
}
`,
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerContains(inspection, '/api/ping');
    assert.strictEqual(record.operation, 'contains');
    assert.ok(
      record.observations.some((o) => o.includes('src/e.mjs'))
    );
    assert.ok(
      record.inferences.some((inf) => /handl/i.test(inf.claim))
    );
    const handlerInf = record.inferences.find((inf) => /handl/i.test(inf.claim));
    assert.ok(handlerInf, 'a handler inference exists');
    assert.ok(
      typeof handlerInf.basis === 'string' && handlerInf.basis.length > 0,
      'the handler inference carries a basis',
    );
  });

  it('answerContains plain string literal has no handler inference', async () => {
    const root = makeTree({
      'src/e.mjs': `
function handler() {
  const greeting = 'hello-literal';
}
`,
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerContains(inspection, 'hello-literal');
    assert.strictEqual(record.operation, 'contains');
    assert.ok(
      record.observations.some((o) => o.includes('src/e.mjs'))
    );
    assert.ok(
      !record.inferences.some((inf) => /handl/i.test(inf.claim))
    );
  });

  it('answerContains unselected file reports unknowns, not found claim', async () => {
    const root = makeTree({
      'src/app.mjs': 'export const app = 1;',
      'vendor/secret.mjs': 'export const secret = "secret-literal";',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerContains(inspection, 'secret-literal');
    assert.ok(
      !record.observations.some((o) => o.includes('secret-literal'))
    );
    assert.ok(record.unknowns.length > 0);
  });

  it('limitations include parser name and no runtime behaviour claim', async () => {
    const root = makeTree({
      'src/a.mjs': 'export const a = 1;',
    });
    const map = await buildFileMapFs(root);
    const inspection = await inspect(map, {});
    const record = answerContains(inspection, 'a');
    assert.ok(
      record.limitations.some((lim) => /@babel\/parser/.test(lim))
    );
    assert.ok(
      record.limitations.some((lim) => /no runtime behaviour is claimed/.test(lim))
    );
  });
});
function p2write(root, filesObj) {
  for (const [relpath, content] of Object.entries(filesObj)) {
    const fullpath = path.join(root, relpath);
    fs.mkdirSync(path.dirname(fullpath), { recursive: true });
    fs.writeFileSync(fullpath, content);
  }
}

describe('budgets and parse failures', () => {
  it('oversize: file larger than sizeCapBytes is skipped', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-oversize-'));
    try {
      const tree = {
        'good.mjs': 'export const x = 1;',
        'big.mjs': '// ' + 'x'.repeat(500) + '\n'.repeat(100),
      };
      p2write(root, tree);
      const fileMap = await buildFileMapFs(root);
      const inspection = await inspect(fileMap, { sizeCapBytes: 200 });
      const bigSkip = inspection.skips.find((s) => s.path === 'big.mjs');
      assert.ok(bigSkip, 'big.mjs should be in skips');
      assert.strictEqual(bigSkip.reason, 'oversize');
      assert.strictEqual(inspection.coverage, 'partial');
      assert.ok(
        fileMap.files.some((f) => f.path === 'big.mjs'),
        'big.mjs stays in the inventory (the file map)',
      );
      assert.ok(
        !inspection.modules.has('big.mjs'),
        'big.mjs is not parsed into a module',
      );
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('syntax error: broken source is skipped with parse-error', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-syntax-'));
    try {
      const tree = {
        'good.mjs': 'export const x = 1;',
        'bad.mjs': 'export const = ;',
      };
      p2write(root, tree);
      const fileMap = await buildFileMapFs(root);
      const inspection = await inspect(fileMap);
      const badSkip = inspection.skips.find((s) => s.path === 'bad.mjs');
      assert.ok(badSkip, 'bad.mjs should be in skips');
      assert.strictEqual(badSkip.reason, 'parse-error');
      assert.strictEqual(inspection.coverage, 'partial');
      const goodModule = inspection.modules.get('good.mjs');
      assert.ok(goodModule, 'good.mjs should still be parsed');
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('forced timeout: parseDeadlineMs 1 causes timeout skip', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-timeout-'));
    try {
      let content = 'export const x = 1;\n';
      for (let i = 0; i < 5000; i++) {
        content += `const v${i} = ${i};\n`;
      }
      const tree = { 'slow.mjs': content };
      p2write(root, tree);
      const fileMap = await buildFileMapFs(root);
      const inspection = await inspect(fileMap, { parseDeadlineMs: 1 });
      const slowSkip = inspection.skips.find((s) => s.path === 'slow.mjs');
      assert.ok(slowSkip, 'slow.mjs should be in skips');
      assert.strictEqual(slowSkip.reason, 'timeout');
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('forced heap exhaustion: giant array causes heap or worker skip', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-heap-'));
    try {
      const content =
        'export const a = [' + '1,'.repeat(2000000) + '];';
      const tree = { 'huge.mjs': content };
      p2write(root, tree);
      const fileMap = await buildFileMapFs(root);
      const inspection = await inspect(fileMap, {
        sizeCapBytes: 33554432,
        heapCapMb: 64,
        parseDeadlineMs: 60000,
      });
      const hugeSkip = inspection.skips.find((s) => s.path === 'huge.mjs');
      assert.ok(hugeSkip, 'huge.mjs should be in skips');
      assert.ok(
        hugeSkip.reason === 'heap' || hugeSkip.reason === 'worker',
        `reason should be heap or worker, got ${hugeSkip.reason}`,
      );
      assert.strictEqual(inspection.coverage, 'partial');
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('cumulative budget: parseBudgetMs 1 causes budget skip for later files', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-budget-'));
    try {
      const tree = {
        'a.mjs': 'export const a = 1;',
        'b.mjs': 'export const b = 2;',
        'c.mjs': 'export const c = 3;',
        'd.mjs': 'export const d = 4;',
      };
      p2write(root, tree);
      const fileMap = await buildFileMapFs(root);
      const inspection = await inspect(fileMap, { parseBudgetMs: 1 });
      const budgetSkips = inspection.skips.filter((s) => s.reason === 'budget');
      assert.ok(
        budgetSkips.length >= 2,
        `expected >= 2 budget skips, got ${budgetSkips.length}`,
      );
      assert.strictEqual(inspection.coverage, 'partial');
      const parsed = Array.from(inspection.modules.keys()).sort();
      const all = ['a.mjs', 'b.mjs', 'c.mjs', 'd.mjs'];
      const skipped = all.filter((p) => !parsed.includes(p));
      assert.ok(
        parsed.length > 0 || skipped.length === all.length,
        'either at least one parsed or all skipped',
      );
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });
});

function p2git(dir, args) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  env.GIT_AUTHOR_DATE = '2026-01-01T00:00:00Z';
  env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
  return spawnSync('git', args, { cwd: dir, env, stdio: 'pipe' });
}

function p2repo(dir) {
  p2git(dir, ['init', '-q']);
  p2git(dir, ['config', 'user.name', 'SI Test']);
  p2git(dir, ['config', 'user.email', 'si@test.invalid']);
}

function p2commit(dir, message) {
  const r = p2git(dir, ['commit', '-q', '-m', message]);
  assert.strictEqual(r.status, 0, 'git commit failed: ' + r.stderr);
}

describe('diff', () => {
  it('add/change/remove: diffFileMaps tracks file lifecycle', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-diff-'));
    try {
      p2repo(root);
      const commit1Files = {
        'keep.mjs': 'export const keep = 1;',
        'change.mjs': 'export const v = 1;',
        'gone.mjs': 'export const gone = 1;',
      };
      p2write(root, commit1Files);
      p2git(root, ['add', '.']);
      p2commit(root, 'initial');
      const commit1Sha = spawnSync('git', ['rev-parse', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
      }).stdout.trim();
      fs.writeFileSync(
        path.join(root, 'change.mjs'),
        'export const v = 2;',
      );
      fs.unlinkSync(path.join(root, 'gone.mjs'));
      fs.writeFileSync(path.join(root, 'new.mjs'), 'export const n = 1;');
      p2git(root, ['add', '.']);
      p2commit(root, 'changes');
      const diff = await diffFileMaps(root, 'HEAD~1', 'HEAD');
      assert.strictEqual(diff.summary.operation, 'diff');
      assert.strictEqual(diff.summary.coverage, 'full');
      const recordsByPath = new Map(diff.records.map((r) => [r.target, r]));
      const removedRecord = recordsByPath.get('gone.mjs');
      assert.ok(removedRecord, 'should have record for gone.mjs');
      assert.ok(
        removedRecord.observations.some((o) => o.includes('removed')),
        'gone.mjs record should contain removed',
      );
      const addedRecord = recordsByPath.get('new.mjs');
      assert.ok(addedRecord, 'should have record for new.mjs');
      assert.ok(
        addedRecord.observations.some((o) => o.includes('added')),
        'new.mjs record should contain added',
      );
      const changedRecord = recordsByPath.get('change.mjs');
      assert.ok(changedRecord, 'should have record for change.mjs');
      assert.ok(
        changedRecord.observations.some((o) => o.includes('changed')),
        'change.mjs record should contain changed',
      );
      assert.ok(
        !recordsByPath.has('keep.mjs'),
        'keep.mjs should not have a diff-path record',
      );
      const summaryText = JSON.stringify(diff.summary.observations);
      assert.match(summaryText, /1.*added/i);
      assert.match(summaryText, /1.*removed/i);
      assert.match(summaryText, /1.*changed/i);
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('edge delta only when parsed both sides: imports tracked in diff', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-diff-edge-'));
    try {
      p2repo(root);
      const commit1Files = {
        'keep.mjs': 'export const keep = 1;',
        'change.mjs': "import './keep.mjs'; export const v = 1;",
      };
      p2write(root, commit1Files);
      p2git(root, ['add', '.']);
      p2commit(root, 'initial');
      fs.writeFileSync(
        path.join(root, 'change.mjs'),
        'export const v = 2;',
      );
      p2git(root, ['add', '.']);
      p2commit(root, 'remove import');
      const diff = await diffFileMaps(root, 'HEAD~1', 'HEAD');
      const changeRecord = diff.records.find((r) => r.target === 'change.mjs');
      assert.ok(changeRecord, 'should have change.mjs record');
      const recordText = JSON.stringify(changeRecord);
      assert.match(recordText, /keep\.mjs/);
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('rename: removed + added with rename indication', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-diff-rename-'));
    try {
      p2repo(root);
      const commit1Files = {
        'keep.mjs': 'export const keep = 1;',
        'gone.mjs': 'export const gone = 1;',
      };
      p2write(root, commit1Files);
      p2git(root, ['add', '.']);
      p2commit(root, 'initial');
      fs.renameSync(
        path.join(root, 'gone.mjs'),
        path.join(root, 'moved.mjs'),
      );
      p2git(root, ['add', '.']);
      p2commit(root, 'rename');
      const diff = await diffFileMaps(root, 'HEAD~1', 'HEAD');
      const recordsByPath = new Map(diff.records.map((r) => [r.target, r]));
      const removedRecord = recordsByPath.get('gone.mjs');
      assert.ok(removedRecord, 'should have record for gone.mjs');
      assert.ok(
        removedRecord.observations.some((o) => o.includes('removed')),
        'gone.mjs record should contain removed',
      );
      const addedRecord = recordsByPath.get('moved.mjs');
      assert.ok(addedRecord, 'should have record for moved.mjs');
      assert.ok(
        addedRecord.observations.some((o) => o.includes('added')),
        'moved.mjs record should contain added',
      );
      const summaryText = JSON.stringify(diff.summary);
      assert.match(summaryText, /rename/i);
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('symlink and submodule: buildFileMapGit marks kind, skips parsing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-diff-link-'));
    try {
      p2repo(root);
      const commit1Files = {
        'keep.mjs': 'export const keep = 1;',
      };
      p2write(root, commit1Files);
      p2git(root, ['add', '.']);
      p2commit(root, 'initial');
      const keepPath = path.join(root, 'keep.mjs');
      const symlinkPath = path.join(root, 'link.mjs');
      fs.symlinkSync(keepPath, symlinkPath);
      p2git(root, ['add', 'link.mjs']);
      const commit1Sha = spawnSync('git', ['rev-parse', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
      }).stdout.trim();
      p2git(root, [
        'update-index',
        '--add',
        '--cacheinfo',
        `160000,${commit1Sha},submod`,
      ]);
      p2commit(root, 'add link and submodule');
      const fileMap = await buildFileMapGit(root, 'HEAD');
      const symlinkFile = fileMap.files.find((f) => f.path === 'link.mjs');
      assert.ok(symlinkFile, 'should have symlink file');
      assert.strictEqual(symlinkFile.kind, 'symlink');
      assert.strictEqual(symlinkFile.parseable, false);
      const submodFile = fileMap.files.find((f) => f.path === 'submod');
      assert.ok(submodFile, 'should have submodule file');
      assert.strictEqual(submodFile.kind, 'submodule');
      assert.strictEqual(submodFile.parseable, false);
      const inspection = await inspect(fileMap);
      assert.ok(!inspection.modules.has('link.mjs'));
      assert.ok(!inspection.modules.has('submod'));
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });
});

describe('evidence hygiene', () => {
  it('determinism: same tree produces identical evidence_id and digest', async () => {
    const root1 = fs.mkdtempSync(path.join(os.tmpdir(), 'si-det-1-'));
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'si-det-2-'));
    try {
      const tree = {
        'mod.mjs': 'export const x = 1;',
        'other.mjs': 'import { x } from "./mod.mjs"; export const y = x + 1;',
      };
      p2write(root1, tree);
      p2write(root2, tree);
      const map1 = await buildFileMapFs(root1);
      const map2 = await buildFileMapFs(root2);
      const insp1 = await inspect(map1);
      const insp2 = await inspect(map2);
      assert.strictEqual(
        insp1.inventory.evidence_id,
        insp2.inventory.evidence_id,
        'evidence_id should be identical',
      );
      assert.strictEqual(
        insp1.inventory.digest,
        insp2.inventory.digest,
        'digest should be identical',
      );
    } finally {
      fs.rmSync(root1, { recursive: true });
      fs.rmSync(root2, { recursive: true });
    }
  });

  it('skip set changes the digest: different sizes cause different digests', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-skip-digest-'));
    try {
      const tree = {
        'small.mjs': 'export const x = 1;',
        'big.mjs': '// ' + 'y'.repeat(500),
      };
      p2write(root, tree);
      const fileMap = await buildFileMapFs(root);
      const insp1 = await inspect(fileMap);
      const insp2 = await inspect(fileMap, { sizeCapBytes: 100 });
      assert.notStrictEqual(
        insp1.inventory.digest,
        insp2.inventory.digest,
        'different skips should produce different digests',
      );
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('writeBundle refuses: knowledge, core, inbox segments rejected', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-refuse-'));
    try {
      const knowledgePath = path.join(root, 'knowledge', 'x.json');
      assert.throws(
        () => writeBundle(knowledgePath, {}),
        /refused/,
      );
      const corePath = path.join(root, 'core', 'x.json');
      assert.throws(
        () => writeBundle(corePath, {}),
        /refused/,
      );
      const inboxPath = path.join(root, 'inbox', 'x.json');
      assert.throws(
        () => writeBundle(inboxPath, {}),
        /refused/,
      );
      const normalPath = path.join(root, 'normal', 'x.json');
      fs.mkdirSync(path.dirname(normalPath), { recursive: true });
      writeBundle(normalPath, {});
      assert.ok(fs.existsSync(normalPath), 'normal path should exist');
      assert.throws(
        () => writeBundle(normalPath, {}),
        /EEXIST|exclusive/i,
        'second write should fail (exclusive create)',
      );
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });

  it('EFFECTS and PARSER_INFO match spec', () => {
    assert.deepStrictEqual(EFFECTS.network, false);
    assert.deepStrictEqual(EFFECTS.gitAllowlist, [
      'rev-parse',
      'ls-tree',
      'cat-file',
    ]);
    assert.strictEqual(PARSER_INFO.version, '7.24.7');
  });
});

describe('CLI', () => {
  it('unknown command exits with code 2', () => {
    const result = spawnSync(
      process.execPath,
      ['scripts/self-inspect.mjs', 'unknownCmd'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      },
    );
    assert.strictEqual(result.status, 2);
  });

  it('inventory with paging: --limit and --offset', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-cli-'));
    try {
      const tree = {
        'a.mjs': 'export const a = 1;',
        'b.mjs': 'export const b = 2;',
        'c.mjs': 'export const c = 3;',
      };
      p2write(root, tree);
      const result0 = spawnSync(
        process.execPath,
        [
          'scripts/self-inspect.mjs',
          'inventory',
          '--root',
          root,
          '--json',
          '--limit',
          '1',
          '--offset',
          '0',
        ],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        },
      );
      assert.strictEqual(result0.status, 0);
      const json0 = JSON.parse(result0.stdout);
      assert.ok(json0.summary);
      assert.strictEqual(json0.records.length <= 1, true);
      const result1 = spawnSync(
        process.execPath,
        [
          'scripts/self-inspect.mjs',
          'inventory',
          '--root',
          root,
          '--json',
          '--limit',
          '1',
          '--offset',
          '1',
        ],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        },
      );
      assert.strictEqual(result1.status, 0);
      const json1 = JSON.parse(result1.stdout);
      assert.notDeepStrictEqual(json0.records, json1.records);
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });
});

describe('golden set — real tree', () => {
  it('answerCalls(inspection, path) names expected callers', async () => {
    const repoRoot = REPO_ROOT;
    const fileMap = await buildFileMapGit(repoRoot, 'HEAD');
    const inspection = await inspect(fileMap, {
      select: ['scripts/', 'local-max/'],
    });
    const record = answerCalls(inspection, 'scripts/write-gate.mjs');
    assert.ok(record.operation === 'calls');
    const obsText = JSON.stringify(record.observations);
    assert.match(obsText, /scripts\/brain\.mjs/);
    assert.match(obsText, /scripts\/process-intake\.mjs/);
    assert.match(obsText, /scripts\/super-sync\.mjs/);
    assert.match(obsText, /scripts\/nn\.mjs/);
    assert.ok(!obsText.includes('scripts/decision-trace.mjs'));
  });

  it('answerCalls(inspection, name) is ambiguous for checkFact', async () => {
    const repoRoot = REPO_ROOT;
    const fileMap = await buildFileMapGit(repoRoot, 'HEAD');
    const inspection = await inspect(fileMap, {
      select: ['scripts/', 'local-max/'],
    });
    const record = answerCalls(inspection, 'checkFact');
    assert.strictEqual(record.operation, 'calls');
    const unknownsText = JSON.stringify(record.unknowns);
    assert.match(unknownsText, /ambiguous/);
    const obsText = JSON.stringify(record.observations);
    assert.match(obsText, /scripts\/write-gate\.mjs/);
    assert.match(obsText, /local-max\/ask\/v1\/write-gate\.mjs/);
  });
});
