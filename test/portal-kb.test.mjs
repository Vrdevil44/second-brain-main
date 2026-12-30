// S-KB booklet-view acceptance guards — PRE-WRITTEN by Max (non-builder, QA separation).
// The builder RUNS this file (`node --test test/portal-kb.test.mjs`), never edits it.
// Packet: goals/dream-virtual-brain-build/hidden_files/s-kb-view-build-packet.md (FINAL, review deltas D1-D9).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const INDEX = path.join(ROOT, 'portal', 'index.html');
const CSS = path.join(ROOT, 'portal', 'styles.css');
const KBDIR = path.join(ROOT, 'portal', 'knowledge-base');
const BUILDKB = path.join(ROOT, 'portal', 'build-kb.mjs');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'publish-portal.yml');

const srcOf = (p) => readFileSync(p, 'utf8');
const need = (p, why) => assert.ok(existsSync(p), 'builder must produce ' + p + ' — ' + why);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// D7: hard-coded SHA-256 of each file in the DELIVERED bundle
// (goals/dream-virtual-brain-build/files/knowledge-base/docs-bundle/, 2026-10-23 ~20:24 PT).
// The three 2026-11-15 additions (faq, how-it-works, what-the-parts-are) are the KB
// reprogram batch's new draft sections; hashes added by the coordinator (non-builder
// seat) when the files landed, and tests (b) and (h) count 12 sections from then on.
const BUNDLE_HASHES = {
  'accomplishments.md': '161d9cac6865e5cab67f71a9592716e297203aa6b4fac876b9e0bb0487aa966d',
  'algorithms.md': 'c324b6124af469a4f710cb36ee5af5a28e2ef90502472da592d2108a038c4c75',
  'architecture.md': '58fa1a6392fc583f94f713c0185aaac2c699e8cc302a66ed2c47a889c4aa126d',
  'dictionary.md': '13166a068b6e0dfbdabb87dc51f3eab775aa6934e0282817ceb2ff564c1ed2be',
  'faq.md': 'de3c0b0420a29b3b13a47b39d4ab75c6312a99a1a638bf0b28437cef6aeb7749',
  'how-it-works.md': '34b94c9184e4a5334871a21a7824658b381b7b2696f2fd0cfa793bd1b8b46449',
  'log-feed.md': 'ced2ce34629e7ed52a39ed04695f6a8dae717600aa3cf8c4c5696acf90d99908',
  'manifest.md': '609129a1a5d42595abf33d2e849363006f59e73b9bb1d83a0954991feea6d067',
  'overview.md': 'ad545336c74ffd22343dda92558454af75d0ffb302344d3d39e129c6aa630376',
  'plan-and-gates.md': 'dc76289523041689fc8ce2ebdd87c3f4d00f61882025e32ed5f91853dfa7f5ec',
  'tech-stack.md': '3a13a6912bca8017056029d82ad40997bcbeb457bacf45144c34e7750b50fa87',
  'what-the-parts-are.md': 'b750c5e7cc4a25641c2cbc2f30afa70c1027c95e6ac802fcb0c1daee214f2058',
};

function kbSlice() {
  if (!existsSync(APP)) return '';
  const app = srcOf(APP);
  const a = app.indexOf('// ==== KB:begin ====');
  const b = app.indexOf('// ==== KB:end ====');
  if (a === -1 || b === -1 || b <= a) return '';
  return app.slice(a, b);
}

// ---------- (a) button + panel ----------
test('(a): one Knowledge Base button in topbar-actions + hidden dialog panel', () => {
  need(INDEX, 'button + panel markup live in index.html');
  const idx = srcOf(INDEX);
  const topbar = idx.indexOf('topbar-actions');
  const btn = idx.indexOf('id="open-kb"');
  assert.ok(topbar !== -1 && btn > topbar, '#open-kb must sit inside .topbar-actions');
  const tag = idx.slice(Math.max(0, btn - 120), btn + 120);
  assert.ok(/Knowledge Base/.test(tag), '#open-kb label must read "Knowledge Base"');
  assert.ok(/\bhidden\b/.test(tag), '#open-kb must ship with the hidden attribute (D4)');
  const panel = idx.indexOf('id="kb-panel"');
  assert.ok(panel !== -1, '#kb-panel markup must exist');
  const ptag = idx.slice(Math.max(0, panel - 200), panel + 200);
  assert.ok(/\bhidden\b/.test(ptag), '#kb-panel must be hidden by default');
  assert.ok(/role="dialog"/.test(ptag), '#kb-panel must carry role="dialog"');
  assert.ok(/aria-label=|aria-labelledby=/.test(ptag), '#kb-panel must carry an accessible label');
});

