import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORTAL = path.join(ROOT, 'portal');

test('synthetic MSP portal payloads exist and have valid structure', () => {
  for (const f of ['graph.json', 'census.json', 'live-state.json', 'sync-status.json', 'knowledge-base.json', 'config.js']) {
    assert.ok(existsSync(path.join(PORTAL, f)), `missing portal/${f}`);
  }
  const graph = JSON.parse(readFileSync(path.join(PORTAL, 'graph.json'), 'utf8'));
  const census = JSON.parse(readFileSync(path.join(PORTAL, 'census.json'), 'utf8'));

  assert.ok(Array.isArray(graph.nodes) && graph.nodes.length >= 10, 'expected >= 10 nodes');
  assert.ok(Array.isArray(graph.edges) && graph.edges.length >= 10, 'expected >= 10 edges');
  assert.equal(census.graph.nodes, graph.nodes.length);
  assert.equal(census.graph.edges, graph.edges.length);

  const hub = graph.nodes.find((n) => n.id === 'msp-aldercrest');
  assert.ok(hub, 'missing Aldercrest Technology Group hub node');
});

test('portal config is sanitized for public synthetic demo mode', () => {
  const cfg = readFileSync(path.join(PORTAL, 'config.js'), 'utf8');
  assert.match(cfg, /GATE_OFF:\s*true/);
  assert.doesNotMatch(cfg, /\.ts\.net/i);
});
