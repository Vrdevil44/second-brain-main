import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync('portal/app.js', 'utf8');
const html = readFileSync('portal/index.html', 'utf8');
const universe = readFileSync('portal/universe.js', 'utf8');
const styles = readFileSync('portal/styles.css', 'utf8');

test('portal never targets GitHub, the personal repo or the tailnet', () => {
  assert.ok(!/api\.github\.com/.test(app.replace(/\/\/.*$/gm, '')), 'no api.github.com in code');
  assert.match(app, /owner: '',\s*\n\s*repo: ''/);
  assert.ok(!/connect-src[^;]*(github|ts\.net)/.test(html));
  assert.match(html, /connect-src 'self' http:\/\/127\.0\.0\.1:3000 http:\/\/localhost:3000;/);
});

test('portal privacy guard blocks knowledge-base.json; the KB button opens the synthetic KB page', () => {
  assert.match(app, /const isKb = false;/);
  assert.match(app, /never loaded/);
});

test('Sync, Dump and Ask run locally against the synthetic backend', () => {
  assert.match(app, /async function localAsk\(\)/);
  assert.match(app, /async function localDump\(\)/);
  assert.match(app, /\/api\/msp\/summary/);
  assert.match(app, /\/api\/msp\/ask\?q=/);
});

test('universe colours every synthetic MSP relation type', () => {
  const u = readFileSync('portal/universe.js', 'utf8');
  for (const t of ['MANAGED_BY', 'SERVED_BY', 'RUNS_STACK', 'TECH_LEAD', 'LOCATED_IN', 'IN_INDUSTRY', 'MEMBER_OF', 'SUBJECT_TO', 'STANDARD_OF', 'GOVERNED_BY', 'PART_OF']) {
    assert.ok(u.includes(`'${t}':`), t);
  }
});

test('original 3D interaction: node drag on, relations visible, synthetic labelled', () => {
  const u = readFileSync('portal/universe.js', 'utf8');
  assert.match(u, /\.enableNodeDrag\(true\)/);
  assert.match(u, /const LINK_OPACITY_GLOBAL = 0\.8;/);
  assert.match(u, /\.linkOpacity\(0\.8\)/);
  const g = JSON.parse(readFileSync('portal/graph.json', 'utf8'));
  assert.equal(g.demo, true, 'synthetic graph carries demo flag for the badge');
  const readme = readFileSync('README.md', 'utf8');
  assert.match(readme, /4173.*original 3D graph|original Second Brain 3D graph portal/);
  assert.ok(!/Living Brain Orb \(127\.0\.0\.1:4173\)/.test(readme), 'README must not send users to orb as main');
});

test('demo vitals show real synthetic facts, LOCAL chip, no stale sync age', () => {
  assert.match(app, /demo: !!\(graphData && graphData\.demo\)/);
  assert.match(app, /graphData\.demo\) \? 'LOCAL'/);
  const v = readFileSync('portal/vitals.js', 'utf8');
  assert.match(v, /Local demo · synthetic data/);
  assert.match(v, /v\.demo && typeof v\.facts/);
});

test('Dump panel copy is truthful in local synthetic mode', () => {
  assert.ok(!/private repo|daily-dump|Dumping needs a GitHub token/.test(html), 'no stale private-repo dump copy');
  assert.match(html, /ingested by the brain running on this machine/);
  assert.match(app, /\$\('#dump-token-warning'\)\.hidden = true;/);
  assert.match(html, /Ingest dump/);
});

test('Updates and Settings tell the local truth, no token prompt', () => {
  assert.match(app, /Local synthetic demo\. No live brain is connected here/);
  assert.ok(!/Add your GitHub token in Settings to see updates/.test(app.replace(/return;\n    const token[\s\S]*$/, '')), 'updates never prompts for a token');
  assert.ok(!html.includes('access-section') && !html.includes('token-input'), 'no dead token Settings UI in markup');
  assert.ok(!/dream-brain/.test(html), 'no private repo name in portal markup');
  assert.ok(!app.includes('access-section') && !app.includes('token-input'), 'no dead token wiring in app.js');
  assert.match(html, /id="local-mode-note"/);
  assert.match(html, /Local synthetic mode, no token needed/);
  assert.ok(!/GitHub token not connected/.test(html), 'no stale token dot copy');
});

test('Brain controls stay hidden in local synthetic mode, no tailnet copy', () => {
  // The outward-window switch talks to a live engine. With no LIVE_API_BASE
  // attached there is nothing to switch, so Settings must not show a dead
  // "needs live connection" control or claim a tailnet connection.
  assert.match(html, /id="brain-controls-section" hidden/);
  assert.ok(!/tailnet connection/.test(html), 'no tailnet claim in portal markup');
  assert.match(app, /brainSection\.hidden = !liveApiBase\(\);/);
  assert.match(app, /if \(liveApiBase\(\)\) refreshBrainControls\(\);/);
});

test('beat demands render their headline, never [object Object]', () => {
  assert.match(app, /d\.headline \|\| d\.text \|\| d\.id/);
  assert.ok(!/li\.textContent = String\(d\)/.test(app));
  assert.match(app, /appendBeatUpdates\.lastSig/);
});