// ---------- (b) bundle fidelity by hash + build-kb output ----------
test('(b): portal/knowledge-base/ is exactly the 12 bundle files (SHA-256, D7) + build-kb output matches', () => {
  need(KBDIR, 'verbatim bundle copies live in portal/knowledge-base/');
  const files = readdirSync(KBDIR).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(files, Object.keys(BUNDLE_HASHES).sort(), 'exactly the 12 bundle files, no extras, no missing');
  for (const f of files) {
    const body = readFileSync(path.join(KBDIR, f));
    assert.ok(body.length > 0, f + ' must be non-empty');
    assert.equal(sha256(body), BUNDLE_HASHES[f], f + ' must be byte-identical to the delivered bundle (D7)');
  }
  need(BUILDKB, 'portal/build-kb.mjs must exist');
  const out = path.join(os.tmpdir(), 'kb-test-' + process.pid + '.json');
  execFileSync('node', [BUILDKB, out], { cwd: ROOT, encoding: 'utf8' });
  const json = JSON.parse(readFileSync(out, 'utf8'));
  assert.ok(Array.isArray(json.sections), 'build-kb output must have a sections array');
  assert.equal(json.sections.length, 12, 'exactly 12 sections');
  const stems = Object.keys(BUNDLE_HASHES).map((f) => f.replace(/\.md$/, '')).sort();
  assert.deepEqual(json.sections.map((s) => s.id).sort(), stems, 'section ids must be exactly the 12 bundle stems');
  for (const s of json.sections) {
    assert.ok(typeof s.title === 'string' && s.title.trim().length > 0, 'section ' + s.id + ' title must be non-empty');
    assert.equal(s.body, readFileSync(path.join(KBDIR, s.id + '.md'), 'utf8'), 'section ' + s.id + ' body must be byte-equal to its source md');
  }
});

// ---------- (c) text rendering + decrypt path ----------
test('(c): KB slice fetches via guardedFetch, decrypts envelope, renders via textContent, no innerHTML', () => {
  need(APP, 'KB logic lives in app.js');
  const slice = kbSlice();
  assert.ok(slice.length > 0, 'KB code must sit between // ==== KB:begin ==== and // ==== KB:end ==== markers (D6)');
  assert.ok(slice.includes('knowledge-base.json'), 'KB slice must fetch knowledge-base.json');
  assert.ok(slice.includes('guardedFetch'), 'KB fetch must go through guardedFetch (D1)');
  assert.ok(/isKb/.test(srcOf(APP)), 'assertAllowedRequest must gain an isKb clause (D1)');
  assert.ok(slice.includes('sessionDataKey'), 'KB slice must reference sessionDataKey (D2/D3)');
  assert.ok(slice.includes('textContent'), 'KB bodies must render via textContent');
  assert.ok(!slice.includes('innerHTML'), 'KB slice must contain no innerHTML assignment');
});

// ---------- (d) gate ----------
test('(d): button revealed only after graphData = data; open handler requires graphData + sessionDataKey', () => {
  need(APP, 'KB logic lives in app.js');
  const app = srcOf(APP);
  const assign = app.indexOf('graphData = data');
  assert.ok(assign !== -1, 'loadGraph must set graphData = data');
  // Exactly one reveal of #open-kb, and it must sit shortly after the graphData assignment.
  const reveals = [];
  const re = /\.hidden\s*=\s*false/g;
  let m;
  while ((m = re.exec(app))) {
    const ctx = app.slice(Math.max(0, m.index - 80), m.index + 20);
    if (/open-kb|openKb/.test(ctx)) reveals.push(m.index);
  }
  assert.equal(reveals.length, 1, 'exactly one #open-kb reveal allowed, found ' + reveals.length);
  assert.ok(reveals[0] > assign && reveals[0] - assign < 800, '#open-kb reveal must sit within a few lines after graphData = data (D4)');
  const slice = kbSlice();
  assert.ok(slice.includes('graphData'), 'open handler must reference graphData (D2)');
  assert.ok(slice.includes('sessionDataKey'), 'open handler must reference sessionDataKey (D2)');
});

