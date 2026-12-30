/**
 * test/distill-manifest.test.mjs
 *
 * Phase 5 (g5) QA checks for the training manifest
 * (local-max/distill/v1/training-manifest.json), authored by the
 * non-builder QA seat BEFORE the build (QA separation).
 *
 * T5.3 discipline, made provable: the manifest must show zero real facts
 * and zero personal context across all rows, and the sealed acceptance
 * set (.brain/eval/golden-queries.jsonl) must never appear in training:
 * no generated row's question may equal any golden question (any kind),
 * recomputed here independently of the generator's own claim.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(REPO, 'local-max', 'distill', 'v1');
const MANIFEST_PATH = path.join(DIR, 'training-manifest.json');
const SET_PATH = path.join(DIR, 'examples-cycle1.jsonl');
const GOLDEN_PATH = path.join(REPO, '.brain', 'eval', 'golden-queries.jsonl');

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function questionOf(prompt) {
  const marker = '## His message\n';
  const i = prompt.indexOf(marker);
  assert.ok(i >= 0, 'prompt missing His message section');
  return prompt.slice(i + marker.length).trim();
}

describe('distill training manifest (T5.3)', () => {
  it('exists and declares the discipline fields', () => {
    assert.ok(fs.existsSync(MANIFEST_PATH), 'training-manifest.json must exist');
    const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    assert.equal(m.version, 1);
    assert.equal(m.generator, 'scripts/distill-gen-examples.mjs');
    assert.match(m.generated_on, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isInteger(m.rows) && m.rows > 0);
    assert.ok(Array.isArray(m.templates) && m.templates.length >= 10);
    assert.ok(m.hygiene && typeof m.hygiene === 'object');
    assert.equal(m.hygiene.fact_id_hits, 0, 'manifest must record zero fact-id hits');
    assert.equal(m.hygiene.personal_marker_hits, 0, 'manifest must record zero personal markers');
    assert.ok(m.sealed_check && typeof m.sealed_check === 'object');
    assert.equal(m.sealed_check.collisions_in_set, 0, 'no sealed question may survive into the set');
  });

  it('row count and area counts agree with the example file', () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const rows = fs.readFileSync(SET_PATH, 'utf8').split('\n').filter((l) => l.trim())
      .map((l) => JSON.parse(l));
    assert.equal(rows.length, m.rows);
    const counts = {};
    for (const r of rows) counts[r.area] = (counts[r.area] || 0) + 1;
    assert.deepEqual(counts, m.areas);
    const templateIds = new Set(rows.map((r) => r.template_id));
    for (const t of templateIds) {
      assert.ok(m.templates.includes(t), `template ${t} used but not declared in manifest`);
    }
  });

  it('sealed-set exclusion, recomputed: no row question equals any golden question', () => {
    const golden = fs.readFileSync(GOLDEN_PATH, 'utf8').split('\n').filter((l) => l.trim())
      .map((l) => JSON.parse(l));
    const sealed = new Set(golden.map((g) => norm(g.q)));
    assert.ok(sealed.size >= 50, 'golden set sanity');
    const rows = fs.readFileSync(SET_PATH, 'utf8').split('\n').filter((l) => l.trim())
      .map((l) => JSON.parse(l));
    for (const r of rows) {
      assert.ok(!sealed.has(norm(questionOf(r.prompt))),
        `${r.id}: question collides with the sealed golden set: ${questionOf(r.prompt)}`);
    }
    const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    assert.equal(m.sealed_check.golden_questions_checked, golden.length);
  });
});
