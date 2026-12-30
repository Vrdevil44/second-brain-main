// kind-slots.test.mjs — Wave A2a: the dynamic kind registry (design-system §2.6/§3.4).
// Coordinator-authored (QA separation). The registry is append-only: seed slots 0–7
// carry the §2.6 hexes forever; slots >= 8 are generated deterministically
// (golden-angle steps in OKLCH L .80 C .12), never within 18° of an existing kind,
// never in the reserved status/alarm red family, and stored — never recomputed
// differently across runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(join(ROOT, 'scripts', 'kind-slots.mjs'));
const { SEED_KINDS, SEED_HEXES, loadRegistry, ensureKinds, generateHex, hueOf } = mod;

const registry = loadRegistry(join(ROOT, 'portal', 'kind-slots.json'));
const graph = JSON.parse(readFileSync(join(ROOT, 'portal', 'graph.json'), 'utf8'));

test('seed slots 0-7: exact §3.4 order and §2.6 hexes', () => {
  assert.deepEqual(registry.slice(0, 8).map((s) => s.kind), SEED_KINDS);
  assert.deepEqual(registry.slice(0, 8).map((s) => s.hex.toLowerCase()), SEED_HEXES.map((h) => h.toLowerCase()));
  assert.equal(registry.find((s) => s.kind === 'systems').hex.toLowerCase(), '#8fa3b8');
});

test('every kind present in graph.json is registered (§3.4.8)', () => {
  const kinds = new Set();
  for (const n of graph.nodes) {
    if (n.id === 'core') continue;
    if (n.node === 'domain-hub') kinds.add(String(n.id).replace(/^domain-/, ''));
    else if (n.domain && n.domain !== 'core') kinds.add(n.domain);
  }
  for (const k of kinds) assert.ok(registry.some((s) => s.kind === k), `kind ${k} missing from kind-slots.json`);
});

test('all stored hexes are distinct and none sits in the red family', () => {
  const hexes = registry.map((s) => s.hex.toLowerCase());
  assert.equal(new Set(hexes).size, hexes.length);
  for (const s of registry) {
    const h = hueOf(s.hex);
    assert.ok(!(h >= 345 || h < 20), `${s.kind} hex ${s.hex} hue ${h.toFixed(1)} is in the reserved red family`);
  }
});

test('generateHex: deterministic, >=18° from every existing hue, never red family', () => {
  const a = generateHex(registry);
  const b = generateHex(registry.map((s) => ({ ...s })));
  assert.equal(a, b, 'same registry must generate the same next hex');
  const h = hueOf(a);
  assert.ok(!(h >= 335 || h < 45), `generated hue ${h.toFixed(1)} in red/coral family (OKLCH; alarm #ff8f7a ~27° — generated kinds must never read as alerts)`);
  for (const s of registry) {
    let d = Math.abs(h - hueOf(s.hex)) % 360; if (d > 180) d = 360 - d;
    assert.ok(d >= 18, `generated hue within ${d.toFixed(1)}° of ${s.kind}`);
  }
});

test('ensureKinds: append-only — existing order and hexes never change', () => {
  const before = registry.map((s) => ({ ...s }));
  const after = ensureKinds(registry, ['zz-test-kind', 'people']);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, before.length + 1);
  assert.equal(after[after.length - 1].kind, 'zz-test-kind');
  assert.ok(after[after.length - 1].hex, 'appended kind carries a stored hex');
  const again = ensureKinds(after, ['zz-test-kind']);
  assert.equal(again.length, after.length, 're-ensuring an existing kind is a no-op');
});