// ---------- (e) publish fence ----------
test('(e): publish workflow builds + encrypts KB JSON, copies no plain md to site/', () => {
  need(WORKFLOW, 'publish-portal.yml must exist');
  const wf = srcOf(WORKFLOW);
  assert.ok(wf.includes('build-kb.mjs'), 'workflow must run build-kb.mjs');
  assert.ok(wf.includes('RUNNER_TEMP'), 'workflow must stage plaintext KB JSON in $RUNNER_TEMP, never site/ (D5)');
  assert.ok(wf.includes('encrypt-graph.mjs') && wf.includes('knowledge-base.json'), 'workflow must encrypt site/knowledge-base.json');
  // D5 fence, as ruled by Max 2026-10-24: the ONE pre-existing exception is
  // site/vendor/VENDOR.md — vendored-library attribution copied by the
  // long-standing "Copy site files" step (workflow line 37). It is not
  // brain content and not KB content, so the fence exempts exactly that
  // file and nothing else. Removing it would drop vendor attribution and
  // is out of fence; the fence's intent is "no KB/bundle markdown reaches
  // site/", which the exemption preserves exactly.
  assert.ok(/find site.*-name '\*\.md'/.test(wf), 'workflow must assert no *.md under site/ (D5)');
  assert.ok(/VENDOR\.md/.test(wf.split('knowledge-base')[1] || ''), 'the KB step fence must exempt site/vendor/VENDOR.md by name (Max ruling)');
  assert.ok(wf.includes('sections'), 'workflow envelope-shape assertion must check for the sections key (D5)');
  const mdCopies = wf.split('\n').filter((l) => /cp [^\n]*\.md [^\n]*site\//.test(l));
  assert.ok(mdCopies.every((l) => /VENDOR\.md.*site\/vendor\//.test(l)), 'the only *.md copy to site/ allowed is the pre-existing vendor/VENDOR.md line, found: ' + mdCopies.join(' | '));
  assert.ok(!/cp [^\n]*knowledge-base[^\n]*site\//.test(wf), 'workflow must not copy the knowledge-base dir to site/');
});

// ---------- (f) keyboard, structural ----------
test('(f): KB slice handles Escape + returns focus to #open-kb', () => {
  const slice = kbSlice();
  assert.ok(slice.length > 0, 'KB markers required (D6)');
  assert.ok(/keydown/.test(slice), 'KB slice must add a keydown handler');
  assert.ok(/['"]Escape['"]/.test(slice), 'KB slice must check Escape');
  assert.ok(/open-kb/.test(slice) && /\.focus\(\)/.test(slice), 'KB slice must return focus to #open-kb on Escape');
});

// ---------- (g) live-status honesty ----------
test('(g): KB slice calls loadLiveStateLive, shows "live status unavailable", age via fmtFreshAge, no bare fetch', () => {
  const slice = kbSlice();
  assert.ok(slice.length > 0, 'KB markers required (D6)');
  assert.ok(slice.includes('loadLiveStateLive'), 'KB slice must call loadLiveStateLive (D9)');
  assert.ok(!/(?<!guarded)fetch\s*\(/.test(slice), 'KB slice must not call bare fetch (D6)');
  assert.ok(slice.includes('live status unavailable'), 'KB slice must contain the literal "live status unavailable"');
  assert.ok(slice.includes('fmtFreshAge'), 'KB status age must derive from fmtFreshAge (D6)');
  const lines = slice.split('\n').filter((l) => /live status|live ·|live-status/.test(l));
  assert.ok(lines.length > 0, 'KB slice must build a live-status line');
  for (const l of lines) assert.ok(!/\d/.test(l.replace(/\/\/.*$/, '')), 'live-status lines must contain no digit literal (D6): ' + l.trim());
});

// ---------- (h) no invention ----------
test('(h): section count is exactly 12, no section id outside the bundle stems', () => {
  need(BUILDKB, 'portal/build-kb.mjs must exist');
  const out = path.join(os.tmpdir(), 'kb-test-h-' + process.pid + '.json');
  execFileSync('node', [BUILDKB, out], { cwd: ROOT, encoding: 'utf8' });
  const json = JSON.parse(readFileSync(out, 'utf8'));
  const stems = new Set(Object.keys(BUNDLE_HASHES).map((f) => f.replace(/\.md$/, '')));
  assert.equal(json.sections.length, 12, 'exactly 12 sections');
  for (const s of json.sections) assert.ok(stems.has(s.id), 'no section id outside the bundle stems: ' + s.id);
});
