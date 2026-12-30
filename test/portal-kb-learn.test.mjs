// portal-kb-learn.test.mjs — fail-first source-pattern tests for the
// health.learn render in portal/app.js (Phase D, d2). The portal pattern for
// KB health blocks (merge/gate/semantic) is: read the block off the health
// object, build DOM with textContent (never innerHTML with artefact data),
// hide the section entirely when the block is absent. NO visual verdict is
// pinned here — layout and look are the owner's eye test; these tests pin
// only the data plumbing and the text discipline.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'portal', 'app.js'), 'utf8');

function learnRegion() {
  const i = APP.indexOf('What the brain does not know yet');
  assert.ok(i >= 0, 'the learn section heading exists in portal/app.js');
  return APP.slice(Math.max(0, i - 3000), i + 3000);
}

test('the KB health render reads the learn block off the health object', () => {
  assert.match(APP, /\.learn\b/, 'app.js references the learn block');
  const region = learnRegion();
  assert.match(region, /learn/, 'the learn region renders from the block');
});

test('the learn section is headed "What the brain does not know yet"', () => {
  learnRegion(); // asserts presence
});

test('the learn render uses textContent, never innerHTML, for artefact data', () => {
  const region = learnRegion();
  assert.match(region, /textContent/, 'learn rendering assigns text via textContent');
  assert.ok(!/innerHTML/.test(region), 'no innerHTML in the learn render region');
});

test('an absent learn block renders nothing (no placeholder copy)', () => {
  const region = learnRegion();
  assert.match(region, /if\s*\([^)]*learn[^)]*\)|learn\s*\?|!learn|learn\s*&&/, 'the render is guarded on the block existing');
  assert.ok(!/not computed yet|coming soon|placeholder/i.test(region), 'no placeholder copy in the learn region');
});

test('the learn copy contains no em-dash', () => {
  const region = learnRegion();
  assert.ok(!region.includes('—'), 'house copy rule: no em-dash');
});
