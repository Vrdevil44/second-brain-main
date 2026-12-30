/**
 * test/process-events-growth.test.mjs
 *
 * Phase 7, task T7.3 — coordinator QA, written BEFORE the build; the
 * builder may not edit this file.
 *
 * The law (breakdown T7.3): the brain's own injection points are growth
 * inputs. Its self-generated core-think demands and its self-research
 * pulls must appear as events in the same stream that feeds the portal
 * (the stream whose fid-carrying entries fire graph sparks and whose
 * entries the KB Live Feed renders).
 *
 * Mechanism found by the coordinator (read-only): backend/
 * process-events.mjs builds the stream from merges, training, inbox
 * arrivals, page births, pipeline sweeps, asks, and the activity log's
 * council/promotion lines. Demands (core/demands.jsonl, filed by
 * core-think through scripts/core-demands.mjs) and window pulls
 * (.brain/window-pulls.jsonl, written by the research machinery) are
 * NOT in the stream. This suite pins the two new event kinds:
 *  - 'demand': core-sourced, still-open demands only; the label carries
 *    the demand id and kind ONLY — never statement text (the demand
 *    store's own law: statements stay out of derived surfaces).
 *  - 'research': completed pulls only (outcome 'pulled' — a real pull
 *    landed); the label names the source domain.
 * Both kinds carry no fids: they name no single fact, so they honestly
 * earn no graph packet (the ask-event precedent).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEventStream, demandEvents, researchEvents, EVENT_KINDS } from '../backend/process-events.mjs';

const demandRow = (over = {}) => ({
  id: 'D-0101', kind: 'research', statement: 'SECRET STATEMENT TEXT', rationale: 'r',
  ev: [], class: 'general', asks_him: false, budget_usd: 0.01, spent_usd: 0,
  status: 'proposed', source: 'core', created_at: '2026-11-21T05:00:00Z',
  history: [{ state: 'proposed', at: '2026-11-21T05:00:00Z', note: 'filed' }],
  ...over,
});

test('the stream kinds include demand and research', () => {
  assert.ok(EVENT_KINDS.includes('demand'), 'demand is a stream kind');
  assert.ok(EVENT_KINDS.includes('research'), 'research is a stream kind');
});

test('demandEvents: only self-generated (core) demands that are still open', () => {
  const rows = [
    demandRow({ id: 'D-0101', status: 'proposed' }),
    demandRow({ id: 'D-0102', status: 'approved', created_at: '2026-11-21T05:05:00Z' }),
    demandRow({ id: 'D-0103', status: 'in-work', created_at: '2026-11-21T05:06:00Z' }),
    demandRow({ id: 'D-0104', status: 'done', created_at: '2026-11-21T05:07:00Z' }),
    demandRow({ id: 'D-0105', status: 'proposed', source: 'max', created_at: '2026-11-21T05:08:00Z' }),
    demandRow({ id: 'D-0106', status: 'proposed', source: 'owner', created_at: '2026-11-21T05:09:00Z' }),
  ];
  const evs = demandEvents(rows);
  assert.deepEqual(evs.map((e) => e.label.match(/D-\d+/)[0]), ['D-0101', 'D-0102', 'D-0103'],
    'exactly the open core demands, in time order');
  for (const e of evs) {
    assert.equal(e.kind, 'demand');
    assert.deepEqual(e.fids, [], 'a demand names no fact: no fids, no graph packet');
    assert.ok(!e.label.includes('SECRET STATEMENT TEXT'), 'statement text never reaches a derived surface');
    assert.match(e.label, /demand/i, 'the label names it as a demand');
  }
});

test('demandEvents: torn or timeless rows are dropped, never repaired into events', () => {
  assert.deepEqual(demandEvents(null), []);
  assert.deepEqual(demandEvents([{ id: 'D-1', source: 'core', status: 'proposed' }]), [], 'no created_at: no event');
  assert.deepEqual(demandEvents([{ source: 'core', status: 'proposed', created_at: '2026-11-21T05:00:00Z' }]), [], 'no id: no event');
});

test('researchEvents: only pulls that actually landed, named by source', () => {
  const pulls = [
    { ts: '2026-11-21T04:00:00Z', itemRef: 'Q-1', domain: 'en.wikipedia.org', outcome: 'pulled' },
    { ts: '2026-11-21T04:05:00Z', itemRef: 'Q-2', domain: 'en.wikipedia.org', outcome: 'skipped', reason: 'privacy gate' },
    { ts: '2026-11-21T04:06:00Z', itemRef: 'Q-3', domain: 'example.org', outcome: 'refused' },
    { ts: '2026-11-21T04:07:00Z', itemRef: 'Q-4', url: 'https://en.wikipedia.org/wiki/Paris', outcome: 'pulled' },
  ];
  const evs = researchEvents(pulls);
  assert.equal(evs.length, 2, 'only the two landed pulls become events');
  assert.equal(evs[0].kind, 'research');
  assert.match(evs[0].label, /en\.wikipedia\.org/, 'the label names where it searched');
  assert.match(evs[0].label, /pull/i, 'the label names it as a pull');
  assert.deepEqual(evs[0].fids, [], 'a pull names no single fact: no fids');
  assert.match(evs[1].label, /en\.wikipedia\.org/, 'source falls back to the URL host');
});

test('buildEventStream: demand and research events join the stream in time order', () => {
  const events = buildEventStream({
    demands: [demandRow({ id: 'D-0200', created_at: '2026-11-21T05:00:00Z' })],
    research: [{ ts: '2026-11-21T04:00:00Z', itemRef: 'Q-9', domain: 'en.wikipedia.org', outcome: 'pulled' }],
  }, 50);
  assert.deepEqual(events.map((e) => e.kind), ['research', 'demand'], 'both kinds present, oldest first');
});

test('server wiring: refreshEvents feeds demands and research into the stream', async () => {
  const { readFileSync } = await import('node:fs');
  const server = readFileSync(new URL('../backend/server.mjs', import.meta.url), 'utf8');
  assert.ok(/buildEventStream\(\{[^}]*demands/.test(server), 'server passes demands into buildEventStream');
  assert.ok(/buildEventStream\(\{[^}]*research/.test(server), 'server passes research into buildEventStream');
  assert.ok(server.includes('demands.jsonl'), 'server reads the demand store artefact');
});