test('Relations legend hides zero-count types, same D11 rule as Domains', () => {
  const u = readFileSync('portal/universe.js', 'utf8');
  assert.match(u, /const tRows = TYPES\s*\n\s*\.filter\(\(t\) => \(tCount\.get\(t\) \|\| 0\) > 0\)/);
});

test('original portal first impression: Domains/Relations open, graph frames early', () => {
  const u = readFileSync('portal/universe.js', 'utf8');
  // Only secondary sections start collapsed; Domains/Relations are open
  // like the old portal photo, so the left rail reads at a glance.
  assert.match(u, /function collapsibleSection\(title, rows, startCollapsed = false\)/);
  assert.match(u, /if \(startCollapsed\) \{\s*\n\s*body\.classList\.add\('collapsed'\)/);
  assert.ok(u.includes("collapsibleSection('Domains', dRows)"), 'Domains open by default');
  assert.ok(u.includes("collapsibleSection('Relations', tRows)"), 'Relations open by default');
  assert.match(u, /collapsibleSection\('Movement', \[[\s\S]*?\], true\)/);
  // Early fits re-frame in steps while the layout spreads (one fit frames
  // the tight knot and the camera ends up inside the core node), and never
  // after the user grabs the scene.
  assert.match(u, /S\.earlyFitTimers = \[2500, 5000, 9000\]\.map\(\(ms\) => setTimeout/);
  assert.match(u, /if \(!S \|\| !S\.graph \|\| S\.userMovedCamera\) return;/);
  assert.match(u, /S\.userMovedCamera = true; stopRotation\(\)/);
  assert.match(u, /if \(s\.earlyFitTimers\) s\.earlyFitTimers\.forEach\(clearTimeout\)/);
});

test('File this and attachment filing save locally, never ask for a token', () => {
  assert.ok(!/Filing needs your GitHub token/.test(app), 'no token filing prompt');
  assert.match(app, /function downloadLocal\(name, text, type\)/);
  assert.match(app, /second-brain-filed-' \+ rec\.id \+ '\.md'/);
  assert.match(app, /kind: 'synthetic-local-filing'/);
  assert.match(app, /Saved on this device\. Nothing was sent anywhere\./);
  assert.ok(!/Attach files to file into the brain/.test(html), 'attach copy is local truth');
});

test('no inline style attributes anywhere the CSP would drop them', () => {
  // style-src 'self' (no unsafe-inline): style="..." in markup or innerHTML
  // is silently refused, so legend swatches / settings / search rows lost
  // their styling. Classes in styles.css carry those declarations instead.
  for (const [name, src] of [['index.html', html], ['app.js', app], ['universe.js', universe]]) {
    assert.ok(!src.includes('style="'), `${name} must not contain inline style attributes`);
  }
  for (const cls of ['legend-spark-event', 'legend-spark-wanderer', 'settings-subhead', 'settings-btn-row', 'search-result-main', 'search-empty']) {
    assert.ok(styles.includes('.' + cls), `styles.css defines .${cls}`);
  }
  // Search/Ask bar is open by default, so the toggle must say so.
  assert.match(html, /id="onebar-toggle"[^>]*aria-expanded="true"/);
});

test('growth timeline history is a readable genesis row, not a summary stub', () => {
  // The clock button parses graph-history.jsonl with parseHistory: it needs
  // a genesis row with born_nodes/born_edges/counts/at, and every synthetic
  // id (client-*, msp-*) must pass the id regex in both files, or the whole
  // log is dropped and the timeline says "History unavailable".
  const row = JSON.parse(readFileSync('portal/graph-history.jsonl', 'utf8').trim().split('\n')[0]);
  assert.equal(row.genesis, true);
  assert.equal(row.v, 1);
  assert.equal(typeof row.at, 'string');
  const graph = JSON.parse(readFileSync('portal/graph.json', 'utf8'));
  assert.equal(row.born_nodes.length, graph.nodes.length);
  assert.equal(row.born_edges.length, graph.edges.length);
  assert.equal(row.counts.nodes, graph.nodes.length);
  assert.equal(row.counts.edges, graph.edges.length);
  assert.match(row.graph_blob, /^[0-9a-f]{40}$/);
  assert.ok(app.includes('client-[a-z0-9-]+|msp-[a-z0-9-]+'), 'portal id regex accepts synthetic ids');
  const gh = readFileSync('scripts/graph-history.mjs', 'utf8');
  assert.ok(gh.includes('client-[a-z0-9-]+|msp-[a-z0-9-]+'), 'backend id regex accepts synthetic ids');
  const builder = readFileSync('scripts/build-msp-demo-portal.mjs', 'utf8');
  assert.match(builder, /genesis: true/);
});

test('Sync tooltip tells the local truth and search rows are keyboard-pickable', () => {
  assert.ok(!/Ask the dev house to sync/.test(html), 'no dev-house sync tooltip');
  assert.match(html, /id="sync-now"[^>]*title="Re-read the local graph and backend summary"/);
  // Both search surfaces (Ask bar rows + mobile panel rows) share one helper:
  // role=button, tabbable, Enter/Space picks like a click.
  assert.match(app, /function keyboardPick\(el, onPick\)/);
  assert.match(app, /el\.setAttribute\('role', 'button'\);\s*\n\s*el\.tabIndex = 0;/);
  assert.match(app, /e\.key === 'Enter' \|\| e\.key === ' '/);
  assert.equal((app.match(/keyboardPick\(/g) || []).length, 4, 'helper + 3 call sites');
  assert.ok(styles.includes('.onebar-row:focus-visible'), 'focus outline for keyboard rows');
});

test('zoom-fit tooltip does not claim the F key (F focuses the selected node)', () => {
  // BRAIN_KEYMAP binds KeyF to focus-node; the fit button has no shortcut,
  // so its tooltip must not promise one.
  assert.match(app, /KeyF:\s+\{ show: 'F',\s+group: 'Node',\s+action: 'focus-node'/);
  assert.match(html, /id="zoom-fit"[^>]*title="Fit graph to screen"/);
  assert.ok(!/Fit to screen \(F\)/.test(html), 'no false F shortcut hint');
});

test('keymap Dump label and Clear-thread tooltip tell the local truth', () => {
  // Local Dump saves a file on this device; nothing is uploaded, and there
  // is no commit to view afterwards. The keymap overlay renders BRAIN_KEYMAP
  // labels verbatim, so a stale "Upload" label misleads in the live UI.
  assert.match(app, /KeyU:\s+\{ show: 'U',\s+group: 'Panels', action: 'dump',\s+label: 'Dump a note \(saved on this device\)' \}/);
  assert.ok(!/Upload \/ dump/.test(app), 'no upload claim in keymap');
  assert.ok(!/View commit on GitHub/.test(html), 'no commit link in dump success panel');
  assert.ok(!/success-commit/.test(html), 'no success-commit element');
  assert.match(html, /id="askbar-clear"[^>]*title="Clears this thread view on this device\."/);
  assert.ok(!/brain keeps its own conversation notes/.test(html), 'no phantom conversation notes');
});

test('Ask submit clears the live search dropdown, no stale "No matches" over the answer', () => {
  // Typing a question (e.g. Hindi "kitne clients hain?") leaves oneBar.render's
  // "No matches" row visible in #onebar-results. Submitting must clear/hide it
  // at submit time, not leave it floating above the answered thread. Both
  // submit paths funnel into localAsk, so the clear belongs inside it: S7's
  // own askbar-go clear listener never fires, because localAsk's capture-phase
  // handler stopImmediatePropagation()s the click, and Enter has no clear.
  assert.match(app, /\$\('#askbar-go'\)\.addEventListener\('click', \(e\) => \{ e\.stopImmediatePropagation\(\); void localAsk\(\); \}, true\);/);
  assert.match(app, /e\.key === 'Enter' && !e\.shiftKey\) \{ e\.preventDefault\(\); e\.stopImmediatePropagation\(\); void localAsk\(\); \}/);
  // Scoped to localAsk's body: oneBar.clear already exists in S7, so a
  // whole-file match would pass without the fix.
  const start = app.indexOf('async function localAsk()');
  assert.notEqual(start, -1, 'localAsk exists');
  const body = app.slice(start, app.indexOf("$('#askbar-go')", start));
  const clearAt = body.search(/oneBar\.clear\(\)|\$\('#onebar-results'\)[\s\S]{0,160}?\.hidden = true|\bbox\.hidden = true/);
  assert.notEqual(clearAt, -1, 'localAsk clears/hides #onebar-results on submit');
  assert.ok(clearAt < body.indexOf('await mspGet'), 'dropdown cleared at submit, before the answer fetch');
});

test('portal shows a live/fallback needs-you line and a proof line under Ask answers', () => {
  assert.match(app, /async function refreshNeedsYou\(\)/);
  // 0ee60e8: offline fallback is DEMO MODE on the synthetic snapshot, not a dead end.
  assert.match(app, /DEMO MODE · synthetic data/);
  assert.match(app, /el\.dataset\.mode = 'fallback'/);
  assert.match(app, /Proof: answered by the local/);
});

test('Dump ingests to the local backend (no download), Export is a separate button', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync('portal/app.js', 'utf8'); const html = readFileSync('portal/index.html', 'utf8');
  assert.match(app, /\/api\/msp\/dump/); assert.match(app, /async function localExport/);
  const dumpFn = app.slice(app.indexOf('async function localDump'), app.indexOf('async function localExport'));
  assert.doesNotMatch(dumpFn, /\.download\s*=/);
  assert.match(html, /id="open-export"/);
});
test('Hands audit shows newest first and hides null details', async () => {
  const { readFileSync } = await import('node:fs');
  const h = readFileSync('portal/hands.js', 'utf8');
  assert.doesNotMatch(h, /\.reverse\(\)\.map\(\(e\)/); assert.match(h, /v !== null/);
});
