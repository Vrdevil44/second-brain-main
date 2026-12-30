#!/usr/bin/env node
// gap-detector.mjs — recursive intelligence: scans the brain's own facts for
// entity mentions (places, people) that have no corresponding node.
// If a place is mentioned in 3+ facts but has no place file, that's a gap.
// Queues inbox fact proposals for missing place nodes.
import { readdirSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const KNOWLEDGE = join(ROOT, 'knowledge');

// Gaps closed by an owner/PM decision — the detector must never re-file these.
// Keyed on the gap key (gap-place-<slug>), built with the same slug function the
// writer uses below, so the check cannot drift from what gets filed.
// - gap-place-dps (decided 2026-11-15, Max as lead PM): dormant F-0899 stays
//   dormant; the gap is closed by active F-1890 (owner-confirmed 2026-11-13) on
//   the example-campus page. The 'DPS' slug ('dps') never matches the real page
//   ('example-campus'), so without this exclusion the detector re-files a proposal
//   the validator always rejects (key belongs to dormant F-0899; target
//   place-dps does not exist). To reopen, remove the entry AND revisit the
//   F-0899 decision with the owner — never silently.
//   Proper follow-up (not this fix): alias support, so 'DPS' maps to
//   'example-campus' instead of needing an exclusion.
const CLOSED_GAPS = new Set(['gap-place-dps']);

// Known places from his life (curated — the brain should learn these, not hardcode forever).
const PLACE_GAZETTEER = [
  'Seattle', 'Portland', 'Tacoma', 'Bellevue', 'Olympia', 'Spokane',
  'Calgary', 'Edmonton', 'Vancouver', 'Victoria', 'Canada', 'United States',
  'Rohtak', 'Delhi', 'Noida', 'Uttar Pradesh', 'British Columbia', 'Ontario',
  'SFU', 'UFV', 'DPS',
];

function getAllFacts() {
  const facts = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, f.name);
      if (f.isDirectory()) { walk(p); continue; }
      if (!f.name.endsWith('.md') || f.name.startsWith('_')) continue;
      const content = readFileSync(p, 'utf8');
      // Extract F-ID facts.
      const factRe = /\[F-(\d+)\][^\n]*\| ([^\n]+)/g;
      let m;
      while ((m = factRe.exec(content))) {
        facts.push({ id: 'F-' + m[1], text: m[2], file: p });
      }
    }
  };
  walk(KNOWLEDGE);
  return facts;
}

function getExistingPlaces() {
  const placesDir = join(KNOWLEDGE, 'places');
  if (!existsSync(placesDir)) return new Set();
  return new Set(
    readdirSync(placesDir)
      .filter((f) => f.endsWith('.md') && !f.startsWith('_'))
      .map((f) => f.replace('.md', '').toLowerCase())
  );
}

function main() {
  const facts = getAllFacts();
  const existing = getExistingPlaces();
  const gaps = [];
  const skippedClosed = [];

  for (const place of PLACE_GAZETTEER) {
    const slug = place.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    // Same key construction as the writer below: gap-place-<slug>.
    if (CLOSED_GAPS.has(`gap-place-${slug}`)) { skippedClosed.push(`gap-place-${slug}`); continue; }
    if (existing.has(slug) || existing.has(place.toLowerCase())) continue;

    // Count mentions across facts.
    const re = new RegExp('\\b' + place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
    const mentions = facts.filter((f) => re.test(f.text));

    if (mentions.length >= 3) {
      gaps.push({
        place,
        mentions: mentions.length,
        sampleFacts: mentions.slice(0, 3).map((f) => f.id),
      });
    }
  }

  // Silent is not invisible: a closed gap stays out of the gaps list and the
  // inbox, but the skip is logged so a reopened gap can never hide.
  if (skippedClosed.length > 0) {
    console.log(`Closed gaps skipped (decided, see CLOSED_GAPS): ${skippedClosed.join(', ')}`);
  }

  if (gaps.length === 0) {
    console.log('No gaps found — all mentioned places have nodes.');
    return;
  }

  console.log(`Found ${gaps.length} place gaps (mentioned but no node):\n`);
  for (const g of gaps) {
    console.log(`  ${g.place}: ${g.mentions} mentions (e.g. ${g.sampleFacts.join(', ')})`);
  }

  // Write gap fills as inbox proposals (not direct knowledge files).
  // The nightly merge will assign F-IDs and they'll appear in the graph.
  const inboxDir = join(ROOT, 'inbox');
  mkdirSync(inboxDir, { recursive: true });

  let created = 0;
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const hm = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');
  for (const g of gaps) {
    if (g.mentions < 3) continue;
    const slug = g.place.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const filename = `${dateStr}-${hm}-muse-gap-place-${slug}.md`;
    const path = join(inboxDir, filename);
    if (existsSync(path)) continue;

    const content = `---
target: place-${slug}
---

recorded:${dateStr} valid:${dateStr}..none status:active | ${g.place}: mentioned in ${g.mentions} facts (${g.sampleFacts.join(', ')}) but had no place node — auto-created by gap-detector | src:muse conf:observed key:gap-place-${slug} ev:recursive scan ${dateStr}
`;
    writeFileSync(path, content);
    console.log(`  Queued: ${filename}`);
    created++;
  }

  console.log(`\nQueued ${created} place gaps for nightly merge.`);
  console.log('\n--- JSON ---');
  console.log(JSON.stringify(gaps, null, 2));
}

main();
