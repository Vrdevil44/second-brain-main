/**
 * test/process-events-activity.test.mjs
 *
 * KB live build lane (2026-11-16): the portal event stream gains the brain's
 * own continuous-life events. The box's brain-core activity log
 * (/root/brain/repo/.brain/activity.jsonl) carries council and promotion
 * lines written by the awake loop, but buildEventStream never read them, so
 * the KB Live Feed could sit frozen while the brain was provably alive
 * (live check 2026-11-16 ~09:22 PT: no feed movement in ~3 minutes, brain
 * cycling every ~96 seconds).
 *
 * Written BEFORE the build (QA separation). Honesty contract: only real
 * artefact lines become events; beat lines are heartbeat STATE, not feed
 * rows, and are never streamed; torn or foreign lines are dropped, never
 * repaired into invented events.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EVENT_KINDS, parseActivityLog, buildEventStream } from '../backend/process-events.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const BEAT = JSON.stringify({ t: '2026-11-16T17:00:00.000Z', kind: 'beat', beat: 2310, label: 'beat 2310 — 2375 facts, inbox 0' });
const COUNCIL = JSON.stringify({ t: '2026-11-16T17:01:00.000Z', kind: 'council', label: 'Council: 3 verdicts recorded' });
const PROMO = JSON.stringify({ t: '2026-11-16T17:02:00.000Z', kind: 'promotion', label: 'Promotion: node crossed 0.8 confidence' });
const FOREIGN = JSON.stringify({ t: '2026-11-16T17:03:00.000Z', kind: 'mystery', label: 'Not a brain event kind' });
const NOLABEL = JSON.stringify({ t: '2026-11-16T17:04:00.000Z', kind: 'council' });
const BADTIME = JSON.stringify({ t: 'not-a-date', kind: 'promotion', label: 'Promotion with a broken clock' });

describe('parseActivityLog', () => {
  it('exists and returns an array for empty input', () => {
    assert.equal(typeof parseActivityLog, 'function');
    assert.deepEqual(parseActivityLog(''), []);
    assert.deepEqual(parseActivityLog(null), []);
  });

  it('streams council and promotion lines with their own timestamps', () => {
    const out = parseActivityLog([COUNCIL, PROMO].join('\n'));
    assert.equal(out.length, 2);
    assert.deepEqual(out[0], { t: '2026-11-16T17:01:00.000Z', kind: 'council', label: 'Council: 3 verdicts recorded', fids: [] });
    assert.equal(out[1].kind, 'promotion');
  });

  it('never streams beat lines (heartbeat is state, not a feed row)', () => {
    const out = parseActivityLog([BEAT, COUNCIL, BEAT].join('\n'));
    assert.equal(out.length, 1);
    assert.equal(out[0].kind, 'council');
  });

  it('drops foreign kinds, missing labels, bad timestamps and torn lines', () => {
    const text = [FOREIGN, NOLABEL, BADTIME, '{"t":"2026-11-16T17:05:00.000Z","kind":"council","lab', COUNCIL].join('\n');
    const out = parseActivityLog(text);
    assert.equal(out.length, 1);
    assert.equal(out[0].label, 'Council: 3 verdicts recorded');
  });

  it('caps each kind so one noisy writer cannot flood the stream', () => {
    const lines = [];
    for (let i = 0; i < 30; i++) {
      lines.push(JSON.stringify({ t: '2026-11-16T17:' + String(i).padStart(2, '0') + ':00.000Z', kind: 'council', label: 'Council round ' + i }));
    }
    const out = parseActivityLog(lines.join('\n'));
    assert.ok(out.length > 0 && out.length <= 12, 'council events capped, got ' + out.length);
    // The cap keeps the NEWEST lines, not the oldest.
    assert.equal(out[out.length - 1].label, 'Council round 29');
  });
});

describe('event kinds and stream wiring', () => {
  it('EVENT_KINDS carries council and promotion', () => {
    assert.ok(EVENT_KINDS.includes('council'));
    assert.ok(EVENT_KINDS.includes('promotion'));
  });

  it('buildEventStream folds activity-log events in, sorted by time', () => {
    const events = buildEventStream({ activityLog: parseActivityLog([PROMO, COUNCIL].join('\n')) });
    assert.equal(events.length, 2);
    assert.equal(events[0].kind, 'council');
    assert.equal(events[1].kind, 'promotion');
  });

  it('the stream holds the latest 50 when the server asks for 50 (the feed shows the latest 50)', () => {
    const arrivals = [];
    const births = [];
    for (let i = 0; i < 30; i++) {
      const t = '2026-11-16T16:' + String(i).padStart(2, '0') + ':00.000Z';
      arrivals.push({ t, path: 'inbox/2026-11-16-note-' + i + '.md' });
      births.push({ t, path: 'knowledge/pages/page-' + i + '.md', pageId: null });
    }
    const events = buildEventStream({ arrivals, births }, 50);
    assert.ok(events.length > 12, 'stream carries more than the old cap of 12, got ' + events.length);
    assert.ok(events.length <= 50, 'stream stays bounded at 50, got ' + events.length);
  });

  it('server.mjs feeds the activity log into the event stream at the feed cap', () => {
    const src = read('backend/server.mjs');
    assert.match(src, /parseActivityLog/, 'server.mjs imports and uses parseActivityLog');
    assert.match(src, /activityLog/, 'refreshEvents passes activityLog events to buildEventStream');
    assert.match(src, /buildEventStream\(\{[^}]*\},\s*50\)/, 'refreshEvents builds the stream at cap 50 so the portal feed can show the latest 50');
  });
});
