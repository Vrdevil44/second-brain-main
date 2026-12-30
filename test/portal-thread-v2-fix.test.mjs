// Thread v2 FIX — fail-first tests for the owner-eye FAIL (2026-11-17).
// Defect 1: the live turn shows twice — validRecord hardcodes archived:true,
// so syncThread flips the live turn to archived and renders it into the
// thread list while the live block still shows it. Defect 2: the modal
// Close button has no CSS rule and falls back to the browser default.
// Written by a non-builder seat (Claude API Haiku draft, reviewed and
// REWRITTEN by Max — the draft re-implemented the functions instead of
// extracting them, which proves nothing; this file extracts the REAL
// functions from portal/app.js, same technique as portal-thread-v2.test.mjs).
// QA separation: the builder runs this file, never edits it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const CSS = readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');

// ---------- vm extraction (brace-matched, same as god-thread tests) ----------

function extractFn(name, ctx) {
  const marker = name + ' = function';
  const i = APP.indexOf(marker);
  assert.ok(i !== -1, 'app.js must define askBar.' + name);
  const open = APP.indexOf('{', i);
  let d = 0;
  let end = -1;
  for (let j = open; j < APP.length; j++) {
    if (APP[j] === '{') d++;
    else if (APP[j] === '}') { d--; if (!d) { end = j; break; } }
  }
  assert.ok(end !== -1, 'unbalanced braces for ' + name);
  const src = 'askBar.' + name + ' = ' + APP.slice(i + marker.length - 'function'.length, end + 1) + ';';
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx.askBar[name];
}

function makeFns() {
  const ctx = {
    QUOTE_TEXT_MAX: 300,
    GOD_THREAD_MAX: 500,
    askBar: {
      // All test records carry explicit ids; this is only a safety net.
      legacyThreadId: (rec, idx) => 'legacy-' + idx,
    },
  };
  const validRecord = extractFn('validRecord', ctx);
  const mergeThreadRecords = extractFn('mergeThreadRecords', ctx);
  return { validRecord, mergeThreadRecords };
}

function liveRec(over = {}) {
  return {
    id: 't1', ts: 100, kind: 'ask',
    question: 'hi', caption: '', answer: 'hello',
    thinker: '', warnings: [], cites: [],
    archived: false, ...over,
  };
}

// ---------- (a) validRecord respects the archived flag ----------

test('(a1) validRecord: archived:false stays false (live turn)', () => {
  const { validRecord } = makeFns();
  const out = validRecord(liveRec());
  assert.ok(out, 'record must validate');
  assert.strictEqual(out.archived, false, 'archived:false must be preserved, not forced true');
});

test('(a2) validRecord: archived:true stays true (stored history)', () => {
  const { validRecord } = makeFns();
  const out = validRecord(liveRec({ archived: true }));
  assert.ok(out, 'record must validate');
  assert.strictEqual(out.archived, true, 'archived:true must be preserved');
});

test('(a3) validRecord: missing archived flag defaults to true', () => {
  const { validRecord } = makeFns();
  const rec = liveRec();
  delete rec.archived;
  const out = validRecord(rec);
  assert.ok(out, 'record must validate');
  assert.strictEqual(out.archived, true, 'no flag means stored history: archived');
});

test('(a4) validRecord: still rejects records without question/answer strings', () => {
  const { validRecord } = makeFns();
  assert.strictEqual(validRecord({ answer: 'x', archived: false }), null, 'missing question rejected');
  assert.strictEqual(validRecord({ question: 'x', archived: false }), null, 'missing answer rejected');
  assert.strictEqual(validRecord({ question: '', answer: '', archived: false }), null, 'empty record rejected');
});

// ---------- (b) merge must not flip the live turn ----------

test('(b1) merge: local live turn + its validRecord remote copy stays unarchived', () => {
  const { validRecord, mergeThreadRecords } = makeFns();
  const local = [liveRec()];
  // The remote copy is what the box returns: it passes through validRecord.
  const remote = [validRecord(liveRec())].filter(Boolean);
  assert.strictEqual(remote.length, 1, 'remote copy must validate');
  const merged = mergeThreadRecords(local, remote);
  assert.strictEqual(merged.length, 1, 'one record after merge');
  assert.strictEqual(merged[0].archived, false, 'live turn must stay archived:false after sync merge');
});

test('(b2) merge: two archived copies stay archived', () => {
  const { mergeThreadRecords } = makeFns();
  const merged = mergeThreadRecords(
    [liveRec({ archived: true })],
    [liveRec({ archived: true })],
  );
  assert.strictEqual(merged.length, 1, 'one record after merge');
  assert.strictEqual(merged[0].archived, true, 'archived history stays archived');
});

test('(b3) merge: local archived + remote live never un-archives history', () => {
  const { mergeThreadRecords } = makeFns();
  const merged = mergeThreadRecords(
    [liveRec({ archived: true })],
    [liveRec({ archived: false })],
  );
  assert.strictEqual(merged.length, 1, 'one record after merge');
  assert.strictEqual(merged[0].archived, true, 'history never un-archives');
});

// ---------- (c) sync re-render filter: live turn is not appended ----------

test('(c) sync render: merged list appends only archived turns, not the live turn', () => {
  const { validRecord, mergeThreadRecords } = makeFns();
  const local = [liveRec(), liveRec({ id: 't0', ts: 50, archived: true })];
  const remote = [validRecord(liveRec()), validRecord(liveRec({ id: 't0', ts: 50, archived: true }))].filter(Boolean);
  const merged = mergeThreadRecords(local, remote);
  assert.strictEqual(merged.length, 2, 'two records after merge');
  // The exact filter syncThread uses when re-rendering the thread box.
  const appended = [];
  merged.forEach((r) => { if (r.archived) appended.push(r); });
  assert.strictEqual(appended.length, 1, 'only the archived turn is appended');
  assert.strictEqual(appended[0].id, 't0', 'the appended turn is the archived one');
});

// ---------- (d) modal Close button has a real portal style ----------

test('(d) styles.css: .askbar-modal-close has a rule matching the sibling actions', () => {
  const noComments = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const m = noComments.match(/\.askbar-modal-close\s*\{[^}]*\}/);
  assert.ok(m, 'styles.css must contain a .askbar-modal-close rule block');
  const rule = m[0];
  assert.match(rule, /background\s*:\s*none/, 'Close sets background:none like Reply/File this');
  assert.match(rule, /border\s*:\s*0/, 'Close sets border:0 like Reply/File this');
  assert.match(rule, /text-decoration\s*:\s*underline/, 'Close is underlined like Reply/File this');
});

// ---------- (e) regression guard: stored brain record keeps cites ----------

test('(e) validRecord: stored brain record with cites stays archived with cites kept', () => {
  const { validRecord } = makeFns();
  const out = validRecord({
    id: 't9', ts: 90, kind: 'brain',
    question: 'Q?', caption: '', answer: 'A',
    thinker: 'localmind', warnings: [],
    cites: [{ fid: 'F-0001', lit: true, snippet: 'Fact snippet here', confidence: 0.9 }],
    archived: true,
  });
  assert.ok(out, 'record must validate');
  assert.strictEqual(out.archived, true, 'stored brain record stays archived');
  assert.strictEqual(out.cites.length, 1, 'cites preserved');
  assert.strictEqual(out.cites[0].fid, 'F-0001', 'cite fid preserved');
});
