import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  searchSyntheticRecords,
  askSyntheticRecords,
  applyConversationalUpdate
} from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const loadGraph = () => JSON.parse(readFileSync(GRAPH_PATH, 'utf8'));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

test('1) searchSyntheticRecords matches name/domain/relations/facts deterministically and rejects empty/oversized q', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();

  // Name match ("Rossi") -> CL-001 and CL-003
  const r1 = searchSyntheticRecords({ graph, stateFile, q: 'Rossi', windowDays: 30, asOf: '2026-12-29' });
  const r2 = searchSyntheticRecords({ graph, stateFile, q: 'Rossi', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(r1.ok, true);
  assert.equal(r1.totalMatches, 2);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2), 'search must be deterministic');
  assert.ok(r1.results[0].matchedFields.includes('label'));
  assert.equal(r1.results[0].state, 'stale');

  // Relation match ("ARCH-08") -> CL-003 & CL-009
  const arch = searchSyntheticRecords({ graph, stateFile, q: 'ARCH-08', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(arch.totalMatches, 2);
  assert.ok(arch.results.every((x) => x.matchedFields.includes('relations')));

  // Cap limit
  const capped = searchSyntheticRecords({ graph, stateFile, q: 'Rossi', limit: 1, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(capped.totalMatches, 2);
  assert.equal(capped.count, 1);

  // Failure cases: empty q, whitespace q, oversized q (>200), bad limit
  assert.equal(searchSyntheticRecords({ graph, stateFile, q: '' }).status, 400);
  assert.equal(searchSyntheticRecords({ graph, stateFile, q: '   ' }).status, 400);
  assert.equal(searchSyntheticRecords({ graph, stateFile, q: 'a'.repeat(201) }).status, 400);
  assert.equal(searchSyntheticRecords({ graph, stateFile, q: 'Rossi', limit: 0 }).status, 400);
});

test('2) askSyntheticRecords returns deterministic no-LLM answer, openQuestions, staleSummary, and honest empty no-match', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadGraph();

  // Answer CL-001 so Rossi has 1 fresh + 1 stale
  applyConversationalUpdate({
    graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: 'Verified CL-001.', windowDays: 30, asOf: '2026-12-29'
  });

  const ask = askSyntheticRecords({ graph, stateFile, q: 'Rossi', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(ask.ok, true);
  assert.equal(ask.mode, 'deterministic-no-llm');
  assert.equal(ask.matchedCount, 2);
  assert.equal(ask.staleSummary.fresh, 1);
  assert.equal(ask.staleSummary.stale, 1);
  assert.equal(ask.openQuestions.length, 1);
  assert.equal(ask.openQuestions[0].clientId, 'client-cl-003');
  assert.match(ask.answer, /CL-001 · Rossi Fabrication/);
  assert.match(ask.answer, /CL-003 · Rossi Foundation/);
  assert.doesNotMatch(JSON.stringify(ask), /C:\\|\\Users\\|\/root\/|\.brain/i);

  // Honest empty no-match
  const none = askSyntheticRecords({ graph, stateFile, q: 'zzznonexistenttoken999', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(none.ok, true);
  assert.equal(none.matchedCount, 0);
  assert.deepEqual(none.matches, []);
  assert.deepEqual(none.openQuestions, []);
  assert.match(none.answer, /No synthetic MSP records matched/i);

  // Empty & oversized q -> 400
  assert.equal(askSyntheticRecords({ graph, stateFile, q: '' }).status, 400);
  assert.equal(askSyntheticRecords({ graph, stateFile, q: 'x'.repeat(201) }).status, 400);
});

test('3) HTTP GET /api/msp/search and /api/msp/ask enforce 400 validation, local-orb CORS, and keep knowledge-base.json 404', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-http-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, 'state.json'),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, 'changelog.jsonl')
    },
    stdio: 'ignore'
  });

  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }

  const sOk = await fetch(`${baseUrl}/api/msp/search?q=ARCH-08&limit=5&windowDays=30&asOf=2026-12-29`, {
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(sOk.status, 200);
  assert.equal(sOk.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
  assert.equal((await sOk.json()).totalMatches, 2);

  const sBad = await fetch(`${baseUrl}/api/msp/search?q=`);
  assert.equal(sBad.status, 400);

  const aOk = await fetch(`${baseUrl}/api/msp/ask?q=Rossi&windowDays=30&asOf=2026-12-29`, {
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(aOk.status, 200);
  const aJson = await aOk.json();
  assert.equal(aJson.matchedCount, 2);
  assert.match(aJson.answer, /Rossi/);

  const kb = await fetch(`${baseUrl}/api/knowledge-base.json`);
  assert.equal(kb.status, 404);
});

test('4) ask answers from graph nodes (people/places), not only client records', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-nodes-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();

  // Person question: node facts + relations lead the answer; the 4 clients
  // she manages follow as records (question words must not match all 10).
  const who = askSyntheticRecords({ graph, stateFile, q: 'Who is Lucia Fernandez?', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(who.ok, true);
  assert.equal(who.matchedNodeCount, 1);
  assert.equal(who.nodeMatches[0].id, 'person-lucia-fernandez');
  assert.match(who.answer, /Lucia Fernandez \(people\): Lucia Fernandez — Account Manager/);
  assert.match(who.answer, /MANAGED_BY Lucia Fernandez/);
  assert.equal(who.totalMatches, 4);

  // Client-name ask stays record-only: no relation-noise node matches.
  const rossi = askSyntheticRecords({ graph, stateFile, q: 'Rossi', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(rossi.matchedCount, 2);
  assert.equal(rossi.matchedNodeCount, 0);
  assert.deepEqual(rossi.nodeMatches, []);
});

test('5) ask answers aggregate questions from summary counts, not a no-match', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-agg-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  const howMany = ask('how many clients are there?');
  assert.equal(howMany.ok, true);
  assert.equal(howMany.aggregate.totalRecords, 10);
  assert.equal(howMany.aggregate.nodeCount, 45);
  assert.equal(howMany.aggregate.factCount, 81);
  assert.equal(howMany.aggregate.relationCount, 90);
  assert.match(howMany.answer, /10 client records \(0 fresh, 10 stale/);
  assert.doesNotMatch(howMany.answer, /No synthetic MSP records matched/);

  const domains = ask('what domains exist?');
  assert.equal(domains.aggregate.domains.people, 9);
  assert.equal(domains.aggregate.domains.topics, 12);
  assert.match(domains.answer, /Domains: topics 12, projects 10, people 9/);

  const people = ask('show me people');
  assert.match(people.answer, /People \(9\): Lucia Fernandez/);
  assert.match(people.answer, /Chris Petrakis/);

  // Attention / open-question / oldest asks answer from the flagged queue,
  // oldest first, without spurious token-search matches trailing behind.
  const attention = ask('what needs attention?');
  assert.equal(attention.aggregate.exclusive, true);
  assert.match(attention.answer, /Needs attention \(10 flagged, oldest first\): CL-001/);
  assert.doesNotMatch(attention.answer, /Matched \d+ synthetic MSP record/);

  const questions = ask('list open questions');
  assert.match(questions.answer, /Open questions \(10, oldest first\): CL-001 .* on lastVerified/);

  const oldest = ask('which record is oldest?');
  assert.match(oldest.answer, /Oldest record: CL-001 .*35d since 2026-11-24/);
  assert.doesNotMatch(oldest.answer, /Decision Record/);

  // Manager-ranking asks rank MANAGED_BY edges, tie stated honestly,
  // instead of stray token matches naming random clients.
  const most = ask('who manages the most clients?');
  assert.equal(most.aggregate.exclusive, true);
  assert.match(most.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.deepEqual(most.aggregate.managerRanking.map((r) => [r.manager, r.count]),
    [['Harpreet Gill', 4], ['Lucia Fernandez', 4], ['Kevin Nakamura', 1], ['Tom Becker', 1]]);
  assert.doesNotMatch(most.answer, /Matched \d+ synthetic MSP record/);
  assert.match(ask('how many clients per manager?').answer, /Clients per manager: Harpreet Gill 4/);
  assert.match(ask('who manages the fewest clients?').answer, /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)/);

  // Roster / changelog / next-step asks answer directly, no token noise.
  const roster = ask('list all clients');
  assert.equal(roster.aggregate.exclusive, true);
  assert.match(roster.answer, /Clients \(10\): CL-001 · Rossi Fabrication; CL-002/);
  assert.match(roster.answer, /CL-010 · Johansson Property Management\./);
  assert.doesNotMatch(roster.answer, /Fraser Valley, BC \(places\)/);

  const changed = ask('what changed recently?');
  assert.equal(changed.aggregate.exclusive, true);
  assert.match(changed.answer, /No changes recorded yet: the changelog is empty/);
  assert.doesNotMatch(changed.answer, /No synthetic MSP records matched/);

  const nextStep = ask('what should I do next?');
  assert.equal(nextStep.aggregate.exclusive, true);
  assert.match(nextStep.answer, /Needs attention \(10 flagged, oldest first\): CL-001/);

  // Help / greeting asks get the capability list, not a stray node match;
  // missing-information asks list the missing-info queue itself.
  for (const q of ['hello', 'help', 'what can you do?']) {
    const help = ask(q);
    assert.equal(help.aggregate.exclusive, true, q);
    assert.match(help.answer, /Ask me about the synthetic MSP graph/, q);
    assert.doesNotMatch(help.answer, /Portal Sidebar Layout|No synthetic MSP records matched/, q);
  }
  const missing = ask('which clients are missing information?');
  assert.equal(missing.aggregate.exclusive, true);
  assert.match(missing.answer, /Missing information \(7 records, oldest first\):/);
  assert.doesNotMatch(missing.answer, /Matched \d+ synthetic MSP record/);

  // An explicit client ID scopes the answer to that one record.
  const whyStale = ask('why is CL-001 stale?');
  assert.equal(whyStale.matchedCount, 1);
  assert.match(whyStale.answer, /Matched 1 synthetic MSP record\(s\) for "why is CL-001 stale\?"/);
  assert.match(whyStale.answer, /CL-001 · Rossi Fabrication \[stale/);
  assert.doesNotMatch(whyStale.answer, /CL-002/);

  // Fresh/stale status asks list records in that state (honest empty for
  // fresh), domain lists carry no client-record noise, and pure smalltalk
  // gets the capability list instead of stray token matches.
  const fresh = ask('which clients are fresh?');
  assert.equal(fresh.aggregate.exclusive, true);
  assert.match(fresh.answer, /No records are fresh: every record is flagged/);
  assert.doesNotMatch(fresh.answer, /Matched \d+ synthetic MSP record/);
  const stale = ask('show stale records');
  assert.equal(stale.aggregate.exclusive, true);
  assert.match(stale.answer, /Stale records \(10, oldest first\): CL-001/);
  assert.doesNotMatch(stale.answer, /Clients \(10\)/);
  const projects = ask('list projects');
  assert.equal(projects.aggregate.exclusive, true);
  assert.match(projects.answer, /Projects \(10\):/);
  assert.doesNotMatch(projects.answer, /Matched \d+ synthetic MSP record/);
  for (const q of ['thank you', 'ok', 'bye']) {
    const small = ask(q);
    assert.equal(small.aggregate.exclusive, true, q);
    assert.match(small.answer, /Ask me about the synthetic MSP graph/, q);
    assert.doesNotMatch(small.answer, /Portal Sidebar Layout|Matched \d+ synthetic/, q);
  }

  // Manager-list and relation-type asks answer from the graph edges,
  // exclusive, with no stray record token match trailing behind.
  for (const q of ['list managers', 'show managers']) {
    const managers = ask(q);
    assert.equal(managers.aggregate.exclusive, true, q);
    assert.match(managers.answer, /Managers \(\d+\): Harpreet Gill 4 \(/, q);
    assert.match(managers.answer, /Lucia Fernandez 4 \(/, q);
    assert.doesNotMatch(managers.answer, /Matched \d+ synthetic MSP record/, q);
  }
  for (const q of ['list relations', 'what relation types exist?']) {
    const relations = ask(q);
    assert.equal(relations.aggregate.exclusive, true, q);
    assert.match(relations.answer, /Relation types \(11\): .*MANAGED_BY 10/, q);
    assert.match(relations.answer, /MEMBER_OF 9/, q);
    assert.doesNotMatch(relations.answer, /Matched \d+ synthetic MSP record/, q);
  }

  // "changelog" by name takes the same path as "what changed recently?".
  for (const q of ['changelog', 'show me the changelog']) {
    const log = ask(q);
    assert.equal(log.aggregate.exclusive, true, q);
    assert.match(log.answer, /No changes recorded yet: the changelog is empty/, q);
    assert.doesNotMatch(log.answer, /No synthetic MSP records matched/, q);
  }

  // Relation questions scoped to one client name the relation target
  // directly, from the graph edges.
  assert.match(ask('who manages CL-001?').answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\./);
  assert.match(ask('who is the tech lead for CL-002?').answer,
    /^CL-002 · Alder Manufacturing tech lead is Yuki Tanabe\./);
  assert.match(ask('where is CL-001 located?').answer,
    /^CL-001 · Rossi Fabrication is located in Seattle, WA\./);
  assert.match(ask('what stack does CL-002 run?').answer,
    /^CL-002 · Alder Manufacturing runs stack Decision Record DR-ARCH-02/);

  // "which manager has most clients?" ranks managers (the word "has"
  // used to knock it off the aggregate path into token noise).
  const hasMost = ask('which manager has most clients?');
  assert.equal(hasMost.aggregate.exclusive, true);
  assert.match(hasMost.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.doesNotMatch(hasMost.answer, /Matched \d+ synthetic MSP record/);

  // Graph-overview asks answer with totals + domains, not a no-match.
  for (const q of ['show me the graph', 'graph overview', 'status summary']) {
    const overview = ask(q);
    assert.equal(overview.aggregate.exclusive, true, q);
    assert.match(overview.answer, /45 things, 81 facts, 90 relations\. Domains: topics 12/, q);
    assert.doesNotMatch(overview.answer, /No synthetic MSP records matched|Matched \d+ synthetic/, q);
  }

  // Data-age asks answer with the verified-date span, not token noise.
  for (const q of ['how old is the data?', 'when was this last updated?', 'data freshness']) {
    const age = ask(q);
    assert.equal(age.aggregate.exclusive, true, q);
    assert.match(age.answer, /Data freshness: newest record last verified \d{4}-\d{2}-\d{2} \(\d+d ago, CL-\d{3}/, q);
    assert.match(age.answer, /oldest verified \d{4}-\d{2}-\d{2}/, q);
    assert.doesNotMatch(age.answer, /No synthetic MSP records matched|Matched \d+ synthetic/, q);
  }

  // Negated / coverage asks answer from edge coverage, not token noise:
  // every synthetic client has a manager and a tech lead.
  for (const q of ['which clients have no manager?', 'who has no manager?',
    'list clients without a manager', 'do all clients have managers?',
    'does every client have a manager?', 'which clients are missing a manager?']) {
    const cov = ask(q);
    assert.equal(cov.aggregate.exclusive, true, q);
    assert.match(cov.answer, /Every client has a manager \(10 of 10\); no client is without a manager\./, q);
    assert.doesNotMatch(cov.answer, /Matched \d+ synthetic MSP record|Aldercrest Technology Group \(systems\)/, q);
  }
  assert.match(ask('which clients have no tech lead?').answer,
    /Every client has a tech lead \(10 of 10\)/);
  // Inverse asks name the people holding no such role.
  for (const q of ['who is not a manager?', 'which manager has no clients?']) {
    const inv = ask(q);
    assert.equal(inv.aggregate.exclusive, true, q);
    assert.match(inv.answer, /People who are not a manager for any client \(\d+\):/, q);
    assert.doesNotMatch(inv.answer, /Matched \d+ synthetic MSP record/, q);
  }

  // Negated status, complete/incomplete, missing-alone and unverified
  // asks list the records in that state itself, honest when empty.
  const notStale = ask('which clients are not stale?');
  assert.equal(notStale.aggregate.exclusive, true);
  assert.equal(notStale.matchedCount, 0);
  assert.match(notStale.answer, /not stale/i);
  assert.doesNotMatch(notStale.answer,
    /No records are fresh|Stale records \(10/);
  assert.match(ask('any fresh clients?').answer, /No records are fresh/);
  assert.match(ask('every client stale?').answer, /Stale records \(10, oldest first\): CL-001/);
  const complete = ask('which records are complete?');
  assert.equal(complete.aggregate.exclusive, true);
  assert.match(complete.answer, /Complete records \(3, no missing information\):/);
  assert.doesNotMatch(complete.answer, /Matched \d+ synthetic MSP record/);
  assert.match(ask('show incomplete records').answer, /Incomplete records \(7, oldest first\):/);
  assert.match(ask('what is missing?').answer, /Missing information \(7 records, oldest first\):/);
  const unverified = ask('which clients are unverified?');
  assert.equal(unverified.aggregate.exclusive, true);
  assert.match(unverified.answer, /No records are unverified: every record has a verified date \(10 of 10\)\./);

  // Tech-lead list/ranking and client size ranking answer direct;
  // coverage asks stay on the coverage path, not the list.
  for (const q of ['list tech leads', 'who are the tech leads?']) {
    const leads = ask(q);
    assert.equal(leads.aggregate.exclusive, true, q);
    assert.match(leads.answer, /Tech leads \(5\): Yuki Tanabe 4 \(CL-001/, q);
    assert.doesNotMatch(leads.answer, /Matched \d+ synthetic MSP record/, q);
  }
  assert.match(ask('which tech lead has most clients?').answer,
    /Most clients: Yuki Tanabe \(4\)\. Tech leads \(5\):/);
  assert.match(ask('which clients have no tech lead?').answer,
    /Every client has a tech lead \(10 of 10\)/);
  const mostFacts = ask('which client has the most facts?');
  assert.equal(mostFacts.aggregate.exclusive, true);
  assert.match(mostFacts.answer, /Most facts: tie between CL-004 .* \(5 each\)\. Facts per client: CL-004/);
  assert.doesNotMatch(mostFacts.answer, /Matched \d+ synthetic MSP record/);
  assert.match(ask('which client has most relations?').answer,
    /Most relations: tie between CL-004 .* \(8 each\)\. Relations per client:/);
  assert.match(ask('how many facts per client?').answer, /Facts per client: CL-004/);

  // Connection-ranking asks rank clients (and, for node asks, graph
  // nodes) by edge count, ties stated honestly; the stacks ask lists
  // the supported stacks instead of token-search matches.
  const mostConnections = ask('which client has the most connections?');
  assert.match(mostConnections.answer, /Most connections: tie between/);
  assert.match(mostConnections.answer, /CL-004/);
  assert.match(mostConnections.answer, /CL-009/);
  assert.match(mostConnections.answer, /8 each/);
  assert.match(mostConnections.answer, /Connections per client:/);
  assert.ok(Array.isArray(mostConnections.aggregate.clientSizeRanking));
  assert.equal(mostConnections.aggregate.clientSizeRanking[0].count, 8);
  assert.equal(mostConnections.aggregate.clientSizeRanking[1].count, 8);
  assert.match(ask('sabse zyada connections kis client ke hain?').answer,
    /Most connections/);
  assert.match(ask('which client has the fewest connections?').answer,
    /Fewest connections:.*\(6 each\)/);
  const mostNodeConnections = ask('which node has the most connections?');
  assert.match(mostNodeConnections.answer,
    /Most connections: Aldercrest Technology Group \(27\)/);
  assert.match(mostNodeConnections.aggregate.nodeConnectionRanking[0].label,
    /Aldercrest/);
  assert.equal(mostNodeConnections.aggregate.nodeConnectionRanking[0].count, 27);
  const supportedStacks = ask('what stacks do we support?');
  assert.match(supportedStacks.answer, /Stacks \(\d+\):/);
  assert.doesNotMatch(supportedStacks.answer, /Matched \d+ synthetic/);

  // Verification asks list the re-verification queue itself, oldest
  // first, without the generic attention list or a no-match.
  for (const q of ['which records need verification?', 'what needs verification?']) {
    const verify = ask(q);
    assert.equal(verify.aggregate.exclusive, true, q);
    assert.match(verify.answer, /Needs verification \(10, oldest first\): CL-001/, q);
    assert.doesNotMatch(verify.answer, /Needs attention|Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Everything / know asks return overview totals only, no stray
  // node/record token matches trailing behind.
  for (const q of ['show me everything', 'what do you know?']) {
    const everything = ask(q);
    assert.equal(everything.aggregate.exclusive, true, q);
    assert.match(everything.answer, /45 things, 81 facts, 90 relations\. Domains: topics 12/, q);
    assert.doesNotMatch(everything.answer, /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Summary-of-clients returns totals plus the client roster.
  const clientSummary = ask('give me a summary of clients');
  assert.equal(clientSummary.aggregate.exclusive, true);
  assert.match(clientSummary.answer, /10 client records \(0 fresh, 10 stale/);
  assert.match(clientSummary.answer, /Clients \(10\): CL-001 \u00b7 Rossi Fabrication; CL-002/);
  assert.match(clientSummary.answer, /CL-010 \u00b7 Johansson Property Management\./);
  assert.doesNotMatch(clientSummary.answer, /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Person-scoped client-list asks answer from that person's
  // MANAGED_BY / TECH_LEAD edges directly, not token noise. Lucia
  // manages 4 and is tech lead for none, so the possessive form lists
  // only the manages segment; Yuki is tech lead for 4.
  const luciaManaged =
    /^Lucia Fernandez manages 4 clients: CL-001 · Rossi Fabrication; CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/;
  for (const q of ["show Lucia's clients", 'clients managed by Lucia Fernandez',
    'which clients does Lucia manage?', 'how many clients does Lucia manage?']) {
    const scoped = ask(q);
    assert.equal(scoped.aggregate, null, q);
    assert.match(scoped.answer, luciaManaged, q);
    assert.doesNotMatch(scoped.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched|tech lead/i, q);
  }
  const yukiLead = ask('clients where Yuki Tanabe is tech lead');
  assert.equal(yukiLead.aggregate, null);
  assert.match(yukiLead.answer,
    /^Yuki Tanabe is tech lead for 4 clients: CL-001 · Rossi Fabrication; CL-002 · Alder Manufacturing; CL-006 · Westbrook Wellness Clinic; CL-008 · Juniper Machining\.$/);
  assert.doesNotMatch(yukiLead.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Hindi/Hinglish aggregate asks answer like their English equivalents,
  // not as a no-match or stray token search.
  const kitne = ask('kitne clients hain?');
  assert.notEqual(kitne.aggregate, null);
  assert.equal(kitne.aggregate.totalRecords, 10);
  assert.equal(kitne.aggregate.nodeCount, 45);
  assert.equal(kitne.aggregate.factCount, 81);
  assert.equal(kitne.aggregate.relationCount, 90);
  assert.match(kitne.answer, /10 client records/);
  assert.match(kitne.answer, /45 things/);
  assert.match(kitne.answer, /81 facts/);
  assert.match(kitne.answer, /90 relations/);
  assert.doesNotMatch(kitne.answer, /No synthetic MSP records matched/);

  const sabClients = ask('sab clients dikhao');
  assert.equal(sabClients.aggregate.exclusive, true);
  assert.match(sabClients.answer, /Clients \(10\): CL-001 · Rossi Fabrication; CL-002/);
  assert.match(sabClients.answer, /CL-010 · Johansson Property Management\./);
  assert.doesNotMatch(sabClients.answer, /Matched \d+ synthetic MSP record/);

  const sabsePurana = ask('kaun sa record sabse purana hai?');
  assert.equal(sabsePurana.aggregate.exclusive, true);
  assert.match(sabsePurana.answer, /Oldest record: CL-001/);
  assert.doesNotMatch(sabsePurana.answer, /No synthetic MSP records matched/);

  const dhyaan = ask('dhyaan kis par dena hai?');
  assert.equal(dhyaan.aggregate.exclusive, true);
  assert.match(dhyaan.answer, /Needs attention \(10 flagged/);
  assert.doesNotMatch(dhyaan.answer, /Matched \d+ synthetic MSP record/);

  const madad = ask('madad karo');
  assert.equal(madad.aggregate.exclusive, true);
  assert.match(madad.answer, /Ask me about/);
  assert.doesNotMatch(madad.answer, /No synthetic MSP records matched/);

  // Person-scoped Hindi asks stay off the aggregate path, like English.
  const luciaKeClients = ask('Lucia ke clients dikhao');
  assert.equal(luciaKeClients.aggregate, null);
  assert.match(luciaKeClients.answer, luciaManaged);
  assert.doesNotMatch(luciaKeClients.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);
  assert.equal(ask('who manages Rossi?').aggregate, null);

  // Compare asks naming two client IDs scope to both records, in
  // English or Hinglish; a single ID still scopes to that one record.
  for (const q of ['compare CL-001 vs CL-002', 'CL-001 aur CL-002 compare karo']) {
    const compare = ask(q);
    assert.equal(compare.matchedCount, 2, q);
    assert.match(compare.answer, /CL-001 · Rossi Fabrication/, q);
    assert.match(compare.answer, /CL-002 · Alder Manufacturing/, q);
    assert.doesNotMatch(compare.answer, /Matched 1 synthetic/, q);
  }
  const singleId = ask('why is CL-001 stale?');
  assert.equal(singleId.matchedCount, 1);
  assert.match(singleId.answer, /CL-001 · Rossi Fabrication/);
  assert.doesNotMatch(singleId.answer, /CL-002/);

  // Location aggregates answer exclusively from LOCATED_IN edges,
  // ranked by client count; the most-clients form headlines the top
  // location instead of falling back to token matches.
  for (const q of ['list locations', 'which location has most clients?']) {
    const locations = ask(q);
    assert.equal(locations.aggregate.exclusive, true, q);
    assert.match(locations.answer,
      /Locations \(5\): Metro Vancouver, BC 4\b[\s\S]*Calgary, AB 2\b[\s\S]*Fraser Valley, BC 2\b[\s\S]*Portland, OR 1\b[\s\S]*Seattle, WA 1\b/, q);
    assert.doesNotMatch(locations.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  assert.match(ask('which location has most clients?').answer,
    /Metro Vancouver, BC \(4\)|Metro Vancouver, BC 4\b/);

  // Industry aggregates answer exclusively from IN_INDUSTRY edges.
  for (const q of ['list industries', 'which industry has most clients?']) {
    const industries = ask(q);
    assert.equal(industries.aggregate.exclusive, true, q);
    assert.match(industries.answer,
      /Industries \(7\): Manufacturing and distribution 3\b[\s\S]*Healthcare and dental 2\b/, q);
    assert.doesNotMatch(industries.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  assert.match(ask('which industry has most clients?').answer,
    /Manufacturing and distribution \(3\)|Manufacturing and distribution 3\b/);

  // Stack/standard aggregates answer exclusively from RUNS_STACK edges:
  // five archetypes in use, Appliance Continuity the most common.
  for (const q of ['list stacks', 'which stack is most common?', 'list standards']) {
    const stacks = ask(q);
    assert.equal(stacks.aggregate.exclusive, true, q);
    assert.match(stacks.answer,
      /(?:Stacks|Stack archetypes|Standards) \(5\):/, q);
    assert.match(stacks.answer,
      /Decision Record DR-ARCH-02: Appliance Continuity 3\b/, q);
    assert.doesNotMatch(stacks.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  assert.match(ask('which stack is most common?').answer, /most common/i);

  // Client size ranks clients by the user count parsed from their
  // footprint facts, with the all-client total stated.
  for (const q of ['which client has the most users?', 'which client is biggest?']) {
    const biggest = ask(q);
    assert.equal(biggest.aggregate.exclusive, true, q);
    assert.match(biggest.answer,
      /CL-007 · Ahmed Medical Clinic[^\d]*187[\s\S]*CL-002 · Alder Manufacturing[^\d]*164/, q);
    assert.match(biggest.answer, /\b565\b/, q);
    assert.doesNotMatch(biggest.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  for (const q of ['which client has the fewest users?', 'which client is smallest?']) {
    const smallest = ask(q);
    assert.equal(smallest.aggregate.exclusive, true, q);
    assert.match(smallest.answer, /CL-008 · Juniper Machining/, q);
    assert.match(smallest.answer, /CL-010 · Johansson Property Management/, q);
    assert.match(smallest.answer, /2 (?:users )?each/, q);
    assert.doesNotMatch(smallest.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Named-client relation asks answer direct from the graph edges for
  // every client the name matches (Rossi = CL-001 + CL-003), with no
  // token-search "Matched N synthetic MSP record" trail behind them.
  const rossiManager = ask('who manages Rossi?');
  assert.equal(rossiManager.aggregate, null);
  assert.match(rossiManager.answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\./);
  assert.match(rossiManager.answer,
    /CL-003 · Rossi Foundation is managed by Lucia Fernandez\./);
  assert.doesNotMatch(rossiManager.answer, /Matched \d+ synthetic MSP record/);

  const rossiLead = ask('who is the tech lead for Rossi?');
  assert.equal(rossiLead.aggregate, null);
  assert.match(rossiLead.answer,
    /^CL-001 · Rossi Fabrication tech lead is Yuki Tanabe\./);
  assert.match(rossiLead.answer,
    /CL-003 · Rossi Foundation tech lead is Emily Sorensen\./);
  assert.doesNotMatch(rossiLead.answer, /Matched \d+ synthetic MSP record/);

  const rossiWhere = ask('where is Rossi located?');
  assert.equal(rossiWhere.aggregate, null);
  assert.match(rossiWhere.answer,
    /^CL-001 · Rossi Fabrication is located in Seattle, WA\./);
  assert.match(rossiWhere.answer,
    /CL-003 · Rossi Foundation is located in Portland, OR\./);
  assert.doesNotMatch(rossiWhere.answer, /Matched \d+ synthetic MSP record/);

  const rossiStack = ask('what stacks does Rossi use?');
  assert.equal(rossiStack.aggregate, null);
  assert.match(rossiStack.answer,
    /^CL-001 · Rossi Fabrication runs stack Decision Record DR-ARCH-02: Appliance Continuity\./);
  assert.match(rossiStack.answer,
    /CL-003 · Rossi Foundation runs stack Decision Record DR-ARCH-08: Legacy Mixed\./);
  assert.doesNotMatch(rossiStack.answer, /Matched \d+ synthetic MSP record/);

  const rossiIndustry = ask('what industry is Rossi in?');
  assert.equal(rossiIndustry.aggregate, null);
  assert.match(rossiIndustry.answer,
    /^CL-001 · Rossi Fabrication is in industry Manufacturing and distribution\./);
  assert.match(rossiIndustry.answer,
    /CL-003 · Rossi Foundation is in industry Nonprofit\./);
  assert.doesNotMatch(rossiIndustry.answer, /Matched \d+ synthetic MSP record/);

  const rossiProvider = ask('who is the provider for Rossi?');
  assert.equal(rossiProvider.aggregate, null);
  assert.match(rossiProvider.answer,
    /^CL-001 · Rossi Fabrication is served by Aldercrest Technology Group\./);
  assert.match(rossiProvider.answer,
    /CL-003 · Rossi Foundation is served by Aldercrest Technology Group\./);
  assert.doesNotMatch(rossiProvider.answer, /Matched \d+ synthetic MSP record/);

  // Hinglish named-client form takes the same direct path, leading
  // with the manager answer instead of a stray person node.
  const rossiHinglish = ask('Rossi ka manager kaun hai?');
  assert.equal(rossiHinglish.aggregate, null);
  assert.match(rossiHinglish.answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\./);
  assert.match(rossiHinglish.answer,
    /CL-003 · Rossi Foundation is managed by Lucia Fernandez\./);
  assert.doesNotMatch(rossiHinglish.answer, /Matched \d+ synthetic MSP record/);

  // Compliance (SUBJECT_TO) answers direct too: a named client lists
  // every standard recorded; clients with no SUBJECT_TO edge get an
  // honest no-record answer per client, not a guessed standard.
  const birchCompliance = ask('what compliance standard is Birchfieldline subject to?');
  assert.equal(birchCompliance.aggregate, null);
  assert.match(birchCompliance.answer, /CL-004 · Birchfieldline Hotel/);
  assert.match(birchCompliance.answer, /PCI DSS card payments/);
  assert.match(birchCompliance.answer, /PIPEDA privacy/);
  assert.doesNotMatch(birchCompliance.answer, /Matched \d+ synthetic MSP record/);

  const rossiCompliance = ask('what compliance standard is Rossi subject to?');
  assert.equal(rossiCompliance.aggregate, null);
  assert.match(rossiCompliance.answer, /CL-001 · Rossi Fabrication/);
  assert.match(rossiCompliance.answer, /CL-003 · Rossi Foundation/);
  assert.equal(
    (rossiCompliance.answer.match(/no compliance standard recorded/gi) || []).length, 2);
  assert.doesNotMatch(rossiCompliance.answer, /Matched \d+ synthetic MSP record/);

  // Explicit-ID compliance: CL-004 lists both recorded standards;
  // CL-001 has no SUBJECT_TO edge, so the honest answer is no record.
  const cl004Compliance = ask('what compliance standard is CL-004 subject to?');
  assert.match(cl004Compliance.answer, /CL-004 · Birchfieldline Hotel/);
  assert.match(cl004Compliance.answer, /PCI DSS card payments/);
  assert.match(cl004Compliance.answer, /PIPEDA privacy/);
  const cl001Compliance = ask('what compliance standard is CL-001 subject to?');
  assert.match(cl001Compliance.answer, /CL-001 · Rossi Fabrication/);
  assert.match(cl001Compliance.answer, /no compliance standard recorded/i);
  assert.doesNotMatch(cl001Compliance.answer,
    /PCI DSS|PIPEDA|BC PIPA|Provincial health privacy|Cyber insurance/);

  // Direct footprint total/average/median asks answer from the parsed
  // footprint facts, in English or Hinglish, not token-search noise.
  for (const [q, expected] of [
    ['how many users in total across all clients?',
      [/565 users total across 10 clients/, /56\.5/]],
    ['total devices across all clients',
      [/863 devices total/, /86\.3/]],
    ['average users per client?', [/56\.5/]],
    ['median users per client?', [/39\.5/]],
    ['kul kitne users hain?', [/565 users total across 10 clients/]],
    ['ausat users per client kitne hain?', [/56\.5/]]
  ]) {
    const footprint = ask(q);
    assert.ok(footprint.aggregate, q);
    assert.equal(footprint.matchedNodeCount, 0, q);
    assert.deepEqual(footprint.matches, [], q);
    for (const pattern of expected) assert.match(footprint.answer, pattern, q);
    assert.doesNotMatch(footprint.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Named-entity guard unchanged by the footprint path.
  const biggestClient = ask('which client is biggest?');
  assert.ok(biggestClient.aggregate);
  assert.match(biggestClient.answer, /CL-007 · Ahmed Medical Clinic[^\d]*187/);
  assert.doesNotMatch(biggestClient.answer, /Matched \d+ synthetic MSP record/);

  // Named edge-target client filter: "clients in <place/industry>",
  // "subject to <standard>", "run <stack>" answer exclusively from
  // the graph edges into that target, with no token-search citations
  // trailing; aggregate stays null on this path.
  for (const q of ['which clients are in Seattle?', 'list clients in Seattle']) {
    const seattle = ask(q);
    assert.equal(seattle.aggregate, null, q);
    assert.equal(seattle.matchedCount, 0, q);
    assert.deepEqual(seattle.targetFilter, {
      targetIds: ['place-seattle-wa'],
      types: ['LOCATED_IN'],
      clientIds: ['CL-001'],
      state: null,
      excludedIds: [],
      excludedPersonId: null,
      unknownIds: [],
      notInTargetIds: []
    }, q);
    assert.match(seattle.answer,
      /^Clients in Seattle, WA \(1\): CL-001 · Rossi Fabrication\.$/, q);
    assert.doesNotMatch(seattle.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // State qualifier narrows the same edge set (test baseline is
  // 0 fresh / 10 stale): stale keeps CL-001, fresh is an honest zero.
  const staleSeattle = ask('show stale clients in Seattle');
  assert.equal(staleSeattle.matchedCount, 0);
  assert.deepEqual(staleSeattle.targetFilter, {
    targetIds: ['place-seattle-wa'],
    types: ['LOCATED_IN'],
    clientIds: ['CL-001'],
    state: 'stale',
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(staleSeattle.answer,
    /^Stale clients in Seattle, WA \(1 of 1\): CL-001 · Rossi Fabrication\.$/);
  assert.doesNotMatch(staleSeattle.answer, /Matched \d+ synthetic MSP record/);

  const freshSeattle = ask('fresh clients in Seattle');
  assert.equal(freshSeattle.matchedCount, 0);
  assert.deepEqual(freshSeattle.targetFilter, {
    targetIds: ['place-seattle-wa'],
    types: ['LOCATED_IN'],
    clientIds: [],
    state: 'fresh',
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(freshSeattle.answer,
    /^Fresh clients in Seattle, WA \(0 of 1\): none\.$/);
  assert.doesNotMatch(freshSeattle.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Industry, compliance and stack targets filter on their own edge
  // types, clients in ID order.
  const healthcare = ask('which clients are in healthcare?');
  assert.equal(healthcare.aggregate, null);
  assert.equal(healthcare.matchedCount, 0);
  assert.deepEqual(healthcare.targetFilter, {
    targetIds: ['topic-ind-healthcare-and-dental'],
    types: ['IN_INDUSTRY'],
    clientIds: ['CL-006', 'CL-007'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(healthcare.answer,
    /^Clients in Healthcare and dental \(2\): CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic\.$/);
  assert.doesNotMatch(healthcare.answer, /Matched \d+ synthetic MSP record/);

  const pci = ask('which clients are subject to PCI DSS?');
  assert.equal(pci.aggregate, null);
  assert.equal(pci.matchedCount, 0);
  assert.deepEqual(pci.targetFilter, {
    targetIds: ['topic-comp-pci-dss-card-payments'],
    types: ['SUBJECT_TO'],
    clientIds: ['CL-004'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(pci.answer,
    /^Clients subject to PCI DSS card payments \(1\): CL-004 · Birchfieldline Hotel\.$/);
  assert.doesNotMatch(pci.answer, /Matched \d+ synthetic MSP record/);

  const arch08 = ask('which clients run ARCH-08?');
  assert.equal(arch08.aggregate, null);
  assert.equal(arch08.matchedCount, 0);
  assert.deepEqual(arch08.targetFilter, {
    targetIds: ['pattern-arch-08'],
    types: ['RUNS_STACK'],
    clientIds: ['CL-003', 'CL-009'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(arch08.answer,
    /^Clients running Decision Record DR-ARCH-08: Legacy Mixed \(2\): CL-003 · Rossi Foundation; CL-009 · Clearwaterline Chartered Accountants\.$/);
  assert.doesNotMatch(arch08.answer, /Matched \d+ synthetic MSP record/);

  // Negation answers the complement set: every client without a
  // LOCATED_IN edge into Seattle, still exclusive.
  const notSeattle = ask('which clients are not in Seattle?');
  assert.equal(notSeattle.aggregate, null);
  assert.equal(notSeattle.matchedCount, 0);
  assert.deepEqual(notSeattle.targetFilter, {
    targetIds: ['place-seattle-wa'],
    types: ['LOCATED_IN'],
    clientIds: ['CL-002', 'CL-003', 'CL-004', 'CL-005', 'CL-006',
      'CL-007', 'CL-008', 'CL-009', 'CL-010'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(notSeattle.answer, /^Clients not in Seattle, WA \(9\): CL-002/);
  assert.match(notSeattle.answer, /CL-010 · Johansson Property Management\.$/);
  assert.doesNotMatch(notSeattle.answer, /CL-001|Matched \d+ synthetic MSP record/);

  // Guards unchanged: named-client relation, stale aggregate and
  // location aggregate never take the target-filter path.
  const rossiGuard = ask('who manages Rossi?');
  assert.equal(rossiGuard.targetFilter, null);
  assert.deepEqual(rossiGuard.clientRelation,
    { clientIds: ['CL-001', 'CL-003'], types: ['MANAGED_BY'] });
  const staleGuard = ask('which clients are stale?');
  assert.equal(staleGuard.targetFilter, null);
  assert.equal(staleGuard.aggregate.exclusive, true);
  const locationsGuard = ask('list locations');
  assert.equal(locationsGuard.targetFilter, null);
  assert.equal(locationsGuard.aggregate.exclusive, true);

  // Connections asks answer direct/exclusive from the client's graph
  // edges: every relation type + target label, no token-search trail.
  // CL-001 has exactly 6 outgoing edges in portal/graph.json.
  for (const q of ['what is connected to CL-001?', 'CL-001 ke connections dikhao']) {
    const conn = ask(q);
    assert.equal(conn.ok, true, q);
    assert.equal(conn.aggregate, null, q);
    assert.equal(conn.clientRelation, null, q);
    assert.equal(conn.targetFilter, null, q);
    assert.equal(conn.matchedCount, 0, q);
    assert.deepEqual(conn.connections, { clientIds: ['CL-001'], edgeCount: 6 }, q);
    assert.match(conn.answer, /CL-001 · Rossi Fabrication/, q);
    for (const pattern of [
      /SERVED_BY.{0,4}Aldercrest Technology Group/,
      /RUNS_STACK.{0,4}Decision Record DR-ARCH-02: Appliance Continuity/,
      /MANAGED_BY.{0,4}Lucia Fernandez/,
      /TECH_LEAD.{0,4}Yuki Tanabe/,
      /LOCATED_IN.{0,4}Seattle, WA/,
      /IN_INDUSTRY.{0,4}Manufacturing and distribution/
    ]) assert.match(conn.answer, pattern, q);
    assert.doesNotMatch(conn.answer,
      /CL-003|Rossi Foundation|Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // "Rossi" matches both clients (CL-001 + CL-003), 6 edges each,
  // so all 12 relation/target pairs are listed; the two shared
  // targets (provider, manager) appear once per client.
  const rossiConn = ask('show connections for Rossi Fabrication');
  assert.equal(rossiConn.aggregate, null);
  assert.equal(rossiConn.clientRelation, null);
  assert.equal(rossiConn.targetFilter, null);
  assert.equal(rossiConn.matchedCount, 0);
  assert.deepEqual(rossiConn.connections,
    { clientIds: ['CL-001', 'CL-003'], edgeCount: 12 });
  assert.match(rossiConn.answer, /CL-001 · Rossi Fabrication/);
  assert.match(rossiConn.answer, /CL-003 · Rossi Foundation/);
  for (const pattern of [
    /RUNS_STACK.{0,4}Decision Record DR-ARCH-02: Appliance Continuity/,
    /TECH_LEAD.{0,4}Yuki Tanabe/,
    /LOCATED_IN.{0,4}Seattle, WA/,
    /IN_INDUSTRY.{0,4}Manufacturing and distribution/,
    /RUNS_STACK.{0,4}Decision Record DR-ARCH-08: Legacy Mixed/,
    /TECH_LEAD.{0,4}Emily Sorensen/,
    /LOCATED_IN.{0,4}Portland, OR/,
    /IN_INDUSTRY.{0,4}Nonprofit\b/
  ]) assert.match(rossiConn.answer, pattern);
  assert.equal(
    (rossiConn.answer.match(/SERVED_BY.{0,4}Aldercrest Technology Group/g) || []).length, 2);
  assert.equal(
    (rossiConn.answer.match(/MANAGED_BY.{0,4}Lucia Fernandez/g) || []).length, 2);
  assert.doesNotMatch(rossiConn.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Guards: connections is null off this path, and the existing
  // direct/aggregate paths are unchanged.
  const connGuardManager = ask('who manages Rossi?');
  assert.equal(connGuardManager.connections, null);
  assert.deepEqual(connGuardManager.clientRelation,
    { clientIds: ['CL-001', 'CL-003'], types: ['MANAGED_BY'] });
  const connGuardTarget = ask('which clients are in Seattle?');
  assert.equal(connGuardTarget.connections, null);
  assert.deepEqual(connGuardTarget.targetFilter, {
    targetIds: ['place-seattle-wa'],
    types: ['LOCATED_IN'],
    clientIds: ['CL-001'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  const connGuardAggregate = ask('how many clients are there?');
  assert.equal(connGuardAggregate.connections, null);
  assert.equal(connGuardAggregate.aggregate.totalRecords, 10);
  const connGuardPlain = ask('Rossi');
  assert.equal(connGuardPlain.connections, null);
  assert.equal(connGuardPlain.matchedCount, 2);

  // Named-entity guard: a specific place or client in the question
  // keeps it off the aggregate path, even with aggregate wording nearby.
  assert.equal(ask('which clients are in Seattle?').aggregate, null);
  assert.equal(ask('who manages Rossi?').aggregate, null);

  // Named-entity questions never take the aggregate path.
  assert.equal(ask('who manages Rossi?').aggregate, null);
  assert.equal(ask('Who is Lucia Fernandez?').aggregate, null);
  assert.equal(ask('Rossi').aggregate, null);

  // "with" must not knock a coverage ask off the aggregate path:
  // "list clients with no tech lead" answered with the systems node
  // card while "which clients have no tech lead" answered direct.
  const noTechLeadWith = ask('list clients with no tech lead');
  assert.equal(noTechLeadWith.aggregate.exclusive, true);
  assert.equal(noTechLeadWith.matchedCount, 0);
  assert.match(noTechLeadWith.answer, /Every client has a tech lead \(10 of 10\)/);
  assert.doesNotMatch(noTechLeadWith.answer, /Aldercrest Technology Group \(systems\)/);

  // Shared-role asks group clients by holder with 2+ clients.
  const sharedManager = ask('which clients share the same manager?');
  assert.equal(sharedManager.aggregate.exclusive, true);
  assert.equal(sharedManager.matchedCount, 0);
  assert.match(sharedManager.answer, /Clients sharing a manager:/);
  assert.match(sharedManager.answer, /Harpreet Gill \(4\)/);
  assert.match(sharedManager.answer, /Lucia Fernandez \(4\)/);
  assert.doesNotMatch(sharedManager.answer, /Kevin Nakamura \(1\)|Matched \d+ synthetic/);

  const sharedTechLead = ask('which clients share the same tech lead?');
  assert.equal(sharedTechLead.aggregate.exclusive, true);
  assert.equal(sharedTechLead.matchedCount, 0);
  assert.match(sharedTechLead.answer, /Clients sharing a tech lead:/);
  assert.match(sharedTechLead.answer, /Yuki Tanabe \(4\)/);
  assert.match(sharedTechLead.answer, /Emily Sorensen \(3\)/);
  assert.doesNotMatch(sharedTechLead.answer, /Matched \d+ synthetic/);

  // Record-age statistics answer direct from ageDays.
  for (const q of ['what is the average age of records?', 'median record age', 'records ki ausat umar kya hai?']) {
    const age = ask(q);
    assert.equal(age.aggregate?.exclusive, true, q);
    assert.equal(age.matchedCount, 0, q);
    assert.match(age.answer, /Record age: average [\d.]+ days, median [\d.]+ days/, q);
    assert.doesNotMatch(age.answer, /Matched \d+ synthetic|Real estate and property management \(topics\)/, q);
  }

  // "who has the most clients?" names no role: both role rankings
  // answer, no token-search trail.
  const whoMost = ask('who has the most clients?');
  assert.equal(whoMost.aggregate.exclusive, true);
  assert.equal(whoMost.matchedCount, 0);
  assert.match(whoMost.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.match(whoMost.answer, /Clients per manager:/);
  assert.match(whoMost.answer, /Most clients: Yuki Tanabe \(4\)/);
  assert.match(whoMost.answer, /Tech leads \(5\)/);
  assert.doesNotMatch(whoMost.answer, /Matched \d+ synthetic/);

  // A named grouping in the question owns the "most clients" ranking:
  // "which city/industry has the most clients?" used to lead with the
  // manager ranking because "has + most + clients" fired first.
  const cityMost = ask('which city has the most clients?');
  assert.equal(cityMost.aggregate.exclusive, true);
  assert.equal(cityMost.matchedCount, 0);
  assert.match(cityMost.answer, /Most clients by location: Metro Vancouver, BC \(4\)/);
  assert.doesNotMatch(cityMost.answer, /Clients per manager:|Matched \d+ synthetic/);

  const industryMost = ask('which industry has the most clients?');
  assert.equal(industryMost.aggregate.exclusive, true);
  assert.equal(industryMost.matchedCount, 0);
  assert.match(industryMost.answer, /Most clients by industry: Manufacturing and distribution \(3\)/);
  assert.doesNotMatch(industryMost.answer, /Clients per manager:|Matched \d+ synthetic/);

  const stackMost = ask('which stack has the most clients?');
  assert.equal(stackMost.aggregate.exclusive, true);
  assert.equal(stackMost.matchedCount, 0);
  assert.match(stackMost.answer, /Most clients by stack archetype:/);
  assert.doesNotMatch(stackMost.answer, /Clients per manager:|Matched \d+ synthetic/);

  // Percentage asks answer with the share itself, not a matched list.
  for (const [q, pattern] of [
    ['what percentage of records are stale?', /Stale: 100% \(10 of 10 records\)/],
    ['what percent of clients are fresh?', /Fresh: 0% \(0 of 10 records\)/],
    ['kitne pratishat records stale hain?', /Stale: 100% \(10 of 10 records\)/]
  ]) {
    const pct = ask(q);
    assert.equal(pct.aggregate?.exclusive, true, q);
    assert.equal(pct.matchedCount, 0, q);
    assert.match(pct.answer, pattern, q);
    assert.doesNotMatch(pct.answer, /Matched \d+ synthetic/, q);
  }

  // Person-scoped state filter: Lucia manages 4 clients (CL-001, CL-003,
  // CL-005, CL-006) and at the test baseline (0 fresh / 10 stale) all 4
  // are stale, in English or Hinglish; the fresh form is an honest none.
  for (const q of ["which of Lucia's clients are stale?",
    'Lucia ke kaun se clients stale hain?']) {
    const scopedStale = ask(q);
    assert.equal(scopedStale.aggregate, null, q);
    assert.equal(scopedStale.matchedCount, 0, q);
    assert.deepEqual(scopedStale.matches, [], q);
    assert.equal(scopedStale.targetFilter, null, q);
    assert.equal(scopedStale.termFilter, null, q);
    assert.match(scopedStale.answer,
      /Lucia Fernandez manages 4 clients, (?:all )?4 (?:are )?stale:/, q);
    assert.match(scopedStale.answer,
      /CL-001 \u00b7 Rossi Fabrication; CL-003 \u00b7 Rossi Foundation; CL-005 \u00b7 MacLeod & Lindgren Engineering; CL-006 \u00b7 Westbrook Wellness Clinic\./, q);
    assert.doesNotMatch(scopedStale.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  const scopedFresh = ask("which of Lucia's clients are fresh?");
  assert.equal(scopedFresh.aggregate, null);
  assert.equal(scopedFresh.matchedCount, 0);
  assert.deepEqual(scopedFresh.matches, []);
  assert.match(scopedFresh.answer,
    /Lucia Fernandez manages 4 clients, none (?:of them )?(?:are )?fresh\./);
  assert.doesNotMatch(scopedFresh.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Unknown compliance terms answer honest-none (0 of 10), listing the
  // five recorded SUBJECT_TO standards, exclusive via termFilter.
  for (const [q, term] of [['which clients have HIPAA?', 'HIPAA'],
    ['which clients have SOC 2?', 'SOC 2']]) {
    const unknown = ask(q);
    assert.equal(unknown.aggregate, null, q);
    assert.equal(unknown.matchedCount, 0, q);
    assert.deepEqual(unknown.matches, [], q);
    assert.equal(unknown.targetFilter, null, q);
    assert.deepEqual(unknown.termFilter,
      { term, kind: 'compliance', clientIds: [] }, q);
    assert.match(unknown.answer,
      new RegExp(`No clients are recorded as subject to ${term} \\(0 of 10\\)\\.`), q);
    assert.match(unknown.answer,
      /BC PIPA privacy; Cyber insurance security requirements; PCI DSS card payments; PIPEDA privacy; Provincial health privacy law\./, q);
    assert.doesNotMatch(unknown.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Microsoft 365 is named by no client record directly; it appears in
  // the DR-ARCH-01 Harbour Standard fact, run by CL-004 and CL-007 only.
  for (const q of ['clients using Microsoft 365',
    'which clients use Microsoft 365?']) {
    const m365 = ask(q);
    assert.equal(m365.aggregate, null, q);
    assert.equal(m365.matchedCount, 0, q);
    assert.deepEqual(m365.matches, [], q);
    assert.equal(m365.targetFilter, null, q);
    assert.deepEqual(m365.termFilter,
      { term: 'Microsoft 365', kind: 'pattern-fact', clientIds: ['CL-004', 'CL-007'] }, q);
    assert.match(m365.answer,
      /No client record names Microsoft 365 directly\./, q);
    assert.match(m365.answer,
      /mentioned in Decision Record DR-ARCH-01: Harbour Standard, run by 2 clients: CL-004 \u00b7 Birchfieldline Hotel; CL-007 \u00b7 Ahmed Medical Clinic\./, q);
    assert.doesNotMatch(m365.answer,
      /CL-00[1235689]|CL-010|Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Guards unchanged: the unscoped person list carries no state wording,
  // a recorded standard still takes the targetFilter path (termFilter
  // null), and the named-client relation answer is untouched.
  const luciaPlain = ask("show Lucia's clients");
  assert.equal(luciaPlain.aggregate, null);
  assert.equal(luciaPlain.matchedCount, 0);
  assert.match(luciaPlain.answer, luciaManaged);
  assert.doesNotMatch(luciaPlain.answer, /stale|fresh/i);
  const pciGuard = ask('which clients are subject to PCI DSS?');
  assert.equal(pciGuard.termFilter, null);
  assert.deepEqual(pciGuard.targetFilter, {
    targetIds: ['topic-comp-pci-dss-card-payments'],
    types: ['SUBJECT_TO'],
    clientIds: ['CL-004'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
  assert.match(pciGuard.answer,
    /^Clients subject to PCI DSS card payments \(1\): CL-004 \u00b7 Birchfieldline Hotel\.$/);
  const rossiGuard2 = ask('who manages Rossi?');
  assert.equal(rossiGuard2.aggregate, null);
  assert.equal(rossiGuard2.targetFilter, null);
  assert.equal(rossiGuard2.termFilter, null);
  assert.match(rossiGuard2.answer,
    /^CL-001 \u00b7 Rossi Fabrication is managed by Lucia Fernandez\./);
  assert.match(rossiGuard2.answer,
    /CL-003 \u00b7 Rossi Foundation is managed by Lucia Fernandez\./);
  assert.doesNotMatch(rossiGuard2.answer, /Matched \d+ synthetic MSP record/);

  // Sibling/shared-target asks resolve the anchor client, follow its
  // edge to the shared target, and list the OTHER clients on that
  // target, direct and exclusive. CL-001: Lucia also manages
  // CL-003/005/006, Yuki also leads CL-002/006/008, Seattle is
  // CL-001 alone, DR-ARCH-02 also runs CL-002/006, Manufacturing
  // also holds CL-002/008, and no compliance standard is recorded.
  // Rossi is two anchors on two stacks (DR-ARCH-02 siblings
  // CL-002/006, DR-ARCH-08 sibling CL-009); CL-006 is the positive
  // compliance anchor (Provincial health -> CL-007, BC PIPA -> CL-009).
  for (const [q, siblingClients, answer] of [
    ['clients sharing a manager with CL-001',
      { anchorIds: ['CL-001'], types: ['MANAGED_BY'],
        clientIds: ['CL-003', 'CL-005', 'CL-006'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing a manager with CL-001 · Rossi Fabrication \(Lucia Fernandez\) \(3\): CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/],
    ['CL-001 ke manager ke aur clients kaun se hain?',
      { anchorIds: ['CL-001'], types: ['MANAGED_BY'],
        clientIds: ['CL-003', 'CL-005', 'CL-006'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing a manager with CL-001 · Rossi Fabrication \(Lucia Fernandez\) \(3\): CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/],
    ['which clients share a tech lead with CL-001?',
      { anchorIds: ['CL-001'], types: ['TECH_LEAD'],
        clientIds: ['CL-002', 'CL-006', 'CL-008'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing a tech lead with CL-001 · Rossi Fabrication \(Yuki Tanabe\) \(3\): CL-002 · Alder Manufacturing; CL-006 · Westbrook Wellness Clinic; CL-008 · Juniper Machining\.$/],
    ['clients in the same city as CL-001',
      { anchorIds: ['CL-001'], types: ['LOCATED_IN'], clientIds: [], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^No other clients share a city with CL-001 · Rossi Fabrication \(Seattle, WA\)\.$/],
    ['which clients use the same stack as CL-001?',
      { anchorIds: ['CL-001'], types: ['RUNS_STACK'],
        clientIds: ['CL-002', 'CL-006'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing a stack with CL-001 · Rossi Fabrication \(Decision Record DR-ARCH-02: Appliance Continuity\) \(2\): CL-002 · Alder Manufacturing; CL-006 · Westbrook Wellness Clinic\.$/],
    ['which clients use the same stack as Rossi?',
      { anchorIds: ['CL-001', 'CL-003'], types: ['RUNS_STACK'],
        clientIds: ['CL-002', 'CL-006', 'CL-009'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing a stack with CL-001 · Rossi Fabrication \(Decision Record DR-ARCH-02: Appliance Continuity\) \(2\): CL-002 · Alder Manufacturing; CL-006 · Westbrook Wellness Clinic\. Clients sharing a stack with CL-003 · Rossi Foundation \(Decision Record DR-ARCH-08: Legacy Mixed\) \(1\): CL-009 · Clearwaterline Chartered Accountants\.$/],
    ['same industry as CL-001',
      { anchorIds: ['CL-001'], types: ['IN_INDUSTRY'],
        clientIds: ['CL-002', 'CL-008'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing an industry with CL-001 · Rossi Fabrication \(Manufacturing and distribution\) \(2\): CL-002 · Alder Manufacturing; CL-008 · Juniper Machining\.$/],
    ['clients subject to the same compliance as CL-006',
      { anchorIds: ['CL-006'], types: ['SUBJECT_TO'],
        clientIds: ['CL-007', 'CL-009'], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^Clients sharing a compliance standard with CL-006 · Westbrook Wellness Clinic \(Provincial health privacy law\) \(1\): CL-007 · Ahmed Medical Clinic\. Clients sharing a compliance standard with CL-006 · Westbrook Wellness Clinic \(BC PIPA privacy\) \(1\): CL-009 · Clearwaterline Chartered Accountants\.$/],
    ['same compliance as CL-001',
      { anchorIds: ['CL-001'], types: ['SUBJECT_TO'], clientIds: [], state: null, excludedIds: [], unknownIds: [],
        notSiblingIds: [] },
      /^CL-001 · Rossi Fabrication has no compliance standard recorded, so no clients share one with it\.$/]
  ]) {
    const sibling = ask(q);
    assert.equal(sibling.aggregate, null, q);
    assert.equal(sibling.matchedCount, 0, q);
    assert.deepEqual(sibling.matches, [], q);
    assert.equal(sibling.clientRelation, null, q);
    assert.equal(sibling.targetFilter, null, q);
    assert.equal(sibling.termFilter, null, q);
    assert.equal(sibling.connections, null, q);
    assert.deepEqual(sibling.siblingClients, siblingClients, q);
    assert.match(sibling.answer, answer, q);
    assert.doesNotMatch(sibling.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Guards: plain relation/person/target asks carry no sibling
  // trigger and keep their own paths; the anchor-less shared-role
  // ask stays on the aggregate grouping.
  const siblingGuardManager = ask('who manages Rossi?');
  assert.equal(siblingGuardManager.siblingClients, null);
  assert.equal(siblingGuardManager.aggregate, null);
  assert.equal(siblingGuardManager.matchedCount, 2);
  assert.deepEqual(siblingGuardManager.clientRelation,
    { clientIds: ['CL-001', 'CL-003'], types: ['MANAGED_BY'] });
  assert.match(siblingGuardManager.answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\. CL-003 · Rossi Foundation is managed by Lucia Fernandez\.$/);
  assert.doesNotMatch(siblingGuardManager.answer, /CL-005|CL-006/);
  const siblingGuardLucia = ask("show Lucia's clients");
  assert.equal(siblingGuardLucia.siblingClients, null);
  assert.equal(siblingGuardLucia.aggregate, null);
  assert.equal(siblingGuardLucia.matchedCount, 0);
  assert.match(siblingGuardLucia.answer, luciaManaged);
  assert.doesNotMatch(siblingGuardLucia.answer, /stale|fresh/i);
  const siblingGuardShared = ask('which clients share the same manager?');
  assert.equal(siblingGuardShared.siblingClients, null);
  assert.equal(siblingGuardShared.aggregate.exclusive, true);
  assert.match(siblingGuardShared.answer, /Clients sharing a manager:/);
  // Multi-anchor sibling ask: "Rossi" anchors BOTH CL-001 and CL-003,
  // and both are managed by Lucia Fernandez (who also manages CL-005
  // and CL-006). ALL anchors are excluded from every sibling list and
  // from the union, so neither Rossi client appears as the other's
  // sibling; each anchor sentence lists CL-005 + CL-006 only.
  const rossiSiblings = ask('which clients share a manager with Rossi?');
  assert.equal(rossiSiblings.aggregate, null);
  assert.equal(rossiSiblings.matchedCount, 0);
  assert.deepEqual(rossiSiblings.matches, []);
  assert.deepEqual(rossiSiblings.siblingClients, {
    anchorIds: ['CL-001', 'CL-003'],
    types: ['MANAGED_BY'],
    clientIds: ['CL-005', 'CL-006'],
    state: null,
    excludedIds: [],
    unknownIds: [],
    notSiblingIds: []
  });
  assert.match(rossiSiblings.answer,
    /^Clients sharing a manager with CL-001 · Rossi Fabrication \(Lucia Fernandez\) \(2\): CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\. Clients sharing a manager with CL-003 · Rossi Foundation \(Lucia Fernandez\) \(2\): CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);
  assert.doesNotMatch(rossiSiblings.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);
  const siblingGuardSeattle = ask('which clients are in Seattle?');
  assert.equal(siblingGuardSeattle.siblingClients, null);
  assert.deepEqual(siblingGuardSeattle.targetFilter, {
    targetIds: ['place-seattle-wa'],
    types: ['LOCATED_IN'],
    clientIds: ['CL-001'],
    state: null,
    excludedIds: [],
    excludedPersonId: null,
    unknownIds: [],
    notInTargetIds: []
  });
});

test('6) ask person + exclusion lists the person\'s remaining clients exclusive, beating sibling/compare', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-person-excl-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Verified from portal/graph.json edges: Lucia Fernandez MANAGED_BY
  // set is CL-001, CL-003, CL-005, CL-006; Yuki Tanabe TECH_LEAD set
  // is CL-001, CL-002, CL-006, CL-008; Rossi names both CL-001 and
  // CL-003. The excluded client(s) must not come back as the answer
  // (explicit-ID scoping) or as a two-ID compare, in English or
  // Hinglish (alawa -> besides, chhod -> except, bina -> without).
  const luciaMinus001 =
    /^Lucia Fernandez manages 3 other clients besides CL-001 · Rossi Fabrication: CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/;
  const luciaMinusRossi =
    /^Lucia Fernandez manages 2 other clients besides CL-001 · Rossi Fabrication and CL-003 · Rossi Foundation: CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/;
  for (const [q, personClients, answer] of [
    ["show Lucia's clients except CL-001",
      { personId: 'person-lucia-fernandez', excludedIds: ['CL-001'],
        clientIds: ['CL-003', 'CL-005', 'CL-006'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      luciaMinus001],
    ['list clients managed by Lucia without CL-001',
      { personId: 'person-lucia-fernandez', excludedIds: ['CL-001'],
        clientIds: ['CL-003', 'CL-005', 'CL-006'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      luciaMinus001],
    ["show Lucia's clients excluding CL-001 and CL-003",
      { personId: 'person-lucia-fernandez', excludedIds: ['CL-001', 'CL-003'],
        clientIds: ['CL-005', 'CL-006'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      luciaMinusRossi],
    ['Lucia ke aur clients kaun se hain CL-001 ke alawa?',
      { personId: 'person-lucia-fernandez', excludedIds: ['CL-001'],
        clientIds: ['CL-003', 'CL-005', 'CL-006'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      luciaMinus001],
    ['Lucia ke clients dikhao CL-001 chhod ke',
      { personId: 'person-lucia-fernandez', excludedIds: ['CL-001'],
        clientIds: ['CL-003', 'CL-005', 'CL-006'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      luciaMinus001],
    // Named exclusion: "Rossi" resolves to both Rossi clients,
    // deduped in excludedIds, neither listed as remaining.
    ['who else does Lucia manage besides Rossi?',
      { personId: 'person-lucia-fernandez', excludedIds: ['CL-001', 'CL-003'],
        clientIds: ['CL-005', 'CL-006'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      luciaMinusRossi],
    // Tech-lead role: Yuki leads CL-001/002/006/008, so besides
    // CL-001 the remaining three answer, no manages segment.
    ['clients where Yuki Tanabe is tech lead besides CL-001',
      { personId: 'person-yuki-tanabe', excludedIds: ['CL-001'],
        clientIds: ['CL-002', 'CL-006', 'CL-008'], state: null, unknownIds: [], notHeldIds: [],
        targetIds: [], targetTypes: [], targetNegated: false, notInTargetIds: [] },
      /^Yuki Tanabe is tech lead for 3 other clients besides CL-001 · Rossi Fabrication: CL-002 · Alder Manufacturing; CL-006 · Westbrook Wellness Clinic; CL-008 · Juniper Machining\.$/]
  ]) {
    const excl = ask(q);
    assert.equal(excl.aggregate, null, q);
    assert.equal(excl.matchedCount, 0, q);
    assert.deepEqual(excl.matches, [], q);
    assert.equal(excl.compare, null, q);
    assert.equal(excl.siblingClients, null, q);
    assert.equal(excl.clientRelation, null, q);
    assert.equal(excl.connections, null, q);
    assert.equal(excl.targetFilter, null, q);
    assert.equal(excl.termFilter, null, q);
    assert.deepEqual(excl.personClients, personClients, q);
    assert.match(excl.answer, answer, q);
    assert.doesNotMatch(excl.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched|Comparing/, q);
  }

  // Guards unchanged: the plain person list carries no exclusion,
  // the named-client relation answer keeps both Rossi clients, the
  // sibling ask keeps its anchor path, and a real two-ID compare
  // still compares.
  const luciaPlain = ask("show Lucia's clients");
  assert.equal(luciaPlain.aggregate, null);
  assert.equal(luciaPlain.matchedCount, 0);
  assert.deepEqual(luciaPlain.personClients, {
    personId: 'person-lucia-fernandez',
    excludedIds: [],
    unknownIds: [],
    notHeldIds: [],
    targetIds: [],
    targetTypes: [],
    targetNegated: false,
    notInTargetIds: [],
    clientIds: ['CL-001', 'CL-003', 'CL-005', 'CL-006'],
    state: null
  });
  assert.match(luciaPlain.answer,
    /^Lucia Fernandez manages 4 clients: CL-001 · Rossi Fabrication; CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);
  assert.doesNotMatch(luciaPlain.answer, /other|besides/i);

  const rossiManager = ask('who manages Rossi?');
  assert.equal(rossiManager.aggregate, null);
  assert.equal(rossiManager.matchedCount, 2);
  assert.equal(rossiManager.personClients, null);
  assert.deepEqual(rossiManager.clientRelation,
    { clientIds: ['CL-001', 'CL-003'], types: ['MANAGED_BY'] });
  assert.match(rossiManager.answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\. CL-003 · Rossi Foundation is managed by Lucia Fernandez\.$/);
  assert.doesNotMatch(rossiManager.answer, /CL-005|CL-006/);

  const siblingGuard = ask('clients sharing a manager with CL-001');
  assert.equal(siblingGuard.aggregate, null);
  assert.equal(siblingGuard.matchedCount, 0);
  assert.equal(siblingGuard.personClients, null);
  assert.deepEqual(siblingGuard.siblingClients, {
    anchorIds: ['CL-001'],
    types: ['MANAGED_BY'],
    clientIds: ['CL-003', 'CL-005', 'CL-006'],
    state: null,
    excludedIds: [],
    unknownIds: [],
    notSiblingIds: []
  });
  assert.match(siblingGuard.answer,
    /^Clients sharing a manager with CL-001 · Rossi Fabrication \(Lucia Fernandez\) \(3\): CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);

  const compareGuard = ask('compare CL-001 vs CL-002');
  assert.equal(compareGuard.matchedCount, 2);
  assert.equal(compareGuard.personClients, null);
  assert.equal(compareGuard.siblingClients, null);
  assert.deepEqual(compareGuard.compare, { clientIds: ['CL-001', 'CL-002'] });
  assert.match(compareGuard.answer, /^Comparing CL-001 vs CL-002:/);
  assert.match(compareGuard.answer, /CL-001 · Rossi Fabrication/);
  assert.match(compareGuard.answer, /CL-002 · Alder Manufacturing/);
  assert.doesNotMatch(compareGuard.answer, /CL-00[3-9]|CL-010/);
});

test('7) ask roster/unknown/not-held exclusions list the remaining clients exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-roster-excl-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Verified from portal/graph.json client nodes: CL-001..CL-010 as
  // labelled below, no CL-999 node; Lucia Fernandez MANAGED_BY set is
  // CL-001, CL-003, CL-005, CL-006 (CL-002 is Kevin Nakamura's, so it
  // is not Lucia's to exclude). Test baseline is 0 fresh / 10 stale.
  const allIds = ['CL-001', 'CL-002', 'CL-003', 'CL-004', 'CL-005',
    'CL-006', 'CL-007', 'CL-008', 'CL-009', 'CL-010'];
  const nineIds = allIds.slice(1);
  const luciaIds = ['CL-001', 'CL-003', 'CL-005', 'CL-006'];
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const assertLabels = (answer, ids, q) => {
    for (const id of ids) assert.ok(answer.includes(labels[id]), `${q}: missing ${labels[id]}`);
  };

  // Roster exclusion without a person: the other 9 clients answer,
  // exclusive, in English or Hinglish; CL-001 is not in the list
  // (it may still be named as the excluded client in the answer).
  for (const q of ['list all clients except CL-001',
    'sab clients CL-001 ke alawa dikhao']) {
    const rosterExcl = ask(q);
    assert.equal(rosterExcl.matchedCount, 0, q);
    assert.deepEqual(rosterExcl.matches, [], q);
    assert.equal(rosterExcl.personClients, null, q);
    assert.equal(rosterExcl.siblingClients, null, q);
    assert.deepEqual(rosterExcl.rosterExclusion, {
      excludedIds: ['CL-001'],
      clientIds: nineIds,
      state: null,
      unknownIds: [],
      excludedPersonId: null
    }, q);
    assert.match(rosterExcl.answer, /\b9\b/, q);
    assertLabels(rosterExcl.answer, nineIds, q);
    assert.doesNotMatch(rosterExcl.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // State-qualified roster exclusion: stale clients minus CL-001 is
  // the same 9 (baseline 10 stale), state carried on the field.
  const staleExcl = ask('which clients are stale except CL-001?');
  assert.equal(staleExcl.matchedCount, 0);
  assert.deepEqual(staleExcl.matches, []);
  assert.equal(staleExcl.personClients, null);
  assert.deepEqual(staleExcl.rosterExclusion.excludedIds, ['CL-001']);
  assert.deepEqual([...staleExcl.rosterExclusion.clientIds].sort(), nineIds);
  assert.equal(staleExcl.rosterExclusion.state, 'stale');
  assert.deepEqual(staleExcl.rosterExclusion.unknownIds, []);
  assert.match(staleExcl.answer, /stale/i);
  assert.match(staleExcl.answer, /\b9\b/);
  assertLabels(staleExcl.answer, nineIds, 'stale except CL-001');
  assert.doesNotMatch(staleExcl.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Unknown exclusion with a person: CL-999 is not recorded, nothing
  // is excluded, and Lucia's 4 managed clients still list.
  const luciaUnknown = ask("show Lucia's clients except CL-999");
  assert.equal(luciaUnknown.aggregate, null);
  assert.equal(luciaUnknown.matchedCount, 0);
  assert.deepEqual(luciaUnknown.matches, []);
  assert.equal(luciaUnknown.rosterExclusion, null);
  assert.equal(luciaUnknown.personClients.personId, 'person-lucia-fernandez');
  assert.deepEqual(luciaUnknown.personClients.clientIds, luciaIds);
  assert.equal(luciaUnknown.personClients.state, null);
  assert.deepEqual(luciaUnknown.personClients.unknownIds, ['CL-999']);
  assert.deepEqual(luciaUnknown.personClients.notHeldIds, []);
  assert.match(luciaUnknown.answer, /CL-999/);
  assert.match(luciaUnknown.answer,
    /no client CL-999 is recorded|CL-999 is not recorded|not recorded|nothing (?:was )?excluded/i);
  assertLabels(luciaUnknown.answer, luciaIds, "Lucia except CL-999");
  assert.doesNotMatch(luciaUnknown.answer,
    /other clients besides CL-999|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Unknown exclusion without a person: nothing excluded, all 10 list.
  const rosterUnknown = ask('list all clients except CL-999');
  assert.equal(rosterUnknown.matchedCount, 0);
  assert.deepEqual(rosterUnknown.matches, []);
  assert.equal(rosterUnknown.personClients, null);
  assert.deepEqual(rosterUnknown.rosterExclusion.clientIds, allIds);
  assert.equal(rosterUnknown.rosterExclusion.state, null);
  assert.deepEqual(rosterUnknown.rosterExclusion.unknownIds, ['CL-999']);
  assert.match(rosterUnknown.answer, /CL-999/);
  assert.match(rosterUnknown.answer,
    /no client CL-999 is recorded|CL-999 is not recorded|not recorded|nothing (?:was )?excluded/i);
  assert.match(rosterUnknown.answer, /Clients \(10\)|\b10 clients\b/);
  assertLabels(rosterUnknown.answer, allIds, 'all except CL-999');
  assert.doesNotMatch(rosterUnknown.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Excluded client not held by the person: CL-002 is Kevin
  // Nakamura's, not Lucia's, so nothing is excluded from her list
  // and the answer must not call her 4 "other clients besides CL-002".
  const luciaNotHeld = ask("show Lucia's clients except CL-002");
  assert.equal(luciaNotHeld.aggregate, null);
  assert.equal(luciaNotHeld.matchedCount, 0);
  assert.deepEqual(luciaNotHeld.matches, []);
  assert.equal(luciaNotHeld.rosterExclusion, null);
  assert.equal(luciaNotHeld.personClients.personId, 'person-lucia-fernandez');
  assert.deepEqual(luciaNotHeld.personClients.clientIds, luciaIds);
  assert.equal(luciaNotHeld.personClients.state, null);
  assert.deepEqual(luciaNotHeld.personClients.unknownIds, []);
  assert.deepEqual(luciaNotHeld.personClients.notHeldIds, ['CL-002']);
  assert.match(luciaNotHeld.answer, /CL-002/);
  assert.match(luciaNotHeld.answer,
    /not (?:among|one of) Lucia|not Lucia's|nothing (?:was )?excluded/i);
  assertLabels(luciaNotHeld.answer, luciaIds, "Lucia except CL-002");
  assert.doesNotMatch(luciaNotHeld.answer,
    /4 other clients besides CL-002|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Guards unchanged: plain roster is still the aggregate 10, the
  // named-client relation answer is still direct for both Rossi
  // clients, and a held exclusion still leaves Lucia's other 3.
  const roster = ask('list all clients');
  assert.equal(roster.aggregate.exclusive, true);
  assert.equal(roster.rosterExclusion, null);
  assert.match(roster.answer, /Clients \(10\): CL-001 · Rossi Fabrication; CL-002/);
  assert.match(roster.answer, /CL-010 · Johansson Property Management\./);
  assertLabels(roster.answer, allIds, 'list all clients');

  const rossiManager = ask('who manages Rossi?');
  assert.equal(rossiManager.aggregate, null);
  assert.equal(rossiManager.matchedCount, 2);
  assert.equal(rossiManager.personClients, null);
  assert.equal(rossiManager.rosterExclusion, null);
  assert.deepEqual(rossiManager.clientRelation,
    { clientIds: ['CL-001', 'CL-003'], types: ['MANAGED_BY'] });
  assert.match(rossiManager.answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\. CL-003 · Rossi Foundation is managed by Lucia Fernandez\.$/);
  assert.doesNotMatch(rossiManager.answer, /CL-005|CL-006/);

  const luciaMinus001 = ask("show Lucia's clients except CL-001");
  assert.equal(luciaMinus001.aggregate, null);
  assert.equal(luciaMinus001.matchedCount, 0);
  assert.deepEqual(luciaMinus001.matches, []);
  assert.equal(luciaMinus001.rosterExclusion, null);
  assert.deepEqual(luciaMinus001.personClients, {
    personId: 'person-lucia-fernandez',
    excludedIds: ['CL-001'],
    clientIds: ['CL-003', 'CL-005', 'CL-006'],
    state: null,
    unknownIds: [],
    notHeldIds: [],
    targetIds: [],
    targetTypes: [],
    targetNegated: false,
    notInTargetIds: []
  });
  assert.match(luciaMinus001.answer,
    /^Lucia Fernandez manages 3 other clients besides CL-001 · Rossi Fabrication: CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);
  assert.doesNotMatch(luciaMinus001.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);
});

test('8) ask target/sibling/roster-person exclusions list the remaining set exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-combo-excl-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Verified from portal/graph.json edges: Seattle LOCATED_IN is
  // CL-001 alone; healthcare IN_INDUSTRY is CL-006 + CL-007; PCI DSS
  // SUBJECT_TO is CL-004 alone; Lucia Fernandez MANAGED_BY is
  // CL-001, CL-003, CL-005, CL-006, so CL-001's manager-siblings are
  // CL-003, CL-005, CL-006 and the non-Lucia roster is the other 6.
  const allIds = ['CL-001', 'CL-002', 'CL-003', 'CL-004', 'CL-005',
    'CL-006', 'CL-007', 'CL-008', 'CL-009', 'CL-010'];
  const nineIds = allIds.slice(1);
  const luciaIds = ['CL-001', 'CL-003', 'CL-005', 'CL-006'];
  const nonLuciaIds = ['CL-002', 'CL-004', 'CL-007', 'CL-008', 'CL-009', 'CL-010'];
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const assertLabels = (answer, ids, q) => {
    for (const id of ids) assert.ok(answer.includes(labels[id]), `${q}: missing ${labels[id]}`);
  };

  // Target filter + client exclusion: the target set minus the
  // excluded client answers via targetFilter, exclusive, in English
  // or Hinglish; Seattle's only client excluded leaves an honest none.
  for (const q of ['clients in Seattle except CL-001',
    'Seattle ke clients CL-001 ke alawa']) {
    const seattleExcl = ask(q);
    assert.equal(seattleExcl.aggregate, null, q);
    assert.equal(seattleExcl.matchedCount, 0, q);
    assert.deepEqual(seattleExcl.matches, [], q);
    assert.equal(seattleExcl.compare, null, q);
    assert.equal(seattleExcl.personClients, null, q);
    assert.equal(seattleExcl.siblingClients, null, q);
    assert.equal(seattleExcl.rosterExclusion, null, q);
    assert.deepEqual(seattleExcl.targetFilter.targetIds, ['place-seattle-wa'], q);
    assert.deepEqual(seattleExcl.targetFilter.types, ['LOCATED_IN'], q);
    assert.deepEqual(seattleExcl.targetFilter.clientIds, [], q);
    assert.deepEqual(seattleExcl.targetFilter.excludedIds, ['CL-001'], q);
    assert.deepEqual(seattleExcl.targetFilter.unknownIds, [], q);
    assert.deepEqual(seattleExcl.targetFilter.notInTargetIds, [], q);
    assert.match(seattleExcl.answer,
      /Clients in Seattle, WA besides CL-001[^.]*\bnone\b/i, q);
    assert.doesNotMatch(seattleExcl.answer,
      /CL-00[2-9]|CL-010|Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  const healthcareExcl = ask('clients in healthcare except CL-006');
  assert.equal(healthcareExcl.aggregate, null);
  assert.equal(healthcareExcl.matchedCount, 0);
  assert.deepEqual(healthcareExcl.matches, []);
  assert.equal(healthcareExcl.rosterExclusion, null);
  assert.deepEqual(healthcareExcl.targetFilter.targetIds,
    ['topic-ind-healthcare-and-dental']);
  assert.deepEqual(healthcareExcl.targetFilter.types, ['IN_INDUSTRY']);
  assert.deepEqual(healthcareExcl.targetFilter.clientIds, ['CL-007']);
  assert.deepEqual(healthcareExcl.targetFilter.excludedIds, ['CL-006']);
  assert.deepEqual(healthcareExcl.targetFilter.unknownIds, []);
  assert.deepEqual(healthcareExcl.targetFilter.notInTargetIds, []);
  assert.match(healthcareExcl.answer, /CL-006/);
  assertLabels(healthcareExcl.answer, ['CL-007'], 'healthcare except CL-006');
  assert.doesNotMatch(healthcareExcl.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  const pciExcl = ask('clients subject to PCI DSS except CL-004');
  assert.equal(pciExcl.aggregate, null);
  assert.equal(pciExcl.matchedCount, 0);
  assert.deepEqual(pciExcl.matches, []);
  assert.equal(pciExcl.rosterExclusion, null);
  assert.deepEqual(pciExcl.targetFilter.targetIds,
    ['topic-comp-pci-dss-card-payments']);
  assert.deepEqual(pciExcl.targetFilter.types, ['SUBJECT_TO']);
  assert.deepEqual(pciExcl.targetFilter.clientIds, []);
  assert.deepEqual(pciExcl.targetFilter.excludedIds, ['CL-004']);
  assert.deepEqual(pciExcl.targetFilter.unknownIds, []);
  assert.deepEqual(pciExcl.targetFilter.notInTargetIds, []);
  assert.match(pciExcl.answer, /PCI DSS/);
  assert.match(pciExcl.answer, /CL-004/);
  assert.match(pciExcl.answer, /\bnone\b/i);
  assert.doesNotMatch(pciExcl.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Unknown exclusion inside a target filter: CL-999 is not recorded,
  // nothing is excluded, and Seattle's CL-001 still answers.
  const seattleUnknown = ask('clients in Seattle except CL-999');
  assert.equal(seattleUnknown.aggregate, null);
  assert.equal(seattleUnknown.matchedCount, 0);
  assert.deepEqual(seattleUnknown.matches, []);
  assert.equal(seattleUnknown.rosterExclusion, null);
  assert.deepEqual(seattleUnknown.targetFilter.clientIds, ['CL-001']);
  assert.deepEqual(seattleUnknown.targetFilter.excludedIds, []);
  assert.deepEqual(seattleUnknown.targetFilter.unknownIds, ['CL-999']);
  assert.deepEqual(seattleUnknown.targetFilter.notInTargetIds, []);
  assert.match(seattleUnknown.answer, /CL-999/);
  assert.match(seattleUnknown.answer,
    /no client CL-999 is recorded|CL-999 is not recorded|not recorded/i);
  assert.match(seattleUnknown.answer, /nothing (?:was )?excluded/i);
  assertLabels(seattleUnknown.answer, ['CL-001'], 'Seattle except CL-999');
  assert.doesNotMatch(seattleUnknown.answer,
    /besides CL-999|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Excluded client outside the target set: CL-002 is in Calgary, not
  // Seattle, so nothing is excluded from Seattle's set and the answer
  // must not claim a 9-client "besides CL-002" list.
  const seattleNotInTarget = ask('clients in Seattle except CL-002');
  assert.equal(seattleNotInTarget.aggregate, null);
  assert.equal(seattleNotInTarget.matchedCount, 0);
  assert.deepEqual(seattleNotInTarget.matches, []);
  assert.equal(seattleNotInTarget.rosterExclusion, null);
  assert.deepEqual(seattleNotInTarget.targetFilter.clientIds, ['CL-001']);
  assert.deepEqual(seattleNotInTarget.targetFilter.excludedIds, []);
  assert.deepEqual(seattleNotInTarget.targetFilter.unknownIds, []);
  assert.deepEqual(seattleNotInTarget.targetFilter.notInTargetIds, ['CL-002']);
  assert.match(seattleNotInTarget.answer, /CL-002/);
  assert.match(seattleNotInTarget.answer,
    /not (?:among|in|one of)[^.]*Seattle|nothing (?:was )?excluded/i);
  assertLabels(seattleNotInTarget.answer, ['CL-001'], 'Seattle except CL-002');
  assert.doesNotMatch(seattleNotInTarget.answer,
    /besides CL-002|\(9\)|\b9 clients\b|CL-00[3-9]|CL-010|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Sibling + exclusion: CL-001's manager-siblings minus CL-005
  // answer via siblingClients, never as a two-ID compare.
  const siblingExcl = ask('which clients share a manager with CL-001 except CL-005');
  assert.equal(siblingExcl.aggregate, null);
  assert.equal(siblingExcl.matchedCount, 0);
  assert.deepEqual(siblingExcl.matches, []);
  assert.equal(siblingExcl.compare, null);
  assert.equal(siblingExcl.personClients, null);
  assert.equal(siblingExcl.targetFilter, null);
  assert.equal(siblingExcl.rosterExclusion, null);
  assert.deepEqual(siblingExcl.siblingClients.anchorIds, ['CL-001']);
  assert.deepEqual(siblingExcl.siblingClients.types, ['MANAGED_BY']);
  assert.deepEqual(siblingExcl.siblingClients.clientIds, ['CL-003', 'CL-006']);
  assert.deepEqual(siblingExcl.siblingClients.excludedIds, ['CL-005']);
  assert.deepEqual(siblingExcl.siblingClients.unknownIds, []);
  assert.match(siblingExcl.answer, /Lucia Fernandez/);
  assertLabels(siblingExcl.answer, ['CL-003', 'CL-006'],
    'share a manager with CL-001 except CL-005');
  assert.doesNotMatch(siblingExcl.answer,
    /Comparing|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Unknown exclusion inside a sibling ask: nothing excluded, all
  // three manager-siblings still list, honestly noted.
  const siblingUnknown = ask('which clients share a manager with CL-001 except CL-999');
  assert.equal(siblingUnknown.aggregate, null);
  assert.equal(siblingUnknown.matchedCount, 0);
  assert.deepEqual(siblingUnknown.matches, []);
  assert.equal(siblingUnknown.compare, null);
  assert.deepEqual(siblingUnknown.siblingClients.anchorIds, ['CL-001']);
  assert.deepEqual(siblingUnknown.siblingClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);
  assert.deepEqual(siblingUnknown.siblingClients.excludedIds, []);
  assert.deepEqual(siblingUnknown.siblingClients.unknownIds, ['CL-999']);
  assert.match(siblingUnknown.answer, /Lucia Fernandez/);
  assert.match(siblingUnknown.answer, /CL-999/);
  assert.match(siblingUnknown.answer,
    /no client CL-999 is recorded|CL-999 is not recorded|not recorded|nothing (?:was )?excluded/i);
  assertLabels(siblingUnknown.answer, ['CL-003', 'CL-005', 'CL-006'],
    'share a manager with CL-001 except CL-999');
  assert.doesNotMatch(siblingUnknown.answer,
    /Comparing|besides CL-999|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Roster exclusion by person name: every client NOT managed by
  // Lucia answers, in English or Hinglish; her 4 are the excluded set.
  for (const q of ['list all clients except Lucia',
    'sab clients Lucia ke alawa dikhao']) {
    const rosterPersonExcl = ask(q);
    assert.equal(rosterPersonExcl.aggregate, null, q);
    assert.equal(rosterPersonExcl.matchedCount, 0, q);
    assert.deepEqual(rosterPersonExcl.matches, [], q);
    assert.equal(rosterPersonExcl.compare, null, q);
    assert.equal(rosterPersonExcl.personClients, null, q);
    assert.equal(rosterPersonExcl.siblingClients, null, q);
    assert.equal(rosterPersonExcl.targetFilter, null, q);
    assert.deepEqual(rosterPersonExcl.rosterExclusion.clientIds, nonLuciaIds, q);
    assert.deepEqual(rosterPersonExcl.rosterExclusion.excludedIds, luciaIds, q);
    assert.equal(rosterPersonExcl.rosterExclusion.excludedPersonId,
      'person-lucia-fernandez', q);
    assert.deepEqual(rosterPersonExcl.rosterExclusion.unknownIds, [], q);
    assert.match(rosterPersonExcl.answer,
      /not managed by Lucia Fernandez/i, q);
    assert.match(rosterPersonExcl.answer, /\b6\b/, q);
    assertLabels(rosterPersonExcl.answer, nonLuciaIds, q);
    assert.doesNotMatch(rosterPersonExcl.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  // Guards unchanged: plain target filter carries no exclusion, the
  // except-<place> complement and except-<client> roster still answer
  // their 9, the held person exclusion still leaves Lucia's other 3,
  // the plain sibling ask keeps all 3, and a real compare compares.
  const seattlePlain = ask('clients in Seattle');
  assert.equal(seattlePlain.aggregate, null);
  assert.equal(seattlePlain.matchedCount, 0);
  assert.equal(seattlePlain.rosterExclusion, null);
  assert.deepEqual(seattlePlain.targetFilter.clientIds, ['CL-001']);
  assert.deepEqual(seattlePlain.targetFilter.excludedIds, []);
  assert.deepEqual(seattlePlain.targetFilter.unknownIds, []);
  assert.deepEqual(seattlePlain.targetFilter.notInTargetIds, []);
  assert.match(seattlePlain.answer,
    /^Clients in Seattle, WA \(1\): CL-001 · Rossi Fabrication\.$/);

  const exceptSeattle = ask('list all clients except Seattle');
  assert.equal(exceptSeattle.aggregate, null);
  assert.equal(exceptSeattle.matchedCount, 0);
  assert.deepEqual(exceptSeattle.matches, []);
  assert.equal(exceptSeattle.rosterExclusion, null);
  assert.deepEqual(exceptSeattle.targetFilter.clientIds, nineIds);
  assert.deepEqual(exceptSeattle.targetFilter.excludedIds, []);
  assert.match(exceptSeattle.answer, /\b9\b/);
  assertLabels(exceptSeattle.answer, nineIds, 'all except Seattle');
  assert.doesNotMatch(exceptSeattle.answer,
    /CL-001 · Rossi Fabrication|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  const rosterExcl = ask('list all clients except CL-001');
  assert.equal(rosterExcl.matchedCount, 0);
  assert.deepEqual(rosterExcl.matches, []);
  assert.equal(rosterExcl.personClients, null);
  assert.equal(rosterExcl.targetFilter, null);
  assert.deepEqual(rosterExcl.rosterExclusion.excludedIds, ['CL-001']);
  assert.deepEqual(rosterExcl.rosterExclusion.clientIds, nineIds);
  assert.deepEqual(rosterExcl.rosterExclusion.unknownIds, []);
  assert.match(rosterExcl.answer, /\b9\b/);
  assertLabels(rosterExcl.answer, nineIds, 'all except CL-001');

  const luciaMinus001 = ask("show Lucia's clients except CL-001");
  assert.equal(luciaMinus001.aggregate, null);
  assert.equal(luciaMinus001.matchedCount, 0);
  assert.deepEqual(luciaMinus001.matches, []);
  assert.equal(luciaMinus001.rosterExclusion, null);
  assert.deepEqual(luciaMinus001.personClients, {
    personId: 'person-lucia-fernandez',
    excludedIds: ['CL-001'],
    clientIds: ['CL-003', 'CL-005', 'CL-006'],
    state: null,
    unknownIds: [],
    notHeldIds: [],
    targetIds: [],
    targetTypes: [],
    targetNegated: false,
    notInTargetIds: []
  });
  assert.match(luciaMinus001.answer,
    /^Lucia Fernandez manages 3 other clients besides CL-001 · Rossi Fabrication: CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);

  const siblingPlain = ask('which clients share a manager with CL-001');
  assert.equal(siblingPlain.aggregate, null);
  assert.equal(siblingPlain.matchedCount, 0);
  assert.deepEqual(siblingPlain.matches, []);
  assert.equal(siblingPlain.compare, null);
  assert.deepEqual(siblingPlain.siblingClients.anchorIds, ['CL-001']);
  assert.deepEqual(siblingPlain.siblingClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);
  assert.deepEqual(siblingPlain.siblingClients.excludedIds, []);
  assert.match(siblingPlain.answer, /Lucia Fernandez/);
  assertLabels(siblingPlain.answer, ['CL-003', 'CL-005', 'CL-006'],
    'share a manager with CL-001');

  const compareGuard = ask('compare CL-001 vs CL-005');
  assert.equal(compareGuard.matchedCount, 2);
  assert.equal(compareGuard.personClients, null);
  assert.equal(compareGuard.siblingClients, null);
  assert.deepEqual(compareGuard.compare, { clientIds: ['CL-001', 'CL-005'] });
  assert.match(compareGuard.answer, /^Comparing CL-001 vs CL-005:/);
  assertLabels(compareGuard.answer, ['CL-001', 'CL-005'], 'compare CL-001 vs CL-005');
  assert.doesNotMatch(compareGuard.answer, /CL-00[2-4]|CL-00[6-9]|CL-010/);
});

test('9) ask person + named target intersects person and target edges exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-person-target-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Verified from portal/graph.json edges: Lucia Fernandez MANAGED_BY
  // is CL-001, CL-003, CL-005, CL-006; Seattle LOCATED_IN is CL-001
  // alone; healthcare IN_INDUSTRY is CL-006 + CL-007 (CL-007 is Tom
  // Becker's, not Lucia's); Yuki Tanabe TECH_LEAD is CL-001, CL-002,
  // CL-006, CL-008 and ARCH-02 RUNS_STACK is CL-001, CL-002, CL-006.
  // Baseline is 0 fresh / 10 stale. The answer is the intersection,
  // then exclusion, then state -- never the full person list.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-008': 'CL-008 · Juniper Machining'
  };
  const lucia = 'person-lucia-fernandez';
  const seattle = { targetIds: ['place-seattle-wa'], targetTypes: ['LOCATED_IN'] };
  for (const c of [
    { q: "which of Lucia's clients are in Seattle?", personId: lucia, ...seattle,
      targetNegated: false, clientIds: ['CL-001'], excludedIds: [],
      notInTargetIds: [], state: null,
      match: [/Lucia Fernandez/, /Seattle, WA/], absent: /CL-00[2-9]|CL-010/ },
    // Excluding the intersection's only client: honest none, the
    // other Lucia clients must not come back as the answer.
    { q: "Lucia's clients in Seattle except CL-001", personId: lucia, ...seattle,
      targetNegated: false, clientIds: [], excludedIds: ['CL-001'],
      notInTargetIds: [], state: null,
      match: [/Seattle, WA/, /CL-001/, /\bnone\b/i], absent: /CL-00[2-9]|CL-010/ },
    { q: 'Lucia ke Seattle wale clients CL-001 ke alawa', personId: lucia, ...seattle,
      targetNegated: false, clientIds: [], excludedIds: ['CL-001'],
      notInTargetIds: [], state: null,
      match: [/Seattle, WA/, /CL-001/, /\bnone\b/i], absent: /CL-00[2-9]|CL-010/ },
    // CL-003 is Lucia's but outside the healthcare intersection, so
    // nothing is excluded from it and the answer says so; CL-007 is
    // healthcare but not Lucia's and never appears.
    { q: 'which clients does Lucia manage in healthcare except CL-003?',
      personId: lucia, targetIds: ['topic-ind-healthcare-and-dental'],
      targetTypes: ['IN_INDUSTRY'], targetNegated: false,
      clientIds: ['CL-006'], excludedIds: [], notInTargetIds: ['CL-003'],
      state: null,
      match: [/healthcare/i, /CL-003/, /not among|nothing was excluded/i],
      absent: /CL-001|CL-002|CL-004|CL-005|CL-007|CL-008|CL-009|CL-010/ },
    // Negation complements inside the person scope only (3, not 9).
    { q: "Lucia's clients not in Seattle", personId: lucia, ...seattle,
      targetNegated: true, clientIds: ['CL-003', 'CL-005', 'CL-006'],
      excludedIds: [], notInTargetIds: [], state: null,
      match: [/not in Seattle/i],
      absent: /CL-001|CL-002|CL-004|CL-007|CL-008|CL-009|CL-010/ },
    // Tech-lead role + stack target: CL-008 is Yuki's but runs
    // ARCH-03, so it drops out; no manages segment.
    { q: 'which clients is Yuki Tanabe tech lead for running ARCH-02?',
      personId: 'person-yuki-tanabe', targetIds: ['pattern-arch-02'],
      targetTypes: ['RUNS_STACK'], targetNegated: false,
      clientIds: ['CL-001', 'CL-002', 'CL-006'], excludedIds: [],
      notInTargetIds: [], state: null,
      match: [/Yuki Tanabe is tech lead/, /ARCH-02/],
      absent: /CL-00[3-5]|CL-00[7-9]|CL-010|manages/ },
    // State composes after the intersection (baseline 10 stale).
    { q: "which of Lucia's stale clients are in Seattle?", personId: lucia,
      ...seattle, targetNegated: false, clientIds: ['CL-001'],
      excludedIds: [], notInTargetIds: [], state: 'stale',
      match: [/stale/i, /Seattle, WA/], absent: /CL-00[2-9]|CL-010/ },
    { q: "which of Lucia's fresh clients are in Seattle?", personId: lucia,
      ...seattle, targetNegated: false, clientIds: [], excludedIds: [],
      notInTargetIds: [], state: 'fresh',
      match: [/fresh/i, /\bnone\b/i], absent: /CL-0\d\d/ }
  ]) {
    const scoped = ask(c.q);
    assert.equal(scoped.aggregate, null, c.q);
    assert.equal(scoped.matchedCount, 0, c.q);
    assert.deepEqual(scoped.matches, [], c.q);
    assert.equal(scoped.compare, null, c.q);
    assert.equal(scoped.siblingClients, null, c.q);
    assert.equal(scoped.rosterExclusion, null, c.q);
    assert.equal(scoped.targetFilter, null, c.q);
    assert.equal(scoped.clientRelation, null, c.q);
    assert.equal(scoped.connections, null, c.q);
    assert.equal(scoped.termFilter, null, c.q);
    assert.equal(scoped.personClients.personId, c.personId, c.q);
    assert.deepEqual(scoped.personClients.targetIds, c.targetIds, c.q);
    assert.deepEqual(scoped.personClients.targetTypes, c.targetTypes, c.q);
    assert.equal(scoped.personClients.targetNegated, c.targetNegated, c.q);
    assert.deepEqual(scoped.personClients.clientIds, c.clientIds, c.q);
    assert.deepEqual(scoped.personClients.excludedIds, c.excludedIds, c.q);
    assert.deepEqual(scoped.personClients.notInTargetIds, c.notInTargetIds, c.q);
    assert.deepEqual(scoped.personClients.unknownIds, [], c.q);
    assert.equal(scoped.personClients.state, c.state, c.q);
    for (const id of c.clientIds) {
      assert.ok(scoped.answer.includes(labels[id]), `${c.q}: missing ${labels[id]}`);
    }
    for (const pattern of c.match) assert.match(scoped.answer, pattern, c.q);
    assert.doesNotMatch(scoped.answer, c.absent, c.q);
    assert.doesNotMatch(scoped.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }

  // Guards unchanged: the plain Lucia list carries no target, and
  // the named-client relation answer keeps both Rossi clients.
  const luciaPlain = ask("show Lucia's clients");
  assert.equal(luciaPlain.aggregate, null);
  assert.equal(luciaPlain.matchedCount, 0);
  assert.deepEqual(luciaPlain.personClients, {
    personId: 'person-lucia-fernandez',
    excludedIds: [],
    unknownIds: [],
    notHeldIds: [],
    targetIds: [],
    targetTypes: [],
    targetNegated: false,
    notInTargetIds: [],
    clientIds: ['CL-001', 'CL-003', 'CL-005', 'CL-006'],
    state: null
  });
  assert.match(luciaPlain.answer,
    /^Lucia Fernandez manages 4 clients: CL-001 · Rossi Fabrication; CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);

  const rossiManager = ask('who manages Rossi?');
  assert.equal(rossiManager.aggregate, null);
  assert.equal(rossiManager.matchedCount, 2);
  assert.equal(rossiManager.personClients, null);
  assert.deepEqual(rossiManager.clientRelation,
    { clientIds: ['CL-001', 'CL-003'], types: ['MANAGED_BY'] });
  assert.match(rossiManager.answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\. CL-003 · Rossi Foundation is managed by Lucia Fernandez\.$/);
  assert.doesNotMatch(rossiManager.answer, /CL-005|CL-006/);
});

test('10) ask except-those group exclusions list the complement set exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-except-those-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Verified from portal/graph.json edges: ARCH-02 RUNS_STACK is
  // CL-001, CL-002, CL-006; Seattle LOCATED_IN is CL-001 alone;
  // healthcare IN_INDUSTRY is CL-006 + CL-007; Lucia Fernandez
  // MANAGED_BY is CL-001, CL-003, CL-005, CL-006; PCI DSS
  // SUBJECT_TO is CL-004 alone. "Except those <group>" is the
  // complement of that group, never the group itself, and "those"
  // is not an unknown client name.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const assertLabels = (answer, ids, q) => {
    for (const id of ids) assert.ok(answer.includes(labels[id]), `${q}: missing ${labels[id]}`);
  };
  const nonArch02Ids = ['CL-003', 'CL-004', 'CL-005', 'CL-007',
    'CL-008', 'CL-009', 'CL-010'];
  const nineIds = ['CL-002', 'CL-003', 'CL-004', 'CL-005', 'CL-006',
    'CL-007', 'CL-008', 'CL-009', 'CL-010'];
  const nonHealthcareIds = ['CL-001', 'CL-002', 'CL-003', 'CL-004',
    'CL-005', 'CL-008', 'CL-009', 'CL-010'];
  const nonPciIds = ['CL-001', 'CL-002', 'CL-003', 'CL-005', 'CL-006',
    'CL-007', 'CL-008', 'CL-009', 'CL-010'];
  const luciaIds = ['CL-001', 'CL-003', 'CL-005', 'CL-006'];
  const nonLuciaIds = ['CL-002', 'CL-004', 'CL-007', 'CL-008', 'CL-009', 'CL-010'];

  for (const c of [
    { q: 'clients except those running ARCH-02',
      targetIds: ['pattern-arch-02'], types: ['RUNS_STACK'],
      clientIds: nonArch02Ids,
      match: /^Clients not running .*DR-ARCH-02.* \(7\): CL-003/,
      absent: /CL-001|CL-002|CL-006/ },
    { q: 'ARCH-02 wale clients ke alawa sab clients dikhao',
      targetIds: ['pattern-arch-02'], types: ['RUNS_STACK'],
      clientIds: nonArch02Ids,
      match: /^Clients not running .*DR-ARCH-02.* \(7\): CL-003/,
      absent: /CL-001|CL-002|CL-006/ },
    { q: 'clients except those in Seattle',
      targetIds: ['place-seattle-wa'], types: ['LOCATED_IN'],
      clientIds: nineIds,
      match: /^Clients not in Seattle, WA \(9\): CL-002/,
      absent: /CL-001/ },
    { q: 'clients except those in healthcare',
      targetIds: ['topic-ind-healthcare-and-dental'], types: ['IN_INDUSTRY'],
      clientIds: nonHealthcareIds,
      match: /^Clients not in Healthcare and dental \(8\): CL-001/,
      absent: /CL-006|CL-007/ },
    { q: 'clients except those subject to PCI DSS',
      targetIds: ['topic-comp-pci-dss-card-payments'], types: ['SUBJECT_TO'],
      clientIds: nonPciIds,
      match: /^Clients not subject to PCI DSS card payments \(9\): CL-001/,
      absent: /CL-004/ }
  ]) {
    const complement = ask(c.q);
    assert.equal(complement.aggregate, null, c.q);
    assert.equal(complement.matchedCount, 0, c.q);
    assert.deepEqual(complement.matches, [], c.q);
    assert.equal(complement.compare, null, c.q);
    assert.equal(complement.personClients, null, c.q);
    assert.equal(complement.siblingClients, null, c.q);
    assert.equal(complement.rosterExclusion, null, c.q);
    assert.deepEqual(complement.targetFilter, {
      targetIds: c.targetIds,
      types: c.types,
      clientIds: c.clientIds,
      state: null,
      excludedIds: [],
      excludedPersonId: null,
      unknownIds: [],
      notInTargetIds: []
    }, c.q);
    assert.match(complement.answer, c.match, c.q);
    assertLabels(complement.answer, c.clientIds, c.q);
    assert.doesNotMatch(complement.answer, c.absent, c.q);
    assert.doesNotMatch(complement.answer,
      /no client those|nothing was excluded|Matched \d+ synthetic MSP record|No synthetic MSP records matched/i, c.q);
  }

  const exceptLuciaManaged = ask('clients except those managed by Lucia Fernandez');
  assert.equal(exceptLuciaManaged.aggregate, null);
  assert.equal(exceptLuciaManaged.matchedCount, 0);
  assert.deepEqual(exceptLuciaManaged.matches, []);
  assert.equal(exceptLuciaManaged.compare, null);
  assert.equal(exceptLuciaManaged.personClients, null);
  assert.equal(exceptLuciaManaged.siblingClients, null);
  assert.equal(exceptLuciaManaged.targetFilter, null);
  assert.deepEqual(exceptLuciaManaged.rosterExclusion, {
    excludedIds: luciaIds,
    clientIds: nonLuciaIds,
    state: null,
    unknownIds: [],
    excludedPersonId: 'person-lucia-fernandez'
  });
  assert.match(exceptLuciaManaged.answer,
    /^Clients not managed by Lucia Fernandez \(6 of 10\): CL-002/);
  assertLabels(exceptLuciaManaged.answer, nonLuciaIds,
    'except those managed by Lucia Fernandez');
  assert.doesNotMatch(exceptLuciaManaged.answer,
    /CL-001|CL-003|CL-005|CL-006|no client those|Matched \d+ synthetic MSP record|No synthetic MSP records matched/i);

  for (const [q, clientIds] of [
    ['clients not running ARCH-02', nonArch02Ids],
    ['all clients except Seattle ones', nineIds],
    ['clients except healthcare ones', nonHealthcareIds]
  ]) {
    const guard = ask(q);
    assert.equal(guard.aggregate, null, q);
    assert.equal(guard.matchedCount, 0, q);
    assert.deepEqual(guard.matches, [], q);
    assert.equal(guard.rosterExclusion, null, q);
    assert.deepEqual(guard.targetFilter.clientIds, clientIds, q);
    assert.deepEqual(guard.targetFilter.excludedIds, [], q);
    assert.deepEqual(guard.targetFilter.unknownIds, [], q);
    assertLabels(guard.answer, clientIds, q);
    assert.doesNotMatch(guard.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }

  const archMinus001 = ask('clients running ARCH-02 except CL-001');
  assert.equal(archMinus001.aggregate, null);
  assert.equal(archMinus001.matchedCount, 0);
  assert.deepEqual(archMinus001.matches, []);
  assert.equal(archMinus001.rosterExclusion, null);
  assert.deepEqual(archMinus001.targetFilter.targetIds, ['pattern-arch-02']);
  assert.deepEqual(archMinus001.targetFilter.types, ['RUNS_STACK']);
  assert.deepEqual(archMinus001.targetFilter.clientIds, ['CL-002', 'CL-006']);
  assert.deepEqual(archMinus001.targetFilter.excludedIds, ['CL-001']);
  assert.deepEqual(archMinus001.targetFilter.unknownIds, []);
  assert.deepEqual(archMinus001.targetFilter.notInTargetIds, []);
  assert.match(archMinus001.answer, /besides CL-001/);
  assertLabels(archMinus001.answer, ['CL-002', 'CL-006'],
    'running ARCH-02 except CL-001');
  assert.doesNotMatch(archMinus001.answer,
    /CL-00[3-5]|CL-00[7-9]|CL-010|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);
});

test('11) ask state-group and two-target exclusions list the scoped complement exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-except-state-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window): 0 fresh / 10 stale;
  // complete CL-004, CL-006, CL-007; incomplete/missing-info
  // CL-001, CL-002, CL-003, CL-005, CL-008, CL-009, CL-010 (CL-009
  // counts via its legacy-stack migration reason, the same
  // definition the aggregate complete/incomplete lists use); needs
  // verification all 10. Edges: ARCH-02 runners CL-001, CL-002,
  // CL-006; Seattle CL-001 alone; Metro Vancouver CL-006, CL-007,
  // CL-009, CL-010. "Except <state group>" is the complement within
  // the roster (or within the named target/person set); "<target A>
  // except those <target B>" is A minus B, scoped inside A, never
  // the roster-wide complement of either target. The excluded
  // group's client IDs never appear in the prose.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const completeIds = ['CL-004', 'CL-006', 'CL-007'];
  const incompleteIds = ['CL-001', 'CL-002', 'CL-003', 'CL-005',
    'CL-008', 'CL-009', 'CL-010'];

  for (const c of [
    { q: 'clients except those that are stale', clientIds: [] },
    { q: 'clients except stale ones', clientIds: [] },
    { q: 'clients except those that are incomplete', clientIds: completeIds },
    { q: 'clients except those with missing info', clientIds: completeIds },
    { q: 'clients except those needing verification', clientIds: [] },
    { q: 'clients except complete ones', clientIds: incompleteIds },
    { q: 'clients except fresh ones', clientIds: allIds },
    { q: 'clients except those that are not stale', clientIds: allIds },
    { q: 'sab clients stale walon ke alawa dikhao', clientIds: [] },
    { q: 'clients running ARCH-02 except those in Seattle',
      clientIds: ['CL-002', 'CL-006'] },
    { q: 'clients in Seattle except those running ARCH-02', clientIds: [] },
    { q: 'clients in Metro Vancouver except those running ARCH-02',
      clientIds: ['CL-007', 'CL-009', 'CL-010'] },
    { q: 'clients in Metro Vancouver except incomplete ones',
      clientIds: ['CL-006', 'CL-007'] },
    { q: 'clients in Seattle except stale ones', clientIds: [] },
    { q: "Lucia's clients except stale ones", clientIds: [] },
    { q: "Lucia's clients except incomplete ones", clientIds: ['CL-006'] }
  ]) {
    const scoped = ask(c.q);
    assert.equal(scoped.ok, true, c.q);
    assert.equal(scoped.aggregate, null, c.q);
    assert.equal(scoped.matchedCount, 0, c.q);
    assert.deepEqual(scoped.matches, [], c.q);
    assert.ok(scoped.matchedNodeCount <= 2, c.q);
    for (const id of c.clientIds) {
      assert.ok(scoped.answer.includes(labels[id]),
        `${c.q}: missing ${labels[id]}`);
    }
    for (const id of allIds.filter((id) => !c.clientIds.includes(id))) {
      assert.doesNotMatch(scoped.answer, new RegExp(`\\b${id}\\b`),
        `${c.q}: ${id} must not appear`);
    }
    if (c.clientIds.length === 0) {
      assert.match(scoped.answer, /\bnone\b/i, c.q);
    }
    assert.doesNotMatch(scoped.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }

  const stale = ask('clients except those that are stale');
  assert.deepEqual(stale.rosterExclusion.clientIds, []);
  assert.deepEqual(stale.rosterExclusion.excludedIds, allIds);
  assert.match(stale.answer,
    /^Clients except stale ones \(0 of 10\): none\. All 10 clients are stale\./);

  const archMinusSeattle = ask('clients running ARCH-02 except those in Seattle');
  assert.deepEqual(archMinusSeattle.targetFilter.clientIds, ['CL-002', 'CL-006']);
  assert.deepEqual(archMinusSeattle.targetFilter.excludedIds, ['CL-001']);
  assert.match(archMinusSeattle.answer, /except those in Seattle, WA \(2 of 3\)/);
});

test('12) ask sibling-state, Hinglish two-target, and person-complement exclusions list the scoped set exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-except-scoped-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window): 0 fresh / 10 stale.
  // Edges: Lucia Fernandez MANAGED_BY is CL-001, CL-003, CL-005,
  // CL-006, so CL-001's manager-siblings are CL-003, CL-005, CL-006
  // (all stale at baseline); Seattle LOCATED_IN is CL-001 alone;
  // ARCH-02 RUNS_STACK is CL-001, CL-002, CL-006. "Siblings except
  // <state> ones" subtracts that state group inside the sibling
  // set; Hinglish "<base> wale clients <group> walon ke alawa"
  // subtracts inside the base, same as English; "clients except
  // those managed by <person> in <place>" is the roster complement
  // of the person-in-place intersection (CL-001), never the
  // person's clients outside the place.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const siblingIds = ['CL-003', 'CL-005', 'CL-006'];
  const nineIds = allIds.slice(1);
  const nonLuciaIds = ['CL-002', 'CL-004', 'CL-007', 'CL-008', 'CL-009', 'CL-010'];

  const assertExclusiveIds = (r, clientIds, q) => {
    assert.equal(r.ok, true, q);
    assert.equal(r.aggregate, null, q);
    assert.equal(r.matchedCount, 0, q);
    assert.deepEqual(r.matches, [], q);
    const channels = [r.siblingClients, r.targetFilter,
      r.rosterExclusion, r.personClients].filter(Boolean);
    assert.equal(channels.length, 1, `${q}: one exclusive channel`);
    assert.deepEqual(channels[0].clientIds, clientIds, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]), `${q}: missing ${labels[id]}`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };

  // Sibling set minus a state group, English + Hinglish. All three
  // siblings are stale, so except-stale is an honest none and
  // except-fresh keeps all three. Hinglish named exclusion keeps
  // the first ID as anchor ("CL-005 ke alawa" leaves out CL-005,
  // not a two-ID compare).
  for (const c of [
    { q: 'which clients share a manager with CL-001 except stale ones?',
      clientIds: [], excludedIds: siblingIds, match: [/except stale ones \(0 of 3\): none remain/] },
    { q: 'which clients share a manager with CL-001 except fresh ones?',
      clientIds: siblingIds, excludedIds: [], match: [/except fresh ones \(3 of 3\)/] },
    { q: 'CL-001 ke manager ke aur clients, stale walon ke alawa',
      clientIds: [], excludedIds: siblingIds, match: [/except stale ones \(0 of 3\): none remain/] },
    { q: 'CL-001 ke manager ke aur clients CL-005 ke alawa',
      clientIds: ['CL-003', 'CL-006'], excludedIds: ['CL-005'],
      match: [/besides CL-005 · MacLeod & Lindgren Engineering \(2 of 3\)/] }
  ]) {
    const scoped = ask(c.q);
    assertExclusiveIds(scoped, c.clientIds, c.q);
    assert.deepEqual(scoped.siblingClients.anchorIds, ['CL-001'], c.q);
    assert.deepEqual(scoped.siblingClients.types, ['MANAGED_BY'], c.q);
    assert.deepEqual(scoped.siblingClients.excludedIds, c.excludedIds, c.q);
    assert.deepEqual(scoped.siblingClients.unknownIds, [], c.q);
    assert.deepEqual(scoped.siblingClients.notSiblingIds, [], c.q);
    for (const pattern of c.match) assert.match(scoped.answer, pattern, c.q);
  }

  // Hinglish two-target: ARCH-02 runners minus Seattle, scoped
  // inside ARCH-02 -- never the inverted roster complement.
  const archHinglish = ask('ARCH-02 wale clients Seattle walon ke alawa');
  assertExclusiveIds(archHinglish, ['CL-002', 'CL-006'],
    'ARCH-02 wale clients Seattle walon ke alawa');
  assert.deepEqual(archHinglish.targetFilter.targetIds,
    ['pattern-arch-02', 'place-seattle-wa']);
  assert.deepEqual(archHinglish.targetFilter.types, ['RUNS_STACK', 'LOCATED_IN']);
  assert.deepEqual(archHinglish.targetFilter.excludedIds, ['CL-001']);
  assert.deepEqual(archHinglish.targetFilter.unknownIds, []);
  assert.match(archHinglish.answer, /except those in Seattle, WA \(2 of 3\)/);
  for (const id of allIds.filter((id) => !['CL-002', 'CL-006'].includes(id))) {
    assert.doesNotMatch(archHinglish.answer, new RegExp(`\\b${id}\\b`),
      `ARCH-02 minus Seattle: ${id} must not appear`);
  }

  // Person-complement: roster minus (Lucia in Seattle = CL-001) is
  // the other 9 -- not Lucia's non-Seattle clients.
  for (const q of ['clients except those managed by Lucia in Seattle',
    'clients except those in Seattle managed by Lucia',
    'sab clients Lucia ke Seattle wale clients ke alawa']) {
    const complement = ask(q);
    assertExclusiveIds(complement, nineIds, q);
    assert.deepEqual(complement.targetFilter.excludedIds, ['CL-001'], q);
    assert.equal(complement.targetFilter.excludedPersonId,
      'person-lucia-fernandez', q);
    assert.match(complement.answer,
      /Clients except those managed by Lucia Fernandez in Seattle, WA \(9 of 10\)/, q);
    assert.doesNotMatch(complement.answer, /nothing was excluded/i, q);
  }

  // Guards unchanged: plain sibling list, English two-target,
  // plain person complement, person-in-place intersection, and
  // target-minus-person.
  const plainSiblings = ask('clients sharing a manager with CL-001');
  assertExclusiveIds(plainSiblings, siblingIds,
    'clients sharing a manager with CL-001');
  assert.deepEqual(plainSiblings.siblingClients, {
    anchorIds: ['CL-001'], types: ['MANAGED_BY'],
    clientIds: siblingIds, state: null, excludedIds: [], unknownIds: [],
    notSiblingIds: []
  });
  assert.match(plainSiblings.answer,
    /^Clients sharing a manager with CL-001 · Rossi Fabrication \(Lucia Fernandez\) \(3\): CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);

  const archEnglish = ask('clients running ARCH-02 except those in Seattle');
  assertExclusiveIds(archEnglish, ['CL-002', 'CL-006'],
    'clients running ARCH-02 except those in Seattle');
  assert.deepEqual(archEnglish.targetFilter.excludedIds, ['CL-001']);
  assert.match(archEnglish.answer, /except those in Seattle, WA \(2 of 3\)/);

  const exceptLucia = ask('clients except those managed by Lucia');
  assertExclusiveIds(exceptLucia, nonLuciaIds,
    'clients except those managed by Lucia');
  assert.deepEqual(exceptLucia.rosterExclusion.excludedIds,
    ['CL-001', 'CL-003', 'CL-005', 'CL-006']);
  assert.equal(exceptLucia.rosterExclusion.excludedPersonId,
    'person-lucia-fernandez');
  assert.doesNotMatch(exceptLucia.answer, /CL-001|CL-003|CL-005|CL-006/);

  const luciaSeattle = ask("Lucia's clients in Seattle");
  assertExclusiveIds(luciaSeattle, ['CL-001'], "Lucia's clients in Seattle");
  assert.equal(luciaSeattle.personClients.personId, 'person-lucia-fernandez');
  assert.deepEqual(luciaSeattle.personClients.targetIds, ['place-seattle-wa']);
  assert.equal(luciaSeattle.personClients.targetNegated, false);
  assert.deepEqual(luciaSeattle.personClients.excludedIds, []);

  const luciaNotSeattle = ask('Lucia ke clients Seattle walon ke alawa');
  assertExclusiveIds(luciaNotSeattle, siblingIds,
    'Lucia ke clients Seattle walon ke alawa');
  assert.equal(luciaNotSeattle.personClients.targetNegated, true);

  const seattleMinusLucia = ask('clients in Seattle except those managed by Lucia');
  assertExclusiveIds(seattleMinusLucia, [],
    'clients in Seattle except those managed by Lucia');
  assert.deepEqual(seattleMinusLucia.targetFilter.excludedIds, ['CL-001']);
});

test('13) ask person negation, Hinglish remaining, and bare ranking forms answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-negation-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Person negation is the roster complement, never the person's own
  // list: Lucia manages CL-001/CL-003/CL-005/CL-006, so "not managed
  // by Lucia" is the other six. The Hinglish remaining form ("Lucia
  // ke alawa baaki clients") is the same set.
  const nonLuciaIds = ['CL-002', 'CL-004', 'CL-007', 'CL-008', 'CL-009', 'CL-010'];
  for (const q of ['clients not managed by Lucia',
    'which clients are not managed by Lucia?',
    'clients Lucia does not manage',
    'Lucia ke alawa baaki clients dikhao']) {
    const r = ask(q);
    assert.equal(r.ok, true, q);
    assert.equal(r.personClients, null, q);
    assert.deepEqual(r.rosterExclusion.clientIds, nonLuciaIds, q);
    assert.deepEqual(r.rosterExclusion.excludedIds,
      ['CL-001', 'CL-003', 'CL-005', 'CL-006'], q);
    assert.equal(r.rosterExclusion.excludedPersonId,
      'person-lucia-fernandez', q);
    assert.match(r.answer,
      /^Clients not managed by Lucia Fernandez \(6 of 10\):/, q);
    assert.doesNotMatch(r.answer, /CL-001|CL-003|CL-005|CL-006/, q);
  }

  // Tech-lead negation ranks by TECH_LEAD edges, not MANAGED_BY.
  for (const q of ['clients not tech-led by Yuki',
    'which clients is Yuki not tech lead for?']) {
    const r = ask(q);
    assert.deepEqual(r.rosterExclusion.clientIds,
      ['CL-003', 'CL-004', 'CL-005', 'CL-007', 'CL-009', 'CL-010'], q);
    assert.match(r.answer,
      /^Clients not tech-led by Yuki Tanabe \(6 of 10\):/, q);
    assert.doesNotMatch(r.answer, /nothing was excluded/i, q);
  }

  // Guards: place negation stays inside the person's list, a named
  // excluded ID stays on the person path, plain person list intact.
  const notSeattle = ask("Lucia's clients not in Seattle");
  assert.deepEqual(notSeattle.personClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);
  assert.equal(notSeattle.personClients.targetNegated, true);
  const baakiNamed = ask('Lucia ke clients CL-001 ke alawa baaki dikhao');
  assert.deepEqual(baakiNamed.personClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);
  const plain = ask('Lucia ke clients dikhao');
  assert.deepEqual(plain.personClients.clientIds,
    ['CL-001', 'CL-003', 'CL-005', 'CL-006']);

  // Hinglish "aur" as plain "and" is a direct relation answer, not
  // the sibling set; "ke aur clients" stays sibling.
  const direct = ask('CL-001 ka manager aur tech lead kaun hai?');
  assert.equal(direct.siblingClients, null);
  assert.match(direct.answer,
    /CL-001 · Rossi Fabrication is managed by Lucia Fernandez\. CL-001 · Rossi Fabrication tech lead is Yuki Tanabe\./);
  const siblings = ask('CL-001 ke manager ke aur clients kaun se hain?');
  assert.deepEqual(siblings.siblingClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);

  // Hinglish aggregate forms that fell into token noise / no-match:
  // saari cities, haal mein kya badla, kin clients ki jaankari
  // adhoori, sheheron ki list, managers with their counts.
  const cities = ask('Saari cities list karo');
  assert.match(cities.answer, /Locations \(5\): Metro Vancouver, BC 4/);
  assert.doesNotMatch(cities.answer, /No synthetic MSP records matched/);
  const sheheron = ask('Sheheron ki list dikhao');
  assert.match(sheheron.answer, /Locations \(5\):/);
  const badla = ask('Haal mein kya badla?');
  assert.match(badla.answer, /No changes recorded yet/);
  const adhoori = ask('Kin clients ki jaankari adhoori hai?');
  assert.match(adhoori.answer, /Incomplete records \(7, oldest first\):/);
  assert.doesNotMatch(adhoori.answer, /Chris Petrakis/);
  const counts = ask('List all managers with their client counts');
  assert.match(counts.answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  const countsHinglish = ask('Managers aur unke client counts dikhao');
  assert.match(countsHinglish.answer, /Most clients: tie between/);

  // Bare most-connections ranks graph nodes by degree (the hub),
  // English and Hinglish; a client word keeps the client ranking.
  for (const q of ['Who has the most connections?',
    'Sabse zyada connections kis ke hain?']) {
    const r = ask(q);
    assert.match(r.answer,
      /Most connections: Aldercrest Technology Group \(27\)\./, q);
    assert.doesNotMatch(r.answer, /Matched \d+ synthetic MSP record/, q);
  }
  const clientConns = ask('Which client has the most connections?');
  assert.match(clientConns.answer,
    /Most connections: tie between CL-004 · Birchfieldline Hotel and CL-006 · Westbrook Wellness Clinic/);
});

test('14) ask two-client commonality and shared-manager questions answer direct, plain compare stays compare', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-commonality-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // CL-001 and CL-003 share account manager Lucia Fernandez, so a
  // commonality question leads with that shared relation, never the
  // generic compare text. Same for the Hinglish common form.
  for (const q of ['what do CL-001 and CL-003 have in common?',
    'CL-001 aur CL-003 mein kya common hai?']) {
    const r = ask(q);
    assert.equal(r.ok, true, q);
    assert.match(r.answer, /Lucia Fernandez/, q);
    assert.match(r.answer, /share/i, q);
    assert.doesNotMatch(r.answer, /^Comparing/, q);
  }

  // Shared-manager yes/no questions lead with the verdict and name
  // the manager(s): CL-001/CL-003 share Lucia Fernandez, while
  // CL-001 (Lucia Fernandez) and CL-002 (Kevin Nakamura) do not.
  const noShare = ask('do CL-001 and CL-002 share a manager?');
  assert.equal(noShare.ok, true);
  assert.match(noShare.answer, /^No\b/);
  assert.match(noShare.answer, /Lucia Fernandez/);
  assert.match(noShare.answer, /Kevin Nakamura/);

  const yesShare = ask('do CL-001 and CL-003 share the same manager?');
  assert.equal(yesShare.ok, true);
  assert.match(yesShare.answer, /^Yes\b/);
  assert.match(yesShare.answer, /Lucia Fernandez/);

  // Regression guard: a plain compare request still gets the
  // compare answer, not the commonality shortcut.
  const plain = ask('compare CL-001 vs CL-002');
  assert.equal(plain.ok, true);
  assert.match(plain.answer, /^Comparing/);
});

test('15) ask sibling target-group and compare exclusions subtract inside the scoped set', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-sibling-compare-except-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window): 0 fresh / 10 stale.
  // Edges: Lucia Fernandez MANAGED_BY is CL-001, CL-003, CL-005,
  // CL-006, so CL-001's manager-siblings are CL-003, CL-005, CL-006;
  // ARCH-02 RUNS_STACK is CL-001, CL-002, CL-006 (only CL-006 is a
  // sibling); Seattle LOCATED_IN is CL-001 alone (no sibling).
  // "Siblings except <target group>" subtracts that group inside
  // the sibling set; "compare <ids> except <group/id/state>"
  // subtracts inside the named compare set. An exclusion matching
  // nothing in scope says so instead of silently listing all.
  const siblingIds = ['CL-003', 'CL-005', 'CL-006'];

  // Sibling set minus a target group: ARCH-02 drops CL-006 only.
  const siblingArch = ask(
    'which clients share a manager with CL-001 except those running ARCH-02?');
  assert.equal(siblingArch.ok, true);
  assert.equal(siblingArch.aggregate, null);
  assert.equal(siblingArch.compare, null);
  assert.equal(siblingArch.matchedCount, 0);
  assert.deepEqual(siblingArch.matches, []);
  assert.deepEqual(siblingArch.siblingClients.anchorIds, ['CL-001']);
  assert.deepEqual(siblingArch.siblingClients.types, ['MANAGED_BY']);
  assert.deepEqual(siblingArch.siblingClients.clientIds, ['CL-003', 'CL-005']);
  assert.deepEqual(siblingArch.siblingClients.excludedIds, ['CL-006']);
  assert.deepEqual(siblingArch.siblingClients.unknownIds, []);
  assert.deepEqual(siblingArch.siblingClients.notSiblingIds, []);
  assert.match(siblingArch.answer, /ARCH-02/);
  assert.match(siblingArch.answer, /\(2 of 3\)/);
  assert.match(siblingArch.answer, /CL-003 · Rossi Foundation/);
  assert.match(siblingArch.answer, /CL-005 · MacLeod & Lindgren Engineering/);
  assert.doesNotMatch(siblingArch.answer,
    /CL-006|nothing was excluded|Matched \d+ synthetic MSP record/i);

  // Sibling set minus a group matching no sibling: all three stay,
  // excludedIds empty, and the answer says nothing was excluded.
  const siblingSeattle = ask(
    'which clients share a manager with CL-001 except those in Seattle?');
  assert.equal(siblingSeattle.ok, true);
  assert.equal(siblingSeattle.aggregate, null);
  assert.equal(siblingSeattle.compare, null);
  assert.equal(siblingSeattle.matchedCount, 0);
  assert.deepEqual(siblingSeattle.siblingClients.anchorIds, ['CL-001']);
  assert.deepEqual(siblingSeattle.siblingClients.types, ['MANAGED_BY']);
  assert.deepEqual(siblingSeattle.siblingClients.clientIds, siblingIds);
  assert.deepEqual(siblingSeattle.siblingClients.excludedIds, []);
  assert.deepEqual(siblingSeattle.siblingClients.unknownIds, []);
  assert.deepEqual(siblingSeattle.siblingClients.notSiblingIds, []);
  assert.match(siblingSeattle.answer, /Seattle/);
  assert.match(siblingSeattle.answer, /nothing was excluded/i);
  assert.match(siblingSeattle.answer, /CL-003 · Rossi Foundation/);
  assert.match(siblingSeattle.answer, /CL-005 · MacLeod & Lindgren Engineering/);
  assert.match(siblingSeattle.answer, /CL-006 · Westbrook Wellness Clinic/);
  assert.doesNotMatch(siblingSeattle.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Compare minus a state group: CL-001 and CL-002 are both stale
  // at baseline, so except-stale leaves none to compare.
  const compareStale = ask('compare CL-001 and CL-002 except stale ones');
  assert.equal(compareStale.ok, true);
  assert.equal(compareStale.siblingClients, null);
  assert.equal(compareStale.matchedCount, 0);
  assert.deepEqual(compareStale.compare.clientIds, []);
  assert.deepEqual(compareStale.compare.excludedIds, ['CL-001', 'CL-002']);
  assert.match(compareStale.answer, /none remain|no clients remain/i);
  assert.doesNotMatch(compareStale.answer,
    /^Comparing|Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Compare minus a named ID: only the other two are compared.
  const compareNamed = ask('compare CL-001, CL-002 and CL-003 except CL-003');
  assert.equal(compareNamed.ok, true);
  assert.equal(compareNamed.siblingClients, null);
  assert.equal(compareNamed.matchedCount, 2);
  assert.deepEqual(compareNamed.compare.clientIds, ['CL-001', 'CL-002']);
  assert.deepEqual(compareNamed.compare.excludedIds, ['CL-003']);
  assert.match(compareNamed.answer, /^Comparing CL-001 vs CL-002/);
  assert.match(compareNamed.answer, /CL-001 · Rossi Fabrication/);
  assert.match(compareNamed.answer, /CL-002 · Alder Manufacturing/);
  assert.doesNotMatch(compareNamed.answer, /nothing was excluded/i);

  // Compare minus a target group: Seattle is CL-001 alone, so
  // only CL-003 remains and there is no pair to compare.
  const compareSeattle = ask('compare CL-001 and CL-003 except those in Seattle');
  assert.equal(compareSeattle.ok, true);
  assert.equal(compareSeattle.siblingClients, null);
  assert.equal(compareSeattle.matchedCount, 1);
  assert.deepEqual(compareSeattle.compare.clientIds, ['CL-003']);
  assert.deepEqual(compareSeattle.compare.excludedIds, ['CL-001']);
  assert.match(compareSeattle.answer, /Seattle/);
  assert.match(compareSeattle.answer, /CL-003 · Rossi Foundation/);
  assert.doesNotMatch(compareSeattle.answer,
    /^Comparing CL-001|nothing was excluded/i);

  // Compare minus a state group matching nothing (0 fresh at
  // baseline): both compared, excludedIds empty, note stated.
  const compareFresh = ask('compare CL-001 and CL-002 except fresh ones');
  assert.equal(compareFresh.ok, true);
  assert.equal(compareFresh.siblingClients, null);
  assert.equal(compareFresh.matchedCount, 2);
  assert.deepEqual(compareFresh.compare.clientIds, ['CL-001', 'CL-002']);
  assert.deepEqual(compareFresh.compare.excludedIds, []);
  assert.match(compareFresh.answer, /^Comparing CL-001 vs CL-002/);
  assert.match(compareFresh.answer, /CL-001 · Rossi Fabrication/);
  assert.match(compareFresh.answer, /CL-002 · Alder Manufacturing/);
  assert.match(compareFresh.answer, /nothing was excluded/i);

  // Guards unchanged: plain sibling list and plain compare keep
  // their existing shapes, with no exclusion note.
  const plainSiblings = ask('clients sharing a manager with CL-001');
  assert.equal(plainSiblings.matchedCount, 0);
  assert.deepEqual(plainSiblings.siblingClients, {
    anchorIds: ['CL-001'], types: ['MANAGED_BY'],
    clientIds: siblingIds, state: null, excludedIds: [], unknownIds: [],
    notSiblingIds: []
  });
  assert.match(plainSiblings.answer,
    /^Clients sharing a manager with CL-001 · Rossi Fabrication \(Lucia Fernandez\) \(3\): CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic\.$/);
  assert.doesNotMatch(plainSiblings.answer, /nothing was excluded/i);

  const plainCompare = ask('compare CL-001 vs CL-002');
  assert.equal(plainCompare.ok, true);
  assert.equal(plainCompare.siblingClients, null);
  assert.equal(plainCompare.matchedCount, 2);
  assert.deepEqual(plainCompare.compare.clientIds, ['CL-001', 'CL-002']);
  assert.match(plainCompare.answer, /^Comparing CL-001 vs CL-002:/);
  assert.match(plainCompare.answer, /CL-001 · Rossi Fabrication/);
  assert.match(plainCompare.answer, /CL-002 · Alder Manufacturing/);
  assert.doesNotMatch(plainCompare.answer,
    /CL-003|nothing was excluded|Matched \d+ synthetic MSP record/i);
});

test('16) ask per-target negation, sibling/compare person-group and Hinglish compare exclusions subtract inside the scoped set', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-neg-person-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile, q, windowDays: 30, asOf: '2026-12-29'
  });
  // Baseline asOf 2026-12-29, 30d window: 0 fresh / 10 stale.
  // Edge sets (QA-verified from portal/graph.json): Lucia managed
  // CL-001/003/005/006; Yuki tech-led CL-001/002/006/008; Seattle
  // CL-001 only; ARCH-02 CL-001/002/006; healthcare CL-006/007.

  // Per-target negation: each target negates on its own. Before
  // this one boolean complemented the whole AND, so "not in
  // Seattle and not running ARCH-02" listed the ARCH-02 runners.
  for (const q of [
    "which of Lucia's clients are not in Seattle and not running ARCH-02?",
    "which of Lucia's clients are neither in Seattle nor running ARCH-02?"
  ]) {
    const r = ask(q);
    assert.equal(r.ok, true, q);
    assert.equal(r.matchedCount, 0, q);
    assert.deepEqual(r.personClients.clientIds, ['CL-003', 'CL-005'], q);
    assert.deepEqual([...r.personClients.negatedTargetIds].sort(),
      ['pattern-arch-02', 'place-seattle-wa'], q);
    assert.match(r.answer, /not running .*DR-ARCH-02.* and not in Seattle, WA: CL-003/, q);
    assert.doesNotMatch(r.answer, /CL-001 ·|CL-006 ·/, q);
  }
  // Mixed polarity: Seattle positive, ARCH-02 negated, honest none
  // (the only Seattle client runs ARCH-02).
  const mixed = ask("which of Lucia's clients are in Seattle but not running ARCH-02?");
  assert.equal(mixed.matchedCount, 0);
  assert.deepEqual(mixed.personClients.clientIds, []);
  assert.deepEqual(mixed.personClients.negatedTargetIds, ['pattern-arch-02']);
  assert.match(mixed.answer, /manages no clients not running .*DR-ARCH-02.* and in Seattle, WA: none\./);
  // Discriminating pair: healthcare removes CL-006, Seattle CL-001.
  const health = ask("Lucia's clients not in healthcare and not in Seattle");
  assert.deepEqual(health.personClients.clientIds, ['CL-003', 'CL-005']);
  assert.match(health.answer, /not in Seattle, WA and not in Healthcare and dental: CL-003/);
  // Roster form of the same per-target negation.
  const roster = ask('list clients not in Seattle and not running ARCH-02');
  assert.equal(roster.matchedCount, 0);
  assert.deepEqual(roster.targetFilter.clientIds,
    ['CL-003', 'CL-004', 'CL-005', 'CL-007', 'CL-008', 'CL-009', 'CL-010']);
  assert.deepEqual([...roster.targetFilter.negatedTargetIds].sort(),
    ['pattern-arch-02', 'place-seattle-wa']);
  assert.match(roster.answer, /^Clients not running .*DR-ARCH-02.* and not in Seattle, WA \(7\): CL-003/);

  // Sibling + person-group exclusion: the excluded person's own
  // role decides their clients (Lucia manages, Yuki tech-leads),
  // not the sibling relation word. Each removes CL-006.
  const sibTech = ask("which clients share a tech lead with CL-001 except Lucia's clients?");
  assert.equal(sibTech.matchedCount, 0);
  assert.deepEqual(sibTech.siblingClients.clientIds, ['CL-002', 'CL-008']);
  assert.deepEqual(sibTech.siblingClients.excludedIds, ['CL-006']);
  assert.equal(sibTech.siblingClients.excludedPersonId, 'person-lucia-fernandez');
  assert.match(sibTech.answer,
    /^Clients sharing a tech lead with CL-001 · Rossi Fabrication \(Yuki Tanabe\) except Lucia Fernandez's clients \(2 of 3\): CL-002 · Alder Manufacturing; CL-008 · Juniper Machining\.$/);
  for (const q of [
    "share a manager with CL-001 except Yuki's clients",
    'CL-001 ke manager ke aur clients Yuki ke clients ke alawa'
  ]) {
    const r = ask(q);
    assert.equal(r.matchedCount, 0, q);
    assert.deepEqual(r.siblingClients.clientIds, ['CL-003', 'CL-005'], q);
    assert.deepEqual(r.siblingClients.excludedIds, ['CL-006'], q);
    assert.equal(r.siblingClients.excludedPersonId, 'person-yuki-tanabe', q);
    assert.match(r.answer, /except Yuki Tanabe's clients \(2 of 3\): CL-003/, q);
  }

  // Compare + person-group exclusion leaves one client, honest
  // nothing-to-compare, never the roster complement.
  for (const q of [
    "compare CL-001 and CL-002 and CL-003 except Lucia's clients",
    'CL-001 CL-002 CL-003 compare karo Lucia ke clients ke alawa'
  ]) {
    const r = ask(q);
    assert.equal(r.ok, true, q);
    assert.deepEqual(r.compare.clientIds, ['CL-002'], q);
    assert.deepEqual(r.compare.excludedIds, ['CL-001', 'CL-003'], q);
    assert.equal(r.compare.excludedPersonId, 'person-lucia-fernandez', q);
    assert.match(r.answer, /^Excluded CL-001 · Rossi Fabrication and CL-003 · Rossi Foundation \(Lucia Fernandez's clients\)\. Only CL-002 · Alder Manufacturing remains/, q);
    assert.doesNotMatch(r.answer, /not managed by Lucia|\(6 of 10\)/, q);
  }

  // Hinglish compare exclusion: the ID right before ke alawa
  // leaves the compared set; named only there, it was never in
  // the set and reports nothing excluded.
  const hinglishCompare = ask('CL-001 aur CL-002 aur CL-003 compare karo CL-003 ke alawa');
  assert.equal(hinglishCompare.matchedCount, 2);
  assert.deepEqual(hinglishCompare.compare.clientIds, ['CL-001', 'CL-002']);
  assert.deepEqual(hinglishCompare.compare.excludedIds, ['CL-003']);
  assert.match(hinglishCompare.answer, /^Comparing CL-001 vs CL-002:/);
  assert.match(hinglishCompare.answer, /Excluded CL-003 · Rossi Foundation\./);
  const hinglishCommon = ask('CL-001 aur CL-003 mein common kya hai CL-002 ke alawa');
  assert.equal(hinglishCommon.matchedCount, 2);
  assert.deepEqual(hinglishCommon.compare.clientIds, ['CL-001', 'CL-003']);
  assert.deepEqual(hinglishCommon.compare.excludedIds, []);
  assert.match(hinglishCommon.answer, /^CL-001 and CL-003 share: manager Lucia Fernandez/);
  assert.match(hinglishCommon.answer, /Nothing was excluded for CL-002/);
  assert.doesNotMatch(hinglishCommon.answer, /CL-002 · Alder Manufacturing \[/);

  // Guards unchanged: plain person list, single-target negation
  // shape, roster person exclusion, plain compare.
  const plainPerson = ask("show Lucia's clients");
  assert.deepEqual(plainPerson.personClients.clientIds,
    ['CL-001', 'CL-003', 'CL-005', 'CL-006']);
  assert.equal('negatedTargetIds' in plainPerson.personClients, false);
  const singleNeg = ask("Lucia's clients not in Seattle");
  assert.deepEqual(singleNeg.personClients.clientIds, ['CL-003', 'CL-005', 'CL-006']);
  assert.equal('negatedTargetIds' in singleNeg.personClients, false);
  const rosterPerson = ask('list all clients except Lucia');
  assert.deepEqual(rosterPerson.rosterExclusion.clientIds,
    ['CL-002', 'CL-004', 'CL-007', 'CL-008', 'CL-009', 'CL-010']);
  const plainCompare = ask('compare CL-001 vs CL-002');
  assert.deepEqual(plainCompare.compare.clientIds, ['CL-001', 'CL-002']);
  assert.doesNotMatch(plainCompare.answer, /Excluded|nothing was excluded/i);
});

test('17) ask negated state qualifier lists the exact complement in every qualifier path', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-not-state-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline (asOf 2026-12-30, 30d window): all 10 clients stale,
  // 0 fresh, 0 unverified, all 10 needing verification;
  // missing-info CL-001, CL-002, CL-003, CL-005, CL-008, CL-009,
  // CL-010; complete CL-004, CL-006, CL-007. Lucia manages
  // CL-001, CL-003, CL-005, CL-006; Yuki tech-leads CL-001,
  // CL-002, CL-006, CL-008; Seattle is CL-001 alone; Metro
  // Vancouver is CL-006, CL-007, CL-009, CL-010. A negated state
  // qualifier is the exact complement inside the scoped set:
  // not stale = status not stale, not fresh = status not fresh,
  // not missing/incomplete = complete, not complete =
  // missing-info, not unverified = has a verified date, not
  // needing verification = fresh. Before this the negation was
  // ignored and the named state itself was listed ("Lucia's
  // clients not stale" listed her 4 stale clients; "clients in
  // Seattle not stale" listed the 9 non-Seattle stale clients).
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const completeIds = ['CL-004', 'CL-006', 'CL-007'];
  const incompleteIds = ['CL-001', 'CL-002', 'CL-003', 'CL-005',
    'CL-008', 'CL-009', 'CL-010'];
  const luciaIds = ['CL-001', 'CL-003', 'CL-005', 'CL-006'];

  const assertListed = (r, clientIds, q, absentIds = null) => {
    assert.equal(r.ok, true, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${q}: missing ${labels[id]}`);
    }
    for (const id of absentIds
      ?? allIds.filter((id) => !clientIds.includes(id))) {
      assert.ok(!r.answer.includes(labels[id]),
        `${q}: ${labels[id]} must not be listed`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };

  // Person path: every negated state complements inside Lucia's
  // list, English and Hinglish ("nahi" normalizes to "no").
  for (const c of [
    { q: "Lucia's clients not stale", clientIds: [], match: /none not stale/i },
    { q: 'Lucia ke clients jo stale nahi hain', clientIds: [], match: /none not stale/i },
    { q: "Lucia's clients not fresh", clientIds: luciaIds, match: /4 not fresh/i },
    { q: "Lucia's clients not missing info", clientIds: ['CL-006'], match: /1 not missing info/i },
    { q: "Lucia's clients not incomplete", clientIds: ['CL-006'], match: /1 not (?:incomplete|missing info)/i },
    { q: "Lucia's clients not complete", clientIds: ['CL-001', 'CL-003', 'CL-005'], match: /3 not complete/i },
    { q: "Lucia's clients not unverified", clientIds: luciaIds, match: /4 not unverified/i },
    { q: "Lucia's clients not needing verification", clientIds: [], match: /none not needing verification/i },
    { q: "Yuki's clients not missing info", clientIds: ['CL-006'], match: /1 not missing info/i }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate, null, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.matches, [], c.q);
    assert.deepEqual(r.personClients.clientIds, c.clientIds, c.q);
    assert.match(r.answer, c.match, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // Roster path: the person negation and the state negation are
  // independent -- non-Lucia clients that are not missing info
  // are the complete ones she does not manage.
  for (const c of [
    { q: 'clients not managed by Lucia that are not stale',
      clientIds: [], match: /not stale clients not managed by Lucia Fernandez/i },
    { q: 'clients not managed by Lucia that are not missing info',
      clientIds: ['CL-004', 'CL-007'],
      match: /not missing info clients not managed by Lucia Fernandez \(2 of 10\)/i }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate, null, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.rosterExclusion.clientIds, c.clientIds, c.q);
    assert.deepEqual(r.rosterExclusion.excludedIds, luciaIds, c.q);
    assert.equal(r.rosterExclusion.excludedPersonId,
      'person-lucia-fernandez', c.q);
    assert.match(r.answer, c.match, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // Target path: the state negation filters inside the target
  // set, never negates the target itself. Seattle's only client
  // is stale and missing-info, so both are an honest none (not
  // the 9 non-Seattle clients); Metro Vancouver keeps its two
  // complete clients. A negated target plus a negated state
  // compose: non-Seattle complete clients.
  for (const c of [
    { q: 'clients in Seattle not stale', clientIds: [],
      targetIds: ['place-seattle-wa'],
      match: /not stale clients in Seattle, WA \(0 of 1\): none/i },
    { q: 'clients in Seattle not missing info', clientIds: [],
      targetIds: ['place-seattle-wa'],
      match: /not missing info clients in Seattle, WA \(0 of 1\): none/i },
    { q: 'clients in Metro Vancouver not missing info',
      clientIds: ['CL-006', 'CL-007'],
      targetIds: ['place-metro-vancouver-bc'],
      match: /not missing info clients in Metro Vancouver, BC \(2 of 4\)/i },
    { q: 'clients in Metro Vancouver not complete',
      clientIds: ['CL-009', 'CL-010'],
      targetIds: ['place-metro-vancouver-bc'],
      match: /not complete clients in Metro Vancouver, BC \(2 of 4\)/i },
    { q: 'clients not in Seattle that are not missing info',
      clientIds: completeIds, targetIds: ['place-seattle-wa'],
      match: /not missing info clients not in Seattle, WA/i }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate, null, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.targetFilter.targetIds, c.targetIds, c.q);
    assert.deepEqual(r.targetFilter.clientIds, c.clientIds, c.q);
    assert.match(r.answer, c.match, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // Sibling path: complement inside CL-001's manager-siblings
  // (CL-003, CL-005, CL-006); the anchor label always appears.
  for (const c of [
    { q: 'which clients share a manager with CL-001 not stale?',
      clientIds: [], match: /none not stale/i },
    { q: 'which clients share a manager with CL-001 not missing info?',
      clientIds: ['CL-006'], match: /1 not missing info/i },
    { q: 'which clients share a manager with CL-001 not fresh?',
      clientIds: ['CL-003', 'CL-005', 'CL-006'], match: /3 not fresh/i }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate, null, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.siblingClients.anchorIds, ['CL-001'], c.q);
    assert.deepEqual(r.siblingClients.clientIds, c.clientIds, c.q);
    assert.match(r.answer, c.match, c.q);
    assertListed(r, c.clientIds, c.q,
      ['CL-003', 'CL-005', 'CL-006'].filter((id) => !c.clientIds.includes(id)));
  }

  // Compare path: the negated qualifier filters the compared
  // set; fewer than two remaining is an honest no-compare, and
  // matchedCount tracks the remaining records.
  const compareNone = ask('compare CL-001 and CL-002 not stale');
  assert.deepEqual(compareNone.compare.clientIds, []);
  assert.equal(compareNone.matchedCount, 0);
  assert.match(compareNone.answer, /not stale/i);
  assert.match(compareNone.answer, /none remain|no clients remain/i);
  assert.doesNotMatch(compareNone.answer, /^Comparing/);

  const compareOne = ask('compare CL-001 and CL-006 not missing info');
  assert.deepEqual(compareOne.compare.clientIds, ['CL-006']);
  assert.equal(compareOne.matchedCount, 1);
  assert.match(compareOne.answer, /not missing info/i);
  assert.match(compareOne.answer, /CL-006 · Westbrook Wellness Clinic/);
  assert.doesNotMatch(compareOne.answer, /^Comparing/);

  const compareTwo = ask('compare CL-001, CL-004 and CL-006 not missing info');
  assert.deepEqual(compareTwo.compare.clientIds, ['CL-004', 'CL-006']);
  assert.equal(compareTwo.matchedCount, 2);
  assert.match(compareTwo.answer, /^Comparing CL-004 vs CL-006/);

  // Aggregate lists: the complement list itself, exclusive,
  // with the complement's labels and none of the named state's.
  for (const c of [
    { q: 'clients not stale', clientIds: [],
      match: /not stale/i, notMatch: /No records are fresh|Stale records \(10/ },
    { q: 'which clients are not fresh?', clientIds: allIds,
      match: /not fresh/i, notMatch: /Stale records \(10/ },
    { q: 'clients not missing info', clientIds: completeIds,
      match: /not missing info|Complete records \(3/i,
      notMatch: /Missing information \(7/ },
    { q: 'clients not incomplete', clientIds: completeIds,
      match: /not incomplete|Complete records \(3/i,
      notMatch: /Incomplete records \(7/ },
    { q: 'clients not complete', clientIds: incompleteIds,
      match: /not complete|Incomplete records \(7|Missing information \(7/i,
      notMatch: /Complete records \(3/ },
    { q: 'clients not unverified', clientIds: allIds,
      match: /not unverified|verified records \(10|every record has a verified date/i,
      notMatch: /Unverified records/ },
    { q: 'clients not needing verification', clientIds: [],
      match: /not needing verification|no records|none/i,
      notMatch: /Needs verification \(10/ }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate.exclusive, true, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.match(r.answer, c.match, c.q);
    assert.doesNotMatch(r.answer, c.notMatch, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // Guards unchanged: plain state qualifier, place negation
  // inside a person's list, and the except-not-state group
  // (excluding the empty not-stale group leaves all 10; the
  // verified group is everyone; the fresh group is nobody).
  const plainStale = ask("which of Lucia's clients are stale?");
  assert.equal(plainStale.matchedCount, 0);
  assert.deepEqual(plainStale.personClients.clientIds, luciaIds);
  assert.equal(plainStale.personClients.state, 'stale');
  assert.match(plainStale.answer, /4 stale: CL-001/);

  const notSeattle = ask("Lucia's clients not in Seattle");
  assert.equal(notSeattle.matchedCount, 0);
  assert.deepEqual(notSeattle.personClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);
  assert.equal(notSeattle.personClients.targetNegated, true);
  assert.equal(notSeattle.personClients.state, null);

  const exceptNotStale = ask('clients except those that are not stale');
  assert.equal(exceptNotStale.matchedCount, 0);
  assert.deepEqual(exceptNotStale.rosterExclusion.clientIds, allIds);
  assert.deepEqual(exceptNotStale.rosterExclusion.excludedIds, []);

  const exceptNotUnverified = ask('clients except those that are not unverified');
  assert.equal(exceptNotUnverified.matchedCount, 0);
  assert.deepEqual(exceptNotUnverified.rosterExclusion.clientIds, []);
  assert.deepEqual(exceptNotUnverified.rosterExclusion.excludedIds, allIds);

  const exceptNotNeeding = ask('clients except those not needing verification');
  assert.equal(exceptNotNeeding.matchedCount, 0);
  assert.deepEqual(exceptNotNeeding.rosterExclusion.clientIds, allIds);
  assert.deepEqual(exceptNotNeeding.rosterExclusion.excludedIds, []);
});

test('18) ask negated percentage and double state qualifiers combine both states', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-double-state-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window): all 10 clients stale
  // (35d since 2026-11-24), 0 fresh, 0 not stale; missing-info
  // CL-001, CL-002, CL-003, CL-005, CL-008, CL-009, CL-010
  // (CL-009 via legacy ARCH-08 despite having compliance);
  // complete CL-004, CL-006, CL-007. Lucia manages CL-001,
  // CL-003, CL-005, CL-006; Seattle is CL-001 alone. Two state
  // qualifiers combine: AND/but intersects, OR unions (each
  // client listed once), and a negated percentage reports the
  // complement share. Before this, "not stale" percentage
  // answered Stale 100% and the second qualifier was dropped.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const completeIds = ['CL-004', 'CL-006', 'CL-007'];
  const incompleteIds = ['CL-001', 'CL-002', 'CL-003', 'CL-005',
    'CL-008', 'CL-009', 'CL-010'];

  const assertListed = (r, clientIds, q) => {
    assert.equal(r.ok, true, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${q}: missing ${labels[id]}`);
    }
    for (const id of allIds.filter((id) => !clientIds.includes(id))) {
      assert.ok(!r.answer.includes(labels[id]),
        `${q}: ${labels[id]} must not be listed`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };
  const assertListedOnce = (r, clientIds, q) => {
    assertListed(r, clientIds, q);
    for (const id of clientIds) {
      assert.equal(r.answer.split(labels[id]).length - 1, 1,
        `${q}: ${labels[id]} listed more than once (union must dedupe)`);
    }
  };

  // Negated percentage: the complement share, English and
  // Hinglish ("stale nahi"), never the named state's 100%.
  for (const q of ['what percentage of clients are not stale?',
    'kitne pratishat clients stale nahi hain?']) {
    const pct = ask(q);
    assert.equal(pct.aggregate?.exclusive, true, q);
    assert.equal(pct.matchedCount, 0, q);
    assert.match(pct.answer, /not stale: 0% \(0 of 10 records\)/i, q);
    assert.doesNotMatch(pct.answer, /100%|Matched \d+ synthetic/, q);
  }

  // Aggregate double qualifiers: AND/but intersects, OR unions.
  // The last three are discriminating guards -- at this baseline
  // several headline cases coincide with a single qualifier, so
  // these pin that both states really combine.
  for (const c of [
    { q: 'clients stale but not missing info', clientIds: completeIds,
      matches: [/stale/i, /not missing info/i] },
    { q: 'clients stale and complete', clientIds: completeIds,
      matches: [/stale/i, /complete/i] },
    { q: 'clients missing info but not stale', clientIds: [],
      matches: [/missing info/i, /not stale/i] },
    { q: 'clients stale or missing info', clientIds: allIds, once: true,
      matches: [/stale/i, /missing info/i] },
    { q: 'clients fresh or stale', clientIds: allIds, once: true,
      matches: [/fresh/i, /stale/i] },
    { q: 'clients stale and missing info', clientIds: incompleteIds,
      matches: [/stale/i, /missing info/i] },
    { q: 'clients complete or missing info', clientIds: allIds, once: true,
      matches: [/complete/i, /missing info/i] },
    { q: 'clients fresh and complete', clientIds: [],
      matches: [/fresh/i, /complete/i] },
    // Hinglish: "aur" is AND, "ya" is OR, "nahi" negates.
    { q: 'kaun se clients stale hain aur missing info nahi hai?',
      clientIds: completeIds, matches: [/stale/i, /not missing info/i] },
    { q: 'kaun se clients stale ya missing info hain?',
      clientIds: allIds, once: true, matches: [/stale/i, /missing info/i] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate.exclusive, true, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    for (const pattern of c.matches) assert.match(r.answer, pattern, c.q);
    if (c.once) assertListedOnce(r, c.clientIds, c.q);
    else assertListed(r, c.clientIds, c.q);
  }

  // Person path: both qualifiers filter inside Lucia's list;
  // only CL-006 is stale-but-complete among her four.
  for (const c of [
    { q: "Lucia's clients stale but not missing info",
      clientIds: ['CL-006'], matches: [/stale/i, /not missing info/i] },
    { q: 'Lucia ke kaun se clients stale hain aur missing info nahi hai?',
      clientIds: ['CL-006'], matches: [/stale/i, /not missing info/i] },
    { q: "Lucia's clients stale and missing info",
      clientIds: ['CL-001', 'CL-003', 'CL-005'],
      matches: [/stale/i, /missing info/i] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.aggregate, null, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.matches, [], c.q);
    assert.deepEqual(r.personClients.clientIds, c.clientIds, c.q);
    for (const pattern of c.matches) assert.match(r.answer, pattern, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // Target path: both qualifiers filter inside Seattle's set;
  // its only client is missing-info, so an honest 0 of 1.
  const seattle = ask('clients in Seattle stale but not missing info');
  assert.equal(seattle.aggregate, null);
  assert.equal(seattle.matchedCount, 0);
  assert.deepEqual(seattle.targetFilter.targetIds, ['place-seattle-wa']);
  assert.deepEqual(seattle.targetFilter.clientIds, []);
  assert.match(seattle.answer, /Seattle, WA \(0 of 1\)/);
  assert.match(seattle.answer, /stale/i);
  assert.match(seattle.answer, /not missing info/i);
  assertListed(seattle, [], 'clients in Seattle stale but not missing info');
});

test('19) ask exclusion-side double state group and scoped percentage share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-excl-double-state-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window, QA-verified from
  // graph.json): all 10 stale, 0 fresh; missing-info CL-001,
  // CL-002, CL-003, CL-005, CL-008, CL-009, CL-010; complete
  // CL-004, CL-006, CL-007; Lucia manages CL-001/003/005/006,
  // Yuki tech-leads CL-001/002/006/008, Seattle CL-001 alone,
  // ARCH-02 CL-001/002/006, Metro Vancouver CL-006/007/009/010.
  // Two states on the EXCLUSION side name a combined group:
  // OR leaves out the union, AND/but the intersection. Before
  // this only the priority-first state left the list, so
  // "except stale or missing info" kept the 3 complete clients.
  // A percentage ask scoped to a person/target/roster remainder
  // reports that list's share, not a bare filtered list.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const completeIds = ['CL-004', 'CL-006', 'CL-007'];
  const incompleteIds = ['CL-001', 'CL-002', 'CL-003', 'CL-005',
    'CL-008', 'CL-009', 'CL-010'];

  const assertListed = (r, clientIds, q) => {
    assert.equal(r.ok, true, q);
    assert.equal(r.matchedCount, 0, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${q}: missing ${labels[id]}`);
    }
    for (const id of allIds.filter((id) => !clientIds.includes(id))) {
      assert.ok(!r.answer.includes(labels[id]),
        `${q}: ${labels[id]} must not be listed`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };

  // Roster: combined excluded group, both joiners, Hinglish.
  for (const c of [
    { q: 'clients except stale or missing info ones', clientIds: [],
      matches: [/except stale or incomplete ones \(0 of 10\)/] },
    { q: 'clients except stale and missing info ones',
      clientIds: completeIds,
      matches: [/except stale and incomplete ones \(3 of 10\)/] },
    { q: 'clients except stale but not missing info ones',
      clientIds: incompleteIds,
      matches: [/except stale and not incomplete ones \(7 of 10\)/] },
    { q: 'clients except complete or missing info ones', clientIds: [],
      matches: [/except complete or incomplete ones \(0 of 10\)/] },
    { q: 'sab clients stale aur missing info walon ke alawa',
      clientIds: completeIds,
      matches: [/except stale and incomplete ones \(3 of 10\)/] },
    // Single-state group unchanged.
    { q: 'clients except stale ones', clientIds: [],
      matches: [/except stale ones \(0 of 10\)/] }
  ]) {
    const r = ask(c.q);
    for (const pattern of c.matches) assert.match(r.answer, pattern, c.q);
    assertListed(r, c.clientIds, c.q);
  }
  assert.deepEqual(
    ask('clients except stale or missing info ones')
      .rosterExclusion.excludedState, 'stale|missing-info');
  assert.deepEqual(
    ask('clients except stale or missing info ones')
      .rosterExclusion.excludedIds, allIds);

  // Person + target paths subtract the combined group inside
  // their own list.
  const luciaExcl = ask("Lucia's clients except stale or missing info ones");
  assert.deepEqual(luciaExcl.personClients.clientIds, []);
  assert.deepEqual(luciaExcl.personClients.excludedIds,
    ['CL-001', 'CL-003', 'CL-005', 'CL-006']);
  assert.match(luciaExcl.answer, /except stale or incomplete ones/);
  assertListed(luciaExcl, [], "Lucia's clients except stale or missing info ones");

  const metro = ask('clients in Metro Vancouver except stale or complete ones');
  assert.deepEqual(metro.targetFilter.clientIds, []);
  assert.match(metro.answer,
    /Metro Vancouver, BC except stale or complete ones \(0 of 4\)/);
  assertListed(metro, [], 'clients in Metro Vancouver except stale or complete ones');

  // Scoped percentage: share of the named list in that state.
  for (const c of [
    { q: "what percentage of Lucia's clients are stale?",
      clientIds: ['CL-001', 'CL-003', 'CL-005', 'CL-006'],
      matches: [/manages 4 clients, 4 stale \(100% of 4\)/] },
    { q: "what percentage of Lucia's clients are not stale?",
      clientIds: [],
      matches: [/manages 4 clients, none not stale \(0% of 4\)/] },
    { q: "what percentage of Yuki's clients are missing info?",
      clientIds: ['CL-001', 'CL-002', 'CL-008'],
      matches: [/tech lead for 4 clients, 3 missing info \(75% of 4\)/] },
    { q: 'Lucia ke clients ka kitna pratishat stale hai',
      clientIds: ['CL-001', 'CL-003', 'CL-005', 'CL-006'],
      matches: [/4 stale \(100% of 4\)/] },
    { q: "what percentage of Lucia's clients are stale but not missing info?",
      clientIds: ['CL-006'],
      matches: [/1 stale and not missing info \(25% of 4\)/] },
    { q: 'what percentage of clients in Seattle are stale?',
      clientIds: ['CL-001'],
      matches: [/Seattle, WA \(100%, 1 of 1\)/] },
    { q: 'what percentage of clients running ARCH-02 are missing info?',
      clientIds: ['CL-001', 'CL-002'],
      matches: [/\(66\.7%, 2 of 3\)/] }
  ]) {
    const r = ask(c.q);
    for (const pattern of c.matches) assert.match(r.answer, pattern, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // State word after a named excluded client qualifies what
  // remains, it is not the excluded group: before this both
  // forms excluded every stale client and answered none.
  const rosterPct = ask('what percentage of clients except CL-001 are stale?');
  assert.match(rosterPct.answer, /100% of the 9 remaining/);
  // CL-001 is named only in the besides clause, never listed.
  assert.deepEqual(rosterPct.rosterExclusion.clientIds,
    allIds.filter((id) => id !== 'CL-001'));
  assert.equal(rosterPct.matchedCount, 0);
  for (const id of allIds.filter((id) => id !== 'CL-001')) {
    assert.ok(rosterPct.answer.includes(labels[id]),
      `roster percentage: missing ${labels[id]}`);
  }

  const luciaAfter = ask("Lucia's clients except CL-001 are stale");
  assert.deepEqual(luciaAfter.personClients.clientIds,
    ['CL-003', 'CL-005', 'CL-006']);
  assert.match(luciaAfter.answer, /3 other clients besides/);
  assert.match(luciaAfter.answer, /3 stale/);
});

test('20) ask target OR unions, except two targets complements the union', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-target-or-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline from graph.json edges (QA-verified): Seattle
  // LOCATED_IN CL-001 alone, Portland CL-003 alone, ARCH-02
  // RUNS_STACK CL-001/002/006; one LOCATED_IN per client, so
  // Seattle AND Portland is honestly none. Before this targets
  // always ANDed: "Seattle or Portland" answered none and
  // "except Seattle and Portland" listed all 10, including the
  // two asked to leave out.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const exceptBoth = ['CL-002', 'CL-004', 'CL-005', 'CL-006',
    'CL-007', 'CL-008', 'CL-009', 'CL-010'];

  const assertListed = (r, clientIds, q) => {
    assert.equal(r.ok, true, q);
    assert.equal(r.matchedCount, 0, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${q}: missing ${labels[id]}`);
    }
    for (const id of allIds.filter((id) => !clientIds.includes(id))) {
      assert.ok(!r.answer.includes(labels[id]),
        `${q}: ${labels[id]} must not be listed`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };

  for (const c of [
    { q: 'which clients are in Seattle or Portland?',
      clientIds: ['CL-001', 'CL-003'],
      matches: [/in Seattle, WA or in Portland, OR \(2\)/] },
    { q: 'which clients are in Seattle or running ARCH-02?',
      clientIds: ['CL-001', 'CL-002', 'CL-006'] },
    { q: 'clients except Seattle and Portland', clientIds: exceptBoth,
      matches: [/not in Seattle, WA or in Portland, OR \(8\)/] },
    { q: 'clients except those in Seattle or Portland',
      clientIds: exceptBoth },
    { q: 'which clients are in Seattle and Portland?', clientIds: [] },
    { q: 'clients running ARCH-02 except those in Seattle and Portland',
      clientIds: ['CL-002', 'CL-006'] },
    { q: 'stale clients in Seattle or Portland',
      clientIds: ['CL-001', 'CL-003'] },
    // Hinglish: ya = or, alawa = except, aur joins the excluded list.
    { q: 'Seattle ya Portland ke clients',
      clientIds: ['CL-001', 'CL-003'] },
    { q: 'Seattle aur Portland ke alawa sab clients',
      clientIds: exceptBoth }
  ]) {
    const r = ask(c.q);
    for (const pattern of c.matches || []) assert.match(r.answer, pattern, c.q);
    assert.deepEqual(r.targetFilter.clientIds, c.clientIds, c.q);
    assertListed(r, c.clientIds, c.q);
  }
  assert.equal(ask('which clients are in Seattle or Portland?')
    .targetFilter.unionTargets, true);
  assert.equal(ask('which clients are in Seattle and Portland?')
    .targetFilter.unionTargets, undefined);

  // Cross-relation union names both targets/types (order unpinned:
  // matchedTargets follows edge order).
  const cross = ask('which clients are in Seattle or running ARCH-02?');
  assert.deepEqual([...cross.targetFilter.targetIds].sort(),
    ['pattern-arch-02', 'place-seattle-wa']);
  assert.deepEqual([...cross.targetFilter.types].sort(),
    ['LOCATED_IN', 'RUNS_STACK']);

  // Person-scoped targets union the same way inside her list;
  // the negated pair complements the union, AND stays empty.
  for (const c of [
    { q: "Lucia's clients in Seattle or Portland",
      clientIds: ['CL-001', 'CL-003'] },
    { q: "Lucia's clients except Seattle or Portland",
      clientIds: ['CL-005', 'CL-006'] },
    { q: "Lucia's clients in Seattle and Portland", clientIds: [] }
  ]) {
    const r = ask(c.q);
    assert.deepEqual(r.personClients.clientIds, c.clientIds, c.q);
    assertListed(r, c.clientIds, c.q);
  }
  assert.equal(ask("Lucia's clients in Seattle or Portland")
    .personClients.unionTargets, true);

  // Union minus a named client: CL-001 is named only in the
  // besides clause, never listed.
  const minusOne = ask('clients in Seattle or Portland except CL-001');
  assert.deepEqual(minusOne.targetFilter.clientIds, ['CL-003']);
  assert.deepEqual(minusOne.targetFilter.excludedIds, ['CL-001']);
  assert.match(minusOne.answer, /besides CL-001 · Rossi Fabrication \(1 of 2\)/);
});

test('21) ask percentage denominator is the scoped remainder: roster-except, sibling and compare shares', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-pct-scope-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window, QA-derived from
  // graph.json): all 10 stale (35d since 2026-11-24), 0 fresh;
  // missing-info CL-001, CL-002, CL-003, CL-005, CL-008, CL-009,
  // CL-010 (no compliance fact, CL-009 via legacy ARCH-08);
  // complete CL-004, CL-006, CL-007. Lucia manages
  // CL-001/003/005/006, Yuki tech-leads CL-001/002/006/008.
  // A percentage ask divides by the list it is scoped to AFTER
  // any exclusion, never by that list minus the asked state:
  // "except incomplete ones are stale" is 3 of the 3 remaining,
  // and "except stale ones are complete" has no denominator at
  // all (honest none, no percentage), not 0% or 100%.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const completeIds = ['CL-004', 'CL-006', 'CL-007'];
  const incompleteIds = ['CL-001', 'CL-002', 'CL-003', 'CL-005',
    'CL-008', 'CL-009', 'CL-010'];

  const assertListed = (r, clientIds, q) => {
    assert.equal(r.ok, true, q);
    assert.equal(r.matchedCount, 0, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${q}: missing ${labels[id]}`);
    }
    for (const id of allIds.filter((id) => !clientIds.includes(id))) {
      assert.ok(!r.answer.includes(labels[id]),
        `${q}: ${labels[id]} must not be listed`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };
  // Share phrasing is free ("100% (3 of 3)", "3 stale (100% of 3)",
  // "100% of the 3 remaining"); the percent and both counts are not.
  const assertShare = (r, pct, num, den, q) => {
    const p = String(pct).replace('.', '\\.');
    assert.match(r.answer, new RegExp(`${p}%`), q);
    assert.match(r.answer,
      new RegExp(`\\b${num} of ${den}\\b|${p}% of (the )?${den}\\b`), q);
  };

  // Roster remainder: excluded state leaves first, asked state
  // is measured inside what remains.
  for (const c of [
    { q: 'what percentage of clients except incomplete ones are stale?',
      clientIds: completeIds, excludedIds: incompleteIds,
      excludedState: 'missing-info', state: 'stale',
      pct: 100, num: 3, den: 3 },
    { q: 'what percentage of clients except stale ones are complete?',
      clientIds: [], excludedIds: allIds,
      excludedState: 'stale', state: 'complete', pct: null },
    { q: 'what percentage of clients except complete ones are stale?',
      clientIds: incompleteIds, excludedIds: completeIds,
      excludedState: 'complete', state: 'stale',
      pct: 100, num: 7, den: 7 },
    { q: 'what percentage of clients except missing info ones are complete?',
      clientIds: completeIds, excludedIds: incompleteIds,
      excludedState: 'missing-info', state: 'complete',
      pct: 100, num: 3, den: 3 },
    { q: 'what percentage of clients except incomplete ones are complete?',
      clientIds: completeIds, excludedIds: incompleteIds,
      excludedState: 'missing-info', state: 'complete',
      pct: 100, num: 3, den: 3 },
    { q: 'what percentage of clients except complete ones are missing info?',
      clientIds: incompleteIds, excludedIds: completeIds,
      excludedState: 'complete', state: 'missing-info',
      pct: 100, num: 7, den: 7 },
    // Excluding an empty group leaves the whole roster as the
    // denominator; excluding everyone leaves none.
    { q: 'what percentage of clients except fresh ones are stale?',
      clientIds: allIds, excludedIds: [],
      excludedState: 'fresh', state: 'stale',
      pct: 100, num: 10, den: 10 },
    { q: 'what percentage of clients except stale ones are stale?',
      clientIds: [], excludedIds: allIds,
      excludedState: 'stale', state: 'stale', pct: null },
    // Hinglish: adhure = incomplete, alawa = except,
    // baaki = remaining, pratishat = percentage.
    { q: 'adhure walon ke alawa baaki clients ka kitna pratishat stale hai?',
      clientIds: completeIds, excludedIds: incompleteIds,
      excludedState: 'missing-info', state: 'stale',
      pct: 100, num: 3, den: 3 }
  ]) {
    const r = ask(c.q);
    assert.deepEqual(r.rosterExclusion.clientIds, c.clientIds, c.q);
    assert.deepEqual(r.rosterExclusion.excludedIds, c.excludedIds, c.q);
    assert.equal(r.rosterExclusion.excludedState, c.excludedState, c.q);
    assert.equal(r.rosterExclusion.state, c.state, c.q);
    if (c.pct === null) {
      // No denominator: no percentage figure may be invented.
      assert.doesNotMatch(r.answer, /\d+(\.\d+)?%/, c.q);
    } else {
      assertShare(r, c.pct, c.num, c.den, c.q);
    }
    assertListed(r, c.clientIds, c.q);
  }

  // Sibling share: denominator is the sibling set (anchor not
  // counted), numerator the siblings in the asked state. Only
  // the numerator siblings are listed; the anchor is named in
  // the subject, so assertListed does not apply here.
  for (const c of [
    { q: 'what percentage of clients who share a manager with CL-001 are stale?',
      types: ['MANAGED_BY'], listed: ['CL-003', 'CL-005', 'CL-006'],
      state: 'stale', pct: 100, num: 3, den: 3 },
    { q: 'what percentage of clients who share a manager with CL-001 are complete?',
      types: ['MANAGED_BY'], listed: ['CL-006'],
      state: 'complete', pct: 33.3, num: 1, den: 3 },
    { q: 'what percentage of clients who share a tech lead with CL-001 are stale?',
      types: ['TECH_LEAD'], listed: ['CL-002', 'CL-006', 'CL-008'],
      state: 'stale', pct: 100, num: 3, den: 3 },
    { q: 'what percentage of clients who share a tech lead with CL-001 are complete?',
      types: ['TECH_LEAD'], listed: ['CL-006'],
      state: 'complete', pct: 33.3, num: 1, den: 3 },
    { q: 'what percentage of clients who share a tech lead with CL-001 are missing info?',
      types: ['TECH_LEAD'], listed: ['CL-002', 'CL-008'],
      state: 'missing-info', pct: 66.7, num: 2, den: 3 },
    { q: 'what percentage of clients who share a manager with CL-001 are missing info?',
      types: ['MANAGED_BY'], listed: ['CL-003', 'CL-005'],
      state: 'missing-info', pct: 66.7, num: 2, den: 3 }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.siblingClients.anchorIds, ['CL-001'], c.q);
    assert.deepEqual(r.siblingClients.types, c.types, c.q);
    assert.deepEqual(r.siblingClients.clientIds, c.listed, c.q);
    assert.equal(r.siblingClients.state, c.state, c.q);
    assertShare(r, c.pct, c.num, c.den, c.q);
    for (const id of c.listed) {
      assert.ok(r.answer.includes(labels[id]),
        `${c.q}: missing ${labels[id]}`);
    }
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }

  // Compare share: the percentage is over the compared pair and
  // the side-by-side detail stays -- a 0% or 50% share must not
  // filter the compare down to the numerator subset. The share
  // leads, then the Comparing detail follows whole.
  for (const c of [
    { q: 'what percentage of CL-001 and CL-002 are stale?',
      clientIds: ['CL-001', 'CL-002'], pct: 100, num: 2, den: 2 },
    { q: 'what percentage of CL-001 and CL-002 are complete?',
      clientIds: ['CL-001', 'CL-002'], pct: 0, num: 0, den: 2 },
    { q: 'what percentage of CL-001 and CL-006 are complete?',
      clientIds: ['CL-001', 'CL-006'], pct: 50, num: 1, den: 2 },
    { q: 'what percentage of CL-001 and CL-006 are missing info?',
      clientIds: ['CL-001', 'CL-006'], pct: 50, num: 1, den: 2 },
    { q: 'CL-001 aur CL-002 ka kitna pratishat stale hai?',
      clientIds: ['CL-001', 'CL-002'], pct: 100, num: 2, den: 2 }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.equal(r.matchedCount, 2, c.q);
    assert.deepEqual(r.compare.clientIds, c.clientIds, c.q);
    assert.deepEqual(
      [r.compare.percentage.count, r.compare.percentage.total],
      [c.num, c.den], c.q);
    assert.match(r.answer,
      new RegExp(`Comparing ${c.clientIds.join(' vs ')}`), c.q);
    for (const id of c.clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${c.q}: missing ${labels[id]}`);
    }
    assert.match(r.answer, /manager:/, c.q);
    assertShare(r, c.pct, c.num, c.den, c.q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }
});

test('22) ask person/target OR unions and state difference counts answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-union-diff-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // Baseline (asOf 2026-12-29, 30d window, QA-derived from
  // graph.json): all 10 stale, 0 fresh; missing-info CL-001,
  // CL-002, CL-003, CL-005, CL-008, CL-009, CL-010; complete
  // CL-004, CL-006, CL-007. Lucia manages CL-001/003/005/006,
  // Harpreet manages CL-004/008/009/010, Seattle holds CL-001.
  // An "or" between two people, or between a target and a
  // person, unions both lists; before this the second person
  // was dropped and target+person intersected to CL-001 alone.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-004': 'CL-004 · Birchfieldline Hotel',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic',
    'CL-007': 'CL-007 · Ahmed Medical Clinic',
    'CL-008': 'CL-008 · Juniper Machining',
    'CL-009': 'CL-009 · Clearwaterline Chartered Accountants',
    'CL-010': 'CL-010 · Johansson Property Management'
  };
  const allIds = Object.keys(labels);
  const luciaOrHarpreet = ['CL-001', 'CL-003', 'CL-004', 'CL-005',
    'CL-006', 'CL-008', 'CL-009', 'CL-010'];
  const seattleOrLucia = ['CL-001', 'CL-003', 'CL-005', 'CL-006'];

  const assertListed = (r, clientIds, q) => {
    assert.equal(r.ok, true, q);
    assert.equal(r.matchedCount, 0, q);
    for (const id of clientIds) {
      assert.ok(r.answer.includes(labels[id]),
        `${q}: missing ${labels[id]}`);
    }
    for (const id of allIds.filter((id) => !clientIds.includes(id))) {
      assert.ok(!r.answer.includes(labels[id]),
        `${q}: ${labels[id]} must not be listed`);
    }
    if (clientIds.length === 0) assert.match(r.answer, /\bnone\b/i, q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  };

  for (const c of [
    { q: 'clients managed by Lucia or Harpreet?',
      clientIds: luciaOrHarpreet, unionPeople: true },
    { q: 'which clients does Lucia or Harpreet manage?',
      clientIds: luciaOrHarpreet, unionPeople: true },
    // Hinglish: ya = or.
    { q: 'Lucia ya Harpreet ke clients',
      clientIds: luciaOrHarpreet, unionPeople: true },
    { q: 'which clients are in Seattle or managed by Lucia?',
      clientIds: seattleOrLucia, unionPeople: false },
    { q: 'Seattle ya Lucia ke clients',
      clientIds: seattleOrLucia, unionPeople: false },
    // State qualifier and percentage compose over the union:
    // 2 of the 8 union clients are complete (CL-004, CL-006).
    { q: 'clients managed by Lucia or Harpreet that are complete',
      clientIds: ['CL-004', 'CL-006'], unionPeople: true },
    { q: 'what percentage of clients managed by Lucia or Harpreet are complete?',
      clientIds: ['CL-004', 'CL-006'], unionPeople: true,
      matches: [/25% of 8/] }
  ]) {
    const r = ask(c.q);
    for (const pattern of c.matches || []) assert.match(r.answer, pattern, c.q);
    assert.deepEqual(r.personClients.clientIds, c.clientIds, c.q);
    assert.equal(Boolean(r.personClients.unionPeople), c.unionPeople, c.q);
    assertListed(r, c.clientIds, c.q);
  }

  // The target-only OR inside one person's list stays an
  // intersection with her list, never a union with all of it.
  const inside = ask("Lucia's clients in Seattle or Portland");
  assert.deepEqual(inside.personClients.clientIds, ['CL-001', 'CL-003']);
  assertListed(inside, ['CL-001', 'CL-003'],
    "Lucia's clients in Seattle or Portland");

  // "clients that are stale or fresh" is the state union (all
  // 10), not a stray node card.
  const thatForm = ask('clients that are stale or fresh?');
  assert.equal(thatForm.ok, true);
  assert.match(thatForm.answer, /Stale or fresh records \(10/);
  for (const id of allIds) {
    assert.ok(thatForm.answer.includes(labels[id]),
      `that-form missing ${labels[id]}`);
  }

  // Difference asks report both counts and the gap, exclusive:
  // no trailing state list, no node card.
  for (const c of [
    { q: 'how many more stale clients than fresh clients are there?',
      states: ['stale', 'fresh'], counts: [10, 0], difference: 10,
      matches: [/10 stale vs 0 fresh/, /10 more stale than fresh/] },
    { q: 'how many fewer complete than missing info clients?',
      states: ['complete', 'missing-info'], counts: [3, 7], difference: -4,
      matches: [/3 complete vs 7 missing info/,
        /4 fewer complete than missing info/] },
    { q: 'how many more missing info than complete clients?',
      states: ['missing-info', 'complete'], counts: [7, 3], difference: 4,
      matches: [/4 more missing info than complete/] },
    // Hinglish: kitne zyada = how many more.
    { q: 'stale clients fresh se kitne zyada hain?',
      states: ['stale', 'fresh'], counts: [10, 0], difference: 10,
      matches: [/10 more stale than fresh/] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.equal(r.matchedCount, 0, c.q);
    assert.deepEqual(r.aggregate.stateDifference.states, c.states, c.q);
    assert.deepEqual(r.aggregate.stateDifference.counts, c.counts, c.q);
    assert.equal(r.aggregate.stateDifference.difference, c.difference, c.q);
    for (const pattern of c.matches) assert.match(r.answer, pattern, c.q);
    assert.doesNotMatch(r.answer,
      /Stale records \(|Missing information \(|Decision Record/, c.q);
  }
});

test('23) ask role intersection, person difference and top-N ranking answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-role-diff-topn-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // QA-derived from graph.json edges: Lucia manages
  // CL-001/003/005/006, Yuki tech-leads CL-001/002/006/008,
  // Kevin manages CL-002, Emily tech-leads CL-003/005/007.
  // Managers: Lucia 4, Harpreet 4, Kevin 1, Tom 1. Tech leads:
  // Yuki 4, Emily 3, Marcus/Aisha/Chris 1 each. Before this the
  // second named person was dropped, the difference never
  // printed, and "top 3 managers" matched a stray node card.
  const labels = {
    'CL-001': 'CL-001 · Rossi Fabrication',
    'CL-002': 'CL-002 · Alder Manufacturing',
    'CL-003': 'CL-003 · Rossi Foundation',
    'CL-005': 'CL-005 · MacLeod & Lindgren Engineering',
    'CL-006': 'CL-006 · Westbrook Wellness Clinic'
  };

  // Role intersection lists only clients in both lists, either
  // name order; an empty intersection answers honest none.
  for (const q of [
    'clients managed by Lucia and also tech-led by Yuki',
    'clients tech-led by Yuki and managed by Lucia',
    'which clients does Lucia manage and Yuki tech-lead'
  ]) {
    const r = ask(q);
    assert.equal(r.ok, true, q);
    assert.deepEqual(r.personClients.clientIds, ['CL-001', 'CL-006'], q);
    assert.match(r.answer,
      /Clients managed by Lucia Fernandez and tech-led by Yuki Tanabe \(2\)/, q);
    assert.ok(r.answer.includes(labels['CL-001']), q);
    assert.ok(r.answer.includes(labels['CL-006']), q);
    assert.ok(!r.answer.includes(labels['CL-003']), q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  const empty = ask('clients managed by Kevin and tech-led by Emily');
  assert.deepEqual(empty.personClients.clientIds, []);
  assert.match(empty.answer, /\(0\): none\./);

  // Person-person difference reports the gap and both counts.
  for (const c of [
    { q: 'how many more clients does Lucia manage than Kevin',
      matches: [/Lucia Fernandez manages 3 more clients than Kevin Nakamura \(4 vs 1\)/] },
    { q: 'how many fewer clients does Kevin manage than Lucia',
      matches: [/Kevin Nakamura manages 3 fewer clients than Lucia Fernandez \(1 vs 4\)/] },
    { q: 'how many more clients does Yuki tech-lead than Emily',
      matches: [/Yuki Tanabe tech-leads 1 more client than Emily Sorensen \(4 vs 3\)/] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    for (const pattern of c.matches) assert.match(r.answer, pattern, c.q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }

  // Top-N ranking slices the ranking and shows ties at the
  // cutoff instead of silently picking one tied holder: top 3
  // managers is a two-way tie at rank 3, so 4 names print.
  const topManagers = ask('top 3 managers by client count');
  assert.equal(topManagers.ok, true);
  assert.match(topManagers.answer,
    /Top 3 managers by client count \(4 shown: tie at the cutoff\)/);
  for (const name of ['Lucia Fernandez 4', 'Harpreet Gill 4',
    'Kevin Nakamura 1', 'Tom Becker 1']) {
    assert.ok(topManagers.answer.includes(name), `top managers missing ${name}`);
  }
  const topLeads = ask('top 2 tech leads by client count');
  assert.match(topLeads.answer, /Top 2 tech leads by client count:/);
  assert.ok(topLeads.answer.includes('Yuki Tanabe 4'));
  assert.ok(topLeads.answer.includes('Emily Sorensen 3'));
  assert.ok(!topLeads.answer.includes('Marcus Whitfield 1'),
    'top 2 tech leads must not list the tied 1-count leads');
  const topOne = ask('top 1 manager by client count');
  assert.match(topOne.answer,
    /Top 1 managers by client count \(2 shown: tie at the cutoff\)/);
});

test('24) ask two-person common clients, intersection percentage and users threshold answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-common-threshold-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // QA-derived from graph.json edges: Lucia all-role
  // CL-001/003/005/006, Yuki all-role CL-001/002/006/008, common
  // CL-001 + CL-006 (2 of 10 = 20%). Harpreet CL-004/008/009/010
  // and Emily CL-003/005/007 share none. Users: CL-007 187,
  // CL-002 164, CL-005 62, CL-001 21, CL-003 5, CL-008 2,
  // CL-010 2. Before this the second person was dropped from
  // common asks, the intersection percentage never printed, and
  // a users threshold answered the most-users ranking.
  for (const q of [
    'how many clients do Lucia and Yuki both work on?',
    'Lucia aur Yuki dono ke common clients kaun se hain?'
  ]) {
    const r = ask(q);
    assert.equal(r.ok, true, q);
    assert.deepEqual(r.personClients.clientIds, ['CL-001', 'CL-006'], q);
    assert.match(r.answer,
      /Common clients of Lucia Fernandez and Yuki Tanabe \(2\)/, q);
    assert.ok(!r.answer.includes('CL-003'), q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, q);
  }
  const emptyCommon = ask('common clients of Harpreet and Emily');
  assert.deepEqual(emptyCommon.personClients.clientIds, []);
  assert.match(emptyCommon.answer,
    /Common clients of Harpreet Gill and Emily Sorensen \(0\): none\./);

  // Percentage leads with the roster share, list follows.
  const pct = ask('what percentage of clients are managed by Lucia and tech-led by Yuki?');
  assert.equal(pct.ok, true);
  assert.match(pct.answer,
    /^20% of clients \(2 of 10\) are managed by Lucia Fernandez and tech-led by Yuki Tanabe\./);
  assert.deepEqual(pct.personClients.clientIds, ['CL-001', 'CL-006']);
  const pctCommon = ask('what percentage of clients do Lucia and Yuki both work on?');
  assert.match(pctCommon.answer,
    /^20% of clients \(2 of 10\) are common to Lucia Fernandez and Yuki Tanabe\./);

  // Users threshold filters the footprint ranking, English and
  // Hinglish, empty threshold answers honest none.
  for (const c of [
    { q: 'clients with more than 50 users',
      head: /Clients with more than 50 users \(3 of 10\)/,
      has: ['CL-007 · Ahmed Medical Clinic 187',
        'CL-002 · Alder Manufacturing 164',
        'CL-005 · MacLeod & Lindgren Engineering 62'],
      lacks: ['CL-004'] },
    { q: '50 se zyada users wale clients',
      head: /Clients with more than 50 users \(3 of 10\)/,
      has: ['CL-007 · Ahmed Medical Clinic 187'], lacks: ['CL-004'] },
    { q: 'clients with at least 100 users',
      head: /Clients with at least 100 users \(2 of 10\)/,
      has: ['CL-002 · Alder Manufacturing 164'], lacks: ['CL-005'] },
    { q: 'kam se kam 100 users wale clients',
      head: /Clients with at least 100 users \(2 of 10\)/,
      has: ['CL-007 · Ahmed Medical Clinic 187'], lacks: ['CL-005'] },
    { q: 'clients with fewer than 30 users',
      head: /Clients with fewer than 30 users \(4 of 10\)/,
      has: ['CL-001 · Rossi Fabrication 21',
        'CL-003 · Rossi Foundation 5',
        'CL-008 · Juniper Machining 2',
        'CL-010 · Johansson Property Management 2'],
      lacks: ['CL-009'] },
    { q: 'clients with more than 200 users',
      head: /Clients with more than 200 users \(0 of 10\): none\./,
      has: [], lacks: ['CL-007'] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.match(r.answer, c.head, c.q);
    for (const label of c.has) assert.ok(r.answer.includes(label), `${c.q} missing ${label}`);
    for (const label of c.lacks) assert.ok(!r.answer.includes(label), `${c.q} must not list ${label}`);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }
});

test('25) ask person footprint totals, overall person ranking and role difference with state answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-footprint-overall-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // QA-derived from graph.json footprint facts + edges: Lucia
  // managed CL-001/003/005/006 = 128 users, 187 devices; Yuki
  // tech-led CL-001/002/006/008 = 378 devices. Overall distinct
  // clients tie at 4: Harpreet, Lucia, Yuki. Lucia-managed minus
  // Yuki-tech-led = CL-003 + CL-005; all 10 stale, 0 fresh.
  for (const c of [
    { q: 'total users managed by Lucia',
      has: ['Total users across those 4 clients: 128'] },
    { q: "how many devices do Lucia's clients have in total?",
      has: ['Total devices across those 4 clients: 187'] },
    { q: 'total devices tech-led by Yuki',
      has: ['Total devices across those 4 clients: 378'] },
    { q: 'Lucia ke clients ke total users kitne hain?',
      has: ['Total users across those 4 clients: 128'] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    for (const label of c.has) assert.ok(r.answer.includes(label), `${c.q} missing ${label}`);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }
  // Guard: plain person list carries no footprint total.
  const plain = ask('which clients does Lucia manage?');
  assert.match(plain.answer, /Lucia Fernandez manages 4 clients:/);
  assert.ok(!plain.answer.includes('Total users'), 'plain list must not add totals');

  // Overall ranking names the full 3-way tie; role-specific
  // rankings keep their own headlines.
  const overall = ask('which person works on the most clients overall?');
  assert.equal(overall.ok, true);
  assert.match(overall.answer,
    /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe \(4 each, managed \+ tech-led combined\)\./);
  assert.doesNotMatch(overall.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);
  const mgr = ask('which manager has the most clients?');
  assert.match(mgr.answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  const lead = ask('which tech lead has the most clients?');
  assert.match(lead.answer, /Most clients: Yuki Tanabe \(4\)\./);

  // Role difference, with and without a state qualifier.
  for (const c of [
    { q: 'clients managed by Lucia but not tech-led by Yuki',
      ids: ['CL-003', 'CL-005'],
      head: /Clients managed by Lucia Fernandez but not tech-led by Yuki Tanabe \(2\):/ },
    { q: 'clients managed by Lucia but not tech-led by Yuki that are stale',
      ids: ['CL-003', 'CL-005'],
      head: /but not tech-led by Yuki Tanabe \(2\), 2 stale:/ },
    { q: 'clients managed by Lucia but not tech-led by Yuki that are fresh',
      ids: [],
      head: /but not tech-led by Yuki Tanabe \(2\), none fresh: none\./ },
    { q: 'common clients of Lucia and Yuki that are fresh',
      ids: [],
      head: /Common clients of Lucia Fernandez and Yuki Tanabe \(2\), none fresh: none\./ },
    { q: 'common clients of Lucia and Yuki that are stale',
      ids: ['CL-001', 'CL-006'],
      head: /Common clients of Lucia Fernandez and Yuki Tanabe \(2\), 2 stale:/ },
    { q: 'clients managed by Lucia and tech-led by Yuki that are fresh',
      ids: [],
      head: /Clients managed by Lucia Fernandez and tech-led by Yuki Tanabe \(2\), none fresh: none\./ }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.deepEqual(r.personClients.clientIds, c.ids, c.q);
    assert.match(r.answer, c.head, c.q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }
  // Guard: single-person negation stays the roster complement.
  const neg = ask('clients not managed by Lucia');
  assert.match(neg.answer, /Clients not managed by Lucia Fernandez \(6 of 10\)/);
});

test('26) ask person footprint average/median, common percentage denominator and Hinglish role difference answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-footprint-average-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // QA-derived from graph.json footprint facts + edges: Lucia
  // managed CL-001/003/005/006 users 21/5/62/40 = 128 total,
  // average 32.0, median 30.5; Yuki tech-led CL-001/002/006/008
  // devices 36/276/62/4 = 378, average 94.5; Harpreet managed
  // CL-004/008/009/010 users 43/2/39/2 = 86, average 21.5.
  // All 10 stale, 0 fresh, so Lucia's fresh average has no set.
  for (const c of [
    { q: 'average users per Lucia client',
      has: ['Average users across those 4 clients: 32.0 per client (128 users total;'] },
    { q: 'average devices per Yuki client',
      has: ['Average devices across those 4 clients: 94.5 per client (378 devices total;'] },
    { q: 'median users per Lucia client',
      has: ['Median users across those 4 clients: 30.5 per client'] },
    { q: "average users of Lucia's stale clients",
      has: ['4 stale:', 'Average users across those 4 clients: 32.0 per client'] },
    { q: 'average users per Harpreet client',
      has: ['Average users across those 4 clients: 21.5 per client (86 users total;'] },
    { q: 'Lucia ke clients ke ausat users kitne hain',
      has: ['Average users across those 4 clients: 32.0 per client'] },
    { q: 'average users per Lucia client except CL-001',
      has: ['Average users across those 3 clients: 35.7 per client (107 users total;'] }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    for (const label of c.has) assert.ok(r.answer.includes(label), `${c.q} missing ${label}`);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }
  // Empty set: no invented average over Lucia's 0 fresh clients.
  const freshAvg = ask("average users of Lucia's fresh clients");
  assert.deepEqual(freshAvg.personClients.clientIds, []);
  assert.match(freshAvg.answer,
    /none fresh\. No average users to report across those 0 clients: none in that set\./);
  assert.ok(!freshAvg.answer.includes('32.0'), 'fresh average must not reuse her overall average');
  // Guards: roster average and plain person list unchanged.
  const rosterAvg = ask('average users per client');
  assert.match(rosterAvg.answer, /Average users per client: 56\.5 \(565 users total across 10 clients, median 39\.5\)\./);
  const plain = ask('which clients does Lucia manage?');
  assert.ok(!plain.answer.includes('Average'), 'plain list must not add averages');

  // Percentage + state shares inside the two-person set (2 of 2),
  // never the roster (2 of 10); the roster-share form stays 20%.
  for (const c of [
    { q: 'what percentage of common clients of Lucia and Yuki are stale?',
      ids: ['CL-001', 'CL-006'],
      head: /^100% of common clients of Lucia Fernandez and Yuki Tanabe are stale \(2 of 2\)\./ },
    { q: 'what percentage of common clients of Lucia and Yuki are fresh?',
      ids: [],
      head: /^0% of common clients of Lucia Fernandez and Yuki Tanabe are fresh \(0 of 2\)\./ },
    { q: 'what percentage of clients managed by Lucia and tech-led by Yuki are stale?',
      ids: ['CL-001', 'CL-006'],
      head: /^100% of clients managed by Lucia Fernandez and tech-led by Yuki Tanabe are stale \(2 of 2\)\./ },
    { q: 'what percentage of clients managed by Lucia but not tech-led by Yuki are stale?',
      ids: ['CL-003', 'CL-005'],
      head: /^100% of clients managed by Lucia Fernandez but not tech-led by Yuki Tanabe are stale \(2 of 2\)\./ }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.deepEqual(r.personClients.clientIds, c.ids, c.q);
    assert.match(r.answer, c.head, c.q);
    assert.ok(!r.answer.includes('of 10'), `${c.q} must not use the roster denominator`);
  }

  // Hinglish role difference: kept person first, dropped role
  // second. Explicit "manager wale" for Yuki drops her empty
  // managed set (nothing excluded, said plainly); no cue drops
  // her tech-led set, which is where her clients live.
  for (const c of [
    { q: 'Lucia ke clients Yuki ke tech-lead wale chhod ke',
      ids: ['CL-003', 'CL-005'], excluded: ['CL-001', 'CL-006'],
      head: /Clients managed by Lucia Fernandez but not tech-led by Yuki Tanabe \(2\):/ },
    { q: 'Lucia ke clients Yuki ke manager wale chhod ke',
      ids: ['CL-001', 'CL-003', 'CL-005', 'CL-006'], excluded: [],
      head: /but not managed by Yuki Tanabe \(4\):.*Yuki Tanabe manages no clients, so nothing was excluded\./ },
    { q: 'Yuki ke tech-lead clients Lucia ke manager wale chhod ke',
      ids: ['CL-002', 'CL-008'], excluded: ['CL-001', 'CL-006'],
      head: /Clients tech-led by Yuki Tanabe but not managed by Lucia Fernandez \(2\):/ },
    { q: 'Lucia ke clients Yuki ke clients ke alawa',
      ids: ['CL-003', 'CL-005'], excluded: ['CL-001', 'CL-006'],
      head: /Clients managed by Lucia Fernandez but not tech-led by Yuki Tanabe \(2\):/ }
  ]) {
    const r = ask(c.q);
    assert.equal(r.ok, true, c.q);
    assert.deepEqual(r.personClients.clientIds, c.ids, c.q);
    assert.deepEqual(r.personClients.excludedIds, c.excluded, c.q);
    assert.match(r.answer, c.head, c.q);
    assert.doesNotMatch(r.answer,
      /Matched \d+ synthetic MSP record|No synthetic MSP records matched/, c.q);
  }
});

test('27) ask top-N / smallest-N / ordinal / range / role-sum footprint questions answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-footprint-rank-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-29' });

  // QA-derived from graph.json footprint facts + edges. Users desc:
  // CL-007 187, CL-002 164, CL-005 62, CL-004 43, CL-006 40,
  // CL-009 39, CL-001 21, CL-003 5, CL-008 2, CL-010 2 (total 565).
  // Manager sums: Tom Becker 187 (1 client), Kevin Nakamura 164 (1),
  // Lucia Fernandez 128 (4), Harpreet Gill 86 (4).
  // Tech-lead sums: Emily Sorensen 254 (3), Yuki Tanabe 227 (4),
  // Marcus Whitfield 43, Aisha Bello 39, Chris Petrakis 2.

  // Top 3 is a slice, not the full ranking: the 4th client
  // (CL-004, 43) must not appear at all. No tie at the cutoff.
  const top3 = ask('top 3 clients by users');
  assert.equal(top3.ok, true);
  assert.equal(top3.aggregate.exclusive, true);
  assert.equal(top3.matchedCount, 0);
  assert.match(top3.answer,
    /CL-007 · Ahmed Medical Clinic[^\d]*187[\s\S]*CL-002 · Alder Manufacturing[^\d]*164[\s\S]*CL-005 · MacLeod & Lindgren Engineering[^\d]*62/);
  assert.ok(!top3.answer.includes('CL-004'), 'top 3 must not list the 4th client');
  assert.doesNotMatch(top3.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Smallest 3 ascending: the minimum tie (CL-008 + CL-010, 2 each)
  // fits inside the slice, third is CL-003 (5); no tie at the
  // cutoff, so no expansion and CL-001 (21) stays out.
  const smallest3 = ask('smallest 3 clients by users');
  assert.equal(smallest3.aggregate.exclusive, true);
  assert.equal(smallest3.matchedCount, 0);
  assert.match(smallest3.answer,
    /CL-008 · Juniper Machining[^\d]*2[\s\S]*CL-010 · Johansson Property Management[^\d]*2[\s\S]*CL-003 · Rossi Foundation[^\d]*5/);
  assert.ok(!smallest3.answer.includes('CL-001'),
    'smallest 3 must not list the 4th-smallest client');
  assert.doesNotMatch(smallest3.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Ordinal: second largest is CL-002 (164), not the largest.
  const second = ask('second largest client by users');
  assert.equal(second.aggregate.exclusive, true);
  assert.equal(second.matchedCount, 0);
  assert.match(second.answer, /[Ss]econd largest/);
  assert.match(second.answer, /CL-002 · Alder Manufacturing[^\d]*164/);
  assert.ok(!second.answer.includes('CL-007'),
    'second largest must not headline the largest client');

  // Inclusive range 50-100: only CL-005 (62) qualifies (1 of 10);
  // neighbours CL-004 (43, below) and CL-002 (164, above) stay out.
  // (No client sits exactly on 50/100, so the bounds themselves
  // are not observable in this data.)
  const between = ask('clients with between 50 and 100 users');
  assert.equal(between.aggregate.exclusive, true);
  assert.equal(between.matchedCount, 0);
  assert.match(between.answer, /between 50 and 100 users \(1 of 10\)/);
  assert.ok(between.answer.includes('CL-005 · MacLeod & Lindgren Engineering 62'));
  for (const id of ['CL-004', 'CL-002', 'CL-007']) {
    assert.ok(!between.answer.includes(id), `between-range must not list ${id}`);
  }
  assert.doesNotMatch(between.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Range: min 2 (CL-008 + CL-010 tied), max 187 (CL-007),
  // spread 185.
  const range = ask('range of users across clients');
  assert.equal(range.aggregate.exclusive, true);
  assert.equal(range.matchedCount, 0);
  assert.match(range.answer, /CL-007 · Ahmed Medical Clinic/);
  assert.match(range.answer, /CL-008 · Juniper Machining/);
  assert.match(range.answer, /CL-010 · Johansson Property Management/);
  assert.match(range.answer, /\b187\b/);
  assert.match(range.answer, /\b185\b/);
  assert.doesNotMatch(range.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Manager ranking is by summed users, not client count: Tom
  // Becker's single client (187) beats Lucia's four (128).
  const mgrUsers = ask("which manager's clients have the most users in total?");
  assert.equal(mgrUsers.aggregate.exclusive, true);
  assert.equal(mgrUsers.matchedCount, 0);
  assert.match(mgrUsers.answer,
    /Tom Becker[^\d]*187[\s\S]*Kevin Nakamura[^\d]*164[\s\S]*Lucia Fernandez[^\d]*128[\s\S]*Harpreet Gill[^\d]*86/);
  assert.doesNotMatch(mgrUsers.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Tech-lead ranking likewise: Emily Sorensen 254 over Yuki
  // Tanabe 227, despite Yuki leading more clients (4 vs 3).
  const leadUsers = ask("which tech lead's clients have the most users in total?");
  assert.equal(leadUsers.aggregate.exclusive, true);
  assert.equal(leadUsers.matchedCount, 0);
  assert.match(leadUsers.answer,
    /Emily Sorensen[^\d]*254[\s\S]*Yuki Tanabe[^\d]*227[\s\S]*Marcus Whitfield[^\d]*43[\s\S]*Aisha Bello[^\d]*39[\s\S]*Chris Petrakis[^\d]*2/);
  assert.doesNotMatch(leadUsers.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Hinglish top-3 answers identically to the English form.
  const hinglishTop3 = ask('sabse bade 3 clients users ke hisaab se');
  assert.equal(hinglishTop3.aggregate.exclusive, true);
  assert.equal(hinglishTop3.matchedCount, 0);
  assert.equal(hinglishTop3.answer, top3.answer);

  // Guards: plain manager ranking stays by client count, plain
  // most-users headline and threshold list unchanged.
  const mgrCount = ask('who manages the most clients?');
  assert.match(mgrCount.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  const mostUsers = ask('which client has the most users?');
  assert.match(mostUsers.answer, /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);
  const threshold = ask('clients with more than 50 users');
  assert.match(threshold.answer, /Clients with more than 50 users \(3 of 10\)/);
});

test('28) ask devices-per-user ratio and each-manager/tech-lead workload answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ratio-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json footprint facts + edges. Totals:
  // 565 users, 863 devices, overall 863/565 = 1.53 devices per
  // user, 565/863 = 0.65 users per device. Per-client ratio
  // desc: CL-008 2.00, CL-010 2.00, CL-001 1.71, CL-002 1.68,
  // CL-006 1.55, CL-009 1.49, CL-007 1.45, CL-004 1.44,
  // CL-003 1.40, CL-005 1.32. Managers: Harpreet Gill 4,
  // Lucia Fernandez 4, Kevin Nakamura 1, Tom Becker 1.
  // Tech leads: Yuki Tanabe 4, Emily Sorensen 3, Aisha Bello 1,
  // Chris Petrakis 1, Marcus Whitfield 1.

  // Average ratio divides by users, never by client count:
  // the old answer led with 86.3 devices per client.
  const avg = ask('average devices per user');
  assert.equal(avg.ok, true);
  assert.equal(avg.aggregate.exclusive, true);
  assert.equal(avg.matchedCount, 0);
  assert.match(avg.answer, /Average devices per user: 1\.53 \(863 devices \/ 565 users across 10 clients\)/);
  assert.doesNotMatch(avg.answer, /86\.3/);
  assert.match(avg.answer,
    /CL-008 · Juniper Machining 2\.00[\s\S]*CL-010 · Johansson Property Management 2\.00[\s\S]*CL-005 · MacLeod & Lindgren Engineering 1\.32/);
  assert.doesNotMatch(avg.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  // Highest ratio is the tiny-client tie, not the raw device
  // leader CL-002 (276 devices but only 1.68 per user).
  const highest = ask('which client has the most devices per user?');
  assert.equal(highest.aggregate.exclusive, true);
  assert.equal(highest.matchedCount, 0);
  assert.match(highest.answer,
    /Highest devices per user: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(2\.00 devices per user each\)/);
  assert.doesNotMatch(highest.answer, /Most devices: CL-002/);

  const highestRatio = ask('which client has the highest devices per user ratio?');
  assert.equal(highestRatio.aggregate.exclusive, true);
  assert.equal(highestRatio.matchedCount, 0);
  assert.match(highestRatio.answer, /Highest devices per user: CL-008/);

  // Lowest ratio leads with CL-005 and lists ascending.
  const lowest = ask('which client has the fewest devices per user?');
  assert.equal(lowest.aggregate.exclusive, true);
  assert.equal(lowest.matchedCount, 0);
  assert.match(lowest.answer,
    /Lowest devices per user: CL-005 · MacLeod & Lindgren Engineering \(1\.32 devices per user\)/);
  assert.match(lowest.answer,
    /CL-005 · MacLeod & Lindgren Engineering 1\.32[\s\S]*CL-008 · Juniper Machining 2\.00/);

  // Inverse direction: users per device.
  const inverse = ask('users per device');
  assert.equal(inverse.aggregate.exclusive, true);
  assert.equal(inverse.matchedCount, 0);
  assert.match(inverse.answer, /Average users per device: 0\.65 \(565 users \/ 863 devices across 10 clients\)/);

  // Each-manager workload distribution, not stray record matches.
  const mgrEach = ask('how many clients does each manager handle?');
  assert.equal(mgrEach.aggregate.exclusive, true);
  assert.equal(mgrEach.matchedCount, 0);
  assert.match(mgrEach.answer,
    /Clients per manager: Harpreet Gill 4 \(CL-004 · Birchfieldline Hotel, CL-008 · Juniper Machining, CL-009 · Clearwaterline Chartered Accountants, CL-010 · Johansson Property Management\); Lucia Fernandez 4 \(CL-001 · Rossi Fabrication, CL-003 · Rossi Foundation, CL-005 · MacLeod & Lindgren Engineering, CL-006 · Westbrook Wellness Clinic\); Kevin Nakamura 1 \(CL-002 · Alder Manufacturing\); Tom Becker 1 \(CL-007 · Ahmed Medical Clinic\)/);
  assert.doesNotMatch(mgrEach.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  const mgrWorkload = ask('manager workload');
  assert.equal(mgrWorkload.aggregate.exclusive, true);
  assert.equal(mgrWorkload.matchedCount, 0);
  assert.match(mgrWorkload.answer, /Clients per manager: Harpreet Gill 4/);

  const leadEach = ask('how many clients does each tech lead handle?');
  assert.equal(leadEach.aggregate.exclusive, true);
  assert.equal(leadEach.matchedCount, 0);
  assert.match(leadEach.answer,
    /Tech leads \(5\): Yuki Tanabe 4 \(CL-001 · Rossi Fabrication, CL-002 · Alder Manufacturing, CL-006 · Westbrook Wellness Clinic, CL-008 · Juniper Machining\); Emily Sorensen 3 \(CL-003 · Rossi Foundation, CL-005 · MacLeod & Lindgren Engineering, CL-007 · Ahmed Medical Clinic\)/);
  assert.doesNotMatch(leadEach.answer,
    /Matched \d+ synthetic MSP record|No synthetic MSP records matched/);

  const leadWorkload = ask('tech lead workload');
  assert.equal(leadWorkload.aggregate.exclusive, true);
  assert.equal(leadWorkload.matchedCount, 0);
  assert.match(leadWorkload.answer, /Tech leads \(5\): Yuki Tanabe 4/);

  // Hinglish each-manager form answers with the distribution.
  const hinglish = ask('har manager ke paas kitne clients hain?');
  assert.equal(hinglish.aggregate.exclusive, true);
  assert.equal(hinglish.matchedCount, 0);
  assert.match(hinglish.answer, /Clients per manager: Harpreet Gill 4/);
  assert.match(hinglish.answer, /Lucia Fernandez 4/);

  // Guards: plain per-client average and most-devices headline
  // unchanged when no ratio is asked.
  const perClient = ask('average devices per client');
  assert.match(perClient.answer, /Average devices per client: 86\.3/);
  const mostDevices = ask('which client has the most devices?');
  assert.match(mostDevices.answer, /Most devices: CL-002 · Alder Manufacturing \(276 devices\)/);
});

test('29) ask target/person footprint share, scoped total and average answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-target-footprint-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Scoped total with no "clients" word: Seattle is CL-001 alone, 21 users.
  const seattle = ask('how many users in Seattle?');
  assert.match(seattle.answer, /Clients in Seattle, WA \(1\): CL-001/);
  assert.match(seattle.answer, /Total users across those 1 client: 21 \(CL-001 · Rossi Fabrication 21\)/);
  assert.doesNotMatch(seattle.answer, /Matched \d+ synthetic MSP record/);

  // Share of roster metric: Metro Vancouver 40+187+39+2=268 of 565 users.
  const share = ask('what percentage of total users are in Metro Vancouver?');
  assert.match(share.answer, /That is 47\.4% of all users \(268 of 565 users across 10 clients\)/);

  // Share wording, devices: Portland CL-003 has 7 of 863 devices.
  const deviceShare = ask('what share of all devices is in Portland?');
  assert.match(deviceShare.answer, /That is 0\.8% of all devices \(7 of 863 devices across 10 clients\)/);

  // Scoped average: Metro Vancouver 268 users over 4 clients.
  const avg = ask('average users per client in Metro Vancouver');
  assert.match(avg.answer, /Average users across those 4 clients: 67\.0 per client \(268 users total/);

  // Scoped devices total with "clients" present: Calgary 276+62=338.
  const calgary = ask('how many devices do clients in Calgary have?');
  assert.match(calgary.answer, /Total devices across those 2 clients: 338/);

  // Hinglish share: Seattle 21 of 565 users.
  const hinglish = ask('Seattle mein kul users ka kitna pratishat hai?');
  assert.match(hinglish.answer, /That is 3\.7% of all users \(21 of 565 users across 10 clients\)/);

  // Person share of roster: Lucia manages 128 of 565 users.
  const person = ask('what percentage of all users does Lucia manage?');
  assert.match(person.answer, /That is 22\.7% of all users \(128 of 565 users across 10 clients\)/);

  // Guards: state percentage still shares the target list, and the
  // roster average is unchanged when no target is named.
  const statePct = ask('what percentage of clients in Seattle are stale?');
  assert.match(statePct.answer, /100%, 1 of 1/);
  const rosterAvg = ask('average users per client');
  assert.match(rosterAvg.answer, /Average users per client: 56\.5/);
});

test('30) ask stack distribution, devices-vs-users, role count, both-roles and target percentage answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-distribution-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Stack distribution: ARCH-02 x3, ARCH-01/03/08 x2, ARCH-07 x1 = 10.
  const stacks = ask('how many clients use each stack pattern?');
  assert.match(stacks.answer, /Stacks \(5\):/);
  assert.match(stacks.answer, /Appliance Continuity 3 \(CL-001/);
  assert.match(stacks.answer, /Harbour Standard 2 \(CL-004/);
  assert.match(stacks.answer, /Practical Value 1 \(CL-010/);
  assert.doesNotMatch(stacks.answer, /Matched \d+ synthetic MSP record/);

  // Every client has more devices than users; none the other way.
  const more = ask('which clients have more devices than users?');
  assert.match(more.answer, /Clients with more devices than users \(10 of 10\): CL-001 · Rossi Fabrication 36 devices, 21 users/);
  assert.match(more.answer, /CL-010 · Johansson Property Management 4 devices, 2 users/);
  const fewer = ask('how many clients have fewer devices than users?');
  assert.match(fewer.answer, /Clients with fewer devices than users \(0 of 10\): none/);
  const hinglish = ask('devices users se zyada wale clients kaun se hain?');
  assert.match(hinglish.answer, /Clients with more devices than users \(10 of 10\)/);

  // Role counts lead with the distinct-holder count, not most-clients.
  const managers = ask('how many managers are there?');
  assert.match(managers.answer, /Managers \(4\): Harpreet Gill 4/);
  assert.match(managers.answer, /Lucia Fernandez 4/);
  assert.doesNotMatch(managers.answer, /Most clients: tie/);
  const leads = ask('how many tech leads are there?');
  assert.match(leads.answer, /Tech leads \(5\): Yuki Tanabe 4/);

  // Nobody is both manager and tech lead in the synthetic graph.
  const both = ask('which person is both a manager and a tech lead?');
  assert.match(both.answer, /Both manager and tech lead: nobody \(0 of 9 people\)/);
  assert.match(both.answer, /Managers \(4\):/);
  assert.match(both.answer, /Tech leads \(5\):/);
  assert.doesNotMatch(both.answer, /Matched \d+ synthetic MSP record/);

  // Plain target share of the roster: Seattle 1 of 10, Metro Van 4 of 10.
  const seattle = ask('what percentage of clients are in Seattle?');
  assert.match(seattle.answer, /Clients in Seattle, WA \(10%, 1 of 10\): CL-001/);
  const metro = ask('what percentage of clients are in Metro Vancouver?');
  assert.match(metro.answer, /\(40%, 4 of 10\)/);

  // Guards: most-common stack, manager ranking and state percentage
  // keep their existing direct answers.
  const common = ask('which stack pattern is most common?');
  assert.match(common.answer, /Most common stack archetype: Decision Record DR-ARCH-02: Appliance Continuity \(3 clients\)/);
  const ranking = ask('who manages the most clients?');
  assert.match(ranking.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  const statePct = ask('what percentage of clients in Seattle are stale?');
  assert.match(statePct.answer, /100%, 1 of 1/);
});

test('31) ask combined footprint, single-client footprint and manager-under-them answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-combined-footprint-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json: combined leader is CL-007 (187+272),
  // not CL-002 (most devices alone, 164+276); smallest is a 6 tie.
  const largest = ask('which client has the largest total footprint users plus devices?');
  assert.match(largest.answer, /Most users\+devices: CL-007 · Ahmed Medical Clinic \(459 users\+devices\)/);
  assert.match(largest.answer, /CL-002 · Alder Manufacturing 440 \(164 users \+ 276 devices\)/);
  assert.doesNotMatch(largest.answer, /Decision Record DR-ARCH-01: Harbour Standard \(patterns\)/);
  const biggest = ask('which client has the biggest footprint?');
  assert.match(biggest.answer, /Most users\+devices: CL-007 · Ahmed Medical Clinic \(459/);
  const smallest = ask('smallest footprint client');
  assert.match(smallest.answer, /Fewest users\+devices: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(6 users\+devices each\)/);

  // Combined total states both halves, with or without "combined".
  for (const q of ['what is the total number of users and devices combined?', 'total users and devices']) {
    const total = ask(q);
    assert.match(total.answer, /Total users and devices combined: 1428 \(565 users \+ 863 devices across 10 clients/, q);
  }

  // Single-client footprint: count, ratio and share answer direct.
  const count = ask('how many users does CL-001 have?');
  assert.match(count.answer, /^CL-001 · Rossi Fabrication: 21 users, 36 devices \(57 combined\)\./);
  const ratio = ask('devices per user for CL-001');
  assert.match(ratio.answer, /^CL-001 · Rossi Fabrication: 1\.71 devices per user \(36 devices, 21 users\)\./);
  assert.deepEqual(ratio.matches, []);
  const share = ask('what percentage of all devices does CL-001 have?');
  assert.match(share.answer, /36 devices, which is 4\.2% of all devices \(36 of 863 devices across 10 clients\)/);
  assert.doesNotMatch(share.answer, /Matched \d+ synthetic MSP record/);

  // Role footprint: "under them" no longer drops the aggregate;
  // devices leader (Kevin) differs from combined leader (Tom).
  const under = ask('which manager has the most devices under them?');
  assert.match(under.answer, /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)/);
  const managerFootprint = ask('which manager has the largest footprint?');
  assert.match(managerFootprint.answer, /Most users\+devices by manager: Tom Becker \(459 users\+devices total across 1 client\)/);
  const leadFootprint = ask('which tech lead has the biggest footprint?');
  assert.match(leadFootprint.answer, /Most users\+devices by tech lead: Emily Sorensen \(615 users\+devices total across 3 clients\)/);

  // Guards: ratio, metric-compare, manager-count and relation asks
  // keep their existing direct answers.
  const avgRatio = ask('average devices per user');
  assert.match(avgRatio.answer, /Average devices per user: 1\.53 \(863 devices \/ 565 users/);
  const more = ask('which clients have more devices than users?');
  assert.match(more.answer, /Clients with more devices than users \(10 of 10\)/);
  const ranking = ask('who manages the most clients?');
  assert.match(ranking.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  const manager = ask('who manages CL-001?');
  assert.match(manager.answer, /CL-001 · Rossi Fabrication is managed by Lucia Fernandez/);
});

test('32) ask group footprint, state footprint total and person support-form answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-group-footprint-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json: Metro Vancouver 268 users / 664
  // combined, ARCH-01 230 users (ahead of ARCH-02 225), Healthcare
  // 334 devices, Provincial health privacy law 227 users.
  const city = ask('which city has the most users?');
  assert.match(city.answer, /Most users by location: Metro Vancouver, BC \(268 users total across 4 clients\)/);
  assert.match(city.answer, /Calgary, AB 207/);
  assert.doesNotMatch(city.answer, /Most clients by location/);
  const footprint = ask('which location has the biggest footprint?');
  assert.match(footprint.answer, /Most users\+devices by location: Metro Vancouver, BC \(664 users\+devices total across 4 clients\)/);
  const stack = ask('which stack pattern has the most users in total?');
  assert.match(stack.answer, /Most users by stack archetype: Decision Record DR-ARCH-01: Harbour Standard \(230 users total across 2 clients\)/);
  const industry = ask('which industry has the most devices?');
  assert.match(industry.answer, /Most devices by industry: Healthcare and dental \(334 devices total across 2 clients\)/);
  const compliance = ask('which compliance framework has the most users?');
  assert.match(compliance.answer, /Most users by compliance framework: Provincial health privacy law \(227 users total across 2 clients\)/);
  const fewest = ask('which city has the fewest users?');
  assert.match(fewest.answer, /Fewest users by location: Portland, OR \(5 users total across 1 client\)/);
  const hinglish = ask('sabse zyada users kis sheher mein hain?');
  assert.match(hinglish.answer, /Most users by location: Metro Vancouver, BC \(268 users/);

  // State footprint totals: all 10 records stale in the 30d window,
  // none fresh, so stale sums are the roster sums and fresh is 0.
  const staleUsers = ask('total users of stale clients');
  assert.match(staleUsers.answer, /Total users across stale clients: 565 users total across 10 clients/);
  assert.doesNotMatch(staleUsers.answer, /Stale records \(10, oldest first\)/);
  const staleDevices = ask('how many devices do stale clients have?');
  assert.match(staleDevices.answer, /Total devices across stale clients: 863 devices total across 10 clients/);
  const freshUsers = ask('total users of fresh clients');
  assert.match(freshUsers.answer, /Total users across fresh clients: 0 users \(no fresh clients\)/);

  // Person support-form: no role/client word, still her totals.
  const support = ask('how many users and devices in total does Lucia support?');
  assert.match(support.answer, /Lucia Fernandez manages 4 clients/);
  assert.match(support.answer, /Total users across those 4 clients: 128/);
  assert.match(support.answer, /Total devices across those 4 clients: 187/);

  // Guards: bare group list and client-count ranking unchanged.
  const list = ask('list locations');
  assert.match(list.answer, /Locations \(5\): Metro Vancouver, BC 4/);
  const clients = ask('which city has the most clients?');
  assert.match(clients.answer, /Most clients by location: Metro Vancouver, BC \(4\)/);
  const total = ask('total users');
  assert.match(total.answer, /Total users: 565 users total across 10 clients/);
});

test('33) ask distinct counts, sorted roster, per-role averages, distribution and client rank answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-distinct-sorted-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json edges: 5 LOCATED_IN targets,
  // 7 IN_INDUSTRY targets (Manufacturing 3, Healthcare 2, rest 1).
  const cities = ask('how many unique cities do we have clients in?');
  assert.match(cities.answer, /Unique locations: 5/);
  assert.match(cities.answer, /Locations \(5\): Metro Vancouver, BC 4/);
  const industries = ask('how many distinct industries are represented?');
  assert.match(industries.answer, /Unique industries: 7/);
  assert.match(industries.answer, /Manufacturing and distribution 3/);
  const distribution = ask('distribution of clients by industry');
  assert.match(distribution.answer, /Distribution of clients by industry/);
  assert.match(distribution.answer, /Industries \(7\)/);
  assert.match(distribution.answer, /Healthcare and dental 2/);

  // Alphabetical by client name: Ahmed first, Westbrook last.
  const alpha = ask('list clients alphabetically');
  assert.match(alpha.answer, /Clients alphabetically \(10\): CL-007 · Ahmed Medical Clinic; CL-002 · Alder Manufacturing/);
  assert.match(alpha.answer, /CL-006 · Westbrook Wellness Clinic\./);
  const byName = ask('sort clients by name');
  assert.match(byName.answer, /Clients alphabetically \(10\): CL-007 · Ahmed Medical Clinic/);

  // Sorted by footprint: CL-007 187 users first descending,
  // tied 2-user clients first ascending.
  const desc = ask('sort clients by users descending');
  assert.match(desc.answer, /Clients sorted by users descending \(10\): CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164/);
  const asc = ask('sort clients by users ascending');
  assert.match(asc.answer, /Clients sorted by users ascending \(10\): CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2/);

  // Per-role averages: 10 clients / 4 managers = 2.5 (median of
  // 4,4,1,1 is 2.5); 10 / 5 tech leads = 2 (median of 4,3,1,1,1 is 1).
  const avgManager = ask('what is the average number of clients per manager?');
  assert.match(avgManager.answer, /Average clients per manager: 2\.5 \(10 clients across 4 managers, median 2\.5\)/);
  const medianManager = ask('what is the median number of clients per manager?');
  assert.match(medianManager.answer, /Median clients per manager: 2\.5 \(10 clients across 4 managers, average 2\.5\)/);
  const avgLead = ask('average clients per tech lead');
  assert.match(avgLead.answer, /Average clients per tech lead: 2 \(10 clients across 5 tech leads, median 1\)/);

  // Client facts sum to 44 across 10 clients (median 4).
  const avgFacts = ask('average facts per client');
  assert.match(avgFacts.answer, /Average facts per client: 4\.4 \(44 facts total across 10 clients, median 4\)/);

  // CL-001 has 21 users; six clients have more, so rank 7 of 10.
  const rank = ask('what is CL-001 rank by users?');
  assert.match(rank.answer, /CL-001 · Rossi Fabrication ranks 7th of 10 clients by users \(21 users\)/);

  // Guards: existing ranking/list answers unchanged.
  const most = ask('who manages the most clients?');
  assert.match(most.answer, /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  const list = ask('list all clients');
  assert.match(list.answer, /Clients \(10\): CL-001 · Rossi Fabrication/);
  const mostUsers = ask('which client has the most users?');
  assert.match(mostUsers.answer, /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);
});

test('34) ask above/below average-median, largest-smallest difference and per-city account totals answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-benchmark-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json footprints: users total 565,
  // average 56.5, median 39.5; devices total 863, average 86.3.
  const aboveUsers = ask('which clients have more users than the average?');
  assert.equal(aboveUsers.aggregate.exclusive, true);
  assert.match(aboveUsers.answer, /Clients above average in users \(3 of 10, average 56\.5 users per client\): CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164; CL-005 · MacLeod & Lindgren Engineering 62\./);
  const aboveDevices = ask('how many clients are above average in devices?');
  assert.match(aboveDevices.answer, /Clients above average in devices \(2 of 10, average 86\.3 devices per client\): CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272\./);
  const belowUsers = ask('which clients are below average in users?');
  assert.match(belowUsers.answer, /Clients below average in users \(7 of 10, average 56\.5 users per client\): CL-004 · Birchfieldline Hotel 43;/);
  assert.doesNotMatch(belowUsers.answer, /CL-005 · MacLeod/);
  const belowMedian = ask('clients with fewer users than the median');
  assert.match(belowMedian.answer, /Clients below the median in users \(5 of 10, median 39\.5 users per client\): CL-009 · Clearwaterline Chartered Accountants 39;/);
  const hinglishAbove = ask('average se zyada users wale clients kaun se hain?');
  assert.match(hinglishAbove.answer, /Clients above average in users \(3 of 10/);
  const hinglishBelow = ask('ausat se kam devices wale clients');
  assert.match(hinglishBelow.answer, /Clients below average in devices \(8 of 10, average 86\.3 devices per client\): CL-005 · MacLeod & Lindgren Engineering 82;/);

  // Largest-smallest gap: users 187 - 2 = 185 (smallest tied),
  // devices 276 - 4 = 272 (largest is CL-002, not CL-007).
  const diffUsers = ask('what is the difference between the largest and smallest client by users?');
  assert.match(diffUsers.answer, /Difference between the largest and smallest client by users: 185 users \(largest CL-007 · Ahmed Medical Clinic 187, smallest CL-008 · Juniper Machining and CL-010 · Johansson Property Management 2 each\)/);
  const diffDevices = ask('difference in devices between biggest and smallest client');
  assert.match(diffDevices.answer, /Difference between the largest and smallest client by devices: 272 devices \(largest CL-002 · Alder Manufacturing 276,/);
  const hinglishDiff = ask('sabse bade aur sabse chhote client mein kitna farak hai users mein?');
  assert.match(hinglishDiff.answer, /Difference between the largest and smallest client by users: 185 users/);

  // Per-city totals reconcile to 565 users: Metro Vancouver 268,
  // Calgary 207, Fraser Valley 64, Seattle 21, Portland 5.
  const cityUsers = ask('how many users does each city account for?');
  assert.match(cityUsers.answer, /Locations by total users: Metro Vancouver, BC 268 \(/);
  assert.match(cityUsers.answer, /Calgary, AB 207 \(/);
  assert.match(cityUsers.answer, /Portland, OR 5 \(/);

  // Guards: plain average/median/range/most answers unchanged.
  assert.match(ask('average users per client').answer, /Average users per client: 56\.5/);
  assert.match(ask('what is the median number of users per client?').answer, /Median users per client: 39\.5/);
  assert.match(ask('range of users across clients').answer, /Users range: 2 to 187 users \(spread 185\)/);
  assert.match(ask('which client has the most users?').answer, /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);
});

test('35) ask exact-match, ordinal city, largest share and overall ratio answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-exact-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json footprints: exactly 2 users and
  // exactly 4 devices are both CL-008 + CL-010; exactly 62
  // devices is CL-004 + CL-006; exactly 40 users is CL-006 only.
  const exactUsers = ask('how many clients have exactly 2 users?');
  assert.equal(exactUsers.aggregate.exclusive, true);
  assert.match(exactUsers.answer, /Clients with exactly 2 users \(2 of 10\): CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2\./);
  assert.match(ask('which clients have exactly 62 devices?').answer,
    /Clients with exactly 62 devices \(2 of 10\): CL-004 · Birchfieldline Hotel 62; CL-006 · Westbrook Wellness Clinic 62\./);
  assert.match(ask('clients with exactly 40 users').answer,
    /Clients with exactly 40 users \(1 of 10\): CL-006 · Westbrook Wellness Clinic 40\./);
  assert.match(ask('bilkul 4 devices wale clients kaun se hain?').answer,
    /Clients with exactly 4 devices \(2 of 10\): CL-008 · Juniper Machining 4; CL-010 · Johansson Property Management 4\./);
  assert.match(ask('how many clients have exactly 100 users?').answer,
    /Clients with exactly 100 users \(0 of 10\): none\./);

  // City totals: users Metro Vancouver 268, Calgary 207 (2nd),
  // Fraser Valley 64, Seattle 21, Portland 5; devices Calgary
  // 338 is also 2nd behind Metro Vancouver 396.
  assert.match(ask('what is the second largest city by total users?').answer,
    /Second largest location by total users: Calgary, AB \(207 users total across 2 clients, rank 2 of 5 locations\)/);
  assert.match(ask('dusra sabse bada sheher users ke hisaab se kaun sa hai?').answer,
    /Second largest location by total users: Calgary, AB \(207 users/);
  assert.match(ask('second largest city by devices').answer,
    /Second largest location by total devices: Calgary, AB \(338 devices total across 2 clients, rank 2 of 5 locations\)/);

  // Largest by devices CL-002 276 of 863 = 32.0%; largest by
  // users CL-007 187 of 565 = 33.1% (different clients).
  assert.match(ask('what share of devices does the largest client hold?').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing holds 276 of 863 devices \(32\.0% of all devices, across 10 clients\)/);
  assert.match(ask('sabse bade client ke paas kul devices ka kitna hissa hai?').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing holds 276 of 863 devices \(32\.0%/);
  assert.match(ask('what percentage of all users does the biggest client hold?').answer,
    /Largest client by users: CL-007 · Ahmed Medical Clinic holds 187 of 565 users \(33\.1% of all users, across 10 clients\)/);

  // Overall ratio 863 devices / 565 users = 1.53, not the
  // combined 1428 total.
  const ratio = ask('what is the ratio of total devices to total users?');
  assert.match(ratio.answer, /Average devices per user: 1\.53 \(863 devices \/ 565 users across 10 clients\)/);
  assert.doesNotMatch(ratio.answer, /Total users and devices combined/);
  assert.match(ask('kul devices aur kul users ka ratio kya hai?').answer,
    /Average devices per user: 1\.53/);

  // Guards: combined total, most-city and most-client unchanged.
  assert.match(ask('total users and devices combined').answer,
    /Total users and devices combined: 1428/);
  assert.match(ask('which city has the most users?').answer,
    /Most users by location: Metro Vancouver, BC \(268 users/);
  assert.match(ask('which client has the most devices?').answer,
    /Most devices: CL-002 · Alder Manufacturing \(276 devices\)/);
});

test('36) ask top-N combined share, twice-compare, closest-to-average and combined places answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-slice-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived: top 3 by users CL-007 187 + CL-002 164 + CL-005
  // 62 = 413 of 565 = 73.1%; smallest 3 = 2 + 2 + 5 = 9 = 1.6%.
  assert.match(ask('what share of total users do the top 3 clients hold together?').answer,
    /Top 3 clients by users: CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164; CL-005 · MacLeod & Lindgren Engineering 62\. Combined: 413 of 565 users \(73\.1% of all users\)\./);
  assert.match(ask('sabse bade 3 clients ke paas kul users ka kitna hissa hai?').answer,
    /Combined: 413 of 565 users \(73\.1%/);
  assert.match(ask('how many users do the smallest 3 clients have together?').answer,
    /Smallest 3 clients by users: CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2; CL-003 · Rossi Foundation 5\. Combined: 9 of 565 users \(1\.6% of all users\)\./);

  // No client has devices over 2x users; CL-008/CL-010 sit
  // exactly at 2x (2 users, 4 devices), not over.
  assert.match(ask('which clients have more than twice as many devices as users?').answer,
    /Clients with more than twice as many devices as users \(0 of 10\): none\./);
  assert.match(ask('kin clients ke devices users ke dugne se zyada hain?').answer,
    /more than twice as many devices as users \(0 of 10\): none\./);

  // Average devices 86.3; closest CL-005 at 82, 4.3 below.
  assert.match(ask('which client has devices closest to the average?').answer,
    /Closest to the average in devices \(average 86\.3 devices per client\): CL-005 · MacLeod & Lindgren Engineering 82 \(4\.3 below the average, across 10 clients\)\./);
  assert.match(ask('average ke sabse kareeb devices wala client kaun sa hai?').answer,
    /Closest to the average in devices \(average 86\.3/);

  // Combined places union: Calgary CL-002 164 + CL-004 43 and
  // Seattle CL-001 21 = 3 clients, 228 users. Bare "and" keeps
  // the intersection convention.
  assert.match(ask('what is the combined users of clients in Calgary and Seattle?').answer,
    /Clients in Seattle, WA or in Calgary, AB \(3\): CL-001 · Rossi Fabrication; CL-002 · Alder Manufacturing; CL-004 · Birchfieldline Hotel\. Total users across those 3 clients: 228/);
  assert.match(ask('which clients are in Seattle and Portland?').answer,
    /Clients in Seattle, WA and in Portland, OR \(0\): none\./);

  // Guards: largest-share and most-client unchanged.
  assert.match(ask('what share of devices does the largest client hold?').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing holds 276 of 863 devices \(32\.0%/);
  assert.match(ask('which client has the most users?').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);
});

test('37) ask Hinglish between-range, pair difference, place fraction and place-vs-place answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-pair-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived: 40-100 users inclusive = CL-005 62, CL-004 43,
  // CL-006 40 (boundary included, CL-009 39 excluded). The
  // Hinglish "se ... ke beech" form answered a generic ranking.
  assert.match(ask('40 se 100 users ke beech wale clients kaun se hain?').answer,
    /Clients with between 40 and 100 users \(3 of 10\): CL-005 · MacLeod & Lindgren Engineering 62; CL-004 · Birchfieldline Hotel 43; CL-006 · Westbrook Wellness Clinic 40\./);
  assert.match(ask('which clients have between 40 and 100 users?').answer,
    /Clients with between 40 and 100 users \(3 of 10\)/);

  // Pair difference: CL-007 187 vs CL-002 164 users = 23 more;
  // devices 272 vs 276 = 4 fewer. Before, only side-by-side lines.
  assert.match(ask('how many more users does CL-007 have than CL-002?').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002 · Alder Manufacturing \(187 vs 164 users\)\. Comparing CL-007 vs CL-002:/);
  assert.match(ask('CL-007 ke paas CL-002 se kitne zyada users hain?').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002/);
  assert.match(ask('how many fewer devices does CL-007 have than CL-002?').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 fewer devices than CL-002 · Alder Manufacturing \(272 vs 276 devices\)\./);

  // Place fraction: Seattle devices 36 of 863 = 4.2%; Calgary
  // users 207 of 565 = 36.6%. Before, only the raw total.
  assert.match(ask('what fraction of total devices do Seattle clients hold?').answer,
    /That is 4\.2% of all devices \(36 of 863 devices across 10 clients\)/);
  assert.match(ask('what fraction of total users do Calgary clients hold?').answer,
    /That is 36\.6% of all users \(207 of 565 users across 10 clients\)/);

  // Place vs place: Seattle 21 vs Calgary 207 users, gap 186.
  // Before, the targets ANDed to the empty intersection (0).
  assert.match(ask('total users in Seattle vs Calgary, what is the difference?').answer,
    /^Total users: Seattle, WA 21 \(1 client: CL-001 · Rossi Fabrication 21\), Calgary, AB 207 \(2 clients: CL-002 · Alder Manufacturing 164; CL-004 · Birchfieldline Hotel 43\)\. Difference: Calgary, AB has 186 more users than Seattle, WA \(207 vs 21\)\./);
  assert.match(ask('Seattle aur Calgary ke users mein kitna farak hai?').answer,
    /Difference: Calgary, AB has 186 more users than Seattle, WA \(207 vs 21\)/);

  // Guards: combined places union, bare-and intersection, plain
  // compare and largest-smallest difference unchanged.
  assert.match(ask('what is the combined users of clients in Calgary and Seattle?').answer,
    /Total users across those 3 clients: 228/);
  assert.match(ask('which clients are in Seattle and Portland?').answer,
    /Clients in Seattle, WA and in Portland, OR \(0\): none\./);
  assert.match(ask('compare CL-001 and CL-003').answer,
    /^Comparing CL-001 vs CL-003:/);
  assert.match(ask('difference between the largest and smallest client by users?').answer,
    /Difference between the largest and smallest client by users: 185 users/);
});

test('38) ask negated role noun, region clients and used-pattern answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-region-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived: Lucia manages CL-001/003/005/006; tech leads are
  // Yuki, Emily, Emily, Yuki. The role-noun negation forms used to
  // answer the exact opposite set (CL-001 + CL-006).
  assert.match(ask('clients managed by Lucia but tech lead is not Yuki').answer,
    /^Clients managed by Lucia Fernandez but not tech-led by Yuki Tanabe \(2\): CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering\./);
  assert.match(ask('Lucia ke clients jinke tech lead Yuki nahi hain').answer,
    /^Clients managed by Lucia Fernandez but not tech-led by Yuki Tanabe \(2\): CL-003/);
  assert.match(ask('Yuki ke clients jinke manager Lucia nahi hain').answer,
    /^Clients tech-led by Yuki Tanabe but not managed by Lucia Fernandez \(2\): CL-002 · Alder Manufacturing; CL-008 · Juniper Machining\./);

  // Region clients: BC = Fraser Valley + Metro Vancouver (6),
  // Canada adds Calgary (8 of 10 = 80%), US = Seattle + Portland
  // (2). Before, the BC PIPA topic card or a no-match answered.
  assert.match(ask('clients in BC').answer,
    /^Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) \(6\): CL-005 · MacLeod & Lindgren Engineering; CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic; CL-008 · Juniper Machining; CL-009 · Clearwaterline Chartered Accountants; CL-010 · Johansson Property Management\./);
  assert.match(ask('BC mein kitne clients hain?').answer,
    /^Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) \(6\):/);
  assert.match(ask('what percentage of clients are in Canada?').answer,
    /^Clients in Canada \(Calgary, AB; Fraser Valley, BC; Metro Vancouver, BC\) \(80%, 8 of 10\):/);
  assert.match(ask('clients in the US').answer,
    /^Clients in the US \(Portland, OR; Seattle, WA\) \(2\): CL-001 · Rossi Fabrication; CL-003 · Rossi Foundation\./);
  assert.match(ask('clients not in Canada').answer,
    /^Clients not in Canada \(Calgary, AB; Fraser Valley, BC; Metro Vancouver, BC\) \(2\): CL-001 · Rossi Fabrication; CL-003 · Rossi Foundation\./);
  // BC footprint: 62+40+187+2+39+2 = 332 users.
  assert.match(ask('total users in BC').answer,
    /Total users across those 6 clients: 332 \(/);

  // Used-pattern ranking: ARCH-02 runs 3 clients, the rest 2/2/2/1.
  // Before, "used" fell out of the aggregate vocabulary and a
  // single decision-record card answered.
  assert.match(ask('which pattern is used by the most clients?').answer,
    /Most clients by stack archetype: Decision Record DR-ARCH-02: Appliance Continuity \(3\)\./);

  // Guards: intersection, roster complement, named place and
  // pronoun "us" readings unchanged.
  assert.match(ask('clients managed by Lucia and tech-led by Yuki').answer,
    /^Clients managed by Lucia Fernandez and tech-led by Yuki Tanabe \(2\): CL-001 · Rossi Fabrication; CL-006 · Westbrook Wellness Clinic\./);
  assert.match(ask('clients not managed by Lucia').answer,
    /^Clients not managed by Lucia Fernandez \(6 of 10\):/);
  assert.match(ask('clients in Seattle').answer,
    /^Clients in Seattle, WA \(1\): CL-001 · Rossi Fabrication\./);
  assert.doesNotMatch(ask('show us clients').answer,
    /Clients in the US/);
});

test('39) ask province distribution, top-N belong share, last-verified and edge-client role answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-province-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json LOCATED_IN edges: BC 6, AB 2,
  // OR 1, WA 1. Before, "state" matched the real-estate topic
  // and "province" matched one stray record.
  assert.match(ask('how many clients are in each province?').answer,
    /Provinces\/states \(4\): BC 6 \(CL-005 · MacLeod & Lindgren Engineering, CL-006 · Westbrook Wellness Clinic, CL-007 · Ahmed Medical Clinic, CL-008 · Juniper Machining, CL-009 · Clearwaterline Chartered Accountants, CL-010 · Johansson Property Management\); AB 2 \(CL-002 · Alder Manufacturing, CL-004 · Birchfieldline Hotel\); OR 1 \(CL-003 · Rossi Foundation\); WA 1 \(CL-001 · Rossi Fabrication\)\./);
  assert.match(ask('how many clients are in each state?').answer,
    /Provinces\/states \(4\): BC 6/);
  assert.match(ask('har province mein kitne clients hain?').answer,
    /Provinces\/states \(4\): BC 6/);
  assert.match(ask('har prant mein kitne clients hain?').answer,
    /Provinces\/states \(4\): BC 6/);
  // BC footprint: 62+40+187+2+39+2 = 332 users across 6 clients.
  assert.match(ask('which province has the most users?').answer,
    /Most users by province\/state: BC \(332 users total across 6 clients\)\./);

  // Top-N belong share: top 3 by users 187+164+62 = 413 of 565
  // (73.1%); by devices 276+272+82 = 630 of 863 (73.0%).
  // Before, "belong" fell out of the aggregate vocabulary and a
  // decision-record card answered.
  assert.match(ask('what percentage of users belong to the top 3 clients?').answer,
    /Top 3 clients by users: CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164; CL-005 · MacLeod & Lindgren Engineering 62\. Combined: 413 of 565 users \(73\.1% of all users\)\./);
  assert.match(ask('what percentage of devices belong to the top 3 clients?').answer,
    /Combined: 630 of 863 devices \(73\.0% of all devices\)\./);

  // Last verified: every client shares 2026-11-24 (36d before
  // 2026-12-30), so most-recent and longest-ago are the same
  // set; the answer must say so, not name one newest record.
  assert.match(ask('when was each client last verified?').answer,
    /Last verified: every dated client was last verified on the same date, 2026-11-24 \(36d ago, 10 of 10 clients\)/);
  assert.match(ask('which clients were verified most recently?').answer,
    /most recently and longest ago are the same set\. Last verified by client: CL-001 · Rossi Fabrication 2026-11-24 \(36d ago\);/);
  assert.match(ask('which client was verified longest ago?').answer,
    /Last verified: every dated client was last verified on the same date, 2026-11-24/);

  // Edge-client role: largest by users CL-007 (manager Tom
  // Becker, tech lead Emily Sorensen); largest by devices
  // CL-002 (Kevin Nakamura / Yuki Tanabe); smallest ties
  // CL-008 + CL-010 (both Harpreet Gill). Before, role-footprint
  // totals answered a different question.
  assert.match(ask('who manages the largest client?').answer,
    /Largest client by users: CL-007 · Ahmed Medical Clinic \(187 users; manager: Tom Becker; tech lead: Emily Sorensen\)\./);
  assert.match(ask('who is the tech lead for the largest client?').answer,
    /Largest client by users: CL-007 · Ahmed Medical Clinic \(187 users; manager: Tom Becker; tech lead: Emily Sorensen\)\./);
  assert.match(ask('sabse bade client ka manager kaun hai?').answer,
    /Largest client by users: CL-007 · Ahmed Medical Clinic \(187 users; manager: Tom Becker;/);
  assert.match(ask('largest client by devices manager').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing \(276 devices; manager: Kevin Nakamura; tech lead: Yuki Tanabe\)\./);
  assert.match(ask('who manages the smallest client?').answer,
    /Smallest client by users: CL-008 · Juniper Machining \(2 users; manager: Harpreet Gill; tech lead: Yuki Tanabe\); CL-010 · Johansson Property Management \(2 users; manager: Harpreet Gill; tech lead: Chris Petrakis\)\./);

  // Guards: role-footprint totals, location groups and the
  // oldest-record reading unchanged.
  assert.match(ask('which manager handles the most total users?').answer,
    /Most users by manager: Tom Becker \(187 users total across 1 client\)\./);
  assert.match(ask('which city has the most clients?').answer,
    /Most clients by location: Metro Vancouver, BC \(4\)\./);
  assert.match(ask('oldest verified client').answer,
    /Oldest record: CL-001 · Rossi Fabrication \(36d since 2026-11-24/);
});

test('ask role pair, verified window, documentation, region compare and connected path answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-pair-window-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Shared tech lead: "two" fell out of the aggregate vocabulary
  // and a systems node card answered. Yuki 4, Emily 3.
  assert.match(ask('do any two clients share the same tech lead?').answer,
    /Clients sharing a tech lead: Yuki Tanabe \(4\): CL-001 · Rossi Fabrication, CL-002 · Alder Manufacturing, CL-006 · Westbrook Wellness Clinic, CL-008 · Juniper Machining; Emily Sorensen \(3\)/);

  // Manager + tech-lead pairings: Lucia+Emily and Lucia+Yuki tie
  // at 2 clients each; before, a person card answered.
  assert.match(ask('which manager and tech lead pair work together most?').answer,
    /Most clients together: tie between Lucia Fernandez \+ Emily Sorensen and Lucia Fernandez \+ Yuki Tanabe \(2 each\)\. Manager \+ tech lead pairs \(8\):/);

  // Verified window: every client last verified 2026-11-24, 36d
  // before 2026-12-30, so last-30 is 0 and last-60 is all 10.
  assert.match(ask('how many clients were verified in the last 30 days?').answer,
    /Verified in the last 30 days: 0 of 10 clients\. 10 not verified in that window \(oldest verified 2026-11-24, 36d ago\)\./);
  assert.match(ask('clients verified in last 60 days').answer,
    /Verified in the last 60 days: 10 of 10 clients: CL-001 · Rossi Fabrication 2026-11-24 \(36d ago\)/);
  assert.match(ask('clients verified before November 2026').answer,
    /Verified before November 2026: 0 of 10 clients\./);
  assert.match(ask('clients verified in November 2026').answer,
    /Verified in November 2026: 10 of 10 clients:/);

  // Hyphenated ratio: CL-008 and CL-010 tie at 2.00 devices/user.
  assert.match(ask('which client has the highest devices-to-users ratio?').answer,
    /Highest devices per user: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(2\.00 devices per user each\)\./);

  // Documentation wording routes to the missing/incomplete queue.
  assert.match(ask('what is missing in the documentation?').answer,
    /Missing information \(7 records, oldest first\): CL-001 · Rossi Fabrication on lastVerified;/);
  assert.match(ask('clients with incomplete documentation').answer,
    /Incomplete records \(7, oldest first\):/);

  // Person degree: Harpreet, Lucia and Yuki tie at 5 relations.
  assert.match(ask('which person appears in most relations?').answer,
    /Most connections: tie between Harpreet Gill and Lucia Fernandez and Yuki Tanabe \(5 each\)\. Connections per person: Harpreet Gill 5; Lucia Fernandez 5; Yuki Tanabe 5;/);

  // Region compare: BC 332 users / 6 = 55.3 avg, Alberta 207 / 2
  // = 103.5; Canada 820 devices vs USA 43. The target union list
  // answered before.
  assert.match(ask('average users in BC vs Alberta').answer,
    /Alberta has more average users than BC \(103\.5 vs 55\.3\)\. BC: average 55\.3 users per client \(332 users across 6 clients:/);
  assert.match(ask('compare total devices in Canada and USA').answer,
    /Canada has more total devices than USA \(820 vs 43\)\. Canada: 820 devices across 8 clients/);

  // Neighbours wording and connected/path yes-no with shared
  // neighbours (CL-001/CL-005 share provider + Lucia).
  assert.match(ask('neighbours of Alder Manufacturing').answer,
    /CL-002 · Alder Manufacturing connections \(6\):/);
  assert.match(ask('are CL-001 and CL-005 connected?').answer,
    /No direct edge between CL-001 and CL-005, but they connect through 2 shared neighbours: Aldercrest Technology Group, Lucia Fernandez\./);
  assert.match(ask('path between CL-001 and CL-002').answer,
    /No direct edge between CL-001 and CL-002, but they connect through 4 shared neighbours:/);

  // Guards: plain target list and Canada share unchanged.
  assert.match(ask('clients in BC').answer,
    /Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) \(6\):/);
  assert.match(ask('what percentage of clients are in Canada?').answer,
    /Clients in Canada .*\(80%, 8 of 10\):/);
});

test('40) ask difference-threshold, exclusion total, top-N city share and person-vs-person footprint answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-diff-threshold-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived gaps (devices-users): CL-002 +112, CL-007 +85,
  // CL-006 +22, CL-005 +20. Before, the plain more-than list
  // answered and the threshold was ignored.
  assert.match(ask('which clients have at least 50 more devices than users?').answer,
    /Clients with at least 50 more devices than users \(2 of 10\): CL-002 · Alder Manufacturing 276 devices, 164 users \(112 more devices\); CL-007 · Ahmed Medical Clinic 272 devices, 187 users \(85 more devices\)\./);
  assert.match(ask('kis client ke devices users se kam se kam 50 zyada hain?').answer,
    /Clients with at least 50 more devices than users \(2 of 10\): CL-002/);
  // Boundary: at least 20 keeps CL-005 (+20 exactly); more
  // than 20 drops it.
  assert.match(ask('which clients have at least 20 more devices than users?').answer,
    /Clients with at least 20 more devices than users \(4 of 10\)/);
  assert.match(ask('which clients have more than 20 more devices than users?').answer,
    /Clients with more than 20 more devices than users \(3 of 10\)/);

  // Exclusion totals: 565-187=378 users, 863-276=587 devices.
  // Before, the named client's own card answered.
  assert.match(ask('what is the total users excluding CL-007?').answer,
    /Total users excluding CL-007 · Ahmed Medical Clinic: 378 users across the remaining 9 of 10 clients \(565 users total minus 187 excluded\)\./);
  assert.match(ask('CL-007 ko chhod kar total users kitne hain?').answer,
    /Total users excluding CL-007 · Ahmed Medical Clinic: 378 users/);
  assert.match(ask('total devices excluding CL-002').answer,
    /Total devices excluding CL-002 · Alder Manufacturing: 587 devices/);

  // Top-2 cities by users: Metro Vancouver 268 + Calgary 207
  // = 475 of 565 (84.1%). Before, only the per-city list.
  assert.match(ask('what share of total users do the top 2 cities hold?').answer,
    /Top 2 locations by users \(Metro Vancouver, BC 268; Calgary, AB 207\) hold 475 of 565 users combined \(84\.1% of all users\)\./);

  // Person-vs-person: Lucia managed 128 users, Yuki tech-led
  // 227, gap 99. Before, only Lucia's total answered.
  assert.match(ask('how many users do Lucia Fernandez clients have combined compared to Yuki Tanabe clients?').answer,
    /Yuki Tanabe holds 99 more users than Lucia Fernandez \(227 vs 128\)\. Clients managed by Lucia Fernandez: 128 users across 4 clients .* Clients tech-led by Yuki Tanabe: 227 users across 4 clients/);

  // Guards: plain metric compare and single-person total
  // unchanged.
  assert.match(ask('which clients have more devices than users?').answer,
    /Clients with more devices than users \(10 of 10\)/);
  assert.match(ask('how many users do Lucia Fernandez clients have in total?').answer,
    /128/);
});

test('41) ask range max-minus-min, most-common city, Hinglish verified month, no-tech-lead and half-quadrant answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-range-mode-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived range: users 2 (CL-008/CL-010) to 187 (CL-007),
  // spread 185. Before, max/min/minus fell out of the aggregate
  // vocabulary into a decision-record card.
  assert.match(ask('what is the range of users across clients, max minus min?').answer,
    /Users range: 2 to 187 users \(spread 185\), smallest CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(2 each\), largest CL-007 · Ahmed Medical Clinic \(187\)/);
  assert.match(ask('users ka range kitna hai, sabse zyada minus sabse kam?').answer,
    /Users range: 2 to 187 users \(spread 185\)/);
  assert.match(ask('range of devices, max minus min').answer,
    /Devices range: 4 to 276 devices \(spread 272\)/);

  // Most common city: Metro Vancouver, BC with 4 clients.
  // Before, "among" / Hinglish "aam" fell out of the vocabulary.
  assert.match(ask('which city is most common among clients?').answer,
    /Most common location: Metro Vancouver, BC \(4 clients\)\./);
  assert.match(ask('sabse aam sheher kaun sa hai clients mein?').answer,
    /Most common location: Metro Vancouver, BC \(4 clients\)\./);

  // Hinglish month-first verified ask: December 2026 = 0 of 10,
  // November 2026 = 10 of 10. Before, a generic matched list.
  assert.match(ask('December 2026 mein kitne clients verify hue?').answer,
    /Verified in December 2026: 0 of 10 clients\./);
  assert.match(ask('November 2026 mein kitne clients verify hue?').answer,
    /Verified in November 2026: 10 of 10 clients/);

  // Coverage: every client has a tech lead and a manager.
  // Before, "assigned" fell out of the vocabulary.
  assert.match(ask('how many clients have no tech lead assigned?').answer,
    /Every client has a tech lead \(10 of 10\); no client is without a tech lead\./);
  assert.match(ask('how many clients have no manager assigned?').answer,
    /Every client has a manager \(10 of 10\); no client is without a manager\./);

  // Half-quadrant: median users 39.5, median devices 60, the
  // intersection is empty both ways. Before, a topic card.
  assert.match(ask('which clients are in the top half by users but bottom half by devices?').answer,
    /Clients in the top half by users but bottom half by devices \(0 of 10, median users 39\.5, median devices 60\): none\./);
  assert.match(ask('which clients are in the bottom half by users but top half by devices?').answer,
    /Clients in the bottom half by users but top half by devices \(0 of 10, median users 39\.5, median devices 60\): none\./);

  // Guards: plain range, verification queue and most-users
  // headline unchanged.
  assert.match(ask('range of users').answer, /Users range: 2 to 187 users/);
  assert.match(ask('which records need verification?').answer,
    /Needs verification \(10, oldest first\)/);
  assert.match(ask('which client has the most users?').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);
});

test('42) ask distribution stats, ordinal most-common city and city ratio answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-stats-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json: users sorted [2,2,5,21,39,40,43,
  // 62,164,187] mean 56.5, population SD 62.6, sample SD 66.0,
  // variance 3923.1; devices mean 86.3, SD 97.4. Before,
  // "deviation" fell out of the vocabulary and a stack
  // decision-record card answered a statistics question.
  assert.match(ask('what is the standard deviation of users across clients?').answer,
    /Standard deviation of users across clients: 62\.6 users \(population, mean 56\.5, variance 3923\.1, across 10 clients; sample standard deviation 66\.0\)\./);
  assert.match(ask('users ka standard deviation kitna hai?').answer,
    /Standard deviation of users across clients: 62\.6 users/);
  assert.match(ask('standard deviation of devices?').answer,
    /Standard deviation of devices across clients: 97\.4 devices \(population, mean 86\.3, variance 9483\.6, across 10 clients; sample standard deviation 102\.7\)\./);
  assert.match(ask('variance of users?').answer,
    /Variance of users across clients: 3923\.1 \(population, mean 56\.5, standard deviation 62\.6 users, across 10 clients\)\./);

  // Percentiles (linear interpolation): 90th users 166.3, 25th
  // users 9.0, 75th devices 77.0. Before, a generic matched list.
  assert.match(ask('what is the 90th percentile of users?').answer,
    /90th percentile of users: 166\.3 users \(linear interpolation across 10 clients, median 39\.5, range 2 to 187\)\./);
  assert.match(ask('25th percentile of users?').answer,
    /25th percentile of users: 9\.0 users/);
  assert.match(ask('75th percentile of devices?').answer,
    /75th percentile of devices: 77\.0 devices/);

  // Quartiles/IQR: users Q1 9.0 Q3 57.3 IQR 48.3; devices Q1
  // 14.3 Q3 77.0 IQR 62.8. Mode: users 2 (2 clients).
  assert.match(ask('what is the interquartile range of devices?').answer,
    /Devices quartiles: Q1 14\.3, median 60\.0, Q3 77\.0, interquartile range 62\.8 devices \(across 10 clients\)\./);
  assert.match(ask('quartiles of users?').answer,
    /Users quartiles: Q1 9\.0, median 39\.5, Q3 57\.3, interquartile range 48\.3 users/);
  assert.match(ask('what is the mode of users?').answer,
    /Mode of users: 2 users \(2 clients each, across 10 clients\)\./);

  // Ordinal most-common city: second place is a tie (Calgary and
  // Fraser Valley, 2 each), third is Portland/Seattle (1 each).
  // Before, the ordinal was ignored and Metro Vancouver answered.
  assert.match(ask('second most common city kaun sa hai?').answer,
    /Second most common location: Calgary, AB and Fraser Valley, BC \(2 clients each\)\./);
  assert.match(ask('dusra sabse aam sheher kaun sa hai?').answer,
    /Second most common location: Calgary, AB and Fraser Valley, BC \(2 clients each\)\./);
  assert.match(ask('third most common city?').answer,
    /Third most common location: Portland, OR and Seattle, WA \(1 client each\)\./);

  // City ratio: Seattle 36/21 = 1.71 highest, Fraser Valley
  // 86/64 = 1.34 lowest, Calgary 338/207 = 1.63. Before, both
  // metrics read as the combined users+devices sum.
  assert.match(ask('which city has the highest devices per user ratio?').answer,
    /Highest devices per user ratio by location: Seattle, WA \(1\.71 devices per user, 36 devices \/ 21 users across 1 client\)\. Locations by devices per user ratio: Seattle, WA 1\.71 .*Calgary, AB 1\.63 .*Metro Vancouver, BC 1\.48 .*Portland, OR 1\.40 .*Fraser Valley, BC 1\.34/);
  assert.match(ask('which city has the lowest devices per user ratio?').answer,
    /Lowest devices per user ratio by location: Fraser Valley, BC \(1\.34 devices per user, 86 devices \/ 64 users across 2 clients\)\./);
  assert.match(ask('which city has the highest users per device ratio?').answer,
    /Highest users per device ratio by location: Fraser Valley, BC \(0\.74 users per device, 64 users \/ 86 devices across 2 clients\)\./);

  // Guards: stack standards, most-common, per-client ratio,
  // group footprint sums and range unchanged.
  assert.match(ask('list standards').answer, /Stacks \(5\):/);
  assert.match(ask('which stack is most common?').answer,
    /Most common stack archetype:/);
  assert.match(ask('which city is most common among clients?').answer,
    /Most common location: Metro Vancouver, BC \(4 clients\)\./);
  assert.match(ask('which client has the most devices per user?').answer,
    /Highest devices per user: CL-008/);
  assert.match(ask('which city has the most users?').answer,
    /Most users by location: Metro Vancouver, BC \(268 users total across 4 clients\)\./);
  assert.match(ask('second largest city by total users?').answer,
    /Second largest location by total users: Calgary, AB \(207 users total across 2 clients, rank 2 of 5 locations\)\./);
  assert.match(ask('range of users').answer, /Users range: 2 to 187 users/);
});

test('43) ask state-scoped group ranking (manager/tech lead/stack/city/industry) answers direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-state-group-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json: all 10 stale, missing-info 7
  // (CL-001,002,003,005,008,009,010). Manager missing-info tie
  // Harpreet Gill 3 of 4 / Lucia Fernandez 3 of 4, Kevin
  // Nakamura 1 of 1, Tom Becker 0 of 1. Before, the manager
  // ranking counted every client with no state scoping.
  assert.match(ask('which account manager has the most stale clients?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\. Stale clients per manager: Harpreet Gill 4 of 4 \(100%: CL-004/);
  assert.match(ask('kis account manager ke sabse zyada stale clients hain?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('which manager has the most clients with missing information?').answer,
    /Most missing info clients by manager: tie between Harpreet Gill and Lucia Fernandez \(3 each\)\. Missing info clients per manager: Harpreet Gill 3 of 4 \(75%: CL-008 · Juniper Machining, CL-009 · Clearwaterline Chartered Accountants, CL-010 · Johansson Property Management\); Lucia Fernandez 3 of 4 \(75%: CL-001 · Rossi Fabrication, CL-003 · Rossi Foundation, CL-005 · MacLeod & Lindgren Engineering\); Kevin Nakamura 1 of 1 \(100%: CL-002 · Alder Manufacturing\); Tom Becker 0 of 1 \(0%\)\./);
  assert.match(ask('how many stale clients does each account manager have?').answer,
    /Stale clients per manager: Harpreet Gill 4 of 4/);
  assert.match(ask('which account manager has the fewest stale clients?').answer,
    /Fewest stale clients by manager: Kevin Nakamura and Tom Becker \(1 each\)\./);

  // Tech lead missing-info: Yuki Tanabe 3 of 4, Emily Sorensen
  // 2 of 3, Marcus Whitfield 0. Before, the missing-info list
  // answered with no ranking.
  assert.match(ask('which tech lead has the most clients with missing information?').answer,
    /Most missing info clients by tech lead: Yuki Tanabe \(3 of 4\)\. Missing info clients per tech lead: Yuki Tanabe 3 of 4 \(75%: CL-001 · Rossi Fabrication, CL-002 · Alder Manufacturing, CL-008 · Juniper Machining\); Emily Sorensen 2 of 3/);

  // Stack missing-info: three-way tie at 2 (DR-ARCH-02 of 3,
  // DR-ARCH-03 and DR-ARCH-08 of 2), DR-ARCH-01 zero. The
  // hyphenated Hinglish form fell to a node card before.
  assert.match(ask('which stack has the most clients with missing information?').answer,
    /Most missing info clients by stack: tie between Decision Record DR-ARCH-02: Appliance Continuity and Decision Record DR-ARCH-03: Lean Essentials and Decision Record DR-ARCH-08: Legacy Mixed \(2 each\)\./);
  assert.match(ask('kis stack mein sabse zyada missing-info clients hain?').answer,
    /Most missing info clients by stack: tie between Decision Record DR-ARCH-02/);

  // City stale: Metro Vancouver 4 of 4. Industry stale share:
  // every industry 100%, tie named with per-industry shares,
  // not just the overall percentage.
  assert.match(ask('which city has the most stale clients?').answer,
    /Most stale clients by city: Metro Vancouver, BC \(4 of 4\)\. Stale clients per city: Metro Vancouver, BC 4 of 4 \(100%: CL-006/);
  assert.match(ask('which city has the most missing-info clients?').answer,
    /Most missing info clients by city: tie between Metro Vancouver, BC and Fraser Valley, BC \(2 each\)\./);
  assert.match(ask('which industry has the highest percentage of stale clients?').answer,
    /Highest stale share by industry: tie between Manufacturing and distribution and Healthcare and dental .* \(100% each\)\. Stale clients per industry: Manufacturing and distribution 3 of 3 \(100%:/);
  assert.match(ask('which industry has the most missing-info clients?').answer,
    /Most missing info clients by industry: Manufacturing and distribution \(3 of 3\)\./);

  // Guards: bare rankings, state lists, person percentage and
  // footprint ranking unchanged.
  assert.match(ask('which manager has the most clients?').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('which clients are missing information?').answer,
    /Missing information \(7 records, oldest first\):/);
  assert.match(ask('which clients are stale?').answer,
    /Stale records \(10, oldest first\):/);
  assert.match(ask('what percentage of Lucia clients are stale?').answer,
    /Lucia Fernandez manages 4 clients, 4 stale \(100% of 4\)/);
  assert.match(ask('average users per account manager?').answer,
    /Most users by manager: Tom Becker/);
  assert.match(ask('what percentage of clients are stale?').answer,
    /Stale: 100% \(10 of 10 records\)\./);
});

test('44) ask state-scoped group footprint (users/devices per group in a state) answers direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-state-group-footprint-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json: all 10 stale; missing-info 7
  // (CL-001,002,003,005,008,009,010). Stale users by manager:
  // Tom Becker 187 (CL-007), Kevin Nakamura 164, Lucia
  // Fernandez 128, Harpreet Gill 86. Before, generic node cards
  // answered and the footprint asked for never appeared.
  assert.match(ask('total users of stale clients per account manager?').answer,
    /Most users in stale clients by manager: Tom Becker \(187 users across 1 stale client\)\. Users in stale clients per manager: Tom Becker 187 users \(1 stale client: CL-007 · Ahmed Medical Clinic\); Kevin Nakamura 164 users \(1 stale client: CL-002 · Alder Manufacturing\); Lucia Fernandez 128 users \(4 stale clients:/);
  assert.match(ask('which account manager has the most users in stale clients?').answer,
    /Most users in stale clients by manager: Tom Becker \(187 users across 1 stale client\)\./);
  assert.match(ask('stale clients ke total users kis manager ke paas sabse zyada hain?').answer,
    /Most users in stale clients by manager: Tom Becker \(187 users across 1 stale client\)\./);

  // Missing-info devices by tech lead: Yuki Tanabe 316 across 3,
  // Emily Sorensen 89, Aisha Bello 58, Chris Petrakis 4, Marcus
  // Whitfield 0. Before, a tech-lead coverage line answered.
  assert.match(ask('total devices of clients with missing information per tech lead?').answer,
    /Most devices in missing info clients by tech lead: Yuki Tanabe \(316 devices across 3 missing info clients\)\. Devices in missing info clients per tech lead: Yuki Tanabe 316 devices \(3 missing info clients: CL-001 · Rossi Fabrication, CL-002 · Alder Manufacturing, CL-008 · Juniper Machining\); Emily Sorensen 89 devices/);

  // Missing-info users by city: Calgary, AB 164 (CL-002) leads
  // Fraser Valley, BC 64 and Metro Vancouver, BC 41. Before,
  // the missing-info list answered with no ranking.
  assert.match(ask('which city has the most users in clients with missing information?').answer,
    /Most users in missing info clients by city: Calgary, AB \(164 users across 1 missing info client\)\. Users in missing info clients per city: Calgary, AB 164 users \(1 missing info client: CL-002 · Alder Manufacturing\); Fraser Valley, BC 64 users \(2 missing info clients:/);

  // Average stale devices by stack: DR-ARCH-01 Harbour Standard
  // 167 per client (334 across 2) leads DR-ARCH-02 at 124.7.
  // Stale users by stack: Harbour Standard 230 leads Appliance
  // Continuity 225. Before, the stale list / overall state
  // total answered.
  assert.match(ask('average devices of stale clients per stack?').answer,
    /Highest average devices per stale client by stack: Decision Record DR-ARCH-01: Harbour Standard \(167 devices per client, 334 devices across 2 stale clients\)\./);
  assert.match(ask('which stack has the highest total users among stale clients?').answer,
    /Most users in stale clients by stack: Decision Record DR-ARCH-01: Harbour Standard \(230 users across 2 stale clients\)\./);

  // Fresh is empty: every city ties at 0, named honestly.
  assert.match(ask('total users of fresh clients per city?').answer,
    /Most users in fresh clients by city: tie between Calgary, AB and Fraser Valley, BC and Metro Vancouver, BC and Portland, OR and Seattle, WA \(0 users each\)\./);

  // Guards: count ranking, bare group footprint, state total
  // and state list unchanged.
  assert.match(ask('which account manager has the most stale clients?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('which city has the most users?').answer,
    /Most users by location: Metro Vancouver, BC \(268 users total across 4 clients\)\./);
  assert.match(ask('total users of stale clients?').answer,
    /Total users across stale clients: 565 users total across 10 clients/);
  assert.match(ask('which clients are missing information?').answer,
    /Missing information \(7 records, oldest first\):/);
});

test('45) ask state-scoped footprint share, ordinal and combined-state group forms answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-state-share-ordinal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // QA-derived from graph.json: stale users total 565, by
  // manager Tom Becker 187 (33.1%), Kevin Nakamura 164 (29.0%),
  // Lucia Fernandez 128 (22.7%), Harpreet Gill 86 (15.2%).
  // Before, the share form answered a shared-manager list and
  // the named-person form only the count share of their list.
  assert.match(ask('what share of stale users does each account manager hold?').answer,
    /Share of users in stale clients by manager: Tom Becker 33\.1% \(187 of 565 users\); Kevin Nakamura 29\.0% \(164 of 565 users\); Lucia Fernandez 22\.7% \(128 of 565 users\); Harpreet Gill 15\.2% \(86 of 565 users\)\./);
  assert.match(ask('what percentage of stale users sit with Tom Becker clients?').answer,
    /Tom Becker manages 1 client, 1 stale: CL-007 · Ahmed Medical Clinic\. That is 33\.1% of all stale users \(187 of 565 stale users across 10 stale clients\)/);
  assert.match(ask('stale users ka kitna percent Tom Becker ke clients ke paas hai?').answer,
    /That is 33\.1% of all stale users \(187 of 565 stale users/);
  // Missing-info devices total 467; Yuki Tanabe's missing-info
  // clients hold 316 (67.7%).
  assert.match(ask('what percentage of missing-info devices sit with Yuki Tanabe clients?').answer,
    /Yuki Tanabe is tech lead for 4 clients, 3 missing info:.*That is 67\.7% of all missing info devices \(316 of 467 missing info devices across 7 missing info clients\)/);

  // Ordinal rank in the state-scoped group sums. Before, a
  // generic matched list answered ("by" is a stopword, so the
  // ordinal alone must trigger the path).
  assert.match(ask('which account manager is second by stale users?').answer,
    /Second manager by users in stale clients: Kevin Nakamura \(164 users across 1 stale client, rank 2 of 4 managers\)\./);
  assert.match(ask('stale users mein dusra manager kaun hai?').answer,
    /Second manager by users in stale clients: Kevin Nakamura \(164 users/);
  assert.match(ask('third city by missing-info users?').answer,
    /Third city by users in missing info clients: Metro Vancouver, BC \(41 users across 2 missing info clients, rank 3 of 5 cities\)\./);

  // Combined-state group footprint: stale AND missing-info
  // users by manager Kevin Nakamura 164, Lucia Fernandez 88,
  // Harpreet Gill 43, Tom Becker 0 (295 total); stale OR
  // missing-info devices by stack led by ARCH-02 at 374.
  // Before, the combined record list answered with no ranking.
  assert.match(ask('total users of stale and missing-info clients per account manager?').answer,
    /Most users in stale and missing info clients by manager: Kevin Nakamura \(164 users across 1 stale and missing info client\)\. Users in stale and missing info clients per manager: Kevin Nakamura 164 users .*; Lucia Fernandez 88 users \(3 stale and missing info clients:/);
  assert.match(ask('which manager has the most users in clients that are both stale and missing information?').answer,
    /Most users in stale and missing info clients by manager: Kevin Nakamura \(164 users/);
  assert.match(ask('stale aur missing-info dono wale clients ke total users per manager?').answer,
    /Most users in stale and missing info clients by manager: Kevin Nakamura \(164 users/);
  assert.match(ask('total devices of stale or missing-info clients per stack?').answer,
    /Most devices in stale or missing info clients by stack: Decision Record DR-ARCH-02: Appliance Continuity \(374 devices across 3 stale or missing info clients\)\./);

  // Guards: count share, overall percentage, combined list,
  // state total and bare group footprint unchanged.
  assert.match(ask('what percentage of Lucia clients are stale?').answer,
    /Lucia Fernandez manages 4 clients, 4 stale \(100% of 4\)/);
  assert.match(ask('what percentage of clients are stale?').answer,
    /Stale: 100% \(10 of 10 records\)\./);
  assert.match(ask('which clients are stale and missing information?').answer,
    /Stale and missing info records \(7, oldest first\):/);
  assert.match(ask('total users of stale clients?').answer,
    /Total users across stale clients: 565 users total across 10 clients/);
  assert.match(ask('which city has the most users?').answer,
    /Most users by location: Metro Vancouver, BC \(268 users total across 4 clients\)\./);
});

test('46) ask seat synonym, zero-client region and shared manager+tech-lead pair answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-seats-region-pair-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // "seats" is the MSP word for licensed users; before, the seat
  // forms fell into token noise (565 users / 10 clients = 56.5,
  // largest CL-007 at 187 users).
  assert.match(ask('Average seats per client kitne hain?').answer,
    /Average users per client: 56\.5 \(565 users total across 10 clients, median 39\.5\)/);
  assert.match(ask('Which client has the largest seat count?').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);

  // Named province with no demo clients: honest zero, not no-match.
  assert.match(ask('List all clients in Ontario').answer,
    /Clients in Ontario \(ON\) \(0\): none\./);
  assert.match(ask('Clients in Ontario kitne hain?').answer,
    /Clients in Ontario \(ON\) \(0\): none\./);
  assert.match(ask('Which clients are in California?').answer,
    /Clients in California \(CA\) \(0\): none\./);

  // Sharing BOTH roles groups by pair; before, only the manager
  // half answered. Two pairs hold 2 clients each.
  assert.match(ask('Which clients share both the same manager and the same tech lead?').answer,
    /Clients sharing both a manager and a tech lead: Lucia Fernandez \+ Emily Sorensen \(2\): CL-003 · Rossi Foundation, CL-005 · MacLeod & Lindgren Engineering; Lucia Fernandez \+ Yuki Tanabe \(2\): CL-001 · Rossi Fabrication, CL-006 · Westbrook Wellness Clinic\./);
  assert.match(ask('Do any two clients share the same manager and tech lead?').answer,
    /Clients sharing both a manager and a tech lead:/);

  // Guards: single-role sharing, region list and users average unchanged.
  assert.match(ask('Which clients share the same manager?').answer,
    /Clients sharing a manager:/);
  assert.match(ask('List all clients in BC').answer,
    /Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) \(6\):/);
  assert.match(ask('Average users per client?').answer,
    /Average users per client: 56\.5/);
});

test('47) ask combined-state count ranking, pool share and ordinal answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-combined-count-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Combined-state count ranking scopes to the composite set;
  // before, the overall most-clients ranking (4 each) answered.
  // Both-state clients: Lucia 3, Harpreet 3, Kevin 1, Tom 0.
  assert.match(ask('Which manager has the most stale and missing-info clients?').answer,
    /Most stale and missing info clients by manager: tie between Harpreet Gill and Lucia Fernandez \(3 each\)\./);
  assert.match(ask('Which account manager has most clients that are both stale and missing information?').answer,
    /Most stale and missing info clients by manager: tie between Harpreet Gill and Lucia Fernandez \(3 each\)\./);
  assert.match(ask('stale aur missing-info dono wale sabse zyada clients kis manager ke paas hain?').answer,
    /Most stale and missing info clients by manager: tie between Harpreet Gill and Lucia Fernandez \(3 each\)\./);
  // Stale-or-missing is all 10 clients; Yuki leads tech leads at 4.
  assert.match(ask('Which tech lead has the most stale or missing-info clients?').answer,
    /Most stale or missing info clients by tech lead: Yuki Tanabe \(4 of 4\)\./);
  // Ordinal count rank: second DISTINCT level (Kevin 1), ties
  // at the picked level named together; the tied top level
  // (Harpreet/Lucia 3 each) is never called second.
  assert.match(ask('second manager by stale and missing-info clients?').answer,
    /Second distinct level by stale and missing info clients per manager: Kevin Nakamura \(1 each; top level 3 held by Harpreet Gill and Lucia Fernandez\)\./);

  // Pool share: each group's slice of the state pool. The fresh
  // pool is empty, so the share is undefined, never a fake 0%.
  assert.match(ask('What share of fresh clients does each account manager hold?').answer,
    /Share of fresh clients by manager: no fresh clients \(0 of 10\), so the share is undefined for every manager\./);
  assert.match(ask('What share of stale clients does each manager hold?').answer,
    /Share of stale clients by manager: Harpreet Gill 40\.0% \(4 of 10\); Lucia Fernandez 40\.0% \(4 of 10\); Kevin Nakamura 10\.0% \(1 of 10\); Tom Becker 10\.0% \(1 of 10\)\./);

  // Guards: shared-manager, combined list and fresh count unchanged.
  assert.match(ask('Which clients share the same manager?').answer,
    /Clients sharing a manager:/);
  assert.match(ask('stale and missing-info clients').answer,
    /Stale and missing info records \(7, oldest first\):/);
  assert.match(ask('fresh clients per account manager?').answer,
    /Fresh clients per manager: Harpreet Gill 0 of 4 \(0%\); Lucia Fernandez 0 of 4 \(0%\)/);
});

test('48) ask not-verified window, call first, verified roster and most open questions answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Negated verified window names the outside-window roster;
  // before, "been" fell out of the vocabulary and a decision
  // record card answered. All 10 clients last verified
  // 2026-11-24, 36 days before asOf, so all 10 are outside.
  assert.match(ask('Which clients have not been verified in the last 30 days?').answer,
    /Not verified in the last 30 days: 10 of 10 clients: CL-001 · Rossi Fabrication 2026-11-24 \(36d ago\);/);
  assert.match(ask('Which clients have not been verified in the last 30 days?').answer,
    /CL-010 · Johansson Property Management 2026-11-24 \(36d ago\)\./);
  // Positive window form unchanged.
  assert.match(ask('how many clients were verified in the last 30 days?').answer,
    /Verified in the last 30 days: 0 of 10 clients\. 10 not verified in that window/);

  // Call first names the head of the flagged queue and states
  // the tie honestly: every flagged client shares one verified
  // date, so queue order is by client ID, not age.
  assert.match(ask('Who should I call first about stale documentation?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue \(10 flagged, all last verified 2026-11-24, 36d ago, so the queue order is by client ID, not age\)\./);

  // Verified-date roster in oldest-first order; before, "date"
  // fell out of the vocabulary and a decision record answered.
  assert.match(ask('List clients by last verified date oldest first').answer,
    /Clients by last verified date \(oldest first, 10\): CL-001 · Rossi Fabrication 2026-11-24 \(36d ago\); CL-002 · Alder Manufacturing/);

  // Most/fewest open questions ranks clients by their own
  // count (1 flagged question each, all tied); before, the
  // who-has-most-clients manager ranking answered instead.
  assert.match(ask('Which client has the most open questions?').answer,
    /Most open questions: tie between all 10 clients \(1 open question each\)\./);
  assert.doesNotMatch(ask('Which client has the most open questions?').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez/);
  assert.match(ask('Which client has the fewest open questions?').answer,
    /Fewest open questions: tie between all 10 clients \(1 open question each\)\./);

  // Guards: manager ranking and stale list unchanged.
  assert.match(ask('Which manager has the fewest clients?').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('stale clients').answer,
    /Stale records \(10, oldest first\):/);
});

test('49) ask open questions by group, call queue ordinal and fresh share honesty answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Open questions grouped by manager/tech lead/city/stack count
  // flagged clients per group; before, the manager form answered
  // the most-clients ranking and no question count appeared.
  // QA-derived: Lucia/Harpreet 4 each, Yuki 4, Metro Vancouver 4,
  // ARCH-02 3, ARCH-07 fewest at 1.
  assert.match(ask('open questions per manager?').answer,
    /Open questions per manager: Harpreet Gill 4 \(CL-004/);
  assert.match(ask('which manager has the most open questions?').answer,
    /Most open questions by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.doesNotMatch(ask('which manager has the most open questions?').answer,
    /Most clients: tie/);
  assert.match(ask('which manager has the fewest open questions?').answer,
    /Fewest open questions by manager: tie between Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('which tech lead has the most open questions?').answer,
    /Most open questions by tech lead: Yuki Tanabe \(4\)\./);
  assert.match(ask('open questions per city?').answer,
    /Open questions per city: Metro Vancouver, BC 4 \(CL-006/);
  assert.match(ask('which stack has the fewest open questions?').answer,
    /Fewest open questions by stack: Decision Record DR-ARCH-07: Practical Value \(1\)\./);

  // Call/contact queue ordinals name that queue position; before,
  // "call second" answered the stale list and "contact first"
  // fell out of the vocabulary into topic cards. All 10 flagged
  // share one verified date, so order is by client ID.
  assert.match(ask('Who should I call second about stale documentation?').answer,
    /Call second: CL-002 · Alder Manufacturing, second in the flagged queue \(10 flagged, all last verified 2026-11-24, 36d ago, so the queue order is by client ID, not age\)\./);
  assert.match(ask('Which client should I contact first?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);

  // Fresh-share honesty: 0 fresh clients means 0 fresh users, so
  // the share is undefined, never a fabricated 0% of 0.
  assert.match(ask('what percentage of fresh users sit with Tom Becker clients?').answer,
    /That share is undefined: no fresh users to share \(0 of 0 fresh users across 0 fresh clients\)\./);
  assert.match(ask('what share of fresh users does each manager hold?').answer,
    /Share of users in fresh clients by manager: no fresh clients, so the share is undefined for every manager \(0 of 0 users\)\./);
  assert.doesNotMatch(ask('what share of fresh users does each manager hold?').answer,
    /0\.0% \(0 of 0/);

  // Guards: manager ranking and client open-question ranking
  // unchanged.
  assert.match(ask('Which manager has the most clients?').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('Which client has the most open questions?').answer,
    /Most open questions: tie between all 10 clients \(1 open question each\)\./);
});

test('50) ask open questions share/ordinal, call last and Hinglish queue answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Open-question pool share per group; before, only raw counts
  // answered and largest-share named no group at all. QA-derived:
  // manager 40/40/10/10, tech lead Yuki 40%, city Metro
  // Vancouver 40%, stack DR-ARCH-02 30% largest.
  assert.match(ask('what share of open questions does each manager hold?').answer,
    /Share of open questions by manager: Harpreet Gill 40\.0% \(4 of 10\); Lucia Fernandez 40\.0% \(4 of 10\); Kevin Nakamura 10\.0% \(1 of 10\); Tom Becker 10\.0% \(1 of 10\)\./);
  assert.match(ask('what percentage of open questions does each tech lead hold?').answer,
    /Share of open questions by tech lead: Yuki Tanabe 40\.0% \(4 of 10\)/);
  assert.match(ask('open questions share per city?').answer,
    /Share of open questions by city: Metro Vancouver, BC 40\.0% \(4 of 10\)/);
  assert.match(ask('which stack holds the largest share of open questions?').answer,
    /Share of open questions by stack: Decision Record DR-ARCH-02: Appliance Continuity 30\.0% \(3 of 10\)/);
  assert.match(ask('har manager ke paas open questions ka kitna share hai?').answer,
    /Share of open questions by manager: Harpreet Gill 40\.0% \(4 of 10\)/);

  // Ordinal group level: top tied at 4, so second-most is the
  // 1 level, tied Kevin/Tom; before, no ordinal headline.
  assert.match(ask('which manager has the second most open questions?').answer,
    /Second most open questions by manager: tie between Kevin Nakamura and Tom Becker \(1 each\)\./);

  // Named-person share against the whole pool; before, only
  // her node card and a matched-record list answered.
  assert.match(ask('what share of open questions does Lucia Fernandez hold?').answer,
    /Open questions on those clients: 4 of 10 open questions \(40% share\)\./);

  // Call-queue tail, English and Hinglish; before, call-last
  // answered the stale list, contact-last topic cards, and the
  // Hinglish ordinal forms fell out of the vocabulary.
  assert.match(ask('Who should I call last about stale documentation?').answer,
    /Call last: CL-010 · Johansson Property Management, last in the flagged queue \(10 flagged/);
  assert.match(ask('Which client should I contact last?').answer,
    /Call last: CL-010 · Johansson Property Management/);
  assert.match(ask('dusre number par kisko call karun?').answer,
    /Call second: CL-002 · Alder Manufacturing, second in the flagged queue/);
  assert.match(ask('aakhri number par kisko call karun?').answer,
    /Call last: CL-010 · Johansson Property Management/);
  assert.match(ask('pehle number par kisko call karun?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('call queue mein sabse aakhir mein kaun hai?').answer,
    /Call last: CL-010 · Johansson Property Management/);

  // Guards: call first, manager ranking and last-verified
  // unchanged.
  assert.match(ask('Who should I call first about stale documentation?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('Which manager has the most clients?').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('which client was last verified?').answer,
    /last verified/i);
});

test('51) ask compliance open-questions share denominator, queue position by client, Hinglish group share answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Compliance is multi-assignment: QA-derived from graph.json,
  // 4 clients under 2 frameworks each (8 assignments), 6 under
  // none, so shares are of all 10 open questions (20/20/20/10/
  // 10), never of the 8 assignments (fabricated 25.0% 2 of 8).
  const complianceShare = ask('what share of open questions does each compliance framework hold?').answer;
  assert.match(complianceShare,
    /Share of open questions by compliance framework: BC PIPA privacy 20\.0% \(2 of 10\); Cyber insurance security requirements 20\.0% \(2 of 10\); Provincial health privacy law 20\.0% \(2 of 10\); PCI DSS card payments 10\.0% \(1 of 10\); PIPEDA privacy 10\.0% \(1 of 10\) \(6 of 10 flagged clients have no compliance framework recorded, and 4 clients sit under 8 compliance frameworks between them, so shares are of all 10 open questions and need not sum to 100%\)\./);
  assert.doesNotMatch(complianceShare, /25\.0% \(2 of 8\)/);
  assert.match(ask('which compliance framework has the most open questions?').answer,
    /Most open questions by compliance framework: tie between BC PIPA privacy and Cyber insurance security requirements and Provincial health privacy law \(2 each\)\./);
  assert.match(ask('kis compliance framework mein sabse zyada open questions hain?').answer,
    /Most open questions by compliance framework: tie between BC PIPA privacy/);

  // Queue position by client, English and Hinglish; before,
  // position answered the users rank, the Hinglish form the
  // bare record card, and where-form the client's city. Queue
  // order is client ID (all last verified 2026-11-24).
  assert.match(ask('what position is CL-007 in the call queue?').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue \(6 ahead, 3 behind/);
  assert.match(ask('CL-007 queue mein kis number par hai?').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue/);
  assert.match(ask('where is CL-001 in the call queue?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 in the flagged call queue \(0 ahead, 9 behind/);
  assert.match(ask('CL-010 call queue mein kahan hai?').answer,
    /CL-010 · Johansson Property Management is 10th of 10 in the flagged call queue \(9 ahead, 0 behind/);
  assert.match(ask('CL-999 queue mein kis number par hai?').answer,
    /CL-999 is not in the flagged queue: no such client record \(10 flagged\)\./);

  // Hinglish open-questions share by tech lead / city already
  // answered direct; lock the QA-derived shares in.
  assert.match(ask('har tech lead ke paas open questions ka kitna share hai?').answer,
    /Share of open questions by tech lead: Yuki Tanabe 40\.0% \(4 of 10\); Emily Sorensen 30\.0% \(3 of 10\)/);
  assert.match(ask('har sheher mein open questions ka kitna share hai?').answer,
    /Share of open questions by city: Metro Vancouver, BC 40\.0% \(4 of 10\); Calgary, AB 20\.0% \(2 of 10\)/);
  assert.match(ask('kis sheher mein sabse kam open questions hain?').answer,
    /Fewest open questions by city: tie between Portland, OR and Seattle, WA \(1 each\)\./);

  // Guards: single-client footprint and users rank unchanged,
  // manager share still sums over the same pool.
  assert.match(ask('how many users does CL-007 have?').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users, 272 devices \(459 combined\)\./);
  assert.match(ask('what is CL-007 rank by users?').answer,
    /CL-007 · Ahmed Medical Clinic ranks 1st of 10 clients by users \(187 users\)\./);
  assert.match(ask('what share of open questions does each manager hold?').answer,
    /Share of open questions by manager: Harpreet Gill 40\.0% \(4 of 10\)/);
});

test('52) ask compliance footprint share denominator, queue position by client name, industry/province share answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Compliance footprint share: QA-derived from graph.json,
  // stale users total 565 across all 10 stale clients; the 4
  // compliance clients sit under 2 frameworks each, so group
  // sums add to 618 assignment-users. Shares are of the 565
  // pool (40.2/40.0/14.0/7.6/7.6), never of 618 (36.7% etc).
  // Before, the English sit-under form fell out of vocabulary
  // into a decision-record card and the Hinglish form divided
  // by 618, hiding the 6 clients with no framework.
  const footprintShare = ask('what share of stale users sit under each compliance framework?').answer;
  assert.match(footprintShare,
    /Share of users in stale clients by compliance framework: Provincial health privacy law 40\.2% \(227 of 565 users\); Cyber insurance security requirements 40\.0% \(226 of 565 users\); BC PIPA privacy 14\.0% \(79 of 565 users\); PCI DSS card payments 7\.6% \(43 of 565 users\); PIPEDA privacy 7\.6% \(43 of 565 users\) \(6 of 10 stale clients have no compliance framework recorded, and 4 clients sit under 8 compliance frameworks between them, so shares are of all 565 users in stale clients and need not sum to 100%\)\./);
  assert.doesNotMatch(footprintShare, /of 618 users/);
  assert.match(ask('har compliance framework ke paas stale users ka kitna share hai?').answer,
    /Provincial health privacy law 40\.2% \(227 of 565 users\)/);
  assert.match(ask('which compliance framework has the most stale users?').answer,
    /Most users in stale clients by compliance framework: Provincial health privacy law \(227 users across 2 stale clients\)\./);

  // Queue position by client NAME, English and Hinglish;
  // before, the name tokens fell out of vocabulary into a
  // person card / matched list. Full name disambiguates
  // Rossi Fabrication (1st) from Rossi Foundation (3rd).
  assert.match(ask('Rossi Fabrication queue mein kis number par hai?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 in the flagged call queue \(0 ahead, 9 behind/);
  assert.match(ask('what position is Rossi Fabrication in the call queue?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 in the flagged call queue/);
  assert.match(ask('Ahmed Medical Clinic queue mein kis number par hai?').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue \(6 ahead, 3 behind/);

  // Open-questions share by industry / province, Hinglish and
  // English, already answered direct; lock QA-derived shares.
  assert.match(ask('har industry mein open questions ka kitna share hai?').answer,
    /Share of open questions by industry: Manufacturing and distribution 30\.0% \(3 of 10\); Healthcare and dental 20\.0% \(2 of 10\)/);
  assert.match(ask('har province mein open questions ka kitna share hai?').answer,
    /Share of open questions by province\/state: BC 60\.0% \(6 of 10\); AB 20\.0% \(2 of 10\); OR 10\.0% \(1 of 10\); WA 10\.0% \(1 of 10\)\./);

  // Guards: manager footprint share still over the same pool
  // with no multi-assignment note, CL-id queue form unchanged.
  const managerShare = ask('what share of stale users does each manager hold?').answer;
  assert.match(managerShare, /Share of users in stale clients by manager:/);
  assert.doesNotMatch(managerShare, /need not sum to 100%/);
  assert.match(ask('CL-007 queue mein kis number par hai?').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue/);
});

test('53) ask compliance devices share denominator, partial-name queue position, industry/province footprint share answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Compliance DEVICES share, same denominator honesty as the
  // users form in test 52: QA-derived stale devices total 863
  // across all 10 stale clients, framework rows sum to 908
  // device-mentions because 4 clients sit under 2 frameworks
  // each and 6 have none. Shares are of 863, never of 908.
  const devicesShare = ask('what share of stale devices sit under each compliance framework?').answer;
  assert.match(devicesShare,
    /Share of devices in stale clients by compliance framework: Provincial health privacy law 38\.7% \(334 of 863 devices\); Cyber insurance security requirements 38\.2% \(330 of 863 devices\); BC PIPA privacy 13\.9% \(120 of 863 devices\); PCI DSS card payments 7\.2% \(62 of 863 devices\); PIPEDA privacy 7\.2% \(62 of 863 devices\) \(6 of 10 stale clients have no compliance framework recorded, and 4 clients sit under 8 compliance frameworks between them, so shares are of all 863 devices in stale clients and need not sum to 100%\)\./);
  assert.doesNotMatch(devicesShare, /of 908 devices/);
  assert.match(ask('har compliance framework ke paas stale devices ka kitna share hai?').answer,
    /Provincial health privacy law 38\.7% \(334 of 863 devices\)/);

  // Partial-name queue position: a unique name word names that
  // client (Ahmed = CL-007, 7th); a shared word is ambiguous
  // and lists each position instead of picking one (Rossi =
  // CL-001 1st + CL-003 3rd). Before, both fell out of the
  // vocabulary into a person card / matched list.
  assert.match(ask('Ahmed queue mein kis number par hai?').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue \(6 ahead, 3 behind/);
  const rossi = ask('Rossi queue mein kis number par hai?').answer;
  assert.match(rossi,
    /"rossi" matches 2 clients, so there is no single queue position: CL-001 · Rossi Fabrication is 1st of 10; CL-003 · Rossi Foundation is 3rd of 10 in the flagged call queue\./);
  assert.match(ask('what position is Rossi in the call queue?').answer,
    /"rossi" matches 2 clients/);

  // Industry / province footprint share, Hinglish and English,
  // already answered direct; lock QA-derived shares.
  assert.match(ask('har industry ke paas stale users ka kitna share hai?').answer,
    /Share of users in stale clients by industry: Healthcare and dental 40\.2% \(227 of 565 users\); Manufacturing and distribution 33\.1% \(187 of 565 users\)/);
  assert.match(ask('har province ke paas stale users ka kitna share hai?').answer,
    /Share of users in stale clients by province\/state: BC 58\.8% \(332 of 565 users\); AB 36\.6% \(207 of 565 users\); WA 3\.7% \(21 of 565 users\); OR 0\.9% \(5 of 565 users\)\./);
  assert.match(ask('what share of stale devices sit in each province?').answer,
    /Share of devices in stale clients by province\/state: BC 55\.9% \(482 of 863 devices\)/);

  // Guards: full-name and CL-id queue forms unchanged, and a
  // bare partial name without queue keeps the record path.
  assert.match(ask('Rossi Fabrication queue mein kis number par hai?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 in the flagged call queue/);
  assert.match(ask('CL-003 queue mein kis number par hai?').answer,
    /CL-003 · Rossi Foundation is 3rd of 10 in the flagged call queue/);
  assert.doesNotMatch(ask('who is Rossi Fabrication?').answer,
    /flagged call queue/);
});

test('54) ask fresh-scoped call queue honesty, missing-info compliance share note, two-word partial queue answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Fresh-scoped call asks: 0 fresh clients, so nobody fresh
  // holds a queue position. Before, the stale queue head/tail
  // (CL-001 / CL-010) answered as the fresh pick.
  for (const q of ['who should I call first among fresh clients?',
    'which fresh client is first in the call queue?',
    'fresh client ko pehle call karun?']) {
    const a = ask(q).answer;
    assert.match(a,
      /Call first among fresh clients: nobody, there are 0 fresh clients \(10 flagged in the call queue, all stale or incomplete\), so no fresh client holds a queue position\./);
    assert.doesNotMatch(a, /Call first: CL-001/);
  }
  assert.match(ask('which fresh client should I call last?').answer,
    /Call last among fresh clients: nobody, there are 0 fresh clients/);

  // Missing-info compliance share: QA-derived pool 7, only
  // CL-009 under a framework (BC PIPA + Cyber, 1/7 = 14.3%
  // each), 6 of 7 with none, so slices sum to 28.6% and the
  // headline must say why, like the users/devices forms do.
  assert.match(ask('what share of missing-info clients sit under each compliance framework?').answer,
    /Share of missing info clients by compliance framework: BC PIPA privacy 14\.3% \(1 of 7\); Cyber insurance security requirements 14\.3% \(1 of 7\); Provincial health privacy law 0\.0% \(0 of 7\); PCI DSS card payments 0\.0% \(0 of 7\); PIPEDA privacy 0\.0% \(0 of 7\) \(6 of 7 missing info clients have no compliance framework recorded, and 1 client sits under 2 compliance frameworks between them, so shares are of all 7 missing info clients and need not sum to 100%\)\./);
  assert.match(ask('har compliance framework ke paas missing-info clients ka kitna share hai?').answer,
    /6 of 7 missing info clients have no compliance framework recorded/);

  // Two-word partial queue position already answered direct;
  // lock it, plus the single-word Clinic ambiguity (CL-006
  // 6th + CL-007 7th).
  assert.match(ask('Medical Clinic queue mein kis number par hai?').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue \(6 ahead, 3 behind/);
  assert.match(ask('Clinic queue mein kis number par hai?').answer,
    /"clinic" matches 2 clients, so there is no single queue position: CL-006 · Westbrook Wellness Clinic is 6th of 10; CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue\./);

  // Guards: unscoped and stale-scoped call forms unchanged.
  assert.match(ask('who should I call first?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('who should I call last?').answer,
    /Call last: CL-010 · Johansson Property Management, last in the flagged queue/);
});

test('55) ask complete/missing-scoped call queue, state-scoped queue position honesty, fresh compliance share note', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-natural-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Complete-scoped call asks pick inside the complete subset
  // (QA: CL-004 4th, CL-006 6th, CL-007 7th overall). Before,
  // the unscoped head/tail CL-001 / CL-010 (both missing-info)
  // answered, and second complete answered CL-002.
  for (const q of ['which complete client should I call first?',
    'complete client ko pehle call karun?',
    'sabse pehle kis complete client ko call karun?',
    'complete queue mein sabse pehle kaun hai?']) {
    const a = ask(q).answer;
    assert.match(a,
      /Call first among complete clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete clients in the flagged queue \(4th of 10 overall; complete means no missing information, but the record is still stale and flagged\)\. Next complete in queue: CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic\./);
    assert.doesNotMatch(a, /Call first: CL-001/);
  }
  assert.match(ask('last complete client in the call queue?').answer,
    /Call last among complete clients: CL-007 · Ahmed Medical Clinic, 3rd of 3 complete clients in the flagged queue \(7th of 10 overall/);
  assert.match(ask('which second complete client should I call?').answer,
    /Call second among complete clients: CL-006 · Westbrook Wellness Clinic, 2nd of 3 complete clients in the flagged queue \(6th of 10 overall/);
  // Missing-scoped next list stays inside missing-info (no
  // complete CL-004 walking in as next).
  assert.match(ask('which missing-info client should I call first?').answer,
    /Call first among missing-info clients: CL-001 · Rossi Fabrication, 1st of 7 missing-info clients in the flagged queue \(1st of 10 overall\)\. Next missing-info in queue: CL-002 · Alder Manufacturing; CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering\./);

  // State-scoped queue position by name: a client outside the
  // scope holds no scoped position; inside, scoped rank plus
  // overall place. Before, the flagged place silently answered
  // a fresh/complete/missing-scoped ask.
  assert.match(ask('what position is Rossi Fabrication in the fresh call queue?').answer,
    /CL-001 · Rossi Fabrication is not a fresh client, so it holds no position among fresh clients \(0 fresh in the queue\)\. In the flagged queue overall: CL-001 · Rossi Fabrication is 1st of 10/);
  assert.match(ask('Rossi fresh queue mein hai kya?').answer,
    /None of them is a fresh client \(0 fresh clients\), so none holds a position among fresh clients/);
  assert.match(ask('Rossi Fabrication complete queue mein kis number par hai?').answer,
    /CL-001 · Rossi Fabrication is not a complete client, so it holds no position among complete clients \(3 complete in the queue\)\./);
  assert.match(ask('Birchfieldline complete queue mein kis number par hai?').answer,
    /CL-004 · Birchfieldline Hotel is 1st of 3 among complete clients in the flagged call queue\. Overall: CL-004 · Birchfieldline Hotel is 4th of 10/);
  assert.match(ask('Birchfieldline Hotel missing-info queue mein kis number par hai?').answer,
    /CL-004 · Birchfieldline Hotel is not a missing-info client, so it holds no position among missing-info clients \(7 missing-info in the queue\)\./);

  // Fresh compliance share (empty pool): undefined share still
  // carries the assignment picture (QA: 6 of 10 no framework,
  // 4 clients under 8), clients and footprint forms alike.
  assert.match(ask('what share of fresh clients sit under each compliance framework?').answer,
    /Share of fresh clients by compliance framework: no fresh clients \(0 of 10\), so the share is undefined for every compliance framework \(6 of 10 clients have no compliance framework recorded, and 4 clients sit under 8 compliance frameworks between them\)\./);
  assert.match(ask('what share of fresh users sit under each compliance framework?').answer,
    /undefined for every compliance framework \(0 of 0 users\) \(6 of 10 clients have no compliance framework recorded, and 4 clients sit under 8 compliance frameworks between them\)\./);
  // One-group kinds stay note-free on the empty pool.
  assert.doesNotMatch(ask('what share of fresh clients sit under each account manager?').answer,
    /have no manager recorded/);

  // Guards: unscoped/stale call and plain queue position unchanged.
  assert.match(ask('who should I call first?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('which stale client should I call first?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('Rossi Fabrication queue mein kis number par hai?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 in the flagged call queue \(0 ahead, 9 behind/);
});

test('56) ask negated-state call/queue scope parity: not-complete, not-fresh, not-stale, not missing-info', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Hyphenated negated states are one token; before, not-complete
  // / non-complete / not-fresh / not-stale fell out of the
  // aggregate vocabulary into token noise, and spaced "not
  // fresh" answered the fresh nobody line (exact inversion).
  for (const q of ['which not-complete client should I call first?',
    'which non-complete client should I call first?',
    'which not complete client should I call first?']) {
    assert.match(ask(q).answer,
      /Call first among missing-info clients: CL-001 · Rossi Fabrication, 1st of 7 missing-info clients in the flagged queue \(1st of 10 overall\)\./);
  }
  assert.match(ask('not-complete client ko dusre number par call karun?').answer,
    /Call second among missing-info clients: CL-002 · Alder Manufacturing, 2nd of 7 missing-info clients/);
  assert.match(ask('how many not-complete clients are there?').answer,
    /Incomplete records \(7, oldest first\): CL-001 · Rossi Fabrication/);
  assert.match(ask('not-complete clients kitne hain?').answer,
    /Incomplete records \(7, oldest first\)/);
  assert.match(ask('what share of not-complete clients sit under each account manager?').answer,
    /Share of not complete clients by manager: Harpreet Gill 42\.9% \(3 of 7\); Lucia Fernandez 42\.9% \(3 of 7\)/);

  // Not-fresh is the flagged queue itself; not-stale has no
  // flagged member here (all 10 stale), so nobody, honestly.
  for (const q of ['which not-fresh client should I call first?',
    'which not fresh client should I call first?']) {
    const a = ask(q).answer;
    assert.match(a,
      /Call first among not fresh clients: CL-001 · Rossi Fabrication, 1st of 10 not fresh clients in the flagged queue \(1st of 10 overall\)\./);
    assert.doesNotMatch(a, /0 fresh clients/);
  }
  assert.match(ask('which not-stale client should I call first?').answer,
    /Call first among not stale clients: nobody, there are 0 not stale clients in the flagged queue \(10 flagged\)/);

  // Not missing-info names the complete pool by negation; the
  // pick must stay inside it (CL-004), not unscoped CL-001.
  const notMissing = ask('which not missing-info client should I call first?').answer;
  assert.match(notMissing,
    /Call first among complete clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete clients in the flagged queue \(4th of 10 overall/);
  assert.doesNotMatch(notMissing, /Call first: CL-001/);

  // Negated queue-position scope: CL-004 holds no not-complete
  // (missing-info) position; CL-001 is 1st of 10 not fresh.
  assert.match(ask('what position is CL-004 in the not-complete call queue?').answer,
    /CL-004 · Birchfieldline Hotel is not a missing-info client, so it holds no position among missing-info clients \(7 missing-info in the queue\)\. In the flagged queue overall: CL-004 · Birchfieldline Hotel is 4th of 10/);
  assert.match(ask('what position is CL-001 in the not-fresh call queue?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 among not fresh clients in the flagged call queue\. Overall: CL-001 · Rossi Fabrication is 1st of 10/);

  // Guards: plain fresh/complete scopes unchanged.
  assert.match(ask('which fresh client should I call second?').answer,
    /Call second among fresh clients: nobody, there are 0 fresh clients/);
  assert.match(ask('which complete client should I call first?').answer,
    /Call first among complete clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete clients/);
});

test('plain-English state synonyms: up to date = fresh, outdated = stale; share denominator is first named state', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: 10 stale, 0 fresh, 3 complete (CL-004/006/007).
  for (const q of ['which clients are up to date?', 'which clients are up-to-date?']) {
    assert.match(ask(q).answer,
      /No records are fresh: every record is flagged stale or incomplete\./);
  }
  assert.match(ask('how many clients are outdated?').answer,
    /Stale records \(10, oldest first\): CL-001 · Rossi Fabrication/);
  assert.match(ask('which clients are not outdated?').answer,
    /Not stale records: none, every record is stale\./);

  // Share denominator is the first named state pool, so the two
  // phrasings honestly differ: 3 of 10 stale vs 3 of 3 complete.
  assert.match(ask('what share of stale clients are complete?').answer,
    /Share: 30% \(3 of 10 stale clients\)\./);
  assert.match(ask('what share of complete clients are stale?').answer,
    /Share: 100% \(3 of 3 complete clients\)\./);
});

test('57) ask verified/unverified-scoped call queue and queue position honesty', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: all 10 dated 2026-11-24, so 0 unverified, 10 verified.
  // Before, the unscoped head CL-001 answered an unverified ask
  // while the same answer said no record is unverified.
  for (const q of ['which unverified client should I call first?',
    'jo verified nahi hai use pehle call karun?']) {
    const a = ask(q).answer;
    assert.match(a,
      /Call first among unverified clients: nobody, there are 0 unverified clients in the flagged queue \(10 flagged\)/);
    assert.doesNotMatch(a, /Call first: CL-001/);
  }
  assert.match(ask('which unverified client should I call last?').answer,
    /Call last among unverified clients: nobody, there are 0 unverified clients/);

  // Verified and not-unverified name the dated pool; the pick is
  // scoped, not the bare unscoped head line.
  for (const q of ['which verified client should I call first?',
    'which not-unverified client should I call first?']) {
    assert.match(ask(q).answer,
      /Call first among verified clients: CL-001 · Rossi Fabrication, 1st of 10 verified clients in the flagged queue \(1st of 10 overall\)\./);
  }

  // Queue-position scope parity.
  assert.match(ask('what position is CL-001 in the unverified call queue?').answer,
    /CL-001 · Rossi Fabrication is not an unverified client, so it holds no position among unverified clients \(0 unverified in the queue\)\. In the flagged queue overall: CL-001 · Rossi Fabrication is 1st of 10/);
  assert.match(ask('what position is CL-001 in the verified call queue?').answer,
    /CL-001 · Rossi Fabrication is 1st of 10 among verified clients in the flagged call queue\. Overall: CL-001 · Rossi Fabrication is 1st of 10/);

  // Guards: unscoped and complete scopes unchanged.
  assert.match(ask('who should I call first?').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('which complete client should I call first?').answer,
    /Call first among complete clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete clients/);
});

test('58) ask verified call-last and verification-window call scope honesty', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: all 10 dated 2026-11-24 (36d ago), so verified
  // pool is 10, verified-in-30-days pool is 0, and
  // not-verified-in-30-days pool is all 10.
  // Before, "call last" beside verified answered the
  // last-verified date roster instead of the queue tail.
  for (const q of ['which verified client should I call last?',
    'verified client ko last mein call karun, kaun sa?']) {
    const a = ask(q).answer;
    assert.match(a,
      /Call last among verified clients: CL-010 · Johansson Property Management, 10th of 10 verified clients in the flagged queue \(10th of 10 overall\)\./);
    assert.doesNotMatch(a, /Last verified by client/);
  }

  // Not verified inside the window is the stale pool, never
  // the empty never-verified pool (the old inversion).
  for (const q of ['clients not verified in 30 days, who should I call first?',
    '30 din se verified nahi hai, pehle kise call karun?',
    'who should I call first among clients verified more than 30 days ago?']) {
    const a = ask(q).answer;
    assert.match(a, /Not verified in the last 30 days: 10 of 10 clients/);
    assert.match(a,
      /Call first among not verified in the last 30 days clients: CL-001 · Rossi Fabrication, 1st of 10/);
    assert.doesNotMatch(a, /nobody, there are 0 unverified/);
  }

  // Verified inside the window is empty here even though
  // every record has a verified date.
  for (const q of ['which client verified within 30 days should I call first?',
    'which client was verified in the last 30 days, call first?']) {
    const a = ask(q).answer;
    assert.match(a, /Verified in the last 30 days: 0 of 10 clients\./);
    assert.match(a,
      /Call first among verified in the last 30 days clients: nobody, there are 0 verified in the last 30 days clients in the flagged queue/);
    assert.doesNotMatch(a, /Call first among verified clients: CL-001/);
  }

  // Guards: bare last-verified date ask and window roster
  // without a call word keep their own paths.
  assert.match(ask('when was each client last verified?').answer,
    /Last verified: every dated client was last verified on the same date, 2026-11-24/);
  assert.match(ask('which clients have not been verified in the last 30 days?').answer,
    /Not verified in the last 30 days: 10 of 10 clients/);
  assert.match(ask('who should I call last?').answer,
    /Call last: CL-010 · Johansson Property Management, last in the flagged queue/);
});

test('59) ask verified-scope completeness intersection and scoped recency tie honesty', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: all 10 dated 2026-11-24 (36d ago), complete
  // CL-004/CL-006/CL-007, missing-info the other 7. Before,
  // verified was not a state candidate, so only the bare
  // complete list or the all-records percentage answered and
  // the scoped denominator was never stated.
  for (const q of ['how many verified clients are complete?',
    'kitne verified clients complete hain?']) {
    assert.match(ask(q).answer,
      /Among verified clients \(10\), complete: 3 \(30% of verified clients\): CL-004 · Birchfieldline Hotel; CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic\./);
  }
  assert.match(ask('what percentage of verified clients are missing info?').answer,
    /Among verified clients \(10\), missing info: 7 \(70% of verified clients\)/);

  // Inside the window the pool is empty: the intersection is
  // 0 with an undefined share, never the 3 complete records
  // listed as if they answered, and never 0% over nothing.
  const inside = ask('how many clients verified in the last 30 days are complete?').answer;
  assert.match(inside,
    /Among verified in the last 30 days clients \(0\), complete: 0 \(share undefined, pool is empty\)\./);
  assert.doesNotMatch(inside, /Complete records \(3/);
  assert.match(ask('what share of unverified clients are complete?').answer,
    /Share: undefined \(0 of 0 unverified clients, pool is empty\)\./);

  // Outside the window is the whole stale pool, scoped as such.
  assert.match(ask('what percentage of clients not verified in 30 days are missing info?').answer,
    /Among not verified in the last 30 days clients \(10\), missing info: 7 \(70% of not verified in the last 30 days clients\)/);
  assert.match(ask('30 din se verified nahi hai, kitne complete hain?').answer,
    /Among not verified in the last 30 days clients \(10\), complete: 3 \(30% of not verified in the last 30 days clients\)/);

  // Completeness-scoped recency names the tie set instead of
  // leaving the reader to intersect the full roster by eye.
  for (const q of ['which complete client was verified most recently?',
    'sabse recently verified complete client kaun sa hai?']) {
    assert.match(ask(q).answer,
      /Most recently verified among complete clients: 2026-11-24 \(36d ago\), tied 3 of 3 complete clients: CL-004 · Birchfieldline Hotel; CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic\./);
  }

  // Guards: bare complete list and bare percentage keep theirs.
  assert.match(ask('which clients are complete?').answer,
    /Complete records \(3, no missing information\)/);
  assert.match(ask('what percentage of records are stale?').answer,
    /Stale: 100% \(10 of 10 records\)\./);
});

test('60) ask window+completeness call intersection and window-scoped queue position', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: all 10 dated 2026-11-24 (36d ago), complete
  // CL-004/CL-006/CL-007, missing-info the other 7. Before,
  // the window scope swallowed completeness: complete +
  // not-verified-in-30-days named CL-001 (missing-info) and
  // the missing-info next list walked into complete CL-004.
  for (const q of ['complete clients not verified in 30 days, who should I call first?',
    '30 din se verified nahi aur complete hai, pehle kise call karun?']) {
    assert.match(ask(q).answer,
      /Call first among complete and not verified in the last 30 days clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete and not verified in the last 30 days clients in the flagged queue \(4th of 10 overall; complete means no missing information, but the record is still stale and flagged\)\. Next complete and not verified in the last 30 days in queue: CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic\./);
  }
  assert.match(ask('missing info clients not verified in 30 days, call first?').answer,
    /Call first among missing-info and not verified in the last 30 days clients: CL-001 · Rossi Fabrication, 1st of 7 missing-info and not verified in the last 30 days clients in the flagged queue \(1st of 10 overall\)\. Next missing-info and not verified in the last 30 days in queue: CL-002 · Alder Manufacturing; CL-003 · Rossi Foundation; CL-005 · MacLeod & Lindgren Engineering\./);
  // Inside the window the intersection is empty: nobody,
  // never a complete record named as the pick.
  const inside = ask('complete clients verified in the last 30 days, who should I call first?').answer;
  assert.match(inside,
    /Call first among complete and verified in the last 30 days clients: nobody, there are 0 complete and verified in the last 30 days clients in the flagged queue \(10 flagged\)/);
  assert.doesNotMatch(inside, /Call first among complete and verified in the last 30 days clients: CL-/);

  // Window-scoped queue position: outside form names the
  // window pool (before it said "none of them is an
  // unverified client"); inside form states nobody holds a
  // position in the empty verified-in-window pool.
  assert.match(ask('Rossi not verified in 30 days queue mein kis number par hai?').answer,
    /"rossi" matches 2 clients, so there is no single queue position: CL-001 · Rossi Fabrication is 1st of 10 among not verified in the last 30 days clients \(1st of 10 overall\); CL-003 · Rossi Foundation is 3rd of 10 among not verified in the last 30 days clients \(3rd of 10 overall\)/);
  assert.match(ask('what position is Rossi in the queue among clients verified in the last 30 days?').answer,
    /None of them is a verified-in-the-last-30-days client \(0 verified in the last 30 days clients\), so none holds a position among verified in the last 30 days clients; the places below are in the flagged queue\./);

  // Guards: bare window call and bare complete call unchanged.
  assert.match(ask('clients not verified in 30 days, who should I call first?').answer,
    /Call first among not verified in the last 30 days clients: CL-001 · Rossi Fabrication, 1st of 10/);
  assert.match(ask('which complete client should I call first?').answer,
    /Call first among complete clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete clients/);
});

test('61) ask window-scoped group share, verified+complete call and queue intersections', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: all 10 dated 2026-11-24 (36d ago), so the
  // not-verified-in-30-days pool is all 10 and the
  // verified-in-window pool is empty. Before, the window
  // share answered the unscoped shared-manager list with no
  // percentages and singletons dropped.
  for (const q of ['what share of clients not verified in 30 days by account manager?',
    '30 din se verified nahi wale clients ka share account manager ke hisaab se?']) {
    assert.match(ask(q).answer,
      /Share of not verified in the last 30 days clients by manager: Harpreet Gill 40\.0% \(4 of 10: CL-004 · Birchfieldline Hotel, CL-008 · Juniper Machining, CL-009 · Clearwaterline Chartered Accountants, CL-010 · Johansson Property Management\); Lucia Fernandez 40\.0% \(4 of 10: CL-001 · Rossi Fabrication, CL-003 · Rossi Foundation, CL-005 · MacLeod & Lindgren Engineering, CL-006 · Westbrook Wellness Clinic\); Kevin Nakamura 10\.0% \(1 of 10: CL-002 · Alder Manufacturing\); Tom Becker 10\.0% \(1 of 10: CL-007 · Ahmed Medical Clinic\)\./);
  }
  assert.match(ask('what share of clients not verified in 30 days by tech lead?').answer,
    /Share of not verified in the last 30 days clients by tech lead: Yuki Tanabe 40\.0% \(4 of 10: CL-001 · Rossi Fabrication, CL-002 · Alder Manufacturing, CL-006 · Westbrook Wellness Clinic, CL-008 · Juniper Machining\); Emily Sorensen 30\.0% \(3 of 10: CL-003 · Rossi Foundation, CL-005 · MacLeod & Lindgren Engineering, CL-007 · Ahmed Medical Clinic\); Aisha Bello 10\.0% \(1 of 10: CL-009 · Clearwaterline Chartered Accountants\); Chris Petrakis 10\.0% \(1 of 10: CL-010 · Johansson Property Management\); Marcus Whitfield 10\.0% \(1 of 10: CL-004 · Birchfieldline Hotel\)\./);
  // Empty pool: share undefined, never the unscoped list.
  const emptyShare = ask('what share of clients verified in the last 30 days by account manager?').answer;
  assert.match(emptyShare,
    /Share of verified in the last 30 days clients by manager: no verified in the last 30 days clients \(0 of 10\), so the share is undefined for every manager\./);
  assert.doesNotMatch(emptyShare, /Clients sharing a manager/);

  // Plain verified + complete call intersection: before,
  // CL-001 (missing-info) answered.
  for (const q of ['which verified complete client should I call first?',
    'verified aur complete client ko pehle call karun to kise?']) {
    assert.match(ask(q).answer,
      /Call first among complete and verified clients: CL-004 · Birchfieldline Hotel, 1st of 3 complete and verified clients in the flagged queue \(4th of 10 overall; complete means no missing information, but the record is still stale and flagged\)\. Next complete and verified in queue: CL-006 · Westbrook Wellness Clinic; CL-007 · Ahmed Medical Clinic\./);
  }

  // Queue position intersections: completeness axis joins
  // the window scope instead of being swallowed by it.
  assert.match(ask('what position is Birchfieldline in the queue among complete clients not verified in 30 days?').answer,
    /CL-004 · Birchfieldline Hotel is 1st of 3 among complete and not verified in the last 30 days clients in the flagged call queue\. Overall: CL-004 · Birchfieldline Hotel is 4th of 10/);
  assert.match(ask('what position is Rossi in the queue among missing info clients not verified in 30 days?').answer,
    /CL-001 · Rossi Fabrication is 1st of 7 among missing-info and not verified in the last 30 days clients \(1st of 10 overall\); CL-003 · Rossi Foundation is 3rd of 7 among missing-info and not verified in the last 30 days clients \(3rd of 10 overall\)/);
  // Guards: bare window position and bare missing-info
  // position unchanged.
  assert.match(ask('what position is Birchfieldline in the queue among missing info clients?').answer,
    /CL-004 · Birchfieldline Hotel is not a missing-info client, so it holds no position among missing-info clients \(7 missing-info in the queue\)/);
});

test('62) ask window-scoped group share ordinal distinct level', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline: not-verified-in-30-days pool is all 10.
  // Manager shares: Harpreet/Lucia 40% tied top, Kevin/Tom
  // 10%. City shares: Metro Vancouver 40%, Calgary/Fraser
  // Valley 20%, Portland/Seattle 10%. Before, the ordinal
  // was ignored and only the full share list answered.
  for (const q of ['who is the second manager by share of clients not verified in 30 days?',
    '30 din se verified nahi wale clients ke share mein dusra manager kaun hai?']) {
    assert.match(ask(q).answer,
      /Second distinct share level by manager among not verified in the last 30 days clients: Kevin Nakamura and Tom Becker \(10\.0% each, 1 of 10; top level 40\.0% held by Harpreet Gill and Lucia Fernandez\)\. Share of not verified in the last 30 days clients by manager:/);
  }
  assert.match(ask('who is the second city by share of clients not verified in 30 days?').answer,
    /Second distinct share level by city among not verified in the last 30 days clients: Calgary, AB and Fraser Valley, BC \(20\.0% each, 2 of 10; top level 40\.0% held by Metro Vancouver, BC\)\./);
  assert.match(ask('who is the third city by share of clients not verified in 30 days?').answer,
    /Third distinct share level by city among not verified in the last 30 days clients: Portland, OR and Seattle, WA \(10\.0% each, 1 of 10;/);
  // Beyond the distinct levels: honest none, levels named.
  assert.match(ask('who is the fourth city by share of clients not verified in 30 days?').answer,
    /Fourth distinct share level by city among not verified in the last 30 days clients: none, there are only 3 distinct share levels \(40\.0%, 20\.0%, 10\.0%\)\./);
  // Empty pool: share undefined, no ordinal pick invented.
  const empty = ask('who is the second manager by share of clients verified in the last 30 days?').answer;
  assert.match(empty,
    /Share of verified in the last 30 days clients by manager: no verified in the last 30 days clients \(0 of 10\), so the share is undefined for every manager\./);
  assert.doesNotMatch(empty, /distinct share level/);
  // Guard: plain share list unchanged, no ordinal headline.
  assert.doesNotMatch(
    ask('what share of clients not verified in 30 days by account manager?').answer,
    /distinct share level/);
});

test('63) ask named-person pool share, two-person share difference, state-group ordinal distinct level', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline (QA-derived): stale pool 10, Harpreet 4 stale
  // (40%), Kevin 1 (10%), Lucia 3 of 7 missing-info (42.9%).
  // Before, named share answered only the client list and the
  // difference form only the second person's card.
  for (const q of ['what is the difference in share of stale clients between Harpreet Gill and Kevin Nakamura?',
    'Harpreet Gill aur Kevin Nakamura ke stale clients ke share mein kitna farak hai?',
    'what is the difference in stale client count between Harpreet Gill and Kevin Nakamura?']) {
    assert.match(ask(q).answer,
      /Difference in share of stale clients between Harpreet Gill and Kevin Nakamura: Harpreet Gill holds 3 more stale clients, a 30\.0 percentage point share difference \(Harpreet Gill 4 of 10 = 40% vs Kevin Nakamura 1 of 10 = 10%\)\./);
  }
  for (const q of ['what share of stale clients does Harpreet Gill manage?',
    'stale clients mein Harpreet Gill ka share kitna hai?']) {
    assert.match(ask(q).answer,
      /That is 40% of all stale clients \(4 of 10\)\./);
  }
  assert.match(ask('what share of clients with missing information does Lucia Fernandez manage?').answer,
    /That is 42\.9% of all missing info clients \(3 of 7\)\./);
  // State-group ordinal: distinct levels, like window share.
  // Stale per manager levels 4 (Harpreet/Lucia), 1 (Kevin/Tom);
  // missing-info per city levels 2 (Metro/Fraser), 1 (rest).
  assert.match(ask('who is the second manager by stale clients?').answer,
    /Second distinct level by stale clients per manager: Kevin Nakamura and Tom Becker \(1 each; top level 4 held by Harpreet Gill and Lucia Fernandez\)\./);
  assert.match(ask('who is the second city by missing-info clients?').answer,
    /Second distinct level by missing info clients per city: Calgary, AB and Portland, OR and Seattle, WA \(1 each; top level 2 held by Metro Vancouver, BC and Fraser Valley, BC\)\./);
  assert.match(ask('second manager by share of stale clients?').answer,
    /Second distinct level by stale clients per manager: Kevin Nakamura and Tom Becker \(1 each, 10\.0% of stale clients;/);
  // Beyond distinct levels: honest none.
  assert.match(ask('who is the third manager by stale clients?').answer,
    /Third distinct level by stale clients per manager: none, there are only 2 distinct levels \(4, 1\)\./);
  // Guards: most-clients ranking and plain person list unchanged.
  assert.match(ask('which manager has the most stale clients?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.doesNotMatch(ask('which clients does Harpreet Gill manage?').answer,
    /of all stale clients/);
});

test('64) ask role-footprint ordinal distinct level (manager/tech lead by devices/users)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline (QA-derived): 10 clients, 863 devices, 565 users.
  // Manager devices 276/272/187/128, manager users
  // 187/164/128/86, tech-lead devices 378/361/62/58/4 — no
  // ties, every holder its own distinct level. Before, the
  // ordinal was ignored and only the most-headline answered.
  for (const q of ['who is the second manager by devices?',
    'dusra manager devices ke hisab se kaun hai?']) {
    assert.match(ask(q).answer,
      /Second distinct level by devices per manager: Tom Becker \(272 devices across 1 client; top level 276 held by Kevin Nakamura\)\./);
  }
  assert.match(ask('who is the third manager by devices?').answer,
    /Third distinct level by devices per manager: Lucia Fernandez \(187 devices across 4 clients; top level 276 held by Kevin Nakamura\)\./);
  assert.match(ask('who is the second tech lead by devices?').answer,
    /Second distinct level by devices per tech lead: Emily Sorensen \(361 devices across 3 clients; top level 378 held by Yuki Tanabe\)\./);
  assert.match(ask('who is the second manager by users?').answer,
    /Second distinct level by users per manager: Kevin Nakamura \(164 users across 1 client; top level 187 held by Tom Becker\)\./);
  // Beyond distinct levels: honest none, levels named (only
  // 4 managers, so no fifth exists at any tie reading).
  assert.match(ask('who is the fifth manager by devices?').answer,
    /Fifth distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  // Guard: most-ranking unchanged, no ordinal headline.
  assert.match(ask('which manager has the most devices?').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)\./);
  assert.doesNotMatch(ask('which manager has the most devices?').answer,
    /distinct level/);
});

test('65) ask group-footprint average + ordinal distinct level (city/stack/industry/compliance)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline (QA-derived): city device totals Metro 396/4,
  // Calgary 338/2, Fraser 86/2, Seattle 36, Portland 7, so
  // averages rank Calgary 169 > Metro 99 > Fraser 43. Stack
  // averages ARCH-01 167 > ARCH-02 124.7; industry averages
  // Healthcare 167 > Manufacturing 105.3. Before, "average"
  // was ignored in the group branch and the total ranking
  // answered (Calgary named second city).
  for (const q of ['who is the second city by average devices?',
    'second city average devices mein kaun hai?']) {
    assert.match(ask(q).answer,
      /Second distinct level by average devices per location: Metro Vancouver, BC \(99 devices average per client \(396 total across 4 clients\); top level 169 held by Calgary, AB\)\./);
  }
  assert.match(ask('who is the second stack by average devices?').answer,
    /Second distinct level by average devices per stack archetype: Decision Record DR-ARCH-02: Appliance Continuity \(124\.7 devices average per client \(374 total across 3 clients\); top level 167 held by Decision Record DR-ARCH-01: Harbour Standard\)\./);
  assert.match(ask('who is the second industry by average devices?').answer,
    /Second distinct level by average devices per industry: Manufacturing and distribution \(105\.3 devices average per client \(316 total across 3 clients\); top level 167 held by Healthcare and dental\)\./);
  assert.match(ask('which city has the highest average devices?').answer,
    /Highest average devices by location: Calgary, AB \(169 devices average per client, 338 total across 2 clients\)\./);
  // Compliance device totals 334/330/120/62/62: the tied pair
  // is one distinct level, named together; no fifth level.
  // Before, list position named PCI fourth and PIPEDA fifth.
  assert.match(ask('who is the fourth compliance framework by devices?').answer,
    /Fourth distinct level by total devices per compliance framework: PCI DSS card payments and PIPEDA privacy \(62 devices total each; top level 334 held by Provincial health privacy law\)\./);
  assert.match(ask('who is the fifth compliance framework by devices?').answer,
    /Fifth distinct level by total devices per compliance framework: none, there are only 4 distinct levels \(334, 330, 120, 62\)\./);
  // Guards: total ordinal and most-total headlines unchanged.
  assert.match(ask('who is the second city by devices?').answer,
    /Second largest location by total devices: Calgary, AB \(338 devices total across 2 clients, rank 2 of 5 locations\)\./);
  assert.doesNotMatch(ask('who is the second city by devices?').answer,
    /average/);
});

test('66) ask ordinal vocabulary sixth..tenth (English, digit, Hinglish) + queue ordinal', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Baseline (QA-derived): city device levels 396/338/86/36/7
  // (5 cities), industry levels 334/316/82/62/58/7/4 (7),
  // manager levels 276/272/187/128 (4), queue CL-001..CL-010.
  // Before, sixth..tenth fell out of the vocabulary into a
  // generic match list, and digit forms read "Sixthth".
  assert.match(ask('who is the sixth city by devices?').answer,
    /Sixth distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('chhatha city devices mein kaun hai?').answer,
    /Sixth distinct level by total devices per location: none/);
  assert.match(ask('who is the sixth manager by devices?').answer,
    /Sixth distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('who is the seventh industry by devices?').answer,
    /Seventh largest industry by total devices: Real estate and property management \(4 devices total across 1 client, rank 7 of 7 industries\)\./);
  assert.match(ask('who is the 6th industry by devices?').answer,
    /Sixth largest industry by total devices: Nonprofit \(7 devices total across 1 client, rank 6 of 7 industries\)\./);
  assert.match(ask('who is the eighth industry by devices?').answer,
    /Eighth distinct level by total devices per industry: none, there are only 7 distinct levels \(334, 316, 82, 62, 58, 7, 4\)\./);
  // State-group ordinal: distinct levels, honest none past them.
  assert.match(ask('who is the sixth stale city by devices?').answer,
    /Sixth city by devices in stale clients: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('who is the second stale city by devices?').answer,
    /Second city by devices in stale clients: Calgary, AB \(338 devices across 2 stale clients, rank 2 of 5 cities\)\./);
  // Queue ordinal without a call verb, plus call/digit/Hinglish.
  for (const q of ['who is the tenth client in the queue?',
    'queue mein dasva kaun hai?', 'who should I call tenth?',
    'who should I call 10th?']) {
    assert.match(ask(q).answer,
      /Call tenth: CL-010 · Johansson Property Management, tenth in the flagged queue/);
  }
  // Bare client ordinal ranks distinct levels like every other
  // ordinal path: 8 device levels, so tenth is honestly none
  // (the tied 4-device bottom level is eighth, both named).
  assert.match(ask('who is the tenth largest client by devices?').answer,
    /Tenth largest client by devices: none, there are only 8 distinct levels \(276, 272, 82, 62, 58, 36, 7, 4\) across 10 clients\./);
  assert.match(ask('who is the eighth largest client by devices?').answer,
    /Eighth largest client by devices: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(4 devices each,/);
  // Guards: fifth-and-below headlines unchanged.
  assert.match(ask('who is the second city by devices?').answer,
    /Second largest location by total devices: Calgary, AB \(338 devices total across 2 clients, rank 2 of 5 locations\)\./);
});

test('67) ask ordinal vocabulary eleventh..twentieth + state-group ordinal without clients token', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ordinal-11-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, eleventh+/11th+/gyarahva fell out of the vocabulary
  // into a generic match list (or an unscoped most headline),
  // and "stale mein chhatha city" answered the bare stale list
  // because the state-group path demanded a clients token.
  assert.match(ask('who is the eleventh city by devices?').answer,
    /Eleventh distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('who is the 11th manager by devices?').answer,
    /Eleventh distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('who is the twelfth industry by devices?').answer,
    /Twelfth distinct level by total devices per industry: none, there are only 7 distinct levels \(334, 316, 82, 62, 58, 7, 4\)\./);
  for (const q of ['who is the eleventh client in the queue?',
    'queue mein gyarahva client kaun hai?',
    'who should I call eleventh?']) {
    assert.match(ask(q).answer,
      /Call eleventh: nobody, the flagged queue has only 10 records, so there is no eleventh in queue\./);
  }
  // State-group ordinal stands without a clients token.
  assert.match(ask('stale mein chhatha city kaun hai?').answer,
    /Sixth distinct level by stale clients per city: none, there are only 3 distinct levels \(4, 2, 1\)\./);
  assert.match(ask('missing info mein teesra city kaun hai?').answer,
    /Third distinct level by missing info clients per city: none, there are only 2 distinct levels \(2, 1\)\./);
  // Guards: in-range ordinals unchanged.
  assert.match(ask('who is the tenth client in the queue?').answer,
    /Call tenth: CL-010 · Johansson Property Management, tenth in the flagged queue/);
  assert.match(ask('stale clients mein dusra manager kaun hai?').answer,
    /Second distinct level by stale clients per manager: Kevin Nakamura and Tom Becker \(1 each; top level 4 held by Harpreet Gill and Lucia Fernandez\)\./);
});

test('68) ask ordinal vocabulary twenty-first..thirtieth (compound, digit, Hinglish)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ordinal-21-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, twenty-first/21st/ikkisva fell out of the vocabulary
  // into a generic match list (or an unscoped most headline),
  // while eleventh..twentieth answered honest-none. Expected
  // levels derived read-only from graph.json by the QA seat.
  assert.match(ask('who is the twenty-first city by devices?').answer,
    /Twenty-first distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('who is the twenty first city by devices?').answer,
    /Twenty-first distinct level by total devices per location: none, there are only 5 distinct levels/);
  assert.match(ask('who is the 21st manager by devices?').answer,
    /Twenty-first distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('who is the twenty-second industry by devices?').answer,
    /Twenty-second distinct level by total devices per industry: none, there are only 7 distinct levels \(334, 316, 82, 62, 58, 7, 4\)\./);
  assert.match(ask('who is the thirtieth stack by devices?').answer,
    /Thirtieth distinct level by total devices per stack archetype: none, there are only 5 distinct levels \(374, 334, 86, 65, 4\)\./);
  for (const q of ['who is the twenty-first client in the queue?',
    'queue mein ikkisva client kaun hai?',
    'who should I call twenty-first?']) {
    assert.match(ask(q).answer,
      /Call twenty-first: nobody, the flagged queue has only 10 records, so there is no twenty-first in queue\./);
  }
  // Guards: in-range ordinals unchanged, teesra stays third.
  assert.match(ask('who is the tenth client in the queue?').answer,
    /Call tenth: CL-010 · Johansson Property Management, tenth in the flagged queue/);
  assert.match(ask('stale mein teesra compliance kaun hai?').answer,
    /Third distinct level by stale clients per compliance framework: none, there are only 2 distinct levels \(2, 1\)\./);
});

test('69) ask reverse ordinals (second last / penultimate / aakhri)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-rev-ordinal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, "second last city" ranked from the top and answered
  // Calgary (second LARGEST), "second-last"/"penultimate" fell
  // out of the vocabulary into a generic match list, and a bare
  // "last" named nobody. Expected levels derived read-only from
  // graph.json by the QA seat: cities by devices 396/338/86/36/7,
  // client device levels from the bottom 4 (tie), 7, 36, ...
  for (const q of ['who is the second last city by devices?',
    'second-last city by devices?',
    'dusra aakhri sheher devices ke hisaab se?']) {
    assert.match(ask(q).answer,
      /Second last location by total devices: Seattle, WA \(36 devices total across 1 client; bottom level 7 held by Portland, OR\)\./);
  }
  for (const q of ['who is the last city by devices?',
    'aakhri sheher devices ke hisaab se?']) {
    assert.match(ask(q).answer,
      /Last location by total devices: Portland, OR \(7 devices total across 1 client; bottom level 7 held by Portland, OR\)\./);
  }
  for (const q of ['who is the penultimate client by devices?',
    'who is the second last client by devices?']) {
    assert.match(ask(q).answer,
      /Second last client by devices: CL-003 · Rossi Foundation \(7 devices, distinct level 2 from the bottom of 8 distinct levels across 10 clients, 863 devices total\)\./);
  }
  assert.match(ask('who is the last client by devices?').answer,
    /Last client by devices: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(4 devices each, distinct level 1 from the bottom of 8 distinct levels across 10 clients, 863 devices total\)\./);
  assert.match(ask('who is the sixth last city by devices?').answer,
    /Sixth last location by total devices: none, there are only 5 distinct levels \(7, 36, 86, 338, 396\)\./);
  // Guards: top ordinals and call-last unchanged.
  assert.match(ask('who is the second city by devices?').answer,
    /Second largest location by total devices: Calgary, AB \(338 devices total across 2 clients, rank 2 of 5 locations\)\./);
  assert.match(ask('who should I call last?').answer,
    /Call last: CL-010 · Johansson Property Management, last in the flagged queue/);
});

test('70) ask generic ordinals past thirtieth (English, digit, Hinglish, hundredth)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ordinal-generic-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, thirty-first/31st/iktisva fell out of the vocabulary
  // into a generic match list and each fix only extended the
  // ordinal word tables by ten. Generic ordinal helpers now
  // parse/generate any ordinal up to 999. Expected levels
  // derived read-only from graph.json by the QA seat: cities
  // 396/338/86/36/7, managers 276/272/187/128.
  assert.match(ask('who is the thirty-first city by devices?').answer,
    /Thirty-first distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('who is the thirty first city by devices?').answer,
    /Thirty-first distinct level by total devices per location: none, there are only 5 distinct levels/);
  assert.match(ask('who is the 41st city by devices?').answer,
    /Forty-first distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('who is the hundredth manager by devices?').answer,
    /Hundredth distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('iktisva city by devices?').answer,
    /Thirty-first distinct level by total devices per location: none, there are only 5 distinct levels/);
  assert.match(ask('stale mein iktisva city?').answer,
    /Thirty-first distinct level by stale clients per city: none, there are only 3 distinct levels \(4, 2, 1\)\./);
  assert.match(ask('who is the forty-first city by share of clients not verified in 30 days?').answer,
    /Forty-first distinct share level by city among not verified in the last 30 days clients: none, there are only 3 distinct share levels/);
  for (const q of ['who is the thirty-first client in the queue?',
    'queue mein chalisva client kaun hai?']) {
    assert.match(ask(q).answer,
      /Call (thirty-first|fortieth): nobody, the flagged queue has only 10 records/);
  }
  assert.match(ask('who is the thirty-first last city by devices?').answer,
    /Thirty-first last location by total devices: none, there are only 5 distinct levels \(7, 36, 86, 338, 396\)\./);
  // Guards: in-range and reverse ordinals unchanged.
  assert.match(ask('who is the second city by devices?').answer,
    /Second largest location by total devices: Calgary, AB \(338 devices total across 2 clients, rank 2 of 5 locations\)\./);
  assert.match(ask('who is the second last city by devices?').answer,
    /Second last location by total devices: Seattle, WA \(36 devices total across 1 client; bottom level 7 held by Portland, OR\)\./);
});

test('71) ask ordinal ratio/workload + Hinglish 41..60', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ordinal-ratio-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, Hinglish iktalisva (41st) fell into a generic match,
  // ordinal+ratio answered total devices or the highest headline,
  // and ordinal+workload answered the most-clients tie. Expected
  // levels derived read-only from graph.json by the QA seat:
  // manager ratio Kevin 1.68, Harpreet 1.49, Lucia 1.46, Tom 1.45;
  // workload levels 4 (Harpreet/Lucia) then 1 (Kevin/Tom); client
  // ratio third level CL-002 1.68; city ratio second Calgary 1.63.
  assert.match(ask('iktalisva city devices mein kaun hai?').answer,
    /Forty-first distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('bayalisva manager devices mein kaun hai?').answer,
    /Forty-second distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('who is the second manager by devices per user ratio?').answer,
    /Second distinct level by devices per user ratio per manager: Harpreet Gill \(1\.49 devices per user, 128 devices \/ 86 users across 4 clients; top level 1\.68 held by Kevin Nakamura\)\./);
  assert.match(ask('which manager has the highest devices per user ratio?').answer,
    /Highest devices per user ratio by manager: Kevin Nakamura \(1\.68 devices per user, 276 devices \/ 164 users across 1 client\)\./);
  assert.match(ask('who is the second manager by workload?').answer,
    /Second distinct level by clients per manager: Kevin Nakamura and Tom Becker \(1 client each; top level 4 held by Harpreet Gill and Lucia Fernandez\)\./);
  assert.match(ask('dusra manager workload mein kaun hai?').answer,
    /Second distinct level by clients per manager: Kevin Nakamura and Tom Becker/);
  assert.match(ask('who is the third client by devices per user?').answer,
    /Third distinct level by devices per user per client: CL-002 · Alder Manufacturing \(1\.68 devices per user, 276 devices, 164 users; top level 2\.00 held by CL-008/);
  assert.match(ask('who is the second city by devices per user ratio?').answer,
    /Second distinct level by devices per user ratio per location: Calgary, AB \(1\.63 devices per user, 338 devices \/ 207 users across 2 clients; top level 1\.71 held by Seattle, WA\)\./);
  // Guards: plain ratio/workload headlines unchanged.
  assert.match(ask('which city has the highest devices per user ratio?').answer,
    /Highest devices per user ratio by location: Seattle, WA/);
  assert.match(ask('average devices per user').answer,
    /Average devices per user: 1\.53 \(863 devices \/ 565 users across 10 clients\)/);
});

test('72) ask reverse ratio ordinal + Hinglish 61..80', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-reverse-ratio-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, iksathva (61st) fell into a generic match, reverse
  // ratio ranked from the top ("second last manager by ratio"
  // named Harpreet, second highest), bare "by ratio" named
  // nobody, and tech-lead ratio answered workload. Expected
  // levels derived read-only from graph.json by the QA seat:
  // manager ratio ascending Tom 1.45, Lucia 1.46, Harpreet 1.49,
  // Kevin 1.68; tech lead Emily 1.42, Marcus 1.44; city Fraser
  // Valley 1.34, Portland 1.40; client CL-005 1.32, CL-003 1.40.
  assert.match(ask('iksathva city devices mein kaun hai?').answer,
    /Sixty-first distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('who is the second last manager by devices per user ratio?').answer,
    /Second last manager by devices per user ratio: Lucia Fernandez \(1\.46 devices per user, 187 devices \/ 128 users across 4 clients; bottom level 1\.45 held by Tom Becker\)\./);
  assert.match(ask('who is the last manager by ratio?').answer,
    /Last manager by devices per user ratio: Tom Becker \(1\.45 devices per user/);
  assert.match(ask('dusra aakhri manager ratio mein kaun hai?').answer,
    /Second last manager by devices per user ratio: Lucia Fernandez/);
  assert.match(ask('who is the second last city by ratio?').answer,
    /Second last location by devices per user ratio: Portland, OR \(1\.40 devices per user, 7 devices \/ 5 users across 1 client; bottom level 1\.34 held by Fraser Valley, BC\)\./);
  assert.match(ask('who is the second last client by devices per user?').answer,
    /Second last client by devices per user: CL-003 · Rossi Foundation \(1\.40 devices per user, 7 devices, 5 users; bottom level 1\.32 held by CL-005/);
  assert.match(ask('who is the second last tech lead by ratio?').answer,
    /Second last tech lead by devices per user ratio: Marcus Whitfield \(1\.44 devices per user, 62 devices \/ 43 users across 1 client; bottom level 1\.42 held by Emily Sorensen\)\./);
  // Guards: top ordinal and plain ratio headlines unchanged.
  assert.match(ask('who is the second manager by devices per user ratio?').answer,
    /Second distinct level by devices per user ratio per manager: Harpreet Gill/);
  assert.match(ask('which manager has the highest devices per user ratio?').answer,
    /Highest devices per user ratio by manager: Kevin Nakamura/);
  assert.match(ask('who is the second manager by workload?').answer,
    /Second distinct level by clients per manager: Kevin Nakamura and Tom Becker/);
});

test('73) ask reverse workload/share ordinal + Hinglish 81..100', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-reverse-workload-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, ikyasiva (81st) fell into a generic match, reverse
  // workload ranked from the top ("second last manager by
  // workload" named the 1-client level, "last" named the
  // most-clients tie), and reverse manager share named the
  // second-largest holder with a shared-manager list prefixed.
  // Expected levels derived read-only from graph.json by the QA
  // seat: manager workload levels 4 (Harpreet/Lucia) and 1
  // (Kevin/Tom); tech lead 4/3/1; manager devices ascending
  // Harpreet 128 (14.8%), Lucia 187 (21.7%), Tom 272, Kevin 276
  // of 863 total; cities 396/338/86/36/7.
  assert.match(ask('ikyasiva city devices mein kaun hai?').answer,
    /Eighty-first distinct level by total devices per location: none, there are only 5 distinct levels \(396, 338, 86, 36, 7\)\./);
  assert.match(ask('sauva city devices mein kaun hai?').answer,
    /Hundredth distinct level by total devices per location: none, there are only 5 distinct levels/);
  assert.match(ask('who is the second last manager by workload?').answer,
    /Second last manager by workload: Harpreet Gill and Lucia Fernandez \(4 clients each; bottom level 1 held by Kevin Nakamura and Tom Becker\)\./);
  assert.match(ask('who is the last manager by workload?').answer,
    /Last manager by workload: Kevin Nakamura and Tom Becker \(1 client each/);
  assert.match(ask('dusra aakhri manager workload mein kaun hai?').answer,
    /Second last manager by workload: Harpreet Gill and Lucia Fernandez/);
  assert.match(ask('who is the third last manager by workload?').answer,
    /Third last manager by workload: none, there are only 2 distinct levels \(1, 4\)\./);
  assert.match(ask('who is the second last tech lead by workload?').answer,
    /Second last tech lead by workload: Emily Sorensen \(3 clients; bottom level 1 held by Aisha Bello and Chris Petrakis and Marcus Whitfield\)\./);
  assert.match(ask('who is the last tech lead by workload?').answer,
    /Last tech lead by workload: Aisha Bello and Chris Petrakis and Marcus Whitfield \(1 client each/);
  assert.match(ask('who is the second last manager by share of total devices?').answer,
    /Second last manager by share of total devices: Lucia Fernandez \(187 devices across 4 clients, 21\.7% of all devices; bottom level 128 held by Harpreet Gill\)\./);
  assert.doesNotMatch(ask('who is the second last manager by share of total devices?').answer,
    /Clients sharing a manager/);
  assert.match(ask('who is the last manager by share of total devices?').answer,
    /Last manager by share of total devices: Harpreet Gill \(128 devices across 4 clients, 14\.8% of all devices/);
  assert.match(ask('who is the second last tech lead by share of total devices?').answer,
    /Second last tech lead by share of total devices: Aisha Bello \(58 devices across 1 client, 6\.7% of all devices; bottom level 4 held by Chris Petrakis\)\./);
  // Guards: top ordinal, shared-manager and average-reverse
  // answers unchanged.
  assert.match(ask('who is the second manager by workload?').answer,
    /Second distinct level by clients per manager: Kevin Nakamura and Tom Becker/);
  assert.match(ask('who is the second manager by share of total devices?').answer,
    /Second distinct level by devices per manager: Tom Becker/);
  assert.match(ask('which clients share the same manager?').answer,
    /Clients sharing a manager: Harpreet Gill \(4\)/);
  assert.match(ask('who is the second last city by average devices?').answer,
    /Second last location by average devices per client: Seattle, WA/);
});

test('74) ask reverse state/window share + bottom-N', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-reverse-state-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, reverse state-share ranked from the top ("second
  // last manager by share of stale clients" named the bottom
  // level, bare "last" named nobody), window-share reverse did
  // the same, and bottom-N was ignored ("bottom 2 managers by
  // devices" answered the most-devices headline). Expected
  // levels derived read-only from graph.json by the QA seat:
  // stale per manager Harpreet/Lucia 4 (40%), Kevin/Tom 1 (10%);
  // manager devices ascending Harpreet 128, Lucia 187; cities
  // Portland 7, Seattle 36, Fraser Valley 86; tech leads Chris
  // 4, Aisha 58 of 863; workload Kevin/Tom 1 tied at bottom.
  assert.match(ask('who is the second last manager by share of stale clients?').answer,
    /Second last manager by share of stale clients: Harpreet Gill and Lucia Fernandez \(4 each, 40\.0% of stale clients; bottom level 1 held by Kevin Nakamura and Tom Becker\)\./);
  assert.match(ask('who is the last manager by share of stale clients?').answer,
    /Last manager by share of stale clients: Kevin Nakamura and Tom Becker \(1 each, 10\.0% of stale clients/);
  assert.match(ask('dusra aakhri manager stale clients ke share mein kaun hai?').answer,
    /Second last manager by share of stale clients: Harpreet Gill and Lucia Fernandez/);
  assert.match(ask('who is the second last manager by share of missing-info clients?').answer,
    /Second last manager by share of missing info clients: Kevin Nakamura \(1 each, 14\.3% of missing info clients; bottom level 0 held by Tom Becker\)\./);
  assert.match(ask('who is the second last manager by share of clients not verified in 30 days?').answer,
    /Second last manager by share of not verified in the last 30 days clients: Harpreet Gill and Lucia Fernandez \(40\.0% each, 4 of 10; bottom level 10\.0% held by Kevin Nakamura and Tom Becker\)\./);
  assert.match(ask('show the bottom 2 managers by devices').answer,
    /Bottom 2 managers by devices: Harpreet Gill 128 devices; Lucia Fernandez 187 devices\./);
  assert.match(ask('sabse kam devices wale 2 manager dikhao').answer,
    /Bottom 2 managers by devices: Harpreet Gill 128 devices; Lucia Fernandez 187 devices\./);
  assert.match(ask('show the bottom 3 cities by devices').answer,
    /Bottom 3 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86\./);
  assert.match(ask('bottom 2 cities by share of total devices').answer,
    /Bottom 2 locations by devices \(Portland, OR 7; Seattle, WA 36\) hold 43 of 863 devices combined \(5\.0% of all devices\)\./);
  assert.match(ask('bottom 2 tech leads by share of total devices').answer,
    /Bottom 2 tech leads by share of total devices: Chris Petrakis 4 devices \(0\.5% of all devices\); Aisha Bello 58 devices \(6\.7% of all devices\)\./);
  assert.match(ask('list the last 2 managers by workload').answer,
    /Bottom 2 managers by client count: Kevin Nakamura 1 \(CL-002 · Alder Manufacturing\); Tom Becker 1 \(CL-007 · Ahmed Medical Clinic\)\./);
  assert.match(ask('bottom 1 manager by workload').answer,
    /Bottom 1 managers by client count \(2 shown: tie at the cutoff\): Kevin Nakamura 1/);
  // Guards: top ordinal, top-N and reverse workload unchanged.
  assert.match(ask('who is the second manager by stale clients?').answer,
    /Second distinct level by stale clients per manager: Kevin Nakamura and Tom Becker/);
  assert.match(ask('top 2 managers by client count').answer,
    /Top 2 managers by client count: Harpreet Gill 4/);
  assert.match(ask('who is the second last manager by workload?').answer,
    /Second last manager by workload: Harpreet Gill and Lucia Fernandez/);
});

test('75) ask bare-last state + top-N footprint/state/open-questions', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-topn-state-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, bare-last state asks without a clients token
  // ("aakhri manager stale mein") answered the generic matched
  // list, top-N footprint/state asks got only the most headline
  // or the full list, bottom-N state fell out of the path (a
  // decision record answered), and bottom/top-N open questions
  // answered the bare list / workload ranking. Expected values
  // derived read-only from graph.json by the QA seat: stale per
  // manager Harpreet/Lucia 4, Kevin/Tom 1; manager devices Kevin
  // 276, Tom 272 of 863; tech-lead users Emily 254, Yuki 227,
  // Marcus 43; cities Metro Vancouver 396, Calgary 338.
  assert.match(ask('aakhri manager stale mein kaun hai?').answer,
    /Last manager by stale clients: Kevin Nakamura and Tom Becker \(1 each/);
  assert.match(ask('who is the last manager in stale?').answer,
    /Last manager by stale clients: Kevin Nakamura and Tom Becker \(1 each/);
  assert.match(ask('show the top 2 managers by devices').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  assert.match(ask('sabse zyada devices wale 2 manager dikhao').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  assert.match(ask('show the top 3 tech leads by users').answer,
    /Top 3 tech leads by users: Emily Sorensen 254 users; Yuki Tanabe 227 users; Marcus Whitfield 43 users\./);
  assert.match(ask('show the top 2 managers by share of total devices').answer,
    /Top 2 managers by share of total devices: Kevin Nakamura 276 devices \(32\.0% of all devices\); Tom Becker 272 devices \(31\.5% of all devices\)\./);
  assert.match(ask('show the top 2 cities by devices').answer,
    /Top 2 locations by total devices: Metro Vancouver, BC 396; Calgary, AB 338\./);
  assert.match(ask('show the bottom 2 managers by stale clients').answer,
    /Bottom 2 managers by stale clients: Kevin Nakamura 1; Tom Becker 1\./);
  assert.match(ask('show the top 2 managers by stale clients').answer,
    /Top 2 managers by stale clients: Harpreet Gill 4; Lucia Fernandez 4\./);
  assert.match(ask('show the bottom 2 cities by missing-info clients').answer,
    /Bottom 2 cities by missing info clients \(3 shown: tie at the cutoff\): Calgary, AB 1; Portland, OR 1; Seattle, WA 1\./);
  assert.match(ask('show the bottom 2 managers by open questions').answer,
    /Bottom 2 managers by open questions: Kevin Nakamura 1; Tom Becker 1\./);
  assert.match(ask('show the top 2 managers by open questions').answer,
    /Top 2 managers by open questions: Harpreet Gill 4; Lucia Fernandez 4\./);
  assert.doesNotMatch(ask('show the top 2 managers by open questions').answer,
    /Top 2 managers by client count/);
  assert.match(ask('who is the last manager by open questions?').answer,
    /Last manager by open questions: Kevin Nakamura and Tom Becker \(1 each/);
  // Guards: most, ordinal, bottom-N and top-N workload unchanged.
  assert.match(ask('which manager has the most stale clients?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('who is the second manager by devices?').answer,
    /Second distinct level by devices per manager: Tom Becker/);
  assert.match(ask('show the bottom 2 managers by devices').answer,
    /Bottom 2 managers by devices: Harpreet Gill 128 devices; Lucia Fernandez 187 devices\./);
  assert.match(ask('list the top 2 managers by workload').answer,
    /Top 2 managers by client count: Harpreet Gill 4/);
});

test('76) ask Hinglish top-N state + window-share slice + ratio group slices', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-topn-ratio-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, Hinglish top/bottom-N state asks without a clients
  // token ("sabse zyada stale wale 2 manager") fell to the
  // client-count ranking, top/bottom-N window-share asks
  // ignored the N and listed every group, and top/bottom-N
  // ratio group asks (manager, city, Hinglish) ignored the N
  // and direction, the highest headline answering a bottom
  // ask. Expected values from the full rankings in graph.json:
  // stale per manager Harpreet/Lucia 4, Kevin/Tom 1; missing
  // info Harpreet/Lucia 3; not-verified-in-30d shares
  // Harpreet/Lucia 40.0% (4 of 10), Kevin/Tom 10.0% (1 of 10);
  // manager devices-per-user Kevin 1.68, Harpreet 1.49, Lucia
  // 1.46, Tom 1.45; city Seattle 1.71, Calgary 1.63.
  assert.match(ask('sabse zyada stale wale 2 manager dikhao').answer,
    /Top 2 managers by stale clients: Harpreet Gill 4; Lucia Fernandez 4\./);
  assert.match(ask('sabse kam stale wale 2 manager dikhao').answer,
    /Bottom 2 managers by stale clients: Kevin Nakamura 1; Tom Becker 1\./);
  assert.match(ask('sabse zyada missing info wale 2 manager dikhao').answer,
    /Top 2 managers by missing info clients: Harpreet Gill 3; Lucia Fernandez 3\./);
  assert.doesNotMatch(ask('sabse zyada stale wale 2 manager dikhao').answer,
    /by client count/);
  assert.match(ask('show the top 2 managers by share of clients not verified in 30 days').answer,
    /Top 2 managers by share of not verified in the last 30 days clients: Harpreet Gill 40\.0% \(4 of 10\); Lucia Fernandez 40\.0% \(4 of 10\)\./);
  assert.match(ask('show the bottom 2 managers by share of clients not verified in 30 days').answer,
    /Bottom 2 managers by share of not verified in the last 30 days clients: Kevin Nakamura 10\.0% \(1 of 10\); Tom Becker 10\.0% \(1 of 10\)\./);
  assert.match(ask('show the top 2 managers by devices per user ratio').answer,
    /Top 2 managers by devices per user ratio: Kevin Nakamura 1\.68 \(276 devices, 164 users, 1 client\); Harpreet Gill 1\.49 \(128 devices, 86 users, 4 clients\)\./);
  assert.match(ask('show the bottom 2 managers by devices per user ratio').answer,
    /Bottom 2 managers by devices per user ratio: Tom Becker 1\.45 \(272 devices, 187 users, 1 client\); Lucia Fernandez 1\.46 \(187 devices, 128 users, 4 clients\)\./);
  assert.match(ask('show the top 2 cities by devices per user ratio').answer,
    /Top 2 locations by devices per user ratio: Seattle, WA 1\.71 \(36 devices, 21 users, 1 client\); Calgary, AB 1\.63 \(338 devices, 207 users, 2 clients\)\./);
  assert.match(ask('sabse zyada devices per user ratio wale 2 manager dikhao').answer,
    /Top 2 managers by devices per user ratio: Kevin Nakamura 1\.68/);
  // Guards: bare share, highest ratio and ordinal forms unchanged.
  assert.doesNotMatch(ask('what share of clients not verified in 30 days does each manager hold?').answer,
    /Top 2 managers by share/);
  assert.match(ask('which manager has the highest devices per user ratio?').answer,
    /Highest devices per user ratio by manager: Kevin Nakamura \(1\.68 devices per user/);
  assert.match(ask('which client has the highest devices per user ratio?').answer,
    /Highest devices per user: CL-008/);
});

test('77) ask client-ratio slices + Hinglish window-share slice', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-client-ratio-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, top/bottom-N client-ratio asks ignored the N and
  // direction (average / highest / lowest headline only), the
  // Hinglish bottom form never parsed (digit before "client"
  // missing from the bottom-N noun list), and Hinglish
  // window-share slices fell to the client-count ranking with
  // no share and no window scope. QA-derived from graph.json:
  // client ratio CL-008/CL-010 2.00 tied top, CL-001 1.71;
  // bottom CL-005 1.32, CL-003 1.40; not-verified-in-30d
  // shares Harpreet/Lucia 40.0% (4 of 10), Kevin/Tom 10.0%.
  assert.match(ask('show the top 2 clients by devices per user ratio').answer,
    /Top 2 clients by devices per user ratio: CL-008 · Juniper Machining 2\.00 \(4 devices, 2 users\); CL-010 · Johansson Property Management 2\.00 \(4 devices, 2 users\)\./);
  assert.match(ask('show the bottom 2 clients by devices per user ratio').answer,
    /Bottom 2 clients by devices per user ratio: CL-005 · MacLeod & Lindgren Engineering 1\.32 \(82 devices, 62 users\); CL-003 · Rossi Foundation 1\.40 \(7 devices, 5 users\)\./);
  assert.match(ask('sabse zyada ratio wale 2 client dikhao').answer,
    /Top 2 clients by devices per user ratio: CL-008/);
  assert.match(ask('sabse kam ratio wale 2 client dikhao').answer,
    /Bottom 2 clients by devices per user ratio: CL-005/);
  assert.match(ask('30 din se verified nahi wale sabse zyada share wale 2 manager dikhao').answer,
    /Top 2 managers by share of not verified in the last 30 days clients: Harpreet Gill 40\.0% \(4 of 10\); Lucia Fernandez 40\.0% \(4 of 10\)\./);
  assert.match(ask('30 din se verified nahi hai, sabse zyada wale 2 manager dikhao').answer,
    /Top 2 managers by share of not verified in the last 30 days clients: Harpreet Gill 40\.0%/);
  assert.match(ask('sabse kam share wale 2 manager dikhao 30 din se verified nahi').answer,
    /Bottom 2 managers by share of not verified in the last 30 days clients: Kevin Nakamura 10\.0% \(1 of 10\); Tom Becker 10\.0% \(1 of 10\)\./);
  assert.doesNotMatch(ask('show the top 2 managers by share of clients not verified in 30 days').answer,
    /by client count/);
  // Guards: highest/lowest/average and bare share unchanged.
  assert.match(ask('which client has the highest devices per user ratio?').answer,
    /Highest devices per user: CL-008/);
  assert.match(ask('which client has the lowest devices per user ratio?').answer,
    /Lowest devices per user: CL-005/);
  assert.doesNotMatch(ask('what share of clients not verified in 30 days does each manager hold?').answer,
    /Top 2 managers by share/);
});

test('78) ask word-number top/bottom slices (English + Hinglish)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-wordnum-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, word-number slices ignored the N: "top two managers
  // by devices" answered the most headline only, "bottom three
  // cities by devices" fell into a generic matched list, and
  // Hinglish "wale do manager" likewise lost the slice. Slice
  // parsers read digits, so normalizeAskTokens now converts a
  // number word only in slice position (after top/bottom/last
  // or wale/wali/wala). QA-derived from graph.json: manager
  // devices Kevin 276, Tom 272; city devices bottom Portland 7,
  // Seattle 36, Fraser Valley 86.
  assert.match(ask('show the top two managers by devices').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  assert.match(ask('show the bottom three cities by devices').answer,
    /Bottom 3 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86\./);
  assert.match(ask('sabse zyada devices wale do manager dikhao').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  assert.match(ask('sabse kam devices wale teen city dikhao').answer,
    /Bottom 3 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86\./);
  assert.match(ask('show the last two managers by devices').answer,
    /Bottom 2 managers by devices: Harpreet Gill 128 devices; Lucia Fernandez 187 devices\./);
  // Guards: digit slices and bare number words unchanged.
  assert.match(ask('show the top 2 managers by devices').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  assert.doesNotMatch(ask('which manager has the most devices?').answer,
    /Top \d+ managers by devices/);
});

test('79) ask word-number slices past twelve (teens, tens, compounds, Hinglish)', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-wordnum2-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, word numbers past twelve fell out of slice position:
  // "top fifteen managers by devices" answered a generic matched
  // list and "top twenty clients by devices" a stray node card,
  // while the digit forms sliced fine. normalizeAskTokens now
  // converts teens, tens, tens+ones compounds (spaced and
  // hyphenated) and Hinglish gyarah..bees in slice position only.
  // QA-derived from graph.json: manager devices Kevin 276, Tom
  // 272, Lucia 187, Harpreet 128; client devices CL-002 276,
  // CL-007 272, CL-005 82.
  assert.match(ask('show the top fifteen managers by devices').answer,
    /Top 15 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices; Harpreet Gill 128 devices\./);
  assert.match(ask('show the top twenty clients by devices').answer,
    /Top 20 clients by devices: CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272; CL-005 · MacLeod & Lindgren Engineering 82;/);
  assert.match(ask('show the top twenty five clients by devices').answer,
    /Top 25 clients by devices: CL-002 · Alder Manufacturing 276;/);
  assert.match(ask('show the top twenty-five clients by devices').answer,
    /Top 25 clients by devices: CL-002 · Alder Manufacturing 276;/);
  assert.match(ask('sabse zyada devices wale pandrah manager dikhao').answer,
    /Top 15 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the bottom thirteen cities by devices').answer,
    /Bottom 13 locations by total devices: Portland, OR 7; Seattle, WA 36;/);
  // Guards: word-number state/window-share/ratio slices and the
  // most headline stay as they were.
  assert.match(ask('show the top two managers by stale clients').answer,
    /Top 2 managers by stale clients: Harpreet Gill 4; Lucia Fernandez 4\./);
  assert.match(ask('show the top three clients by ratio').answer,
    /Top 3 clients by devices per user ratio: CL-008/);
  assert.doesNotMatch(ask('which manager has the most devices?').answer,
    /Top \d+ managers by devices/);
});

test('80) ask hundred / Hinglish 21+ / first-N slices', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-hundred-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, hundred forms ("top one hundred managers"), Hinglish
  // past bees ("wale ikkees manager") and first-N slices ("first
  // fifteen managers") fell into a generic matched list, while
  // digit forms sliced fine. normalizeAskTokens now parses a
  // number phrase in slice position (hundred compounds, Hinglish
  // ikkees..tees + sau) and reads first-N as a top-N slice,
  // except queue asks. QA-derived from graph.json: managers
  // Kevin 276, Tom 272, Lucia 187, Harpreet 128 (4 total);
  // cities ascending Portland 7, Seattle 36, Fraser Valley 86,
  // Calgary 338, Metro Vancouver 396 (5 total).
  assert.match(ask('show the top one hundred managers by devices').answer,
    /Top 100 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices; Harpreet Gill 128 devices\./);
  assert.match(ask('show the top hundred managers by devices').answer,
    /Top 100 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the top one hundred and twenty five managers by devices').answer,
    /Top 125 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the bottom one hundred cities by devices').answer,
    /Bottom 100 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86; Calgary, AB 338; Metro Vancouver, BC 396\./);
  assert.match(ask('sabse zyada devices wale ikkees manager dikhao').answer,
    /Top 21 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('sabse kam devices wale teis city dikhao').answer,
    /Bottom 23 locations by total devices: Portland, OR 7;/);
  assert.match(ask('sabse zyada devices wale sau manager dikhao').answer,
    /Top 100 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the first fifteen managers by devices').answer,
    /Top 15 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices;/);
  assert.match(ask('show the first two managers by devices').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  // Guards: bare first stays the distinct level, most
  // headline unchanged. (First-N clients to call now lists
  // that slice, test 98; it used to name only the head.)
  assert.match(ask('first manager by devices').answer,
    /First distinct level by devices per manager: Kevin Nakamura/);
  assert.match(ask('show the first 2 clients to call').answer,
    /Top 2 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing\./);
  assert.doesNotMatch(ask('which manager has the most devices?').answer,
    /Top \d+ managers by devices/);
});

test('81) ask thousand / Hinglish 31+ slices', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-thousand-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, thousand forms ("top one thousand managers") and
  // Hinglish cardinals past tees ("wale iktis manager") fell into
  // a generic matched list, while digit/hundred forms sliced
  // fine. normalizeAskTokens now parses thousand/hazaar
  // multipliers and Hinglish iktis..ninyanve in slice position.
  // QA-derived from graph.json: managers Kevin 276, Tom 272,
  // Lucia 187, Harpreet 128 (4 total, so N=31/1000 shows all);
  // cities ascending Portland 7, Seattle 36, Fraser Valley 86,
  // Calgary 338, Metro Vancouver 396 (5 total).
  assert.match(ask('show the top one thousand managers by devices').answer,
    /Top 1000 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices; Harpreet Gill 128 devices\./);
  assert.match(ask('show the top thousand managers by devices').answer,
    /Top 1000 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the top two thousand five hundred managers by devices').answer,
    /Top 2500 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the bottom one thousand cities by devices').answer,
    /Bottom 1000 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86; Calgary, AB 338; Metro Vancouver, BC 396\./);
  assert.match(ask('sabse zyada devices wale iktis manager dikhao').answer,
    /Top 31 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('sabse zyada devices wale battis manager dikhao').answer,
    /Top 32 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('sabse kam devices wale iktis city dikhao').answer,
    /Bottom 31 locations by total devices: Portland, OR 7;/);
  assert.match(ask('sabse zyada devices wale do hazaar manager dikhao').answer,
    /Top 2000 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('sabse zyada devices wale paanch sau manager dikhao').answer,
    /Top 500 managers by devices: Kevin Nakamura 276 devices;/);
  // Guards: first-N state slice and most headline unchanged.
  assert.match(ask('show the first two managers by stale clients').answer,
    /Top 2 managers by stale clients: Harpreet Gill 4; Lucia Fernandez 4\./);
  assert.doesNotMatch(ask('which manager has the most devices?').answer,
    /Top \d+ managers by devices/);
});

test('82) ask scale ordinals + million/lakh slices', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-scale-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, scale ordinals ("thousandth manager", "millionth")
  // and million/lakh slices fell into a generic matched list,
  // and digit "1000th" lost its honest-none headline (ordinal
  // helpers capped at 999). QA-derived from graph.json:
  // managers Kevin 276, Tom 272, Lucia 187, Harpreet 128
  // (4 distinct levels, no 1000th); cities ascending Portland
  // 7, Seattle 36, Fraser Valley 86, Calgary 338, Metro
  // Vancouver 396 (5 total, so N=100000/1000000 shows all).
  assert.match(ask('who is the thousandth manager by devices?').answer,
    /Thousandth distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('who is the 1000th manager by devices?').answer,
    /Thousandth distinct level by devices per manager: none/);
  assert.match(ask('who is the millionth manager by devices?').answer,
    /Millionth distinct level by devices per manager: none, there are only 4 distinct levels/);
  assert.match(ask('show the top one million managers by devices').answer,
    /Top 1000000 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices; Harpreet Gill 128 devices\./);
  assert.match(ask('show the top million managers by devices').answer,
    /Top 1000000 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the bottom one million cities by devices').answer,
    /Bottom 1000000 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86; Calgary, AB 338; Metro Vancouver, BC 396\./);
  assert.match(ask('sabse zyada devices wale ek lakh manager dikhao').answer,
    /Top 100000 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('sabse kam devices wale ek lakh city dikhao').answer,
    /Bottom 100000 locations by total devices: Portland, OR 7;/);
  // Guards: hundredth + thousand slice + most headline unchanged.
  assert.match(ask('who is the hundredth manager by devices?').answer,
    /Hundredth distinct level by devices per manager: none/);
  assert.match(ask('show the top one thousand managers by stale clients').answer,
    /Top 1000 managers by stale clients: Harpreet Gill 4; Lucia Fernandez 4; Kevin Nakamura 1; Tom Becker 1\./);
  assert.doesNotMatch(ask('which manager has the most devices?').answer,
    /Top \d+ managers by devices/);
});

test('83) ask window phrase is not a slice + bare scale ordinals', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-window-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, "in the last 30 days" was misread as a bottom-30
  // slice, flipping "top managers ... in the last 30 days" to
  // a Bottom 30 headline; bare/spaced scale ordinals
  // ("thousand-first", "one thousand first") fell into a
  // generic matched list / node card. QA-derived from
  // graph.json: managers Kevin 276, Tom 272, Lucia 187,
  // Harpreet 128 (4 distinct levels); stale per manager tie
  // Harpreet/Lucia 4; stale per city Metro Vancouver 4.
  assert.match(ask('show the top managers by devices in the last 30 days').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.doesNotMatch(ask('show the top managers by devices in the last 30 days').answer,
    /Bottom 30 managers by devices/);
  assert.match(ask('which managers have stale clients in the last 30 days?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('in the last 30 days, which city has the most stale clients?').answer,
    /Most stale clients by city: Metro Vancouver, BC \(4 of 4\)\./);
  assert.match(ask('who is the thousand-first manager by devices?').answer,
    /One-thousand-first distinct level by devices per manager: none, there are only 4 distinct levels \(276, 272, 187, 128\)\./);
  assert.match(ask('who is the one thousand first manager by devices?').answer,
    /One-thousand-first distinct level by devices per manager: none/);
  // Guards: explicit bottom slice beside the window, crore /
  // billion slices, and the verified-window answer unchanged.
  assert.match(ask('show the bottom 30 managers by devices in the last 30 days').answer,
    /Bottom 30 managers by devices: Harpreet Gill 128 devices;/);
  assert.match(ask('show the top one crore managers by devices').answer,
    /Top 10000000 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('show the top one billion managers by devices').answer,
    /Top 1000000000 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('how many clients were verified in the last 30 days?').answer,
    /Verified in the last 30 days: 0 of 10 clients/);
});

test('84) ask week/past/Hinglish window phrases rank like last-N-days', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-window2-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, "in the last 2 weeks", "in the past 7 days" and
  // Hinglish "pichle 7 din mein..." fell out of the aggregate
  // vocabulary into a stray node card, while "in the last 7
  // days" answered direct. QA-derived from graph.json:
  // managers Kevin 276, Tom 272, Lucia 187, Harpreet 128;
  // stale per manager tie Harpreet/Lucia 4.
  assert.match(ask('show the top managers by devices in the last 2 weeks').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.doesNotMatch(ask('show the top managers by devices in the last 2 weeks').answer,
    /Bottom 2 managers by devices/);
  assert.match(ask('which managers have stale clients in the last 2 weeks?').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('show the top managers by devices in the past 7 days').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('show the top managers by devices in the last thirty days').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('pichle 7 din mein sabse zyada devices wale manager dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  // Guards: explicit slice beside the window and the verified
  // window answer unchanged.
  assert.match(ask('show the top 7 managers by devices in the last 7 days').answer,
    /Top 7 managers by devices: Kevin Nakamura 276 devices;/);
  assert.match(ask('how many clients were verified in the last 30 days?').answer,
    /Verified in the last 30 days: 0 of 10 clients/);
});

test('85) ask bare bottom ranks fewest, window months/year rank like days', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-bottom-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, bare "bottom" with no slice N fell through and the
  // Most headline answered ("bottom managers by devices" named
  // Kevin, the most). QA-derived from graph.json: managers
  // Kevin 276, Tom 272, Lucia 187, Harpreet 128; cities Metro
  // Vancouver 396 ... Portland 7; stale per manager Harpreet/
  // Lucia 4, Kevin/Tom 1.
  assert.match(ask('bottom managers by devices').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('show bottom managers by devices').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('bottom cities by devices').answer,
    /Fewest devices by location: Portland, OR \(7 devices/);
  assert.match(ask('bottom managers by stale clients').answer,
    /Fewest stale clients by manager: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('bottom managers by workload').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('bottom managers by ratio').answer,
    /Lowest devices per user ratio by manager: Tom Becker \(1\.45/);
  // Window phrases in months/years and Hinglish weeks/months/
  // years rank like last-N-days (no Bottom-N flip, no node card).
  assert.match(ask('show the top managers by devices in the last 3 months').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('show the top managers by devices in the last 1 year').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('pichle 2 hafte mein sabse zyada devices wale manager dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('pichle 1 saal mein sabse zyada devices wale manager dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  // Guards: bottom-N slice, bottom-half quadrant, bare top.
  assert.match(ask('show the bottom 2 managers by devices').answer,
    /Bottom 2 managers by devices: Harpreet Gill 128 devices;/);
  assert.match(ask('which clients are in the top half by users but bottom half by devices?').answer,
    /Clients in the top half by users but bottom half by devices/);
  assert.match(ask('top managers by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
});

test('86) ask polite filler ranks + bare top open-questions headline', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-polite-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, please/kindly/could/would fell out of the aggregate
  // vocabulary, so the polite form of a ranking answered a
  // generic matched list / stray node card; bare "top managers
  // by open questions" gave per-group rows with no Most
  // headline (bottom headlined Fewest); and "managers by open
  // questions" gave no per-group counts ("by" is a stopword, so
  // its trigger was dead). QA-derived from graph.json: managers
  // Kevin 276, Tom 272, Lucia 187, Harpreet 128 devices; open
  // questions per manager Harpreet/Lucia 4, Kevin/Tom 1.
  assert.match(ask('show me the bottom managers by devices please').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('please show me the bottom managers by devices').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('could you show me the top managers by devices please?').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('kindly list stale clients please').answer,
    /Stale records \(10, oldest first\)/);
  assert.match(ask('would you list stale clients').answer,
    /Stale records \(10, oldest first\)/);
  assert.match(ask('top managers by open questions').answer,
    /Most open questions by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('managers by open questions').answer,
    /Open questions per manager: Harpreet Gill 4 \(CL-004/);
  assert.match(ask('open questions by manager').answer,
    /Open questions per manager: Harpreet Gill 4 \(CL-004/);
  // Guards: top-N slice still slices (no Most headline), bare
  // bottom still fewest, pure polite smalltalk gets help.
  assert.match(ask('show the top 2 managers by open questions').answer,
    /Top 2 managers by open questions: Harpreet Gill 4; Lucia Fernandez 4\./);
  assert.doesNotMatch(ask('show the top 2 managers by open questions').answer,
    /Most open questions by manager/);
  assert.match(ask('bottom managers by open questions').answer,
    /Fewest open questions by manager: tie between Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('please').answer, /Ask me about the synthetic MSP graph/);
});

test('87) ask Hinglish polite filler ranks + open-questions group parity', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-kripya-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, please/kindly ranked direct but their Hinglish
  // forms (kripya / kripa / meharbani / daya, usually with the
  // filler tail karke) fell out of the aggregate vocabulary
  // into a generic matched list / stray node card, and pure
  // "kripya" was a no-match. QA-derived from graph.json:
  // managers Kevin 276, Tom 272, Lucia 187, Harpreet 128
  // devices; open questions per city Metro Vancouver 4,
  // Portland/Seattle 1; per tech lead Yuki Tanabe 4.
  assert.match(ask('kripya bottom managers by devices dikhao').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('kripya karke top managers by devices dikhao please').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('kripa karke top managers by devices dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('meharbani karke bottom managers by devices dikhao').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('daya karke top managers by devices dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('kripya stale clients dikhao').answer,
    /Stale records \(10, oldest first\)/);
  assert.match(ask('kripya batao pehle kisko call karun').answer,
    /Call first: CL-001/);
  assert.match(ask('kripya top 2 managers by devices dikhao').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices;/);
  // Open-questions group headline parity beyond managers
  // (already correct, locked in here).
  assert.match(ask('top cities by open questions').answer,
    /Most open questions by city: Metro Vancouver, BC \(4\)\./);
  assert.match(ask('bottom cities by open questions').answer,
    /Fewest open questions by city: tie between Portland, OR and Seattle, WA \(1 each\)\./);
  assert.match(ask('top tech leads by open questions').answer,
    /Most open questions by tech lead: Yuki Tanabe \(4\)\./);
  // Guards: pure polite smalltalk gets help, English polite
  // call-first unchanged.
  assert.match(ask('kripya').answer, /Ask me about the synthetic MSP graph/);
  assert.match(ask('please tell me who to call first').answer,
    /Call first: CL-001/);
});

test('88) ask softener filler (zara/thoda/bas/sirf/just/only) ranks like bare form', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-zara-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, softener filler fell out of the aggregate
  // vocabulary into a generic matched list / stray
  // decision-record card while the bare ranking answered
  // direct. QA-derived from graph.json: managers Kevin 276,
  // Tom 272, Lucia 187, Harpreet 128 devices.
  assert.match(ask('zara top managers by devices dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('zara bottom managers by devices dikhao').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('zara sa top managers by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('thoda top managers by devices dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('bas top managers by devices dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('sirf bottom managers by devices dikhao').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('just show top managers by devices please').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('only top managers by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('zara batao pehle kisko call karun').answer,
    /Call first: CL-001/);
  // Guards: pure softener smalltalk gets help like pure
  // "kripya"; top-N slice still slices under a softener.
  assert.match(ask('zara').answer, /Ask me about the synthetic MSP graph/);
  assert.match(ask('zara top 2 managers by devices dikhao').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices;/);
});

test('89) ask ek-baar/once filler + bare by-share + state slice without clients token', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ekbaar-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, "ek baar ... dikhao" / "once show ..." fell out of
  // the aggregate vocabulary into a generic matched list,
  // bare "by share" (no metric named) answered the
  // client-count ranking with no share at all, and
  // top/bottom-N state slices without a clients token
  // answered client count (top) or a decision record
  // (bottom). QA-derived from graph.json: managers Kevin
  // 276/32.0%, Tom 272/31.5%, Lucia 187/21.7%, Harpreet
  // 128/14.8% of 863 devices; tech lead Yuki 378/43.8%;
  // city Metro Vancouver 396/45.9%; stale per manager
  // Harpreet/Lucia 4, Kevin/Tom 1 (all 10 stale at asOf).
  assert.match(ask('ek baar top managers by devices dikhao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('ek dafa bottom managers by devices dikhao').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
  assert.match(ask('once show top managers by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('ek baar batao pehle kisko call karun').answer,
    /Call first: CL-001/);
  assert.match(ask('ek baar').answer, /Ask me about the synthetic MSP graph/);
  assert.match(ask('top managers by share').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client, 32\.0% of all devices\)/);
  assert.match(ask('bottom managers by share').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices total across 4 clients, 14\.8% of all devices\)/);
  assert.match(ask('top tech leads by share').answer,
    /Most devices by tech lead: Yuki Tanabe \(378 devices total across 4 clients, 43\.8% of all devices\)/);
  assert.match(ask('top cities by share').answer,
    /Metro Vancouver, BC 396 \(45\.9% of all devices\)/);
  assert.match(ask('sabse zyada share wale manager').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('top 2 managers by stale').answer,
    /Top 2 managers by stale clients: Harpreet Gill 4; Lucia Fernandez 4/);
  assert.match(ask('bas bottom 2 managers by stale dikhao').answer,
    /Bottom 2 managers by stale clients: Kevin Nakamura 1; Tom Becker 1/);
  assert.match(ask('managers by stale clients').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  // Guards: sharing-a-holder and client-share forms keep
  // their own answers, explicit share-of-devices now carries
  // the percentage too.
  assert.match(ask('which clients share the same manager').answer,
    /Clients sharing a manager: Harpreet Gill \(4\)/);
  assert.match(ask('top managers by share of clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.match(ask('what share of total devices does each manager hold').answer,
    /Kevin Nakamura 276 \(32\.0% of all devices\)/);
});

test('90) ask bare queue list + stack/compliance share denominator', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queue-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, a bare queue ask answered totals only ("show the
  // queue") or a generic matched-record list ("please queue
  // dikhao", "ek baar queue dikhao"), and stack/compliance
  // by-share carried no percentage while the compliance
  // slice share divided by the 908 assignment sum and double
  // counted the shared client. QA-derived from graph.json:
  // 863 devices; stacks ARCH-02 374/43.3%, ARCH-07 4/0.5%;
  // compliance Provincial health 334/38.7%, PCI/PIPEDA 62/7.2%
  // each (same client CL-004); queue head CL-001, all 10
  // flagged last verified 2026-11-24.
  assert.match(ask('please queue dikhao').answer,
    /Flagged queue \(10 flagged, all last verified 2026-11-24, 36d ago, so the queue order is by client ID, not age\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation; 4\. CL-004 · Birchfieldline Hotel;/);
  assert.match(ask('show the queue').answer, /10\. CL-010 · Johansson Property Management\./);
  assert.match(ask('ek baar queue dikhao').answer, /Flagged queue \(10 flagged/);
  assert.match(ask('could you show the queue').answer, /Flagged queue \(10 flagged/);
  assert.doesNotMatch(ask('please queue dikhao').answer, /Matched \d+ synthetic MSP record/);
  assert.match(ask('top stacks by share').answer,
    /Most devices by stack archetype: Decision Record DR-ARCH-02: Appliance Continuity \(374 devices total across 3 clients, 43\.3% of all devices\)/);
  assert.match(ask('bottom stacks by share').answer,
    /Fewest devices by stack archetype: Decision Record DR-ARCH-07: Practical Value \(4 devices total across 1 client, 0\.5% of all devices\)/);
  assert.match(ask('top compliance by share').answer,
    /Most devices by compliance framework: Provincial health privacy law \(334 devices total across 2 clients, 38\.7% of all devices\)/);
  assert.match(ask('top compliance by share').answer,
    /Framework shares overlap: a client can sit under more than one framework, so they do not sum to 100%\./);
  assert.match(ask('bottom 2 compliance by share').answer,
    /hold 62 of 863 devices combined \(7\.2% of all devices; overlapping clients counted once\)/);
  assert.match(ask('top 2 compliance by share').answer,
    /hold 392 of 863 devices combined \(45\.4% of all devices; overlapping clients counted once\)/);
  // Guards: partition slice and city share unchanged,
  // call-first / position / help keep their own answers.
  assert.match(ask('top 2 stacks by share').answer,
    /hold 708 of 863 devices combined \(82\.0% of all devices\)/);
  assert.match(ask('top cities by share').answer,
    /Metro Vancouver, BC 396 \(45\.9% of all devices\)/);
  assert.match(ask('who should I call first').answer, /Call first: CL-001/);
  assert.match(ask('CL-007 queue mein kis number par hai').answer,
    /CL-007 · Ahmed Medical Clinic is 7th of 10 in the flagged call queue/);
  assert.match(ask('what can you do').answer, /Ask me about the synthetic MSP graph/);
});

test('91) ask ordinal share headline + client bare share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ordshare-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, ordinal share headlines carried no percentage
  // (only the list below did) and client-subject bare share
  // fell to a generic matched list / node card. QA-derived
  // from graph.json: 863 devices; second stack ARCH-01 334
  // (38.7%), second compliance Cyber insurance 330 (38.2%),
  // fourth compliance PCI/PIPEDA 62 each (7.2%), last stack
  // ARCH-07 4 (0.5%), second manager Tom Becker 272 (31.5%),
  // top client CL-002 276 (32.0%), second client CL-007 272
  // (31.5%), bottom clients CL-008/CL-010 4 each (0.5%).
  assert.match(ask('second stack by share').answer,
    /Second largest stack archetype by total devices: Decision Record DR-ARCH-01: Harbour Standard \(334 devices total across 2 clients, 38\.7% of all devices, rank 2 of 5 stacks\)/);
  assert.match(ask('dusra stack share mein').answer, /38\.7% of all devices, rank 2 of 5 stacks/);
  assert.match(ask('second compliance by share').answer,
    /Cyber insurance security requirements \(330 devices total across 2 clients, 38\.2% of all devices, rank 2 of 5 compliance frameworks\)/);
  assert.match(ask('fourth compliance by share').answer,
    /Fourth distinct level by total devices per compliance framework: PCI DSS card payments and PIPEDA privacy \(62 devices total each, 7\.2% of all devices each;/);
  assert.match(ask('last stack by share').answer,
    /Last stack archetype by total devices: Decision Record DR-ARCH-07: Practical Value \(4 devices total across 1 client, 0\.5% of all devices;/);
  assert.match(ask('second manager by share').answer,
    /Second distinct level by devices per manager: Tom Becker \(272 devices across 1 client, 31\.5% of all devices;/);
  assert.match(ask('second tech lead by users share').answer,
    /Second distinct level by users per tech lead: Yuki Tanabe \(227 users across 4 clients, 40\.2% of all users;/);
  assert.match(ask('top client by share').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing holds 276 of 863 devices \(32\.0% of all devices, across 10 clients\)/);
  assert.match(ask('second client by share').answer,
    /Second largest client by devices: CL-007 · Ahmed Medical Clinic \(272 devices, 31\.5% of all devices, distinct level 2 of 8 distinct levels across 10 clients, 863 devices total\)/);
  assert.match(ask('sabse zyada share wala client').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing holds 276 of 863 devices \(32\.0% of all devices/);
  assert.match(ask('last client by share').answer,
    /Last client by devices: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(4 devices each, 0\.5% of all devices each,/);
  assert.match(ask('clients by share').answer,
    /CL-002 · Alder Manufacturing 276 \(32\.0% of all devices\); CL-007 · Ahmed Medical Clinic 272 \(31\.5% of all devices\)/);
  // Guards: share-of-clients and sharing-a-holder keep their
  // own answers; plain ordinal without share stays bare.
  assert.match(ask('top managers by share of clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.match(ask('which clients share the same manager').answer,
    /Clients sharing a manager: Harpreet Gill \(4\)/);
  assert.doesNotMatch(ask('second manager by devices').answer,
    /Tom Becker \(272 devices across 1 client, 31\.5%/);
  assert.match(ask('stale queue dikhao').answer, /Stale records \(10, oldest first\): CL-001/);
});

test('92) ask bare plural by-share state + Hinglish superlative state share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-stateshare-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, bare plural "managers/cities/tech leads by stale
  // share" answered the clients-sharing-a-holder list (or the
  // bare stale record list for cities) with no share at all,
  // and Hinglish "sabse zyada/kam stale share wala manager"
  // answered the client-count headline with no percentage.
  // Engine stale pool at asOf 2026-12-30: all 10 clients;
  // missing-info pool: 7. QA-derived from graph.json group
  // sizes: managers Harpreet/Lucia 4, Kevin/Tom 1; cities Metro
  // Vancouver 4, Calgary/Fraser Valley 2, Portland/Seattle 1;
  // tech leads Yuki 4, Emily 3, others 1.
  assert.match(ask('managers by stale share').answer,
    /Share of stale clients by manager: Harpreet Gill 40\.0% \(4 of 10\); Lucia Fernandez 40\.0% \(4 of 10\); Kevin Nakamura 10\.0% \(1 of 10\); Tom Becker 10\.0% \(1 of 10\)/);
  assert.match(ask('cities by stale share').answer,
    /Share of stale clients by city: Metro Vancouver, BC 40\.0% \(4 of 10\); Calgary, AB 20\.0% \(2 of 10\)/);
  assert.match(ask('tech leads by stale share').answer,
    /Share of stale clients by tech lead: Yuki Tanabe 40\.0% \(4 of 10\); Emily Sorensen 30\.0% \(3 of 10\)/);
  assert.match(ask('managers by missing share').answer,
    /Share of missing info clients by manager: Harpreet Gill 42\.9% \(3 of 7\); Lucia Fernandez 42\.9% \(3 of 7\); Kevin Nakamura 14\.3% \(1 of 7\); Tom Becker 0\.0% \(0 of 7\)/);
  assert.match(ask('sabse zyada stale share wala manager').answer,
    /Share of stale clients by manager: Harpreet Gill 40\.0% \(4 of 10\)/);
  assert.match(ask('sabse kam stale share wala manager').answer,
    /Share of stale clients by manager: Harpreet Gill 40\.0% \(4 of 10\)/);
  // Guards: sharing-a-holder, bare stale list and bare-share
  // footprint ranking keep their own answers.
  assert.match(ask('which clients share the same manager').answer,
    /Clients sharing a manager: Harpreet Gill \(4\)/);
  assert.match(ask('stale queue dikhao').answer, /Stale records \(10, oldest first\): CL-001/);
  assert.match(ask('top managers by share').answer, /Kevin Nakamura 276 \(32\.0% of all devices\)/);
});

test('93) ask attention/flagged group share + Hinglish aage/peeche direction', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-attnshare-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Before, attention was excluded from the state-group path,
  // so "managers by attention share" / "top manager by
  // flagged share" answered the flagged list (or the devices
  // ranking) with no group share, and Hinglish "stale share
  // mein sabse aage/peeche manager" fell to a generic matched
  // list. The attention pool is the flagged queue itself
  // (10 at asOf 2026-12-30, same set "Needs attention"
  // lists); QA-derived group sizes: managers Harpreet/Lucia
  // 4, Kevin/Tom 1; cities Metro Vancouver 4, Calgary/Fraser
  // Valley 2; tech leads Yuki 4, Emily 3.
  assert.match(ask('managers by attention share').answer,
    /Share of flagged clients by manager: Harpreet Gill 40\.0% \(4 of 10\); Lucia Fernandez 40\.0% \(4 of 10\); Kevin Nakamura 10\.0% \(1 of 10\); Tom Becker 10\.0% \(1 of 10\)/);
  assert.doesNotMatch(ask('managers by attention share').answer,
    /Needs attention \(10 flagged/);
  assert.match(ask('top manager by attention share').answer,
    /Highest share of flagged clients by manager: Harpreet Gill and Lucia Fernandez \(40\.0%, 4 of 10 each\)/);
  assert.match(ask('second manager by attention share').answer,
    /Second distinct level by flagged clients per manager: Kevin Nakamura and Tom Becker \(1 each, 10\.0% of flagged clients/);
  assert.match(ask('cities by attention share').answer,
    /Share of flagged clients by city: Metro Vancouver, BC 40\.0% \(4 of 10\); Calgary, AB 20\.0% \(2 of 10\)/);
  assert.match(ask('tech leads by flagged share').answer,
    /Share of flagged clients by tech lead: Yuki Tanabe 40\.0% \(4 of 10\); Emily Sorensen 30\.0% \(3 of 10\)/);
  assert.match(ask('which manager has the most attention clients').answer,
    /Most flagged clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.match(ask('sabse zyada attention wale manager').answer,
    /Most flagged clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  // Aage = top of the ranking, peeche = bottom; the edge is
  // named first, the full share list still follows.
  assert.match(ask('stale share mein sabse aage manager').answer,
    /Highest share of stale clients by manager: Harpreet Gill and Lucia Fernandez \(40\.0%, 4 of 10 each\)\. Share of stale clients by manager:/);
  assert.match(ask('stale share mein sabse peeche manager').answer,
    /Lowest share of stale clients by manager: Kevin Nakamura and Tom Becker \(10\.0%, 1 of 10 each\)/);
  assert.match(ask('attention share mein sabse aage manager').answer,
    /Highest share of flagged clients by manager: Harpreet Gill and Lucia Fernandez \(40\.0%, 4 of 10 each\)/);
  assert.match(ask('sabse kam stale share wala manager').answer,
    /Lowest share of stale clients by manager: Kevin Nakamura and Tom Becker \(10\.0%, 1 of 10 each\)/);
  assert.match(ask('top stack by stale share').answer,
    /Highest share of stale clients by stack: Decision Record DR-ARCH-02: Appliance Continuity \(30\.0%, 3 of 10\)/);
  // Guards: bare attention/queue asks keep the flagged list,
  // bare plural share keeps list-only headline, footprint
  // bare-share ranking unchanged.
  assert.match(ask('attention queue dikhao').answer,
    /Needs attention \(10 flagged, oldest first\): CL-001/);
  assert.match(ask('needs attention').answer,
    /Needs attention \(10 flagged, oldest first\): CL-001/);
  assert.doesNotMatch(ask('managers by stale share').answer,
    /Highest share of stale clients/);
  assert.match(ask('top managers by share').answer, /Kevin Nakamura 276 \(32\.0% of all devices\)/);
});

test('94) ask bare by-state group form, queue front/back, Hinglish call-first karu', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-byform-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Bare by-state group form: before, "managers by attention"
  // answered the flagged list ignoring the group, "managers
  // by flagged" the plain managers list, "managers by stale"
  // a generic matched list. Group + by + state is the same
  // ranking the by-share form answers (managers Harpreet/
  // Lucia 4, Kevin/Tom 1; cities Metro Vancouver 4).
  assert.match(ask('managers by attention').answer,
    /Most flagged clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.doesNotMatch(ask('managers by attention').answer,
    /Needs attention \(10 flagged/);
  assert.match(ask('cities by attention').answer,
    /Most flagged clients by city: Metro Vancouver, BC \(4 of 4\)/);
  assert.match(ask('tech leads by attention').answer,
    /Most flagged clients by tech lead: Yuki Tanabe \(4 of 4\)/);
  assert.match(ask('managers by flagged').answer,
    /Most flagged clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.match(ask('managers by stale').answer,
    /Most stale clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  // Percentage form already ranked within-group rate (all
  // flagged, so 100% each); pin it.
  assert.match(ask('which manager has highest percentage of attention clients').answer,
    /Highest flagged share by manager: tie between Harpreet Gill and Lucia Fernandez and Kevin Nakamura and Tom Becker \(100%/);
  // Queue front/back without a call token or ordinal: before,
  // aage/peeche beside queue answered totals only or a
  // generic matched list, and front fell out of vocabulary.
  assert.match(ask('queue mein sabse aage kaun hai').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('attention queue mein sabse aage kaun hai').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.doesNotMatch(ask('attention queue mein sabse aage kaun hai').answer,
    /Needs attention \(10 flagged/);
  assert.match(ask('sabse aage wala client queue mein').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('who is at the front of the queue').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('queue ke front par kaun hai').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('queue mein peeche kaun hai').answer,
    /Call last: CL-010 · Johansson Property Management, last in the flagged queue/);
  // Hinglish call-first with karu: before, karu fell out of
  // the vocabulary (only karun/karoon mapped).
  assert.match(ask('call first kisko karu').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('sabse pehle kisko call karu').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  // Guards: bare queue/attention asks keep the flagged list,
  // share form keeps pool-share headline.
  assert.match(ask('attention queue dikhao').answer,
    /Needs attention \(10 flagged, oldest first\): CL-001/);
  assert.match(ask('managers by attention share').answer,
    /Share of flagged clients by manager: Harpreet Gill 40\.0% \(4 of 10\)/);
});

test('95) ask queue tail back/end/tail/last forms', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queuetail-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Queue tail without peeche/call token: before, back/end/
  // tail fell out of the vocabulary (no-match, stray node
  // cards) and bare last beside queue answered a generic
  // matched list. Tail is CL-010 in id order (QA-derived).
  for (const q of ['who is at the back of the queue', 'back of the queue',
    'who is at the end of the queue', 'end of the queue',
    'queue ke end par kaun hai', 'queue tail kaun hai',
    'last in the queue', 'who is last in the queue',
    'queue ka last client kaun hai', 'queue ke last mein kaun hai']) {
    assert.match(ask(q).answer,
      /Call last: CL-010 · Johansson Property Management, last in the flagged queue/, q);
  }
  // State-scoped tail keeps the scoped pick (missing-info
  // tail is also CL-010, 7th of 7 missing-info).
  assert.match(ask('missing queue ke last mein kaun hai').answer,
    /Call last among missing-info clients: CL-010 · Johansson Property Management, 7th of 7/);
  // Guards: last-verified date phrase and front forms keep
  // their own paths; bare by-footprint keeps its leaders
  // (users Tom Becker 187, devices Kevin Nakamura 276).
  assert.match(ask('last verified queue').answer,
    /Last verified: every dated client was last verified on the same date, 2026-11-24/);
  assert.match(ask('first in the queue').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('managers by users').answer,
    /Most users by manager: Tom Becker \(187 users/);
  assert.match(ask('managers by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
});

test('96) ask queue head/top/upar forms + ordinal parity', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queuehead-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Queue head without front/call token: before, head fell
  // out of the vocabulary (no-match, stray Kevin card) and
  // bare top beside queue answered a generic matched list.
  // Head is CL-001, tail CL-010, in id order (QA-derived).
  for (const q of ['head of the queue', 'who is at the head of the queue',
    'top of the queue', 'who is at the top of the queue',
    'queue ka head kaun hai', 'queue ka top client kaun hai',
    'queue ke head par kaun hai', 'queue ke top par kaun hai',
    'queue head', 'queue top', 'top client in queue',
    'queue mein sabse upar kaun hai',
    'sabse upar wala client queue mein']) {
    assert.match(ask(q).answer,
      /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/, q);
  }
  // Hinglish neeche is the tail, mirroring upar at the head.
  assert.match(ask('queue mein sabse neeche kaun hai').answer,
    /Call last: CL-010 · Johansson Property Management, last in the flagged queue/);
  // State-scoped head keeps the scoped pick (missing-info
  // head is CL-001, 1st of 7 missing-info).
  assert.match(ask('missing queue ka head kaun hai').answer,
    /Call first among missing-info clients: CL-001 · Rossi Fabrication, 1st of 7/);
  // Ordinal parity beside queue (dusra/teesra already held).
  assert.match(ask('queue mein dusra kaun hai').answer,
    /Call second: CL-002 · Alder Manufacturing, second in the flagged queue/);
  assert.match(ask('queue mein teesra kaun hai').answer,
    /Call third: CL-003 · Rossi Foundation, third in the flagged queue/);
  // Guards: top-N slice beside queue is not the head pick,
  // group ranking beside top/head keeps its leader, and a
  // count ask beside queue does not name the head.
  assert.doesNotMatch(ask('top 3 clients in the queue').answer,
    /Call first: CL-001/);
  assert.match(ask('top managers by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.doesNotMatch(ask('head count in queue').answer,
    /Call first: CL-001/);
});

test('97) ask queue top/bottom-N slice forms', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queueslice-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Queue slice without a group/metric word: before, top/
  // bottom/last-N beside queue fell to a stray decision
  // card or the full client list, and first/pehle-N named
  // only the head. Top-3 CL-001..CL-003, bottom-3
  // CL-008..CL-010 in queue order (QA-derived).
  for (const q of ['top 3 clients in the queue', 'queue ke top 3 client dikhao',
    'top 3 in the queue', 'first 3 in the queue',
    'queue ke pehle 3 client']) {
    assert.match(ask(q).answer,
      /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation\./, q);
  }
  for (const q of ['bottom 3 clients in the queue', 'queue ke bottom 3 client',
    'last 3 in the queue', 'queue ke aakhri 3 client']) {
    assert.match(ask(q).answer,
      /Bottom 3 in the flagged queue \(10 flagged\): 8\. CL-008 · Juniper Machining; 9\. CL-009 · Clearwaterline Chartered Accountants; 10\. CL-010 · Johansson Property Management\./, q);
  }
  // Word numbers slice too, and an over-long slice is the
  // whole queue, said plainly.
  assert.match(ask('top two clients in the queue').answer,
    /Top 2 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing\./);
  assert.match(ask('top 20 clients in the queue').answer,
    /Top 20 in the flagged queue \(10 flagged, which is the whole queue\)/);
  // State scope slices inside that subset (missing-info 7,
  // complete 3 with overall places, fresh honestly empty).
  assert.match(ask('missing queue ke top 3 client').answer,
    /Top 3 in the flagged queue among missing-info clients \(7 missing-info\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation\./);
  assert.match(ask('complete queue ke aakhri 2 client').answer,
    /Bottom 2 in the flagged queue among complete clients \(3 complete\): 2\. CL-006 · Westbrook Wellness Clinic \(6 of 10 overall\); 3\. CL-007 · Ahmed Medical Clinic \(7 of 10 overall\)\./);
  assert.match(ask('fresh queue ke top 3 client').answer,
    /Top 3 in the flagged queue among fresh clients: nobody, there are 0 fresh clients/);
  // Guards: group slice beside queue keeps its ranking,
  // head/tail picks and the bare queue list are unchanged,
  // upar/neeche rankings already held.
  assert.match(ask('queue ke top 3 manager by devices').answer,
    /Top 3 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices\./);
  assert.match(ask('who is at the head of the queue').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('please queue dikhao').answer,
    /Flagged queue \(10 flagged/);
  assert.match(ask('sabse upar wala manager by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('sabse neeche wala manager by devices').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices/);
});

test('98) ask queue slice beside call, Hinglish word-number slice, verified scope', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queueslice2-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Call form without a queue token is the same slice:
  // before, pehle-N named only the head and aakhri-N fell
  // to a stray decision-record card. Top-3 CL-001..CL-003,
  // bottom-3 CL-008..CL-010 in queue order (QA-derived).
  for (const q of ['pehle 3 ko call karu', 'call the first 3 clients',
    'first 3 clients to call', 'first three clients to call']) {
    assert.match(ask(q).answer,
      /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation\./, q);
  }
  assert.match(ask('aakhri 3 ko call karu').answer,
    /Bottom 3 in the flagged queue \(10 flagged\): 8\. CL-008 · Juniper Machining; 9\. CL-009 · Clearwaterline Chartered Accountants; 10\. CL-010 · Johansson Property Management\./);
  // Hinglish word-number slice: pehle/aakhri map to
  // first/last only after the slice-number pass, so teen/do
  // never converted and the ask fell to a stray card or a
  // generic matched list.
  for (const q of ['queue ke pehle teen client',
    'pehle teen client queue mein']) {
    assert.match(ask(q).answer,
      /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation\./, q);
  }
  assert.match(ask('queue ke pehle do client').answer,
    /Top 2 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing\./);
  assert.match(ask('queue ke aakhri teen client').answer,
    /Bottom 3 in the flagged queue \(10 flagged\): 8\. CL-008 · Juniper Machining; 9\. CL-009 · Clearwaterline Chartered Accountants; 10\. CL-010 · Johansson Property Management\./);
  // Verified/unverified scope slices inside that subset:
  // before, the scope word was ignored and the unscoped
  // head three answered an unverified ask.
  assert.match(ask('top 3 verified clients in the queue').answer,
    /Top 3 in the flagged queue among verified clients \(10 verified\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation\./);
  for (const q of ['top 3 unverified clients in the queue',
    'queue ke pehle 3 unverified client']) {
    assert.match(ask(q).answer,
      /Top 3 in the flagged queue among unverified clients: nobody, there are 0 unverified clients in the queue \(10 flagged\)/, q);
  }
  assert.match(ask('top 3 verified complete clients in the queue').answer,
    /Top 3 in the flagged queue among complete and verified clients \(3 complete and verified/);
  // Guards: group slice beside call keeps its ranking, the
  // bare call-first pick and head pick are unchanged.
  assert.match(ask('call the top 3 managers by devices').answer,
    /Top 3 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices\./);
  assert.match(ask('call first kisko karu').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('who is at the head of the queue').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
});

test('99) ask stale/attention slice, pehle-N group ranking, aakhri verified slice', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queueslice3-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Stale/attention name the flagged queue itself: the slice
  // answers alone, without the whole stale/attention list
  // printed ahead of it (top-3 CL-001..CL-003, bottom-3
  // CL-008..CL-010, QA-derived queue order).
  for (const q of ['stale queue ke top 3',
    'top 3 stale clients in the queue',
    'attention queue ke top 3',
    'stale queue ke pehle teen client']) {
    assert.match(ask(q).answer,
      /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001 · Rossi Fabrication; 2\. CL-002 · Alder Manufacturing; 3\. CL-003 · Rossi Foundation\./, q);
    assert.doesNotMatch(ask(q).answer, /Stale records \(|Needs attention \(/, q);
  }
  assert.match(ask('attention queue ke aakhri 3').answer,
    /Bottom 3 in the flagged queue \(10 flagged\): 8\. CL-008 · Juniper Machining; 9\. CL-009 · Clearwaterline Chartered Accountants; 10\. CL-010 · Johansson Property Management\./);
  // Pehle-N beside a group ranking is a top-N slice like
  // English first-N; before, pehle always became first and
  // the distinct-level ordinal answered (word and digit).
  for (const q of ['pehle teen manager by devices',
    'pehle 3 manager by devices']) {
    assert.match(ask(q).answer,
      /Top 3 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices\./, q);
  }
  assert.match(ask('pehle teen city by devices').answer,
    /Top 3 locations by total devices: Metro Vancouver, BC 396; Calgary, AB 338; Fraser Valley, BC 86\./);
  assert.match(ask('pehle teen tech lead by devices').answer,
    /Top 3 tech leads by devices: Yuki Tanabe 378 devices; Emily Sorensen 361 devices; Marcus Whitfield 62 devices\./);
  // Aakhri-N verified beside call is the verified tail
  // slice, not the last-verified date roster.
  for (const q of ['aakhri 3 verified ko call karu',
    'aakhri teen verified ko call karu',
    'last 3 verified clients to call']) {
    assert.match(ask(q).answer,
      /Bottom 3 in the flagged queue among verified clients \(10 verified\): 8\. CL-008 · Juniper Machining; 9\. CL-009 · Clearwaterline Chartered Accountants; 10\. CL-010 · Johansson Property Management\./, q);
    assert.doesNotMatch(ask(q).answer, /Last verified:/, q);
  }
  // Guards: bare stale list, call slice and queue slice
  // without a state word are unchanged.
  assert.match(ask('stale clients dikhao').answer,
    /Stale records \(10, oldest first\)/);
  assert.match(ask('pehle 3 ko call karu').answer,
    /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001/);
  assert.match(ask('queue ke top 3 client dikhao').answer,
    /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001/);
});

test('100) ask aakhri/last-N client ranking is smallest slice', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-lastclient-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Last-N beside a client ranking is the bottom slice, like
  // bottom-N and like aakhri-N beside group rankings; before,
  // the Most headline + full roster answered (QA-derived
  // bottom-3 CL-008/CL-010 4 each, CL-003 7, of 863 devices).
  for (const q of ['aakhri teen client by devices',
    'aakhri 3 client by devices',
    'last three clients by devices',
    'aakhri teen client by share']) {
    assert.match(ask(q).answer,
      /Smallest 3 clients by devices: CL-008 · Juniper Machining 4; CL-010 · Johansson Property Management 4; CL-003 · Rossi Foundation 7\. Combined: 15 of 863 devices \(1\.7% of all devices\)\./, q);
    assert.doesNotMatch(ask(q).answer, /Most devices:/, q);
  }
  assert.match(ask('aakhri teen client by users').answer,
    /Smallest 3 clients by users: CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2; CL-003 · Rossi Foundation 5\./);
  assert.match(ask('aakhri do client by devices').answer,
    /Smallest 2 clients by devices: CL-008 · Juniper Machining 4; CL-010 · Johansson Property Management 4\./);
  // Guards: pehle/first-N client ranking stays Top, queue
  // call slices and last-N-days windows are unchanged.
  assert.match(ask('pehle teen client by devices').answer,
    /Top 3 clients by devices: CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272; CL-005 · MacLeod & Lindgren Engineering 82\./);
  assert.match(ask('stale pehle 3 ko call karu').answer,
    /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001/);
  assert.match(ask('pehle teen manager by share').answer,
    /Top 3 managers by share of total devices: Kevin Nakamura 276 devices \(32\.0% of all devices\)/);
});

test('101) ask number beside size superlative is client slice', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-superslice-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Number beside a size superlative is the same slice
  // smallest-3/bottom-3 answer; before, the word number fell
  // out of the aggregate vocabulary into a matched list /
  // decision record and the digit form answered only the
  // Most/Fewest headline + full roster (QA-derived smallest-3
  // CL-008/CL-010 4 each, CL-003 7, of 863; largest-3 CL-002
  // 276, CL-007 272, CL-005 82).
  for (const q of ['teen sabse chhote client by devices',
    'sabse chhote teen client by devices',
    '3 sabse chhote client by devices',
    'three smallest clients by devices',
    'teen smallest client by devices']) {
    assert.match(ask(q).answer,
      /Smallest 3 clients by devices: CL-008 · Juniper Machining 4; CL-010 · Johansson Property Management 4; CL-003 · Rossi Foundation 7\. Combined: 15 of 863 devices \(1\.7% of all devices\)\./, q);
    assert.doesNotMatch(ask(q).answer, /Matched 10 synthetic/, q);
  }
  for (const q of ['teen sabse bade client by devices',
    'sabse bade teen client by devices',
    '3 sabse bade client by devices']) {
    assert.match(ask(q).answer,
      /Top 3 clients by devices: CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272; CL-005 · MacLeod & Lindgren Engineering 82\./, q);
    assert.doesNotMatch(ask(q).answer, /Most devices:/, q);
  }
  assert.match(ask('teen sabse chhote client').answer,
    /Smallest 3 clients by users: CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2; CL-003 · Rossi Foundation 5\./);
  assert.match(ask('do sabse chhote client by devices').answer,
    /Smallest 2 clients by devices: CL-008 · Juniper Machining 4; CL-010 · Johansson Property Management 4\./);
  // Guards: bare superlative stays Fewest headline, ordinal
  // rank path unchanged, top/bottom slices unchanged.
  assert.match(ask('sabse chhota client by devices').answer,
    /Fewest devices: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(4 devices each\)\./);
  assert.match(ask('dusra sabse bada client by devices').answer,
    /CL-007 · Ahmed Medical Clinic/);
  assert.match(ask('top 3 clients by devices').answer,
    /Top 3 clients by devices: CL-002 · Alder Manufacturing 276/);
});

test('102) ask number beside size superlative is group slice', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-supergroup-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Group mirror of test 101: "teen sabse bade manager" /
  // "three biggest managers" / "largest 3 managers" normalize
  // to biggest+digit+noun with no most token, so the group
  // slice parser ignored the N and only the Most headline +
  // full roster answered. QA-derived from graph.json: managers
  // Kevin 276, Tom 272, Lucia 187, Harpreet 128 of 863;
  // locations Metro Vancouver 396, Calgary 338, Fraser Valley
  // 86, Seattle 36, Portland 7; industries Healthcare 334,
  // Manufacturing 316.
  for (const q of ['teen sabse bade manager by devices',
    'three biggest managers by devices',
    'largest 3 managers by devices',
    '3 sabse bade manager by devices']) {
    assert.match(ask(q).answer,
      /Top 3 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices; Lucia Fernandez 187 devices\./, q);
    assert.doesNotMatch(ask(q).answer, /Most devices by manager:/, q);
  }
  for (const q of ['teen sabse chhote manager by devices',
    'smallest 3 managers by devices']) {
    assert.match(ask(q).answer,
      /Bottom 3 managers by devices: Harpreet Gill 128 devices; Lucia Fernandez 187 devices; Tom Becker 272 devices\./, q);
  }
  assert.match(ask('teen sabse bade manager by share of total devices').answer,
    /Top 3 managers by share of total devices: Kevin Nakamura 276 devices \(32\.0% of all devices\); Tom Becker 272 devices \(31\.5% of all devices\); Lucia Fernandez 187 devices \(21\.7% of all devices\)\./);
  assert.match(ask('teen sabse bade sheher by devices').answer,
    /Top 3 locations by total devices: Metro Vancouver, BC 396; Calgary, AB 338; Fraser Valley, BC 86\./);
  assert.match(ask('teen sabse chhote sheher by devices').answer,
    /Bottom 3 locations by total devices: Portland, OR 7; Seattle, WA 36; Fraser Valley, BC 86\./);
  assert.match(ask('do sabse badi industry by devices').answer,
    /Top 2 industries by total devices: Healthcare and dental 334; Manufacturing and distribution 316\./);
  assert.match(ask('do sabse bade tech lead by devices').answer,
    /Top 2 tech leads by devices: Yuki Tanabe 378 devices; Emily Sorensen 361 devices\./);
  // Guards: bare superlative stays Most/Fewest headline,
  // ordinal rank path and client slice unchanged.
  assert.match(ask('sabse bade manager by devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)\./);
  assert.match(ask('sabse chhota manager by devices').answer,
    /Fewest devices by manager: Harpreet Gill \(128 devices total across 4 clients\)\./);
  assert.match(ask('dusra sabse bada sheher by devices').answer,
    /Second largest location by total devices: Calgary, AB \(338 devices total across 2 clients, rank 2 of 5 locations\)\./);
  assert.match(ask('teen sabse chhote client by devices').answer,
    /Smallest 3 clients by devices: CL-008 · Juniper Machining 4; CL-010 · Johansson Property Management 4; CL-003 · Rossi Foundation 7\./);
});

test('103) ask group-wise breakdown ranks like by-group form', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-wise-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Indian-English breakdown ("manager wise devices batao",
  // "sheher wise client kitne hain") fell out of the aggregate
  // vocabulary into a matched list / stray node card while
  // "devices by manager" answered direct; hyphenated
  // "manager-wise" was one unknown token, and "managers by
  // clients" never triggered the client-count ranking.
  // QA-derived from graph.json: managers Kevin 276, Tom 272,
  // Lucia 187, Harpreet 128 devices; users Tom 187, Kevin 164;
  // locations Metro Vancouver 396, Calgary 338; industries
  // Healthcare 334, Manufacturing 316; tech leads Yuki 378,
  // Emily 361; clients per manager Harpreet/Lucia 4 each.
  for (const q of ['manager wise devices batao', 'manager-wise devices',
    'wise manager devices']) {
    assert.match(ask(q).answer,
      /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)\./, q);
    assert.match(ask(q).answer,
      /Managers by total devices: Kevin Nakamura 276 .*Tom Becker 272 .*Lucia Fernandez 187 .*Harpreet Gill 128/, q);
  }
  assert.match(ask('manager wise users batao').answer,
    /Most users by manager: Tom Becker \(187 users total across 1 client\)\./);
  assert.match(ask('city wise devices').answer,
    /Locations by total devices: Metro Vancouver, BC 396 .*Calgary, AB 338/);
  assert.match(ask('sheher wise client kitne hain').answer,
    /Locations \(5\): Metro Vancouver, BC 4 .*Calgary, AB 2/);
  assert.match(ask('industry wise devices batao').answer,
    /Industries by total devices: Healthcare and dental 334 .*Manufacturing and distribution 316/);
  assert.match(ask('tech lead wise devices').answer,
    /Most devices by tech lead: Yuki Tanabe \(378 devices total across 4 clients\)\./);
  assert.match(ask('stack wise clients').answer,
    /Stacks \(5\): Decision Record DR-ARCH-02: Appliance Continuity 3/);
  assert.match(ask('compliance wise clients kitne').answer,
    /Compliance frameworks \(5\): BC PIPA privacy 2/);
  assert.match(ask('client wise devices').answer,
    /Most devices: CL-002 · Alder Manufacturing \(276 devices\)\./);
  assert.match(ask('top 2 manager wise devices').answer,
    /Top 2 managers by devices: Kevin Nakamura 276 devices; Tom Becker 272 devices\./);
  // Client-count breakdown: wise form and the plain by-form
  // both answer the per-manager ranking.
  for (const q of ['manager wise clients', 'managers by clients',
    'clients by manager']) {
    assert.match(ask(q).answer,
      /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./, q);
    assert.match(ask(q).answer, /Clients per manager: Harpreet Gill 4/, q);
  }
  assert.match(ask('manager wise client kitne hain').answer,
    /Managers \(4\): Harpreet Gill 4 .*Lucia Fernandez 4/);
  // Guards: bare wise stays no-match, by-footprint unchanged.
  assert.match(ask('wise').answer, /No synthetic MSP records matched "wise"/);
  assert.match(ask('devices by manager').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)\./);
  assert.match(ask('clients per manager').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
});

test('104) ask state group footprint bare by/wise form', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-state-wise-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Bare by/wise state footprint ("stale manager wise devices",
  // "managers by stale devices") answered the matched record
  // list: "by" is a stopword and wise maps onto it, so the
  // footprint trigger never fired, while "which manager has
  // most stale devices" answered direct. QA-derived from
  // graph.json: managers Kevin 276, Tom 272, Lucia 187,
  // Harpreet 128 devices (863 total, all 10 stale at asOf);
  // tech leads Yuki 378, Emily 361; industries Healthcare 334,
  // Manufacturing 316. Missing-info pool (7) sums from the same
  // per-client devices: Kevin 276, Lucia 125, Harpreet 66.
  for (const q of ['stale manager wise devices',
    'manager wise stale devices', 'stale managers by devices',
    'managers by stale devices']) {
    assert.match(ask(q).answer,
      /Most devices in stale clients by manager: Kevin Nakamura \(276 devices across 1 stale client\)\./, q);
    assert.match(ask(q).answer,
      /Devices in stale clients per manager: Kevin Nakamura 276 devices .*Tom Becker 272 devices .*Lucia Fernandez 187 devices .*Harpreet Gill 128 devices/, q);
  }
  assert.match(ask('missing manager wise devices').answer,
    /Devices in missing info clients per manager: Kevin Nakamura 276 devices .*Lucia Fernandez 125 devices .*Harpreet Gill 66 devices/);
  assert.match(ask('missing-info managers by users').answer,
    /Users in missing info clients per manager: Kevin Nakamura 164 users .*Lucia Fernandez 88 users .*Harpreet Gill 43 users/);
  assert.match(ask('stale tech lead wise devices').answer,
    /Devices in stale clients per tech lead: Yuki Tanabe 378 devices .*Emily Sorensen 361 devices/);
  assert.match(ask('stale industry wise devices').answer,
    /Devices in stale clients per industry: Healthcare and dental 334 devices .*Manufacturing and distribution 316 devices/);
  assert.match(ask('fresh manager wise devices').answer,
    /Devices in fresh clients per manager: Harpreet Gill 0 devices \(0 fresh clients\)/);
  // Guards: unscoped wise form and superlative form unchanged.
  assert.match(ask('manager wise devices batao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)\./);
  assert.match(ask('which manager has most stale devices').answer,
    /Most devices in stale clients by manager: Kevin Nakamura \(276 devices across 1 stale client\)\./);
});

test('105) ask attention/flagged/verified group footprint and bare state group metric', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-flagged-footprint-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Attention/flagged/verified beside a group footprint
  // ("attention manager wise devices", "flagged managers by
  // devices", "verified managers by users") answered the
  // flagged list or the unscoped ranking, and the bare
  // state+group+metric form ("managers stale devices",
  // "tech leads stale devices") answered the matched record
  // list. QA-derived from graph.json: managers Kevin 276,
  // Tom 272, Lucia 187, Harpreet 128 devices (863 total);
  // users Tom 187, Kevin 164, Lucia 128, Harpreet 86 (565);
  // tech leads Yuki 378, Emily 361; industries Healthcare
  // 334, Manufacturing 316. All 10 clients are flagged and
  // carry a verified date at asOf, so those pools sum to
  // the same totals with the scope named.
  for (const q of ['attention manager wise devices',
    'flagged managers by devices', 'attention managers devices',
    'flagged managers devices', 'top manager by flagged devices']) {
    assert.match(ask(q).answer,
      /Most devices in flagged clients by manager: Kevin Nakamura \(276 devices across 1 flagged client\)\./, q);
    assert.match(ask(q).answer,
      /Devices in flagged clients per manager: Kevin Nakamura 276 devices .*Tom Becker 272 devices .*Lucia Fernandez 187 devices .*Harpreet Gill 128 devices/, q);
    assert.doesNotMatch(ask(q).answer, /Needs attention \(/, q);
    assert.doesNotMatch(ask(q).answer, /Devices per client \(/, q);
  }
  for (const q of ['verified managers by users',
    'verified managers users']) {
    assert.match(ask(q).answer,
      /Most users in verified clients by manager: Tom Becker \(187 users across 1 verified client\)\./, q);
    assert.match(ask(q).answer,
      /Users in verified clients per manager: Tom Becker 187 users .*Kevin Nakamura 164 users .*Lucia Fernandez 128 users .*Harpreet Gill 86 users/, q);
    assert.doesNotMatch(ask(q).answer, /Users per client \(/, q);
  }
  assert.match(ask('verified managers by devices share').answer,
    /Share of devices in verified clients by manager: Kevin Nakamura 32\.0% \(276 of 863 devices\)/);
  // Bare state+group+metric, no by/wise/ranking word.
  for (const q of ['managers stale devices',
    'stale managers devices']) {
    assert.match(ask(q).answer,
      /Most devices in stale clients by manager: Kevin Nakamura \(276 devices across 1 stale client\)\./, q);
  }
  assert.match(ask('tech leads stale devices').answer,
    /Devices in stale clients per tech lead: Yuki Tanabe 378 devices .*Emily Sorensen 361 devices/);
  assert.match(ask('industries stale devices').answer,
    /Devices in stale clients per industry: Healthcare and dental 334 devices .*Manufacturing and distribution 316 devices/);
  assert.match(ask('managers fresh devices').answer,
    /Devices in fresh clients per manager: Harpreet Gill 0 devices \(0 fresh clients\)/);
  // Guards: attention list, last-verified roster and the
  // verified window keep their own paths.
  assert.match(ask('which clients need attention').answer,
    /Needs attention \(10 flagged, oldest first\)/);
  assert.match(ask('last verified managers by users').answer,
    /Last verified: every dated client was last verified on the same date, 2026-11-24/);
  assert.match(ask('verified in the last 30 days managers by users').answer,
    /Verified in the last 30 days: 0 of 10 clients\./);
  assert.match(ask('manager wise devices batao').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices total across 1 client\)\./);
});

test('106) ask verified count group, flagged/verified footprint total, unverified/complete trailing lists', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-verified-count-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Verified only scoped the footprint path, so the count form
  // ("verified managers by clients") answered the unscoped
  // most-clients ranking and the bare form ("managers verified
  // clients", like "managers stale clients") the generic matched
  // list. Attention/flagged/verified footprint totals without a
  // group ("attention devices total", "verified users total")
  // answered the flagged queue / matched list instead of the
  // summed footprint the stale form already gave. And
  // unverified/complete group footprints trailed the unscoped
  // manager/tech-lead list, the per-client footprint ranking
  // and the plain complete/unverified record list.
  // QA-derived from graph.json: all 10 clients flagged and
  // dated, 863 devices / 565 users in total; managers Harpreet
  // 4, Lucia 4, Kevin 1, Tom 1 clients; complete pool is
  // CL-004 (62 devices), CL-006 (62), CL-007 (272), so Tom 272,
  // Harpreet 62, Lucia 62, Kevin 0 complete devices, and no
  // client is unverified.
  for (const q of ['verified managers by clients',
    'managers verified clients', 'managers stale clients']) {
    assert.match(ask(q).answer,
      /Most (verified|stale) clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./, q);
    assert.match(ask(q).answer,
      /(Verified|Stale) clients per manager: Harpreet Gill 4 of 4 \(100%/, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
  }
  assert.match(ask('verified cities by clients').answer,
    /Most verified clients by city: Metro Vancouver, BC \(4 of 4\)\./);
  for (const q of ['attention devices total',
    'flagged devices total', 'verified devices total']) {
    assert.match(ask(q).answer,
      /Total devices across (flagged|verified) clients: 863 devices total across 10 clients/, q);
    assert.doesNotMatch(ask(q).answer, /Needs attention \(/, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
  }
  for (const q of ['attention users total',
    'verified users total']) {
    assert.match(ask(q).answer,
      /Total users across (flagged|verified) clients: 565 users total across 10 clients/, q);
  }
  for (const q of ['unverified managers by devices',
    'managers unverified devices']) {
    assert.match(ask(q).answer,
      /Devices in unverified clients per manager: Harpreet Gill 0 devices \(0 unverified clients\)/, q);
    assert.doesNotMatch(ask(q).answer, /Managers \(4\):/, q);
    assert.doesNotMatch(ask(q).answer, /Devices per client \(/, q);
    assert.doesNotMatch(ask(q).answer, /No records are unverified/, q);
  }
  for (const q of ['complete managers by devices',
    'managers complete devices']) {
    assert.match(ask(q).answer,
      /Most devices in complete clients by manager: Tom Becker \(272 devices across 1 complete client\)\./, q);
    assert.match(ask(q).answer,
      /Devices in complete clients per manager: Tom Becker 272 devices .*Harpreet Gill 62 devices .*Lucia Fernandez 62 devices .*Kevin Nakamura 0 devices/, q);
    assert.doesNotMatch(ask(q).answer, /Managers \(4\):/, q);
    assert.doesNotMatch(ask(q).answer, /Devices per client \(/, q);
    assert.doesNotMatch(ask(q).answer, /Complete records \(3/, q);
  }
  assert.doesNotMatch(ask('unverified tech leads by devices').answer,
    /Tech leads \(5\):/);
  assert.doesNotMatch(ask('complete cities by devices').answer,
    /Devices per client \(/);
  // Guards: plain lists, attention queue, last-verified roster
  // and the verified window keep their own paths.
  assert.match(ask('list managers').answer, /Managers \(4\): Harpreet Gill 4/);
  assert.match(ask('list tech leads').answer, /Tech leads \(5\): Yuki Tanabe 4/);
  assert.match(ask('which clients are complete').answer,
    /Complete records \(3, no missing information\)/);
  assert.match(ask('which clients need attention').answer,
    /Needs attention \(10 flagged, oldest first\)/);
  assert.match(ask('last verified managers by clients').answer,
    /Last verified: every dated client was last verified on the same date, 2026-11-24/);
  assert.match(ask('verified in the last 30 days managers by clients').answer,
    /Verified in the last 30 days: 0 of 10 clients\./);
  assert.match(ask('managers by clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
});

test('107) ask bare verified clients roster/count and bare managers clients', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-bare-verified-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Bare verified forms fell into the generic matched list with
  // no verified count; bare "managers clients" named one stray
  // record. QA-derived: all 10 clients carry a verified date;
  // managers Harpreet 4, Lucia 4, Kevin 1, Tom 1.
  assert.match(ask('verified clients').answer,
    /Verified records \(10 of 10, every listed record has a verified date\): CL-001 · Rossi Fabrication; CL-002/);
  for (const q of ['verified clients total', 'how many verified clients',
    'kitne verified clients hain']) {
    assert.match(ask(q).answer, /Verified clients total \(10 of 10/, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
  }
  assert.match(ask('managers clients').answer,
    /Managers \(4\): Harpreet Gill 4 \(CL-004 .*Lucia Fernandez 4 \(CL-001 .*Kevin Nakamura 1 .*Tom Becker 1/);
  assert.doesNotMatch(ask('managers clients').answer, /Matched \d+ synthetic/);
  // Guards: group, window and last-verified forms keep paths.
  assert.match(ask('top manager by verified clients').answer,
    /Most verified clients by manager: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('verified in the last 30 days').answer,
    /Verified in the last 30 days: 0 of 10 clients\./);
  assert.match(ask('managers by clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
});

test('108) ask bare count forms answer counts exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-bare-count-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Bare count forms printed the totals but trailed a generic
  // matched list and a stray industry card. QA-derived from
  // graph.json: 10 clients, 45 nodes, 81 facts, 90 relations,
  // 7 domains.
  for (const q of ['clients count', 'client count', 'records count',
    'nodes count', 'node count', 'things count', 'facts count',
    'domains count', 'domain count', 'count', 'counts']) {
    assert.match(ask(q).answer,
      /Counts: 10 clients, 45 nodes, 81 facts, 90 relations, 7 domains \(topics 12, projects 10, people 9, patterns 5, places 5, library 3, systems 1\)\./, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
  }
  // Guards: state, group and ranking count forms keep paths.
  assert.match(ask('verified count').answer,
    /Verified clients total \(10 of 10/);
  assert.match(ask('flagged clients count').answer,
    /Needs attention \(10 flagged, oldest first\)/);
  assert.match(ask('managers count').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('relations count').answer, /Relation types \(11\):/);
});

test('109) ask grand total / totals / total count forms answer counts exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-grand-total-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // "grand total" / "totals" answered no-match (grand/totals
  // missing from aggregate vocabulary); "total count" /
  // "overall count" / "sum total" trailed a generic matched
  // list. QA-derived from graph.json: 10 clients, 45 nodes,
  // 81 facts, 90 relations, 7 domains.
  for (const q of ['grand total', 'grand totals', 'grand total clients',
    'totals', 'total count', 'count total', 'overall count',
    'overall total', 'sum total', 'total clients', 'clients total',
    'total nodes', 'total facts', 'total domains']) {
    assert.match(ask(q).answer,
      /Counts: 10 clients, 45 nodes, 81 facts, 90 relations, 7 domains \(topics 12, projects 10, people 9, patterns 5, places 5, library 3, systems 1\)\./, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
    assert.doesNotMatch(ask(q).answer, /No synthetic MSP records matched/, q);
  }
  // Guards: footprint/state/group total forms keep their paths.
  assert.match(ask('verified clients total').answer,
    /Verified clients total \(10 of 10/);
  assert.match(ask('flagged clients total').answer,
    /Needs attention \(10 flagged, oldest first\)/);
  assert.doesNotMatch(ask('total users').answer, /Counts: 10 clients/);
  assert.doesNotMatch(ask('managers total').answer, /Counts: 10 clients/);
});

test('110) ask Hinglish jod/mila/sankhya/ginati total forms answer counts exclusive', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-hinglish-total-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // "kul jod" / "sankhya batao" / "ginati batao" answered
  // no-match and "sab mila ke" a stray node card: jod/mila/
  // sankhya/ginati were missing from the Hinglish token map,
  // and the bare-count guard did not cover combined/number/
  // give forms. QA-derived from graph.json: 10 clients, 45
  // nodes, 81 facts, 90 relations, 7 domains.
  for (const q of ['kul jod', 'sab mila ke', 'sab mila ke kitne clients',
    'clients ki sankhya', 'sankhya batao', 'ginati batao',
    'ginti batao', 'clients number', 'number of clients',
    'count batao', 'all combined', 'combined total']) {
    assert.match(ask(q).answer,
      /Counts: 10 clients, 45 nodes, 81 facts, 90 relations, 7 domains \(topics 12, projects 10, people 9, patterns 5, places 5, library 3, systems 1\)\./, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
    assert.doesNotMatch(ask(q).answer, /No synthetic MSP records matched/, q);
  }
  // Guards: metric/group/state total forms keep their paths.
  assert.doesNotMatch(ask('total users').answer, /Counts: 10 clients/);
  assert.doesNotMatch(ask('combined users').answer, /Counts: 10 clients/);
  assert.doesNotMatch(ask('managers total').answer, /Counts: 10 clients/);
  assert.match(ask('verified clients total').answer,
    /Verified clients total \(10 of 10/);
});

test('111) ask Devanagari-script forms transliterate and answer like Roman Hinglish', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-devanagari-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Devanagari asks 400'd ("at least one searchable token"):
  // the tokenizer keeps only [a-z0-9-], so "कुल कितने क्लाइंट
  // हैं" produced zero tokens while "kul kitne clients hain"
  // answered. Known Devanagari words now transliterate onto
  // Roman Hinglish at the search entry point. QA-derived from
  // graph.json: 10 clients, 863 devices, Kevin Nakamura 276.
  for (const q of ['कुल कितने क्लाइंट हैं', 'क्लाइंट की संख्या बताओ',
    'सब मिला के कितने क्लाइंट']) {
    assert.match(ask(q).answer,
      /Counts: 10 clients, 45 nodes, 81 facts, 90 relations, 7 domains/, q);
    assert.doesNotMatch(ask(q).answer, /Matched \d+ synthetic/, q);
  }
  assert.match(ask('मैनेजर वाइज़ डिवाइस बताओ').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('डिवाइस का जोड़ कितना है').answer,
    /Total devices: 863 devices total across 10 clients/);
  assert.match(ask('मैनेजर्स की संख्या कितनी है').answer,
    /Managers \(4\):/);
  // Guards: Roman forms unchanged, unknown Devanagari alone
  // still honest-400s instead of inventing an answer.
  assert.match(ask('manager wise devices').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.equal(ask('नमस्ते').ok, false);
});

test('112) ask Devanagari state/call/name + Punjabi Gurmukhi/Roman forms answer', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-gurmukhi-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Devanagari state plurals/call/name fell out ("कौन से
  // क्लाइंट पुराने हैं" generic matched list, "किस क्लाइंट को
  // पहले कॉल करूँ" stray person card) and every Gurmukhi
  // form 400'd like Devanagari did before test 111.
  // QA-derived from graph.json: 10 clients, 863 devices,
  // Kevin Nakamura 276 devices / 1 client.
  assert.match(ask('कौन से क्लाइंट पुराने हैं').answer,
    /Oldest record: CL-001/);
  assert.match(ask('कौन से क्लाइंट अधूरे हैं').answer,
    /Incomplete records \(7/);
  assert.match(ask('किस क्लाइंट को पहले कॉल करूँ').answer,
    /Call first: CL-001/);
  assert.match(ask('केविन के क्लाइंट कितने हैं').answer,
    /Kevin Nakamura manages 1 client: CL-002/);
  assert.match(ask('ਕੁੱਲ ਕਿੰਨੇ ਕਲਾਇੰਟ ਹਨ').answer,
    /Counts: 10 clients, 45 nodes, 81 facts, 90 relations, 7 domains/);
  assert.match(ask('ਮੈਨੇਜਰ ਵਾਈਜ਼ ਡਿਵਾਈਸ ਦੱਸੋ').answer,
    /Most devices by manager: Kevin Nakamura \(276 devices/);
  assert.match(ask('ਕਿਹੜੇ ਕਲਾਇੰਟ ਪੁਰਾਣੇ ਹਨ').answer,
    /Oldest record: CL-001/);
  assert.match(ask('kul kinne client han').answer,
    /Counts: 10 clients/);
  assert.match(ask('purane client dasso').answer,
    /Oldest record: CL-001/);
  // Guards: unknown Gurmukhi alone still honest-400s.
  assert.equal(ask('ਸਤਿ').ok, false);
});

test('113) ask queue/call/place forms in Devanagari and Gurmukhi script answer', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-queue-script-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Queue word fell out of both scripts ("कतार में पहला कौन
  // है" totals only, "ਕਤਾਰ ਵਿੱਚ ਪਹਿਲਾ ਕਲਾਇੰਟ" matched list),
  // Gurmukhi call form mapped to pehlan/karan tokens the call
  // intent does not key on (stray decision card), and script
  // place/industry names matched nothing. QA-derived from
  // graph.json: queue head CL-001, top-3 CL-001..CL-003,
  // Calgary 2 clients, Healthcare 2 clients.
  assert.match(ask('कतार में पहला कौन है').answer,
    /Call first: CL-001/);
  assert.match(ask('कतार के पहले तीन क्लाइंट').answer,
    /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001/);
  assert.match(ask('ਕਤਾਰ ਵਿੱਚ ਪਹਿਲਾ ਕਲਾਇੰਟ ਕੌਣ ਹੈ').answer,
    /Call first: CL-001/);
  assert.match(ask('ਕਤਾਰ ਦੇ ਪਹਿਲੇ ਤਿੰਨ ਕਲਾਇੰਟ').answer,
    /Top 3 in the flagged queue \(10 flagged\): 1\. CL-001/);
  assert.match(ask('ਕਿਹੜੇ ਕਲਾਇੰਟ ਅਧੂਰੇ ਹਨ').answer,
    /Incomplete records \(7/);
  assert.match(ask('ਕਿਸ ਕਲਾਇੰਟ ਨੂੰ ਪਹਿਲਾਂ ਕਾਲ ਕਰਾਂ').answer,
    /Call first: CL-001/);
  assert.match(ask('कैलगरी के क्लाइंट कितने हैं').answer,
    /Clients in Calgary, AB \(2\): CL-002/);
  assert.match(ask('ਕੈਲਗਰੀ ਦੇ ਕਲਾਇੰਟ ਕਿੰਨੇ ਹਨ').answer,
    /Clients in Calgary, AB \(2\): CL-002/);
  assert.match(ask('हेल्थकेयर के क्लाइंट कितने हैं').answer,
    /Clients in Healthcare and dental \(2\): CL-006/);
  assert.match(ask('ਹੈਲਥਕੇਅਰ ਦੇ ਕਲਾਇੰਟ ਕਿੰਨੇ ਹਨ').answer,
    /Clients in Healthcare and dental \(2\): CL-006/);
  // Guards: Roman queue form unchanged, unknown script alone
  // still honest-400s.
  assert.match(ask('who is first in the queue').answer,
    /Call first: CL-001/);
  assert.equal(ask('ਨਮਸਕਾਰ').ok, false);
});

test('114) ask script names, domain words and sync/dump how-to answer', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-names-script-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Tech-lead names in Devanagari and remaining manager/tech-lead
  // names in Gurmukhi fell out of the script maps (totals + people
  // cards / stray decision card); domain words trailed a matched
  // list or people cards; sync/dump how-to was no-match in Roman
  // and totals-only in script. QA-derived from graph.json: Yuki
  // tech lead 4, Emily 3, Tom manages CL-007, Lucia 4, domains
  // topics 12/projects 10/people 9/patterns 5/places 5/library
  // 3/systems 1.
  assert.match(ask('यूकी के क्लाइंट कितने हैं').answer,
    /Yuki Tanabe is tech lead for 4 clients: CL-001/);
  assert.match(ask('एमिली के क्लाइंट कितने हैं').answer,
    /Emily Sorensen is tech lead for 3 clients: CL-003/);
  assert.match(ask('ਟੌਮ ਦੇ ਕਲਾਇੰਟ ਕਿੰਨੇ ਹਨ').answer,
    /Tom Becker manages 1 client: CL-007/);
  assert.match(ask('ਲੂਸੀਆ ਦੇ ਕਲਾਇੰਟ ਕਿੰਨੇ ਹਨ').answer,
    /Lucia Fernandez manages 4 clients: CL-001/);
  assert.match(ask('ਯੂਕੀ ਦੇ ਕਲਾਇੰਟ ਕਿੰਨੇ ਹਨ').answer,
    /Yuki Tanabe is tech lead for 4 clients: CL-001/);
  assert.match(ask('ਐਮਿਲੀ ਦੇ ਕਲਾਇੰਟ ਕਿੰਨੇ ਹਨ').answer,
    /Emily Sorensen is tech lead for 3 clients: CL-003/);
  const domainAnswer = ask('ਡੋਮੇਨ ਕਿੰਨੇ ਹਨ').answer;
  assert.match(domainAnswer, /Domains: topics 12, projects 10, people 9/);
  assert.doesNotMatch(domainAnswer, /Matched \d+ synthetic/);
  const domainListAnswer = ask('डोमेन की सूची बताओ').answer;
  assert.match(domainListAnswer, /Domains: topics 12/);
  assert.doesNotMatch(domainListAnswer, /\(people\):/);
  assert.match(ask('सिंक कैसे करूँ').answer,
    /Dump saves a note locally; Sync re-reads the graph/);
  assert.match(ask('ਡੰਪ ਕਿਵੇਂ ਕਰਾਂ').answer,
    /Dump saves a note locally; Sync re-reads the graph/);
  assert.match(ask('sync kaise karu').answer,
    /Dump saves a note locally; Sync re-reads the graph/);
  // Guards: Roman name form unchanged, unknown script alone
  // still honest-400s.
  assert.match(ask('Yuki ke clients kitne hain').answer,
    /Yuki Tanabe is tech lead for 4 clients/);
  assert.equal(ask('ਨਮਸਕਾਰ').ok, false);
});

test('115) ask client-name metric, search/settings how-to and script changed answer', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-client-metric-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Named-client metric asks fell out of the aggregate vocabulary:
  // Roman answered a people-card matched list, script client names
  // answered totals + per-client list; search/settings how-to was
  // no-match; script "what changed" matched nothing / stray cards.
  // QA-derived from graph.json: CL-001 Rossi Fabrication 21 users /
  // 36 devices, CL-003 Rossi Foundation 5/7 (bare Rossi is two
  // clients, never pick one), CL-002 Alder 164/276, CL-005
  // MacLeod 62/82; no change history in graph.json.
  assert.match(ask('Rossi ke devices kitne hain').answer,
    /"rossi" matches 2 clients: CL-001 · Rossi Fabrication: 36 devices \(21 users\); CL-003 · Rossi Foundation: 7 devices \(5 users\)/);
  assert.match(ask('Rossi Fabrication ke users kitne hain').answer,
    /CL-001 · Rossi Fabrication: 21 users \(36 devices\)/);
  assert.match(ask('रोसी के डिवाइस कितने हैं').answer,
    /"rossi" matches 2 clients: CL-001/);
  assert.match(ask('ਰੋਸੀ ਫੈਬਰੀਕੇਸ਼ਨ ਦੇ ਯੂਜ਼ਰ ਕਿੰਨੇ ਹਨ').answer,
    /CL-001 · Rossi Fabrication: 21 users/);
  assert.match(ask('एल्डर के डिवाइस कितने हैं').answer,
    /CL-002 · Alder Manufacturing: 276 devices \(164 users\)/);
  assert.match(ask('मैकलियोड के डिवाइस कितने हैं').answer,
    /CL-005 · MacLeod & Lindgren Engineering: 82 devices \(62 users\)/);
  assert.match(ask('search kaise karu').answer,
    /Search finds a client, person or place by name/);
  assert.match(ask('settings kahan hain').answer,
    /Search finds a client, person or place by name/);
  assert.match(ask('खोज कैसे करूँ').answer,
    /Search finds a client, person or place by name/);
  assert.match(ask('ਸੈਟਿੰਗ ਕਿੱਥੇ ਹੈ').answer,
    /Search finds a client, person or place by name/);
  assert.match(ask('क्या बदला है').answer,
    /No changes recorded yet/);
  assert.match(ask('ਕੀ ਬਦਲਿਆ ਹੈ').answer,
    /No changes recorded yet/);
  assert.match(ask('हाल में क्या बदला').answer,
    /No changes recorded yet/);
  // Guards: ranking form and unknown script unchanged.
  assert.match(ask('sabse zyada devices kis client ke hain').answer,
    /Most devices: CL-002/);
  assert.equal(ask('ਨਮਸਕਾਰ').ok, false);
});

test('116) ask client-name share/ratio forms answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-client-share-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Client-name share/ratio fell to a stray people card + matched
  // list (no users/devices word fired the metric trigger); script
  // hissa words were unmapped. QA-derived from graph.json: totals
  // 863 devices / 565 users; CL-001 36 devices = 4.2%, CL-003 7 =
  // 0.8%, CL-002 276 = 32%; CL-001 ratio 1.71 devices per user.
  assert.match(ask('Rossi ka share kitna hai').answer,
    /"rossi" matches 2 clients: CL-001 · Rossi Fabrication: 4\.2% of all devices \(36 of 863\), 3\.7% of all users \(21 of 565\); CL-003 · Rossi Foundation: 0\.8% of all devices \(7 of 863\)/);
  assert.match(ask('Rossi devices share kitna hai').answer,
    /CL-001 · Rossi Fabrication: 4\.2% of all devices \(36 of 863\); CL-003 · Rossi Foundation: 0\.8% of all devices \(7 of 863\)\./);
  assert.match(ask('Alder ka share kitna hai').answer,
    /CL-002 · Alder Manufacturing: 32% of all devices \(276 of 863\), 29% of all users \(164 of 565\)/);
  assert.match(ask('Rossi ka ratio kitna hai').answer,
    /CL-001 · Rossi Fabrication: 1\.71 devices per user \(0\.58 users per device; 36 devices, 21 users\)/);
  assert.match(ask('रोसी का हिस्सा कितना है').answer,
    /"rossi" matches 2 clients: CL-001 · Rossi Fabrication: 4\.2% of all devices/);
  assert.match(ask('ਰੋਸੀ ਦਾ ਹਿੱਸਾ ਕਿੰਨਾ ਹੈ').answer,
    /"rossi" matches 2 clients: CL-001 · Rossi Fabrication: 4\.2% of all devices/);
  assert.doesNotMatch(ask('Rossi ka share kitna hai').answer, /\(people\):/);
  // Guards: group share, stale percentage and fleet ratio keep
  // their own paths.
  assert.match(ask('top manager by share').answer,
    /Most devices by manager: Kevin Nakamura/);
  assert.match(ask('what percentage of records are stale').answer,
    /Stale: 100% \(10 of 10 records\)/);
  assert.match(ask('devices per user ratio').answer,
    /Average devices per user: 1\.53/);
});

test('117) ask client-name average + full-name relation narrowing', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-client-avg-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // "Rossi average devices" fell into a matched list; a full
  // name beside manager ("Rossi Fabrication ka manager") still
  // listed both Rossis because the generic second word was
  // ignored. QA-derived: CL-001 36 devices/21 users, CL-003
  // 7/5, average 21.5 devices and 13 users across the two;
  // both managed by Lucia Fernandez.
  assert.match(ask('Rossi average devices').answer,
    /Average 21\.5 devices per client across the 2 matched clients\. "rossi" matches 2 clients: CL-001 · Rossi Fabrication: 36 devices \(21 users\); CL-003 · Rossi Foundation: 7 devices \(5 users\)/);
  assert.match(ask('Rossi average users').answer,
    /Average 13 users per client across the 2 matched clients/);
  assert.match(ask('रोसी औसत डिवाइस').answer,
    /Average 21\.5 devices per client across the 2 matched clients/);
  assert.match(ask('Rossi Fabrication ka manager kaun hai').answer,
    /^CL-001 · Rossi Fabrication is managed by Lucia Fernandez\.$/);
  assert.match(ask('Rossi Foundation ka manager kaun hai').answer,
    /^CL-003 · Rossi Foundation is managed by Lucia Fernandez\.$/);
  // Guards: bare Rossi still answers for both, fleet average
  // keeps its own path.
  assert.match(ask('Rossi ka manager kaun hai').answer,
    /CL-001 · Rossi Fabrication is managed by Lucia Fernandez\. CL-003 · Rossi Foundation is managed by Lucia Fernandez\./);
  assert.match(ask('average devices per client').answer,
    /Average devices per client: 86\.3 \(863 devices total across 10 clients, median 60\)/);
});

test('118) ask search token word-match + script median', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-search-word-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // "search Alder" led with the Aldercrest (the MSP itself)
  // card and matched all 10 records: substring matching hit
  // "alder" inside "Aldercrest" in every SERVED_BY relation.
  // QA-derived: CL-002 Alder Manufacturing is the only Alder
  // client (276 devices, 164 users); median devices across
  // the two Rossis is 21.5 (36 and 7).
  assert.match(ask('search Alder').answer,
    /^Matched 1 synthetic MSP record\(s\) for "search Alder".*CL-002 · Alder Manufacturing/);
  assert.match(ask('Alder search karo').answer,
    /^Matched 1 synthetic MSP record\(s\).*CL-002 · Alder Manufacturing/);
  assert.doesNotMatch(ask('search Alder').answer,
    /Aldercrest Technology Group \(systems\)/);
  assert.match(ask('रोसी के डिवाइस का मीडियन कितना है').answer,
    /Median 21\.5 devices per client across the 2 matched clients/);
  assert.match(ask('ਰੋਸੀ ਦੇ ਡਿਵਾਈਸ ਦਾ ਮੀਡੀਅਨ ਕਿੰਨਾ ਹੈ').answer,
    /Median 21\.5 devices per client across the 2 matched clients/);
  // Guards: naming Aldercrest itself still finds its card,
  // and the Rossi search still matches both Rossis.
  assert.match(ask('search Aldercrest').answer,
    /Aldercrest Technology Group \(systems\)/);
  assert.match(ask('search Rossi').answer,
    /^Matched 2 synthetic MSP record\(s\)/);
});

test('119) ask partial-name prefix search, exact label word still wins', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-prefix-search-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // A truncated name fragment matched nothing under word-only
  // matching ("search Mac" fell into unrelated documentation,
  // "search Johans"/"search Fernan" no-match). QA-derived from
  // graph.json: Mac prefix hits CL-005 MacLeod & Lindgren
  // Engineering (62 users, 82 devices) and CL-008 Juniper
  // Machining (2 users, 4 devices); Johans hits only CL-010
  // Johansson Property Management (2 users, 4 devices); Fernan
  // is Lucia Fernandez, account manager for CL-001, CL-003,
  // CL-005 and CL-006; fleet median devices 60, average 86.3.
  assert.match(ask('search Mac').answer,
    /^Matched 2 synthetic MSP record\(s\) for "search Mac".*CL-005 · MacLeod & Lindgren Engineering.*CL-008 · Juniper Machining/);
  assert.match(ask('search Johans').answer,
    /^Matched 1 synthetic MSP record\(s\) for "search Johans".*CL-010 · Johansson Property Management/);
  assert.match(ask('search Fernan').answer,
    /^Lucia Fernandez \(people\):.*Matched 4 synthetic MSP record\(s\) for "search Fernan"/);
  assert.match(ask('कुल मीडियन डिवाइस').answer,
    /Median devices per client: 60 \(863 devices total across 10 clients, average 86\.3\)/);
  // Guards: a complete label word never prefix-matches a longer
  // word, so "search Alder" still excludes the Aldercrest card
  // and every other record; exact full names are unchanged.
  assert.match(ask('search Alder').answer,
    /^Matched 1 synthetic MSP record\(s\) for "search Alder".*CL-002 · Alder Manufacturing/);
  assert.doesNotMatch(ask('search Alder').answer,
    /Aldercrest Technology Group \(systems\)/);
  assert.match(ask('search MacLeod').answer,
    /^Matched 1 synthetic MSP record\(s\) for "search MacLeod".*CL-005 · MacLeod & Lindgren Engineering/);
  assert.match(ask('search Lucia').answer,
    /^Lucia Fernandez \(people\):.*Matched 4 synthetic MSP record\(s\)/);
});

test('120) ask two-letter search, partial-name metric, full card relations', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-short-prefix-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Two-letter fragments matched nothing ("search Jo" totals,
  // "search Lu"/"search Ro" documentation noise) and a partial
  // name beside a metric fell into the matched list ("Mac
  // devices kitne" matched all 10). Lucia's card also dropped
  // her 4th managed client (answer relations were capped at 4,
  // CL-006 missing). QA-derived from graph.json: Jo starts only
  // CL-010 Johansson; Lu is Lucia Fernandez (manages CL-001,
  // CL-003, CL-005, CL-006); Ro starts both Rossis; Mac starts
  // CL-005 MacLeod (82 devices, 62 users) and CL-008 Juniper
  // Machining (4 devices, 2 users); Johans is CL-010 (4 devices).
  assert.match(ask('search Jo').answer,
    /^Matched 1 synthetic MSP record\(s\) for "search Jo".*CL-010 · Johansson Property Management/);
  assert.match(ask('search Lu').answer,
    /^Lucia Fernandez \(people\):.*Matched 4 synthetic MSP record\(s\) for "search Lu"/);
  assert.match(ask('search Ro').answer,
    /^Matched 2 synthetic MSP record\(s\) for "search Ro".*CL-001 · Rossi Fabrication.*CL-003 · Rossi Foundation/);
  assert.match(ask('search Lucia').answer,
    /CL-006 · Westbrook Wellness Clinic MANAGED_BY Lucia Fernandez\. Matched 4/);
  assert.match(ask('Mac devices kitne').answer,
    /"mac" matches 2 clients: CL-005 · MacLeod & Lindgren Engineering: 82 devices \(62 users\); CL-008 · Juniper Machining: 4 devices \(2 users\)/);
  assert.match(ask('Johans devices kitne hain').answer,
    /CL-010 · Johansson Property Management: 4 devices \(2 users\)/);
  // Guards: exact names unchanged, complete label word still
  // never prefix-matches, bare Hinglish filler in an ordinary
  // ask does not pull a name card in.
  assert.match(ask('search Alder').answer,
    /^Matched 1 synthetic MSP record\(s\) for "search Alder".*CL-002 · Alder Manufacturing/);
  assert.doesNotMatch(ask('Rossi ka manager kaun hai').answer,
    /Seattle|Security/);
  assert.match(ask('Rossi ke devices kitne hain').answer,
    /"rossi" matches 2 clients/);
});

test('121) ask Hinglish ordinal spelling variants answer direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-ordinal-variants-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // "dusra/teesra sabse bada client" answered direct but the
  // equally common spellings "doosra/tisra/panchwa..." fell into
  // the matched list. QA-derived from graph.json users ranking:
  // rank 1 CL-007 Ahmed 187 users, rank 2 CL-002 Alder 164,
  // rank 3 CL-005 MacLeod 62.
  assert.match(ask('doosra sabse bada client kaun hai?').answer,
    /Second largest client by users: CL-002 · Alder Manufacturing \(164 users, distinct level 2 of 9 distinct levels across 10 clients/);
  assert.match(ask('tisra sabse bada client kaun hai?').answer,
    /Third largest client by users: CL-005 · MacLeod & Lindgren Engineering \(62 users, distinct level 3 of 9 distinct levels across 10 clients/);
  for (const q of ['pahla sabse bada client', 'choutha sabse bada client',
    'panchwa sabse bada client', 'daswa sabse bada client']) {
    assert.equal(ask(q).aggregate.exclusive, true, q);
  }
  // Guard: the original spellings still answer the same.
  assert.match(ask('dusra sabse bada client').answer,
    /Second largest client by users: CL-002/);
});

test('122) ask two-letter metric fragments + card relations remainder', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-two-letter-metric-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-30' });

  // Two-letter fragments beside a metric fell out: "Ro devices"
  // matched all 10, "Jo devices" normalized "jo" away as
  // Hinglish filler and answered totals. QA-derived from
  // graph.json: Jo starts only CL-010 Johansson (4 devices,
  // 2 users); Ro starts both Rossis (CL-001 36/21, CL-003 7/5);
  // Aldercrest hub node has 27 relations, card shows 8.
  assert.match(ask('Jo devices kitne hain').answer,
    /CL-010 · Johansson Property Management: 4 devices \(2 users\)/);
  assert.match(ask('Ro devices kitne hain').answer,
    /"ro" matches 2 clients: CL-001 · Rossi Fabrication: 36 devices \(21 users\); CL-003 · Rossi Foundation: 7 devices \(5 users\)/);
  assert.match(ask('search Aldercrest').answer, /; \+19 more\./);
  // Guards: ordinary Hinglish "jo" is still filler, exact-name
  // metric unchanged, small cards gain no remainder note.
  assert.match(ask('jo client sabse bada hai').answer,
    /Most users: CL-007 · Ahmed Medical Clinic/);
  assert.match(ask('Rossi ke devices kitne hain').answer,
    /"rossi" matches 2 clients/);
  assert.doesNotMatch(ask('search Lucia').answer, /\+\d+ more/);
});

test('123) ask bare ordinal client answers queue place direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-bare-ordinal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Bare ordinal ("panchwa client kaun hai") fell to a generic
  // matched list without a call/queue token, while the queue
  // form answered direct. QA-derived from graph.json ID order:
  // 1st CL-001 Rossi Fabrication, 2nd CL-002 Alder
  // Manufacturing, 3rd CL-003 Rossi Foundation, 5th CL-005
  // MacLeod & Lindgren Engineering.
  assert.match(ask('panchwa client kaun hai').answer,
    /Call fifth: CL-005 · MacLeod & Lindgren Engineering, fifth in the flagged queue/);
  assert.match(ask('dusra client kaun hai').answer,
    /Call second: CL-002 · Alder Manufacturing, second in the flagged queue/);
  assert.match(ask('teesra client kaun hai').answer,
    /Call third: CL-003 · Rossi Foundation, third in the flagged queue/);
  assert.match(ask('pehla client kaun hai').answer,
    /Call first: CL-001 · Rossi Fabrication, head of the flagged queue/);
  assert.match(ask('5th client').answer,
    /Call fifth: CL-005 · MacLeod & Lindgren Engineering/);
  assert.equal(ask('panchwa client kaun hai').aggregate.exclusive, true);
  // Guards: ranking ordinal and queue form keep their paths.
  assert.match(ask('panchwa sabse bada client kaun hai').answer,
    /Fifth largest client by users: CL-006 · Westbrook Wellness Clinic/);
  assert.match(ask('queue mein panchwa kaun hai').answer,
    /CL-005 · MacLeod & Lindgren Engineering/);
});

test('124) ask person metric totals + person-name fragment', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-person-metric-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Person metric in Hinglish count form ("Lucia devices kitne
  // hain") listed her clients with no number: kitne normalizes
  // to "many", which the footprint-total trigger never checked.
  // The bare form ("Lucia devices") and the two-letter person
  // fragment ("Lu devices", script लू/ਲੂ) fell out too. QA-derived
  // from graph.json: Lucia 4 clients 187 devices / 128 users,
  // Kevin 1 client 276 devices, Yuki tech lead 4 clients 378
  // devices; "Lu" starts only Lucia among people.
  assert.match(ask('Lucia devices kitne hain').answer,
    /Lucia Fernandez manages 4 clients:.*Total devices across those 4 clients: 187/);
  assert.match(ask('Lucia users kitne hain').answer,
    /Total users across those 4 clients: 128/);
  assert.match(ask('Kevin devices kitne hain').answer,
    /Total devices across those 1 client: 276/);
  assert.match(ask('Yuki ke devices kitne hain').answer,
    /Yuki Tanabe is tech lead for 4 clients:.*Total devices across those 4 clients: 378/);
  assert.match(ask('Lucia devices').answer,
    /Total devices across those 4 clients: 187/);
  assert.match(ask('Lu devices kitne').answer,
    /Lucia Fernandez manages 4 clients:.*Total devices across those 4 clients: 187/);
  assert.match(ask('Lu ke clients kitne hain').answer,
    /Lucia Fernandez manages 4 clients:/);
  assert.match(ask('लू डिवाइस कितने हैं').answer,
    /Total devices across those 4 clients: 187/);
  assert.match(ask('ਲੂ ਡਿਵਾਈਸ ਕਿੰਨੇ ਹਨ').answer,
    /Total devices across those 4 clients: 187/);
  // Guards: group ranking, fleet total and client-name metric
  // keep their own paths.
  assert.match(ask('manager wise devices batao').answer,
    /Managers by total devices: Kevin Nakamura 276/);
  assert.match(ask('total devices kitne hain').answer,
    /Total devices: 863 devices total across 10 clients/);
  assert.match(ask('Rossi ke devices kitne hain').answer,
    /"rossi" matches 2 clients/);
});

test('125) ask person fragment beside state + bare person share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-person-share-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Fragment beside a state word ("Lu ke stale clients") fell
  // into the generic matched list: the pure-shape fragment
  // guard allowed metric/client words but no state words,
  // while the full name answered direct. Bare person share
  // ("Lucia share kitna", "Lu share kitna") named no
  // client/metric noun, so only her node card + matched list
  // answered, no percentage. QA-derived from graph.json:
  // Lucia 4 of 10 clients, 187 of 863 devices, 128 of 565
  // users, all 4 stale, none fresh; Kevin 1 client, 276
  // devices.
  assert.match(ask('Lu ke stale clients').answer,
    /Lucia Fernandez manages 4 clients, 4 stale:/);
  assert.match(ask('Lu ke fresh clients').answer,
    /Lucia Fernandez manages 4 clients, none fresh\./);
  assert.match(ask('Lucia share kitna').answer,
    /40% of all clients \(4 of 10\), 21\.7% of all devices \(187 of 863\), 22\.7% of all users \(128 of 565\)/);
  assert.match(ask('Lu share kitna').answer,
    /Lucia Fernandez manages 4 clients:.*40% of all clients/);
  assert.match(ask('Lucia ka hissa kitna hai').answer,
    /21\.7% of all devices \(187 of 863\)/);
  assert.match(ask('Kevin share kitna hai').answer,
    /10% of all clients \(1 of 10\), 32% of all devices \(276 of 863\)/);
  // Guards: metric share keeps its single-metric form (no bare
  // three-number suffix), client-name share and state-pool
  // share keep their paths.
  assert.doesNotMatch(ask('Lucia devices share kitna').answer,
    /40% of all clients/);
  assert.match(ask('Rossi ka share kitna hai').answer,
    /"rossi" matches 2 clients/);
  assert.match(ask('stale clients mein Harpreet Gill ka share kitna hai').answer,
    /of all stale clients/);
});

test('126) ask person verified/flagged state + fragment beside target', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-person-state-target-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Verified (dated) and flagged/attention were not qualifier
  // states, so a person list beside those words answered the
  // plain unfiltered list with no state in the wording, and
  // "not verified" listed the very clients it asked to leave
  // out. A name fragment beside a place/industry target ("Lu
  // ke Seattle clients") dropped the person and answered the
  // unscoped target list, while the full name intersected.
  // QA-derived: Lucia 4 clients (CL-001 Seattle/manufacturing,
  // CL-006 Metro Vancouver/healthcare), all 4 dated + flagged
  // (37d past the 30d window), none unverified; Kevin 1.
  assert.match(ask('Lucia ke verified clients').answer,
    /Lucia Fernandez manages 4 clients, 4 verified:/);
  assert.match(ask('Lucia ke flagged clients').answer,
    /Lucia Fernandez manages 4 clients, 4 flagged:/);
  assert.match(ask('Lucia ke attention clients').answer,
    /Lucia Fernandez manages 4 clients, 4 flagged:/);
  assert.match(ask('Lucia ke not verified clients').answer,
    /Lucia Fernandez manages 4 clients, none not verified\./);
  assert.match(ask('Lucia ke clients except verified ones').answer,
    /manages no other clients except verified ones: none/);
  assert.match(ask('Lu ke Seattle clients').answer,
    /Lucia Fernandez manages 1 client in Seattle, WA: CL-001/);
  assert.match(ask('Lu ke Healthcare clients').answer,
    /Lucia Fernandez manages 1 client in Healthcare and dental: CL-006/);
  assert.match(ask('Lu ke Metro Vancouver clients').answer,
    /Lucia Fernandez manages 1 client in Metro Vancouver, BC: CL-006/);
  assert.match(ask('Lu ke clients Seattle me').answer,
    /Lucia Fernandez manages 1 client in Seattle, WA: CL-001/);
  // Guards: last-verified roster and verified-window forms
  // keep their own paths, plain target list stays unscoped.
  assert.match(ask('last verified clients').answer,
    /Last verified: every dated client/);
  assert.match(ask('clients verified in the last 30 days').answer,
    /Verified in the last 30 days: 0 of 10 clients/);
  assert.match(ask('clients in Seattle').answer,
    /Clients in Seattle, WA \(1\): CL-001/);
});

test('127) ask person group-by, two-person compare, person superlative', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-person-group-compare-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Group-by words beside a person were dropped (flat list
  // only), a two-person compare answered only the first name,
  // and a person's biggest/smallest client was never named.
  // QA-derived from graph.json: Lucia CL-001 Seattle/
  // manufacturing, CL-003 Portland/nonprofit, CL-005 Fraser
  // Valley/engineering, CL-006 Metro Vancouver/healthcare;
  // Harpreet Metro Vancouver 2 (CL-009, CL-010); Lucia vs
  // Harpreet tied 4 clients, Lucia ahead users 128 vs 86 (+42)
  // and devices 187 vs 128 (+59); Lucia largest CL-005
  // (82 devices), smallest CL-003 (7 devices).
  assert.match(ask('Lucia ke clients city wise').answer,
    /By city: Fraser Valley, BC 1 \(CL-005\); Metro Vancouver, BC 1 \(CL-006\); Portland, OR 1 \(CL-003\); Seattle, WA 1 \(CL-001\)\./);
  assert.match(ask('Lucia ke clients by industry').answer,
    /By industry: Engineering and architecture 1 \(CL-005\); Healthcare and dental 1 \(CL-006\); Manufacturing and distribution 1 \(CL-001\); Nonprofit 1 \(CL-003\)\./);
  assert.match(ask('Harpreet ke clients city wise').answer,
    /By city: Metro Vancouver, BC 2 \(CL-009, CL-010\); Calgary, AB 1 \(CL-004\); Fraser Valley, BC 1 \(CL-008\)\./);
  assert.match(ask('Lucia vs Harpreet clients').answer,
    /Lucia Fernandez vs Harpreet Gill: tied on clients \(4 each\); Lucia Fernandez ahead on users by 42 \(128 vs 86\); Lucia Fernandez ahead on devices by 59 \(187 vs 128\)\./);
  assert.match(ask('Lucia aur Harpreet me zyada clients kiske hain').answer,
    /tied on clients \(4 each\)/);
  assert.match(ask('Lucia ke sabse bada client').answer,
    /Largest client by devices among those 4 clients: CL-005 · MacLeod & Lindgren Engineering \(82 devices, 62 users\)\./);
  assert.match(ask('Lucia ka sabse chhota client devices me').answer,
    /Smallest client by devices among those 4 clients: CL-003 · Rossi Foundation \(7 devices, 5 users\)\./);
  assert.match(ask('Yuki ka sabse bada client users me').answer,
    /Largest client by users among those 4 clients: CL-002 · Alder Manufacturing \(164 users, 276 devices\)\./);
  // Guards: plain list, target list, and common-clients form
  // keep their own paths with no group/compare suffix.
  assert.doesNotMatch(ask('Lucia ke clients').answer, /By city|By industry|Largest|Smallest/);
  assert.match(ask('clients in Seattle').answer,
    /Clients in Seattle, WA \(1\): CL-001/);
  assert.match(ask('Lucia and Yuki common clients').answer,
    /Common clients of Lucia Fernandez and Yuki Tanabe \(2\): CL-001/);
});

test('128) ask verified-window scoped, unknown compliance beside person, person by stack', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-window-stack-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: every client date is 2026-11-24
  // (37d before asOf), so a 30-day verified window holds none and
  // a 60-day window holds all; Lucia stacks ARCH-02 x2 (CL-001,
  // CL-006), ARCH-03 (CL-005), ARCH-08 (CL-003); HIPAA/GDPR are
  // not recorded standards; Seattle holds only CL-001.
  assert.match(ask('Lucia ke clients verified in last 30 days').answer,
    /Lucia Fernandez manages 4 clients, none verified in the last 30 days\./);
  assert.match(ask('Lucia ke clients last 30 days me verified').answer,
    /none verified in the last 30 days\./);
  assert.match(ask('Lucia clients verified in last 60 days').answer,
    /4 verified in the last 60 days: CL-001/);
  assert.match(ask('Lucia clients not verified in last 30 days').answer,
    /4 not verified in the last 30 days: CL-001/);
  assert.match(ask('clients in Seattle verified in last 30 days').answer,
    /Clients in Seattle, WA verified in the last 30 days \(0 of 1\): none\./);
  assert.match(ask('Seattle clients not verified in last 30 days').answer,
    /Clients in Seattle, WA not verified in the last 30 days \(1 of 1\): CL-001/);
  assert.match(ask('clients in Seattle verified').answer,
    /Verified clients in Seattle, WA \(1 of 1\): CL-001/);
  assert.match(ask('clients in Seattle not verified').answer,
    /Not verified clients in Seattle, WA \(0 of 1\): none\./);
  assert.match(ask('Lucia ke HIPAA clients').answer,
    /Lucia Fernandez manages no clients subject to HIPAA: none\./);
  assert.match(ask('Lu ke GDPR clients').answer,
    /Lucia Fernandez manages no clients subject to GDPR: none\./);
  assert.match(ask('Lucia ke clients by stack').answer,
    /By stack: Decision Record DR-ARCH-02: Appliance Continuity 2 \(CL-001, CL-006\); Decision Record DR-ARCH-03: Lean Essentials 1 \(CL-005\); Decision Record DR-ARCH-08: Legacy Mixed 1 \(CL-003\)\./);
  assert.match(ask('Lucia clients by architecture').answer,
    /manages 4 clients:.*By stack:/);
  // Guards: plain list and recorded compliance keep their paths.
  assert.match(ask('Lucia ke clients').answer,
    /Lucia Fernandez manages 4 clients: CL-001/);
  assert.match(ask('Lucia ke PCI DSS clients').answer,
    /manages no clients subject to PCI DSS card payments: none\./);
  assert.match(ask('clients verified in last 30 days').answer,
    /Verified in the last 30 days: 0 of 10 clients\./);
});

test('129) ask person by compliance, unknown compliance beside target', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-compliance-group-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: Lucia CL-006 under BC PIPA +
  // Provincial health privacy, CL-001/003/005 under none;
  // Harpreet CL-004 PCI DSS + PIPEDA, CL-009 BC PIPA + Cyber
  // insurance, CL-008/010 none; HIPAA/GDPR not recorded;
  // Seattle holds only CL-001.
  assert.match(ask('Lucia ke clients by compliance').answer,
    /By compliance: BC PIPA privacy 1 \(CL-006\); Provincial health privacy law 1 \(CL-006\); no compliance recorded 3 \(CL-001, CL-003, CL-005\)\./);
  assert.match(ask('Lucia clients compliance wise').answer,
    /By compliance: BC PIPA privacy 1 \(CL-006\)/);
  assert.match(ask('Lucia ke clients compliance ke hisaab se').answer,
    /By compliance:.*no compliance recorded 3/);
  assert.match(ask('Harpreet ke clients by compliance').answer,
    /PCI DSS card payments 1 \(CL-004\); PIPEDA privacy 1 \(CL-004\); no compliance recorded 2 \(CL-008, CL-010\)\./);
  assert.match(ask('Lu ke clients by compliance').answer,
    /Lucia Fernandez manages 4 clients:.*By compliance:/);
  assert.match(ask('Seattle HIPAA clients').answer,
    /Clients in Seattle, WA subject to HIPAA \(0 of 1\): none\./);
  assert.match(ask('HIPAA clients in Seattle').answer,
    /subject to HIPAA \(0 of 1\): none\./);
  assert.match(ask('Seattle GDPR clients').answer,
    /subject to GDPR \(0 of 1\): none\./);
  assert.match(ask('Lucia share verified in last 30 days').answer,
    /none verified in the last 30 days\. That share is undefined/);
  // Guards: plain lists and recorded compliance keep their paths.
  assert.doesNotMatch(ask('Lucia ke clients').answer, /By compliance/);
  assert.match(ask('clients in Seattle').answer,
    /Clients in Seattle, WA \(1\): CL-001/);
  assert.match(ask('clients subject to PCI DSS').answer, /CL-004/);
});

test('130) ask region unknown compliance, target/region group-by', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-region-group-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC holds CL-005..CL-010 (6),
  // Canada 8; HIPAA/GDPR are not recorded standards. BC
  // compliance: BC PIPA CL-006/CL-009, Provincial health
  // CL-006/CL-007, Cyber insurance CL-007/CL-009, none
  // CL-005/CL-008/CL-010. Seattle holds only CL-001 (no
  // compliance); healthcare CL-006/CL-007.
  assert.match(ask('BC HIPAA clients').answer,
    /Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) subject to HIPAA \(0 of 6\): none\./);
  assert.match(ask('Canada GDPR clients').answer,
    /subject to GDPR \(0 of 8\): none\./);
  assert.match(ask('BC clients by compliance').answer,
    /By compliance: BC PIPA privacy 2 \(CL-006, CL-009\); Cyber insurance security requirements 2 \(CL-007, CL-009\); Provincial health privacy law 2 \(CL-006, CL-007\); no compliance recorded 3 \(CL-005, CL-008, CL-010\)\./);
  assert.match(ask('BC clients by city').answer,
    /By city: Metro Vancouver, BC 4 \(CL-006, CL-007, CL-009, CL-010\); Fraser Valley, BC 2 \(CL-005, CL-008\)\./);
  assert.match(ask('Seattle clients by compliance').answer,
    /Clients in Seattle, WA \(1\): CL-001 .*By compliance: no compliance recorded 1 \(CL-001\)\./);
  assert.match(ask('healthcare clients by compliance').answer,
    /By compliance: Cyber insurance security requirements 1 \(CL-007\); Provincial health privacy law 2 \(CL-006, CL-007\)|By compliance: Provincial health privacy law 2 \(CL-006, CL-007\);/);
  // Guards: plain scoped lists keep their paths, no grouping.
  assert.doesNotMatch(ask('clients in BC').answer, /By compliance|By city/);
  assert.doesNotMatch(ask('clients in Seattle').answer, /By compliance/);
  assert.match(ask('Seattle HIPAA clients').answer,
    /subject to HIPAA \(0 of 1\): none\./);
});

test('131) ask region share group-by + negated region unknown compliance', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-region-share-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC holds CL-005..CL-010 (6 of
  // 10), Canada 8, Seattle CL-001 only; BC compliance BC PIPA
  // CL-006/CL-009, Provincial CL-006/CL-007, Cyber CL-007/
  // CL-009, none CL-005/CL-008/CL-010; HIPAA/GDPR unrecorded;
  // not-in-BC complement is CL-001..CL-004 (4).
  assert.match(ask('BC share by compliance').answer,
    /Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) \(60%, 6 of 10\):.*By compliance: BC PIPA privacy 2 \(33\.3% of 6\) \(CL-006, CL-009\);.*no compliance recorded 3 \(50% of 6\) \(CL-005, CL-008, CL-010\)\./);
  assert.match(ask('Canada share by compliance').answer,
    /Clients in Canada .* \(80%, 8 of 10\):.*By compliance: BC PIPA privacy 2 \(25% of 8\)/);
  assert.match(ask('Seattle share by compliance').answer,
    /Clients in Seattle, WA \(10%, 1 of 10\): CL-001 .*By compliance: no compliance recorded 1 \(100% of 1\) \(CL-001\)\./);
  assert.match(ask('clients not in BC HIPAA').answer,
    /Clients not in BC \(Fraser Valley, BC; Metro Vancouver, BC\) subject to HIPAA \(0 of 4\): none\./);
  assert.match(ask('clients outside BC GDPR').answer,
    /subject to GDPR \(0 of 4\): none\./);
  // Guards: bare share group-by keeps the fleet aggregate,
  // plain scoped lists and plain group-by gain no share figures.
  assert.match(ask('share by compliance').answer,
    /Compliance frameworks by total devices:/);
  assert.doesNotMatch(ask('BC clients by compliance').answer, /% of 6/);
  assert.match(ask('clients not in BC').answer,
    /Clients not in BC .* \(4\): CL-001/);
});

test('132) ask bare region/target share + region verified/flagged/attention', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-bare-share-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC CL-005..CL-010 (6 of 10),
  // Canada 8, Seattle CL-001, healthcare CL-006/CL-007, Ontario
  // none, not-in-BC 4; all 10 stale/flagged/dated, none fresh or
  // unverified; BC devices 482 of 863.
  assert.match(ask('BC share kitna hai').answer,
    /Clients in BC \(Fraser Valley, BC; Metro Vancouver, BC\) \(60%, 6 of 10\): CL-005/);
  assert.match(ask('what percentage in BC').answer, /\(60%, 6 of 10\)/);
  assert.match(ask('Seattle share kitna hai').answer,
    /Clients in Seattle, WA \(10%, 1 of 10\): CL-001/);
  assert.match(ask('healthcare share kitna hai').answer,
    /Clients in Healthcare and dental \(20%, 2 of 10\)/);
  assert.match(ask('Ontario share kitna hai').answer,
    /Clients in Ontario \(ON\) \(0%, 0 of 10\): none\./);
  assert.match(ask('clients not in BC share').answer,
    /Clients not in BC .* \(40%, 4 of 10\): CL-001/);
  assert.match(ask('BC stale share').answer,
    /Stale clients in BC .* \(100%, 6 of 6\)/);
  assert.match(ask('BC fresh share').answer,
    /Fresh clients in BC .* \(0%, 0 of 6\): none\./);
  assert.match(ask('BC verified share by compliance').answer,
    /Verified clients in BC .* \(100%, 6 of 6\):.*By compliance: BC PIPA privacy 2 \(33\.3% of 6\)/);
  assert.match(ask('BC flagged clients').answer,
    /Flagged clients in BC .* \(6 of 6\)/);
  assert.match(ask('BC attention share').answer,
    /Flagged clients in BC .* \(100%, 6 of 6\)/);
  assert.match(ask('Seattle attention clients').answer,
    /Flagged clients in Seattle, WA \(1 of 1\): CL-001/);
  assert.match(ask('BC share of devices').answer,
    /That is 55\.9% of all devices \(482 of 863 devices/);
  // Guards: unscoped share, the queue, the sibling verb form and
  // plain scoped lists keep their existing answers.
  assert.match(ask('share kitna hai').answer,
    /Synthetic MSP demo totals:/);
  assert.match(ask('attention queue').answer, /Needs attention \(10 flagged/);
  assert.match(ask('which clients share the same manager?').answer,
    /Clients sharing a manager:/);
  assert.match(ask('Seattle clients share a manager').answer,
    /Clients in Seattle, WA \(1\): CL-001/);
  assert.match(ask('clients in BC').answer, /Clients in BC .* \(6\): CL-005/);
});

test('133) ask client profile: tier/maturity/contract/sites/status direct', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-profile-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json profile facts: Tier 1 CL-003,
  // Tier 2 six clients, Tier 3 CL-001/CL-009, Tier 4 CL-006;
  // maturity 4/5 four clients, 1/5 CL-003, average 2.9;
  // earliest expiry CL-003 2027-05-13, four expiries in 2027;
  // 17 sites total, most CL-007 with 5; at-risk CL-009 only,
  // active-and-steady 8.
  assert.match(ask('tier 2 clients').answer,
    /^Tier 2 \(Complete Care\) clients \(6 of 10\): CL-002 · Alder Manufacturing; CL-004/);
  assert.match(ask('tier 1 clients kaun se hain').answer,
    /^Tier 1 \(Foundation Care\) clients \(1 of 10\): CL-003 · Rossi Foundation\.$/);
  assert.match(ask('clients by tier').answer,
    /Clients by tier: Tier 1 \(Foundation Care\) 1 \(CL-003.*Tier 4 \(Regulated Assurance\) 1 \(CL-006/);
  assert.match(ask('tier 5 clients').answer,
    /Tier 5 clients \(0 of 10\): none\. Tiers present: 1, 2, 3, 4\./);
  assert.match(ask('complete care clients').answer, /^Tier 2 \(Complete Care\) clients \(6 of 10\)/);
  assert.match(ask('tier 2 share').answer, /\(60%, 6 of 10\)/);
  assert.match(ask('Lucia ke tier 2 clients').answer,
    /Tier 2 \(Complete Care\) clients \(Lucia Fernandez manages\) \(1 of 4\): CL-005/);
  assert.match(ask('Seattle tier 3 clients').answer,
    /Tier 3 \(Advanced Care\) clients \(in Seattle, WA\) \(1 of 1\): CL-001/);
  assert.match(ask('healthcare tier clients').answer,
    /Clients by tier \(in Healthcare and dental\): Tier 2 \(Complete Care\) 1 \(CL-007.*Tier 4 \(Regulated Assurance\) 1 \(CL-006/);
  assert.match(ask('tier 2 clients ke manager').answer,
    /CL-002 · Alder Manufacturing — manager Kevin Nakamura; CL-004 · Birchfieldline Hotel — manager Harpreet Gill/);
  assert.match(ask('CL-006 ka tier kya hai').answer,
    /^CL-006 · Westbrook Wellness Clinic: Tier 4 \(Regulated Assurance\), status Active and steady, maturity 4\/5, 1 site, 40 users, 62 devices, contract 2022-04-10 to 2028-04-10\.$/);
  assert.match(ask('maturity score 4 wale clients').answer,
    /^Maturity 4\/5 clients \(4 of 10\): CL-001 · Rossi Fabrication; CL-005/);
  assert.match(ask('sabse zyada maturity kiski hai').answer,
    /^Highest maturity: 4\/5 \(4 of 10\): CL-001/);
  assert.match(ask('sabse kam maturity').answer,
    /^Lowest maturity: 1\/5 \(1 of 10\): CL-003 · Rossi Foundation\.$/);
  assert.match(ask('average maturity').answer, /Average maturity: 2\.9\/5 across 10 clients\./);
  assert.match(ask('contract expiry sabse pehle kiski hai').answer,
    /^Earliest contract expiry: CL-003 · Rossi Foundation 2027-05-13/);
  assert.match(ask('2027 mein contract khatam hone wale clients').answer,
    /^Contracts expiring in 2027 \(4 of 10\): CL-003 · Rossi Foundation 2027-05-13; CL-005/);
  assert.match(ask('CL-003 contract kab khatam hoga').answer,
    /contract 2021-05-13 to 2027-05-13\.$/);
  assert.match(ask('kitne sites hain total').answer,
    /^Sites per client: 17 sites across 10 clients: CL-007 · Ahmed Medical Clinic 5;/);
  assert.match(ask('sabse zyada sites kis client ke hain').answer,
    /^Most sites: CL-007 · Ahmed Medical Clinic \(5 sites, 17 sites across 10 clients\)\.$/);
  assert.match(ask('multi-site clients').answer,
    /^Multi-site clients \(3 of 10\): CL-007 · Ahmed Medical Clinic 5 sites; CL-008/);
  assert.match(ask('at-risk clients kaun se hain').answer,
    /^At-risk or remediation clients \(1 of 10\): CL-009 · Clearwaterline Chartered Accountants\.$/);
  assert.match(ask('clients by status').answer,
    /Clients by status: Active and steady 8 \(CL-001.*Legacy contract 1 \(CL-003.*At-risk or remediation 1 \(CL-009/);
  // Guards: legacy-stack, plain person/target lists, totals and
  // the stale roster keep their existing answers.
  assert.match(ask('legacy contract wala client').answer,
    /^Clients running Decision Record DR-ARCH-08: Legacy Mixed \(2\): CL-003/);
  assert.match(ask('Lucia Fernandez ke clients').answer,
    /^Lucia Fernandez manages 4 clients:/);
  assert.match(ask('clients in Seattle').answer, /^Clients in Seattle, WA \(1\): CL-001/);
  assert.match(ask('total clients kitne hain').answer, /Synthetic MSP demo totals:/);
  assert.doesNotMatch(ask('tier 2 clients').answer, /Matched \d+ synthetic MSP record/);
  assert.deepEqual(ask('tier 2 clients').profileFilter,
    { clientIds: ['CL-002', 'CL-004', 'CL-005', 'CL-007', 'CL-008', 'CL-010'] });
});

test('134) ask bare state share + region except client + named profile', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-134-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Bare state share states the share itself (asOf 2026-12-31:
  // every record stale/flagged/verified-dated, 7 missing-info,
  // 3 complete, none fresh/unverified), not the whole queue.
  assert.match(ask('stale share kitna hai').answer, /Stale: 100% \(10 of 10 records\)\./);
  assert.match(ask('flagged share kitna hai').answer, /Flagged: 100% \(10 of 10 records\)\./);
  assert.match(ask('attention share kitna hai').answer, /Flagged: 100% \(10 of 10 records\)\./);
  assert.match(ask('verified share kitna hai').answer, /Verified: 100% \(10 of 10 records\)\./);
  assert.match(ask('fresh share').answer, /Fresh: 0% \(0 of 10 records\)\./);
  assert.match(ask('missing info share').answer, /Missing info: 70% \(7 of 10 records\)\./);
  assert.match(ask('complete share').answer, /Complete: 30% \(3 of 10 records\)\./);
  assert.match(ask('not stale share').answer, /Not stale: 0% \(0 of 10 records\)\./);
  assert.doesNotMatch(ask('flagged share').answer, /Needs attention \(10 flagged/);

  // Region exclusion subtracts the named client from the region
  // set (BC 6 minus CL-005 = 5, 50% of fleet; QA-derived),
  // never complements the region. Marker naming the region
  // itself still complements.
  assert.match(ask('BC share except CL-005').answer,
    /^Clients in BC .* besides CL-005 · MacLeod & Lindgren Engineering \(50%, 5 of 10\): CL-006.*CL-010/);
  assert.match(ask('BC clients except CL-005 share').answer, /\(50%, 5 of 10\)/);
  assert.match(ask('Canada share except CL-005').answer,
    /^Clients in Canada .* besides CL-005 .* \(70%, 7 of 10\)/);
  assert.match(ask('BC clients except stale ones').answer,
    /^Clients in BC .* except stale ones \(0\): none\./);
  assert.match(ask('BC share except CL-001').answer,
    /CL-001 · Rossi Fabrication is not in that set.*\(60%, 6 of 10\)/);
  assert.match(ask('BC share except CL-099').answer,
    /No client CL-099 is recorded.*\(60%, 6 of 10\)/);
  assert.match(ask('clients except BC').answer, /^Clients not in BC .* \(4\): CL-001/);
  assert.match(ask('clients not in BC').answer, /^Clients not in BC .* \(4\): CL-001/);
  assert.match(ask('BC ke alawa sab clients').answer, /^Clients not in BC .* \(4\): CL-001/);

  // Named-client profile answers that one client, full name or
  // unique partial; a shared name word keeps the distribution.
  assert.match(ask('Rossi Fabrication tier').answer,
    /^CL-001 · Rossi Fabrication: Tier 3 \(Advanced Care\), status Active and steady, maturity 4\/5/);
  assert.match(ask('Alder maturity').answer, /^CL-002 · Alder Manufacturing: Tier 2 .* maturity 2\/5/);
  assert.match(ask('MacLeod contract').answer, /^CL-005 · MacLeod & Lindgren Engineering: .* contract 2021-06-19 to 2027-06-19\.$/);
  assert.match(ask('Ahmed Medical Clinic status').answer, /^CL-007 · Ahmed Medical Clinic: .* 5 sites/);
  assert.match(ask('Rossi tier').answer, /^Clients by tier:/);
  // Guards: group share and roster forms keep their answers.
  assert.match(ask('managers by stale share').answer, /Share of stale clients by manager:/);
  assert.match(ask('tier 2 clients share').answer, /\(60%, 6 of 10\)/);
});

test('135) ask named profile beside state + window share percentage', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-135-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Region person exclusion already scoped (BC 6 minus Lucia's
  // CL-005/CL-006 = 4, 40% of fleet; QA-derived from graph).
  assert.match(ask('BC share except Lucia').answer,
    /^Clients in BC .* besides Lucia Fernandez's clients \(40%, 4 of 10\): CL-007.*CL-010/);
  assert.match(ask('Canada share except Lucia').answer, /\(60%, 6 of 10\)/);

  // A freshness state beside a named client keeps that one
  // client's profile and states its freshness, instead of the
  // fleet tier distribution (all dated 2026-11-24, 37d).
  assert.match(ask('Rossi Fabrication stale tier').answer,
    /^CL-001 · Rossi Fabrication: Tier 3 \(Advanced Care\).*Freshness: stale \(37d since 2026-11-24\)\.$/);
  assert.match(ask('MacLeod stale tier').answer,
    /^CL-005 · MacLeod & Lindgren Engineering: Tier 2 .*Freshness: stale/);
  assert.match(ask('Rossi Fabrication fresh tier').answer, /Freshness: not fresh/);
  assert.match(ask('Rossi Fabrication stale status').answer,
    /^CL-001 · Rossi Fabrication: .*Freshness: stale/);
  // Guards: shared name word and roster forms keep distribution.
  assert.match(ask('Rossi stale tier').answer, /Clients by tier/);
  assert.match(ask('stale clients by tier').answer, /Stale Clients by tier:/);

  // Window share states the percentage beside the count: the
  // verified window is 0% inside, stale/fresh keep their
  // fleet share with window words present.
  assert.match(ask('verified last 30 days share').answer,
    /Verified in the last 30 days: 0% \(0 of 10 clients\)\./);
  assert.match(ask('verified in last 30 days share kitna hai').answer,
    /Verified in the last 30 days: 0% \(0 of 10 clients\)\./);
  assert.match(ask('not verified in last 30 days share').answer,
    /Not verified in the last 30 days: 100% \(10 of 10 clients\)/);
  assert.match(ask('stale last 30 days share').answer, /Stale: 100% \(10 of 10 records\)\./);
  assert.match(ask('fresh last 30 days share').answer, /Fresh: 0% \(0 of 10 records\)\./);
  // Guard: bare verified share is still the dated pool.
  assert.match(ask('verified share kitna hai').answer, /Verified: 100% \(10 of 10 records\)\./);
});

test('136) ask tier metric total/share direct, profile answer not doc fallback', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-136-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Tier 2 = CL-002/004/005/007/008/010 (QA-derived from graph):
  // users 164+43+62+187+2+2 = 460 of 565 (81.4%); devices
  // 276+62+82+272+4+4 = 700 of 863 (81.1%). Before, the tier
  // branch stated only the client count and the server doc
  // fallback replaced the answer with documentation matches
  // because profileFilter was missing from mspMatched.
  assert.match(ask('tier 2 clients total users').answer,
    /^Tier 2 \(Complete Care\) clients \(6 of 10\): CL-002.*Total users across those 6 clients: 460 of 565 users \(81\.4%\)\.$/);
  assert.match(ask('Tier 2 share of users').answer,
    /Total users across those 6 clients: 460 of 565 users \(81\.4%\)\./);
  assert.match(ask('Tier 2 clients ka user share kitna hai').answer,
    /Total users across those 6 clients: 460 of 565 users \(81\.4%\)\./);
  assert.match(ask('tier 2 clients total devices').answer,
    /Total devices across those 6 clients: 700 of 863 devices \(81\.1%\)\./);
  assert.equal(ask('tier 2 clients total users').profileFilter.clientIds.length, 6);
  // Guards: bare tier list/share keep count-only wording, and
  // the by-tier distribution keeps its per-tier metric totals.
  assert.match(ask('tier 2 clients list').answer,
    /^Tier 2 \(Complete Care\) clients \(6 of 10\): CL-002.*CL-010 · Johansson Property Management\.$/);
  assert.match(ask('clients by tier users').answer, /Clients by tier: Tier 1 .*5 users/);
});

test('137) ask named yes/no state, named window, named tier share, recently verified share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-137-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived: all clients dated 2026-11-24 (37d, stale past
  // the 30d window); CL-001 Tier 3 (2 of 10), CL-005 Tier 2
  // (6 of 10); CL-003 attention/flagged. Before, the yes/no
  // form answered a matched list of the whole fleet ("hai
  // kya" normalizes to "what", which broke the pure shape),
  // the named window form answered the fleet tier
  // distribution, the named tier share dropped the share,
  // and recently-verified share answered totals + roster.
  assert.match(ask('Rossi Fabrication stale hai kya').answer,
    /^CL-001 · Rossi Fabrication: Tier 3 \(Advanced Care\).*Freshness: stale \(37d since 2026-11-24\)\.$/);
  assert.match(ask('MacLeod stale hai kya').answer,
    /^CL-005 · MacLeod & Lindgren Engineering: Tier 2 .*Freshness: stale/);
  assert.match(ask('CL-001 stale hai kya').answer,
    /^CL-001 · Rossi Fabrication: .*Freshness: stale/);
  assert.match(ask('Rossi Foundation attention hai kya').answer,
    /^CL-003 · Rossi Foundation: .*Freshness: flagged/);
  assert.match(ask('Rossi Fabrication verified last 30 days tier').answer,
    /^CL-001 · Rossi Fabrication: Tier 3 .*Not verified in the last 30 days \(37d since 2026-11-24\)\.$/);
  assert.match(ask('Rossi Fabrication last 30 days verified hai kya').answer,
    /Not verified in the last 30 days \(37d since 2026-11-24\)\.$/);
  assert.match(ask('Rossi Fabrication tier share').answer,
    /Tier 3 holds 2 of 10 clients \(20%\)\.$/);
  assert.match(ask('MacLeod tier share kitna hai').answer,
    /Tier 2 holds 6 of 10 clients \(60%\)\.$/);
  assert.match(ask('recently verified share').answer,
    /Verified in the last 30 days: 0% \(0 of 10 clients\)\. 10 not verified in that window/);
  assert.match(ask('verified recently share').answer,
    /Verified in the last 30 days: 0% \(0 of 10 clients\)\./);
  // Guards: why-form keeps matched path, shared name word and
  // bare verified share keep their readings, newest-record
  // form still names the newest record.
  assert.match(ask('why is CL-001 stale?').answer,
    /Matched 1 synthetic MSP record\(s\) for "why is CL-001 stale\?"/);
  assert.match(ask('verified share kitna hai').answer, /Verified: 100% \(10 of 10 records\)\./);
  assert.match(ask('which clients were verified most recently?').answer,
    /every dated client was last verified on the same date, 2026-11-24/);
});

test('138) ask region/target-scoped superlative ranks inside scope, not fleet', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-138-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC = 6 clients (CL-005 62u/82d,
  // CL-006 40/62, CL-007 187/272, CL-008 2/4, CL-009 39/58,
  // CL-010 2/4); fleet devices leader CL-002 (276, Calgary) and
  // fleet second-by-users CL-002 (164) are both outside BC, so a
  // fleet-wide ranking answers those two forms wrong. Before,
  // region superlatives ranked the whole fleet and named-target
  // superlatives fell into matched-record noise.
  assert.match(ask('BC mein sabse bada client').answer,
    /^Clients in BC .*\(6\):.*Largest client by users among those 6 clients: CL-007 · Ahmed Medical Clinic \(187 users, 272 devices\)\.$/);
  assert.match(ask('largest client by devices in BC').answer,
    /Largest client by devices among those 6 clients: CL-007 · Ahmed Medical Clinic \(272 devices, 187 users\)\./);
  assert.match(ask('second largest client in BC').answer,
    /Second largest client by users among those 6 clients: CL-005 · MacLeod & Lindgren Engineering \(62 users, 82 devices\), rank 2 of 6\./);
  assert.match(ask('BC mein doosra sabse bada client').answer,
    /Second largest client by users among those 6 clients: CL-005/);
  assert.match(ask('BC mein sabse chhota client').answer,
    /Smallest client by users among those 6 clients: CL-008 · Juniper Machining \(2 users, 4 devices\) and CL-010 · Johansson Property Management \(2 users, 4 devices\) \(tie\)\./);
  assert.match(ask('largest client in Seattle').answer,
    /^Clients in Seattle, WA \(1\): CL-001 · Rossi Fabrication\. Largest client by users among those 1 client: CL-001 · Rossi Fabrication \(21 users, 36 devices\)\.$/);
  assert.match(ask('healthcare mein sabse bada client').answer,
    /Largest client by users among those 2 clients: CL-007 · Ahmed Medical Clinic \(187 users, 272 devices\)\./);
  assert.match(ask('largest client not in BC').answer,
    /Largest client by users among those 4 clients: CL-002 · Alder Manufacturing \(164 users, 276 devices\)\./);
  assert.match(ask('largest client in Ontario').answer,
    /^Clients in Ontario \(ON\) \(0\): none\. No largest client to name: that set is empty\.$/);
  assert.match(ask('most users in BC').answer,
    /Largest client by users among those 6 clients: CL-007/);
  assert.equal(ask('BC mein sabse bada client').targetFilter.clientIds.length, 6);
  // Guards: fleet superlative, group-noun superlatives, role-of-
  // edge and share-of-edge forms keep their aggregate readings.
  assert.match(ask('sabse bada client').answer, /Most users: CL-007/);
  assert.match(ask('largest city in BC by users').answer,
    /Most users by location: Metro Vancouver, BC \(268 users total across 4 clients\)/);
  assert.match(ask('second largest city by total users').answer,
    /Second largest location by total users: Calgary, AB/);
  assert.match(ask('who manages the largest client in BC').answer,
    /Largest client by users: CL-007 · Ahmed Medical Clinic \(187 users; manager: Tom Becker/);
  assert.match(ask('largest share of clients in BC').answer,
    /holds 187 of 565 users \(33\.1% of all users/);
  assert.match(ask('clients in Seattle').answer,
    /^Clients in Seattle, WA \(1\): CL-001 · Rossi Fabrication\.$/);
});

test('139) ask named maturity share, maturity distribution share, recently state share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-139-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: maturity 4/5 = 4 clients
  // (CL-001/005/006/008, 40%), 3/5 = 2 (20%), 2/5 = 3 (30%),
  // 1/5 = 1 (10%); all 10 stale/flagged past the 30d window.
  // Before, named maturity share dropped the share, the
  // maturity distribution stated counts with no percentage,
  // and recently stale/flagged share answered totals +
  // newest-record noise with no share at all.
  assert.match(ask('Rossi Fabrication maturity share').answer,
    /^CL-001 · Rossi Fabrication: .*Maturity 4\/5 holds 4 of 10 clients \(40%\)\.$/);
  assert.match(ask('MacLeod maturity share kitna hai').answer,
    /Maturity 4\/5 holds 4 of 10 clients \(40%\)\.$/);
  assert.match(ask('maturity share kitna hai').answer,
    /^Clients by maturity: 4\/5 4, 40% \(.*\); 3\/5 2, 20% \(.*\); 2\/5 3, 30% \(.*\); 1\/5 1, 10% \(CL-003 · Rossi Foundation\)\.$/);
  assert.match(ask('recently stale share').answer, /Stale: 100% \(10 of 10 records\)\./);
  assert.doesNotMatch(ask('recently stale share').answer, /Newest record/);
  assert.match(ask('recently flagged share').answer, /Flagged: 100% \(10 of 10 records\)\./);
  assert.match(ask('recently attention share').answer, /Flagged: 100% \(10 of 10 records\)\./);
  // Guards: recently-verified share keeps the inside-window
  // reading (0%, never the dated pool), plain maturity
  // distribution keeps counts-only form, newest form intact.
  assert.match(ask('recently verified share').answer,
    /Verified in the last 30 days: 0% \(0 of 10 clients\)\./);
  assert.match(ask('clients by maturity').answer,
    /^Clients by maturity: 4\/5 4 \(CL-001/);
  assert.match(ask('which client was verified most recently?').answer,
    /2026-11-24/);
});

test('140) ask region-scoped profile, contract share forms', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-140-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC = 6 clients (CL-005..CL-010),
  // BC maturity 4/5 = 3 (50%), 3/5 = 2 (33.3%), 2/5 = 1 (16.7%);
  // contract status Active and steady 8 (80%), Legacy contract 1
  // (CL-003, 10%), At-risk or remediation 1 (CL-009, 10%).
  // Before, no place target matched "BC"/"Canada" in the profile
  // builder, so region tier/maturity/contract asks answered the
  // whole fleet, and contract share dropped the share entirely.
  assert.match(ask('BC maturity share').answer,
    /^Clients by maturity \(in BC\): 4\/5 3, 50% \(CL-005 .*CL-006 .*CL-008 .*\); 3\/5 2, 33\.3% \(CL-007 .*CL-010 .*\); 2\/5 1, 16\.7% \(CL-009 .*\)\.$/);
  assert.match(ask('BC mein maturity share kitna hai').answer,
    /^Clients by maturity \(in BC\): 4\/5 3, 50%/);
  assert.match(ask('clients not in BC maturity share').answer,
    /^Clients by maturity \(not in BC\): 4\/5 1, 25% \(CL-001 .*\); 2\/5 2, 50% \(CL-002 .*CL-004 .*\); 1\/5 1, 25% \(CL-003 .*\)\.$/);
  assert.match(ask('Canada maturity share').answer,
    /^Clients by maturity \(in Canada\): 4\/5 3, 37\.5%/);
  assert.match(ask('BC tier share').answer,
    /^Clients by tier \(in BC\): Tier 2 \(Complete Care\) 4, 66\.7%/);
  assert.match(ask('BC contract expiry').answer,
    /^Contract expiries, earliest first \(in BC\) \(6\): CL-005 /);
  assert.match(ask('Ontario maturity share').answer,
    /^Clients by maturity \(in Ontario \(ON\)\): none\.$/);
  assert.match(ask('Rossi Fabrication contract share').answer,
    /^CL-001 · Rossi Fabrication: .*Contract status "Active and steady" holds 8 of 10 clients \(80%\)\.$/);
  assert.match(ask('contract share kitna hai').answer,
    /^Clients by contract status: Active and steady 8, 80% \(CL-001 .*CL-010 .*\); Legacy contract 1, 10% \(CL-003 .*\); At-risk or remediation 1, 10% \(CL-009 .*\)\.$/);
  assert.match(ask('contracts expiring in 2028 share').answer,
    /^Contracts expiring in 2028 \(40%, 4 of 10\):/);
  // Guards: named-place target, legacy stack reading, plain
  // expiry list and missing/complete share keep their forms.
  assert.match(ask('Seattle maturity share').answer,
    /^Clients by maturity \(in Seattle, WA\): 4\/5 1, 100% \(CL-001 .*\)\.$/);
  assert.match(ask('legacy contract share').answer,
    /Legacy Mixed \(20%, 2 of 10\)/);
  assert.match(ask('contract expiry').answer,
    /^Contract expiries, earliest first \(10\): CL-003 /);
  assert.match(ask('recently missing share').answer,
    /Missing info: 70% \(7 of 10 records\)\./);
  assert.match(ask('recently complete share').answer,
    /Complete: 30% \(3 of 10 records\)\./);
});

test('141) ask status share, person region roster scope', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-141-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC = 6 clients (CL-005..CL-010),
  // BC status Active and steady 5 (83.3%), At-risk 1 (CL-009,
  // 16.7%); Lucia manages 4, of which BC holds CL-005 + CL-006;
  // Kevin Nakamura manages only CL-002 (Calgary, AB), so BC = 0.
  // Before, "status share" never triggered the profile builder
  // (roster/totals answered) and "Lucia BC clients" dropped the
  // region word and listed all 4 of her clients.
  assert.match(ask('BC status share').answer,
    /^Clients by status \(in BC\): Active and steady 5, 83\.3% \(CL-005 .*CL-010 .*\); At-risk or remediation 1, 16\.7% \(CL-009 .*\)\.$/);
  assert.match(ask('status share kitna hai').answer,
    /^Clients by status: Active and steady 8, 80% \(CL-001 .*CL-010 .*\); Legacy contract 1, 10% \(CL-003 .*\); At-risk or remediation 1, 10% \(CL-009 .*\)\.$/);
  assert.match(ask('Lucia BC status share').answer,
    /^Clients by status \(Lucia Fernandez manages, in BC\): Active and steady 2, 100% \(CL-005 .*CL-006 .*\)\.$/);
  assert.match(ask('Rossi Fabrication status share').answer,
    /^CL-001 · Rossi Fabrication: .*Status "Active and steady" holds 8 of 10 clients \(80%\)\.$/);
  assert.match(ask('Ontario status share').answer,
    /^Clients by status \(in Ontario \(ON\)\): none\.$/);
  assert.match(ask('Lucia BC clients').answer,
    /^Lucia Fernandez manages 2 clients in BC: CL-005 .*; CL-006 .*\.$/);
  assert.match(ask('Lucia Canada clients').answer,
    /^Lucia Fernandez manages 2 clients in Canada: CL-005 .*; CL-006 .*\.$/);
  assert.match(ask('Kevin BC clients').answer,
    /^Kevin Nakamura manages no clients in BC: none\.$/);
  assert.match(ask('Lucia not in BC clients').answer,
    /^Lucia Fernandez manages 2 clients not in BC: CL-001 .*; CL-003 .*\.$/);
  assert.match(ask('Lucia clients except BC').answer,
    /^Lucia Fernandez manages 2 clients not in BC: CL-001 .*; CL-003 .*\.$/);
  assert.match(ask('Lucia BC ke alawa clients').answer,
    /^Lucia Fernandez manages 2 clients not in BC: CL-001 .*; CL-003 .*\.$/);
  assert.match(ask('Lucia BC clients except CL-005').answer,
    /^Lucia Fernandez manages 1 other client in BC besides CL-005 .*: CL-006 .*\.$/);
  // Guards: plain distribution keeps counts-only form, named
  // place target and unscoped person roster keep their forms,
  // contract status share keeps the contract reading.
  assert.match(ask('clients by status').answer,
    /^Clients by status: Active and steady 8 \(CL-001/);
  assert.match(ask('Lucia Seattle clients').answer,
    /^Lucia Fernandez manages 1 client in Seattle, WA: CL-001 .*\.$/);
  assert.match(ask('Lucia clients').answer,
    /^Lucia Fernandez manages 4 clients: CL-001 .*CL-006 .*\.$/);
  assert.match(ask('BC contract status share').answer,
    /^Clients by contract status \(in BC\): Active and steady 5, 83\.3%/);
});

test('142) ask sites share in every scope, named sites share', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-142-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: fleet 17 sites across 10
  // clients; BC 13 (76.5%), Canada 15 (88.2%), Seattle 1
  // (5.9%), healthcare 6 (35.3%); Lucia 5 (29.4%), Lucia BC 3
  // (17.6%); CL-007 5 sites (29.4%), CL-001 1 (5.9%);
  // multi-site 3 of 10 fleet, 3 of 6 in BC. Before, the share
  // word was dropped in every sites scope (plain list only),
  // unlike devices/users share which states the slice.
  assert.match(ask('BC sites share').answer,
    /^Sites per client \(in BC\): 13 sites across 6 clients: .*\. That is 76\.5% of all sites \(13 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('BC sites percentage').answer,
    /That is 76\.5% of all sites \(13 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('Canada sites share').answer,
    /That is 88\.2% of all sites \(15 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('Seattle sites share').answer,
    /That is 5\.9% of all sites \(1 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('healthcare sites share').answer,
    /That is 35\.3% of all sites \(6 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('Lucia sites share').answer,
    /^Sites per client \(Lucia Fernandez manages\): 5 sites across 4 clients: .*\. That is 29\.4% of all sites \(5 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('Lucia BC sites share').answer,
    /That is 17\.6% of all sites \(3 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('sites share kitna hai').answer,
    /That is 100% of all sites \(17 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('Rossi Fabrication sites share').answer,
    /^CL-001 · Rossi Fabrication: .*\. Its 1 site is 5\.9% of all sites \(1 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('CL-007 sites share').answer,
    /^CL-007 · Ahmed Medical Clinic: .*\. Its 5 sites are 29\.4% of all sites \(5 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('multi-site clients share').answer,
    /^Multi-site clients \(30%, 3 of 10\): CL-007 .* 5 sites; CL-008 .* 3 sites; CL-005 .* 2 sites\.$/);
  assert.match(ask('BC multi-site clients share').answer,
    /^Multi-site clients \(in BC\) \(50%, 3 of 6\):/);
  assert.match(ask('most sites share').answer,
    /^Most sites: CL-007 .* \(5 sites, 17 sites across 10 clients\)\. That is 29\.4% of all sites \(5 of 17 sites across 10 clients\)\.$/);
  // Guards: plain sites forms keep the counts-only reading,
  // and the already-correct person+region state/superlative
  // forms from the 03:14 gaps stay scoped.
  assert.match(ask('BC sites kitne hai').answer,
    /^Sites per client \(in BC\): 13 sites across 6 clients: .*CL-010 .* 1\.$/);
  assert.match(ask('multi-site clients').answer,
    /^Multi-site clients \(3 of 10\):/);
  assert.match(ask('Lucia BC stale share').answer,
    /^Lucia Fernandez manages 2 clients in BC, 2 stale: CL-005 .*; CL-006 .*\. That is 20% of all stale clients \(2 of 10\)\.$/);
  assert.match(ask('Lucia BC sabse bada client').answer,
    /Largest client by devices among those 2 clients: CL-005 .* \(82 devices, 62 users\)\.$/);
});

test('143) ask sites beside state names the state, empty pool says none', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-143-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: all 10 clients stale/verified/
  // flagged (dated 2026-11-24, 37d), 0 fresh/unverified;
  // missing-info 7 clients / 10 sites (58.8%), complete 3 / 7
  // (41.2%); BC stale 13 sites (76.5%). Before, the state
  // filtered the pool but was never named, so a filtered list
  // read like the whole scope, and an empty pool printed ": .".
  assert.match(ask('BC stale sites share').answer,
    /^Stale Sites per client \(in BC\): 13 sites across 6 clients: .*\. That is 76\.5% of all sites \(13 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('missing info sites share').answer,
    /^Missing info Sites per client: 10 sites across 7 clients: CL-008 .*\. That is 58\.8% of all sites \(10 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('complete sites share').answer,
    /^Complete Sites per client: 7 sites across 3 clients: CL-007 .*\. That is 41\.2% of all sites \(7 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('fresh sites share').answer,
    /^Fresh Sites per client: 0 sites across 0 clients: none\. That is 0% of all sites \(0 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('BC fresh sites').answer,
    /^Fresh Sites per client \(in BC\): 0 sites across 0 clients: none\.$/);
  assert.match(ask('fresh most sites share').answer,
    /^Fresh Most sites: none \(0 sites across 0 clients\)\. That is 0% of all sites \(0 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('missing info multi-site clients share').answer,
    /^Missing info Multi-site clients \(28\.6%, 2 of 7\): CL-008 .* 3 sites; CL-005 .* 2 sites\.$/);
  // Guards: no-state sites forms keep their exact reading.
  assert.match(ask('BC sites share').answer,
    /^Sites per client \(in BC\): 13 sites across 6 clients:/);
  assert.match(ask('most sites share').answer,
    /^Most sites: CL-007 .*\. That is 29\.4% of all sites/);
  assert.match(ask('clients by sites').answer,
    /^Sites per client: 17 sites across 10 clients:/);
});

test('144) ask devices/users beside state states metric share, sites distribution buckets', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-144-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: fleet 863 devices / 565 users /
  // 17 sites, all 10 stale/flagged/verified, 0 fresh; BC stale
  // 482 devices (55.9%) / 332 users (58.8%); missing-info 467
  // devices (54.1%); sites distribution 1:7, 2:1, 3:1, 5:1.
  // Before, a state beside devices/users share stated only the
  // client-count percentage and the total, never the metric
  // slice, and the bare state form answered the queue list.
  assert.match(ask('BC stale devices share').answer,
    /Total devices across those 6 clients: 482 .*\. That is 55\.9% of all devices \(482 of 863 devices across 10 clients\)\.$/);
  assert.match(ask('BC stale users share').answer,
    /That is 58\.8% of all users \(332 of 565 users across 10 clients\)\.$/);
  assert.match(ask('BC fresh devices share').answer,
    /Total devices across those 0 clients: 0\. That is 0% of all devices \(0 of 863 devices across 10 clients\)\.$/);
  assert.match(ask('Seattle stale devices share').answer,
    /^Stale clients in Seattle, WA \(100%, 1 of 1\): CL-001 .*\. That is 4\.2% of all devices \(36 of 863 devices across 10 clients\)/);
  assert.match(ask('healthcare flagged users share').answer,
    /That is 40\.2% of all users \(227 of 565 users across 10 clients\)/);
  assert.match(ask('stale devices share').answer,
    /Total devices across stale clients: 863 devices total across 10 clients .*\. That is 100% of all devices \(863 of 863 devices across 10 clients\)\./);
  assert.match(ask('fresh devices share').answer,
    /Total devices across fresh clients: 0 devices \(no fresh clients\)\. That is 0% of all devices \(0 of 863 devices across 10 clients\)\./);
  assert.match(ask('missing info devices share').answer,
    /Total devices across missing info clients: 467 devices total across 7 clients .*\. That is 54\.1% of all devices \(467 of 863 devices across 10 clients\)\./);
  assert.match(ask('clients by sites count share').answer,
    /\. Distribution: 1 site: 7 clients; 2 sites: 1 client; 3 sites: 1 client; 5 sites: 1 client\. That is 100% of all sites \(17 of 17 sites across 10 clients\)\.$/);
  assert.match(ask('clients by sites count').answer,
    /\. Distribution: 1 site: 7 clients; 2 sites: 1 client; 3 sites: 1 client; 5 sites: 1 client\.$/);
  // Guards: no-share totals and group/person share forms keep
  // their exact readings; plain sites list gains no buckets.
  assert.doesNotMatch(ask('stale devices total').answer,
    /That is 100% of all devices/);
  assert.match(ask('what share of stale users does each manager hold?').answer,
    /Share of users in stale clients by manager: Tom Becker 33\.1%/);
  assert.match(ask('what percentage of stale users sit with Tom Becker clients?').answer,
    /That is 33\.1% of all stale users \(187 of 565 stale users across 10 stale clients\)/);
  assert.match(ask('BC sites kitne hai').answer,
    /^Sites per client \(in BC\): 13 sites across 6 clients: .*CL-010 .* 1\.$/);
  assert.match(ask('stale clients by tier share').answer,
    /^Stale Clients by tier: Tier 1 \(Foundation Care\) 1, 10%/);
});

test('145) ask average/median beside region, bare state, and sites in every scope', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-145-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA-derived from graph.json: BC 482 devices / 6 clients
  // (average 80.3, median 60), BC 332 users (average 55.3);
  // stale/flagged/verified pool is all 10 (863 devices,
  // average 86.3, median 60), missing-info 467 / 7 (66.7),
  // fresh pool empty; sites fleet 17 / 10 (1.7, median 1),
  // BC 13 / 6 (2.2, median 1.5), Canada 15 / 8 (1.9),
  // Lucia 5 / 4 (1.3). Before, region and sites forms stated
  // only the total/share and bare-state forms answered the
  // queue list, so the average/median asked for never appeared.
  assert.match(ask('BC average devices share').answer,
    /That is 55\.9% of all devices \(482 of 863 devices across 10 clients\) .*\. Average devices across those 6 clients: 80\.3 per client\.$/);
  assert.match(ask('BC median devices').answer,
    /Total devices across those 6 clients: 482 .*\. Median devices across those 6 clients: 60 per client\.$/);
  assert.match(ask('BC average users share').answer,
    /Average users across those 6 clients: 55\.3 per client\.$/);
  assert.match(ask('BC stale average devices').answer,
    /Average devices across those 6 clients: 80\.3 per client\.$/);
  assert.match(ask('Ontario average devices').answer,
    /Total devices across those 0 clients: 0\. No average devices to report across those 0 clients: none in that set\.$/);
  assert.match(ask('stale average devices share').answer,
    /That is 100% of all devices \(863 of 863 devices across 10 clients\)\. Average devices across those 10 clients: 86\.3 per client\./);
  assert.match(ask('stale median devices').answer,
    /Median devices across those 10 clients: 60 per client\./);
  assert.match(ask('flagged average devices').answer,
    /Average devices across those 10 clients: 86\.3 per client\./);
  assert.match(ask('missing info average devices').answer,
    /Total devices across missing info clients: 467 devices total across 7 clients .*\. Average devices across those 7 clients: 66\.7 per client\./);
  assert.match(ask('missing info median users').answer,
    /Median users across those 7 clients: 21 per client\./);
  assert.match(ask('fresh median users').answer,
    /Total users across fresh clients: 0 users \(no fresh clients\)\. No median users to report across those 0 clients: none in that set\./);
  assert.match(ask('average sites per client').answer,
    /^Sites per client: 17 sites across 10 clients: .*\. Average sites across those 10 clients: 1\.7 per client\.$/);
  assert.match(ask('median sites').answer,
    /Median sites across those 10 clients: 1 per client\.$/);
  assert.match(ask('BC average sites').answer,
    /Average sites across those 6 clients: 2\.2 per client\.$/);
  assert.match(ask('BC median sites').answer,
    /Median sites across those 6 clients: 1\.5 per client\.$/);
  assert.match(ask('Canada average sites share').answer,
    /That is 88\.2% of all sites \(15 of 17 sites across 10 clients\)\. Average sites across those 8 clients: 1\.9 per client\.$/);
  assert.match(ask('Lucia average sites').answer,
    /Average sites across those 4 clients: 1\.3 per client\.$/);
  assert.match(ask('fresh average sites').answer,
    /^Fresh Sites per client: 0 sites across 0 clients: none\. No average sites to report across those 0 clients: none in that set\.$/);
  // Guards: group-average, benchmark, plain total and plain
  // sites forms keep their exact readings.
  assert.match(ask('average devices of stale clients per stack').answer,
    /average 32\.5 per client/);
  assert.match(ask('clients above average devices').answer,
    /Clients above average in devices \(2 of 10, average 86\.3 devices per client\): CL-002 .* 276; CL-007 .* 272\./);
  assert.doesNotMatch(ask('stale devices total').answer,
    /Average devices across those/);
  assert.doesNotMatch(ask('BC devices total').answer,
    /Average devices across those/);
  assert.match(ask('BC sites kitne hai').answer,
    /^Sites per client \(in BC\): 13 sites across 6 clients: .*CL-010 .* 1\.$/);
  assert.match(ask('average maturity').answer,
    /Average maturity: 2\.9\/5 across 10 clients\.$/);
});

test('146) ask average/median beside profile groups states per-group figure', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-146-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: Tier 2 is 6 clients, 700
  // devices (average 116.7, median 72), 460 users (median
  // 52.5); Tier 3 average/median devices 47; maturity 4/5 is
  // 4 clients, 184 devices (average 46.0); maturity groups
  // 3/5 average 138.0, 2/5 average 132.0; Active and steady
  // median users 41.5; BC Tier 2 median devices 43. Before,
  // profile distributions stated only counts/totals and the
  // average/median asked for never appeared; "clients by
  // maturity average devices" even answered the average
  // maturity score instead.
  assert.match(ask('clients by tier median devices').answer,
    /Tier 2 \(Complete Care\) 6, 700 devices, median 72 devices per client .*; Tier 3 \(Advanced Care\) 2, 94 devices, median 47 devices per client/);
  assert.match(ask('clients by tier average devices').answer,
    /Tier 2 \(Complete Care\) 6, 700 devices, average 116\.7 devices per client/);
  assert.match(ask('tier 2 average devices').answer,
    /Total devices across those 6 clients: 700 of 863 devices \(81\.1%\)\. Average 116\.7 devices per client\.$/);
  assert.match(ask('tier 2 median users').answer,
    /Total users across those 6 clients: 460 of 565 users \(81\.4%\)\. Median 52\.5 users per client\.$/);
  assert.match(ask('maturity 4 average devices').answer,
    /Total devices across those 4 clients: 184 of 863 devices \(21\.3%\)\. Average 46\.0 devices per client\.$/);
  assert.match(ask('clients by maturity average devices').answer,
    /^Clients by maturity: 4\/5 4, 184 devices, average 46\.0 devices per client .*; 3\/5 2, 276 devices, average 138\.0 devices per client .*; 2\/5 3, 396 devices, average 132\.0 devices per client/);
  assert.match(ask('clients by status median users').answer,
    /Active and steady 8, 521 users, median 41\.5 users per client/);
  assert.match(ask('at-risk average devices').answer,
    /Total devices across those 1 clients: 58 of 863 devices \(6\.7%\)\. Average 58\.0 devices per client\.$/);
  assert.match(ask('clients by contract status average devices').answer,
    /^Clients by contract status: Active and steady 8, 80%, 798 devices, average 99\.8 devices per client/);
  assert.match(ask('BC clients by tier median devices').answer,
    /Tier 2 \(Complete Care\) 4, 362 devices, median 43 devices per client/);
  // Guards: plain distribution, average-maturity score and
  // plain tier total forms keep their exact readings.
  assert.doesNotMatch(ask('clients by tier').answer, /average|median/);
  assert.match(ask('average maturity').answer,
    /Average maturity: 2\.9\/5 across 10 clients\.$/);
  assert.doesNotMatch(ask('tier 2 clients total devices').answer,
    /Average .* per client/);
});

test('147) ask scoped benchmark subset, exclusion average, manager group average/median', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-147-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: BC is 6 clients, 482 devices,
  // average 80.3 (above: CL-007 272, CL-005 82; below: CL-006
  // 62, CL-009 58, CL-008 4, CL-010 4); Lucia pool average 46.8
  // (above CL-005 82, CL-006 62); healthcare average 167.0
  // (above CL-007 only). Fleet minus CL-007: 9 clients, 591
  // devices (average 65.7, median 58), 378 users (average
  // 42.0); minus Lucia's clients average devices 112.7.
  // Managers: Kevin 276 avg, Tom 272, Lucia 46.8 avg / 49
  // median, Harpreet 32 avg / 31 median. Before, scoped
  // above/below never named the subset, bare exclusion
  // average inverted to the excluded client, and manager
  // groups listed totals only (median never appeared).
  assert.match(ask('BC clients above average devices').answer,
    /Clients above average in devices among those 6 \(2 of 6, average 80\.3 devices per client\): CL-007 .* 272; CL-005 .* 82\./);
  assert.match(ask('BC clients below average devices').answer,
    /Clients below average in devices among those 6 \(4 of 6, average 80\.3 devices per client\): CL-006 .* 62; CL-009 .* 58; CL-008 .* 4; CL-010 .* 4\./);
  assert.match(ask('Lucia clients above average devices').answer,
    /Clients above average in devices among those 4 \(2 of 4, average 46\.8 devices per client\): CL-005 .* 82; CL-006 .* 62\./);
  assert.match(ask('healthcare clients above average devices').answer,
    /Clients above average in devices among those 2 \(1 of 2, average 167\.0 devices per client\): CL-007 .* 272\./);
  assert.match(ask('average devices except CL-007').answer,
    /^Average devices excluding CL-007 .* 65\.7 devices per client across the remaining 9 of 10 clients \(591 devices total; 863 total minus 272 excluded\)\.$/);
  assert.match(ask('median devices except CL-007').answer,
    /^Median devices excluding CL-007 .* 58 devices per client across the remaining 9 of 10 clients/);
  assert.match(ask('average users except CL-007').answer,
    /^Average users excluding CL-007 .* 42\.0 users per client across the remaining 9 of 10 clients \(378 users total; 565 total minus 187 excluded\)\.$/);
  assert.match(ask('clients except Lucia average devices').answer,
    /112\.7 devices per client across the remaining 6 of 10 clients \(676 devices total; 863 total minus 187 excluded\)\.$/);
  assert.match(ask('clients by manager average devices').answer,
    /Managers by average devices per client: Kevin Nakamura 276 .*; Tom Becker 272 .*; Lucia Fernandez 46\.8 \(187 total across 4 clients: .*; Harpreet Gill 32 \(128 total across 4 clients:/);
  assert.match(ask('clients by manager median devices').answer,
    /Managers by median devices per client: Kevin Nakamura 276 .*; Tom Becker 272 .*; Lucia Fernandez 49 \(187 total across 4 clients: .*; Harpreet Gill 31 \(128 total across 4 clients:/);
  assert.match(ask('clients by city median devices').answer,
    /Locations by median devices per client: Calgary, AB 169 \(338 total across 2 clients\); Metro Vancouver, BC 60 \(396 total across 4 clients\); Fraser Valley, BC 43 \(86 total across 2 clients\)/);
  // Guards: fleet benchmark, plain scoped average, plain
  // manager total and exclusion total keep exact readings.
  assert.match(ask('clients above average devices').answer,
    /Clients above average in devices \(2 of 10, average 86\.3 devices per client\): CL-002 .* 276; CL-007 .* 272\./);
  assert.doesNotMatch(ask('BC average devices').answer, /among those/);
  assert.match(ask('clients by manager devices').answer,
    /Managers by total devices: Kevin Nakamura 276 \(CL-002/);
  assert.match(ask('total devices excluding CL-007').answer,
    /^Total devices excluding CL-007 .* 591 devices across the remaining 9 of 10 clients/);
});

test('148) ask sites exclusion stat, sites benchmark subset, manager-group sites', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-148-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: fleet 17 sites / 10 clients,
  // average 1.7, median 1 (above: CL-007 5, CL-008 3, CL-005 2;
  // below: seven 1-site clients). Minus CL-007: 12 sites / 9,
  // average 1.3, median 1; minus Lucia's 4 clients (5 sites):
  // 12 / 6, average 2.0. BC 13 sites / 6, average 2.2 (above
  // CL-007, CL-008); Lucia pool 5 / 4, average 1.3 (above
  // CL-005 only). Managers: Harpreet 6 sites / 4 (avg 1.5,
  // median 1), Lucia 5 / 4 (1.3, 1), Tom 5 / 1 (5.0, 5),
  // Kevin 1 / 1 (1.0, 1). Before, sites exclusion fell into
  // matched-record noise, above/below sites never named the
  // subset, and manager-group sites answered the fleet list.
  assert.match(ask('average sites except CL-007').answer,
    /^Average sites excluding CL-007 .* 1\.3 sites per client across the remaining 9 of 10 clients \(12 sites total; 17 total minus 5 excluded\)\.$/);
  assert.match(ask('median sites except CL-007').answer,
    /^Median sites excluding CL-007 .* 1 sites per client across the remaining 9 of 10 clients/);
  assert.match(ask('average sites except Lucia').answer,
    /2\.0 sites per client across the remaining 6 of 10 clients \(12 sites total; 17 total minus 5 excluded\)\.$/);
  assert.match(ask('clients above average sites').answer,
    /Clients above average in sites among those 10 \(3 of 10, average 1\.7 sites per client\): CL-007 .* 5; CL-008 .* 3; CL-005 .* 2\./);
  assert.match(ask('clients below average sites').answer,
    /Clients below average in sites among those 10 \(7 of 10, average 1\.7 sites per client\): CL-001 .* 1;/);
  assert.match(ask('clients above median sites').answer,
    /Clients above the median in sites among those 10 \(3 of 10, median 1 sites per client\): CL-007 .* 5; CL-008 .* 3; CL-005 .* 2\./);
  assert.match(ask('BC clients above average sites').answer,
    /Clients above average in sites among those 6 \(2 of 6, average 2\.2 sites per client\): CL-007 .* 5; CL-008 .* 3\./);
  assert.match(ask('Lucia clients above average sites').answer,
    /Clients above average in sites among those 4 \(1 of 4, average 1\.3 sites per client\): CL-005 .* 2\./);
  // Ranked by the stat asked for since test 149 (average
  // order Tom 5.0, Harpreet 1.5, Lucia 1.3, Kevin 1.0; median
  // order Tom 5 first), mirroring the devices role form.
  assert.match(ask('clients by manager average sites').answer,
    /Sites by manager: Tom Becker 5 sites across 1 client, average 5\.0 sites per client .*; Harpreet Gill 6 sites across 4 clients, average 1\.5 sites per client .*; Lucia Fernandez 5 sites across 4 clients, average 1\.3 sites per client .*; Kevin Nakamura 1 sites across 1 client, average 1\.0 sites per client/);
  assert.match(ask('clients by manager median sites').answer,
    /Sites by manager: Tom Becker 5 sites across 1 client, median 5 sites per client .*; Harpreet Gill 6 sites across 4 clients, median 1 sites per client/);
  // Guards: plain sites list, person-scoped average and
  // devices exclusion keep their exact readings.
  assert.doesNotMatch(ask('sites per client').answer, /among those|Sites by manager/);
  assert.doesNotMatch(ask('Lucia average sites').answer, /Sites by manager/);
  assert.match(ask('average devices except CL-007').answer,
    /^Average devices excluding CL-007 .* 65\.7 devices per client/);
});

test('149) ask scoped sites exclusion and ordinal role-group sites', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-149-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: BC 6 clients, 13 sites; minus
  // CL-007 (5) leaves 8 / 5, average 1.6, median 1. Healthcare
  // 2 clients, 6 sites; minus CL-007 leaves CL-006, 1.0.
  // Lucia 4 clients, 5 sites; minus CL-005 (2) leaves 3 / 3,
  // average 1.0. Alberta 2 clients, 2 sites; minus CL-002
  // leaves 1.0. Manager median sites: Tom 5, then Harpreet,
  // Lucia and Kevin tied at 1; average sites Tom 5.0,
  // Harpreet 1.5, Lucia 1.3, Kevin 1.0; total sites Harpreet
  // 6, Lucia and Tom tied at 5. Tech lead average sites:
  // Emily 2.7 top. Before, scoped sites exclusion dropped the
  // scope and answered the fleet minus the excluded client
  // (person scope fell into matched-record noise), and the
  // ordinal beside role-group sites was dropped with holders
  // listed in total order for every stat form.
  assert.match(ask('BC average sites except CL-007').answer,
    /^Average sites among clients in BC excluding CL-007 .* 1\.6 sites per client across the remaining 5 of 6 clients \(8 sites total; 13 total minus 5 excluded\)\.$/);
  assert.match(ask('BC median sites except CL-007').answer,
    /^Median sites among clients in BC excluding CL-007 .* 1 sites per client across the remaining 5 of 6 clients/);
  assert.match(ask('BC total sites except CL-007').answer,
    /^Total sites among clients in BC excluding CL-007 .* 8 sites across the remaining 5 of 6 clients/);
  assert.match(ask('healthcare average sites except CL-007').answer,
    /^Average sites among clients in Healthcare and dental excluding CL-007 .* 1\.0 sites per client across the remaining 1 of 2 clients/);
  assert.match(ask('Lucia average sites except CL-005').answer,
    /^Average sites among Lucia Fernandez's clients excluding CL-005 .* 1\.0 sites per client across the remaining 3 of 4 clients \(3 sites total; 5 total minus 2 excluded\)\.$/);
  assert.match(ask('Alberta average sites except CL-002').answer,
    /^Average sites among clients in Alberta \(AB\) excluding CL-002 .* 1\.0 sites per client across the remaining 1 of 2 clients/);
  assert.match(ask('second manager by median sites').answer,
    /^Second distinct level by median sites per client per manager: Harpreet Gill and Lucia Fernandez and Kevin Nakamura \(1 sites per client each; top level 5 held by Tom Becker\)\. Sites by manager: Tom Becker/);
  assert.match(ask('third manager by average sites').answer,
    /^Third distinct level by average sites per client per manager: Lucia Fernandez \(1\.3 sites per client; top level 5 held by Tom Becker\)\./);
  assert.match(ask('top tech lead by average sites').answer,
    /^Top distinct level by average sites per client per tech lead: Emily Sorensen \(2\.7 sites per client/);
  assert.match(ask('second manager by sites').answer,
    /^Second distinct level by total sites per manager: Lucia Fernandez and Tom Becker \(5 sites total each; top level 6 held by Harpreet Gill\)\./);
  assert.match(ask('fifth manager by median sites').answer,
    /^Fifth distinct level by median sites per client per manager: none, there are only 2 distinct levels \(5, 1\)\./);
  // Guards: bare exclusion, scoped devices exclusion and the
  // plain role-group sites list keep their exact readings.
  assert.match(ask('average sites except CL-007').answer,
    /^Average sites excluding CL-007 .* 1\.3 sites per client across the remaining 9 of 10 clients/);
  assert.match(ask('BC average devices except CL-007').answer,
    /Average devices across those 5 clients: 42\.0 per client\.$/);
  assert.match(ask('clients by manager sites').answer,
    /^Sites by manager: Harpreet Gill 6 sites across 4 clients \(/);
});

test('150) ask client sites ordinal, fewest and threshold', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-150-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: sites CL-007 5, CL-008 3,
  // CL-005 2, seven clients at 1; 17 sites across 10 clients.
  // Before, "second largest client by sites" named the top
  // client (CL-007) via the most-sites branch, and fewest /
  // threshold asks got the whole unfiltered per-client list.
  assert.match(ask('second largest client by sites').answer,
    /^Second distinct level by sites: CL-008 .* \(3 sites; top level 5 sites held by CL-007 .*; 17 sites across 10 clients\)\.$/);
  assert.match(ask('third client by sites').answer,
    /^Third distinct level by sites: CL-005 .* \(2 sites;/);
  assert.match(ask('fifth client by sites').answer,
    /^Fifth distinct level by sites: none, there are only 4 distinct levels \(5, 3, 2, 1\)\.$/);
  assert.match(ask('which client has the fewest sites?').answer,
    /^Fewest sites: CL-001 .*; CL-002 .* \(1 site each, 17 sites across 10 clients\)\.$/);
  assert.match(ask('which clients have more than 3 sites?').answer,
    /^Clients with more than 3 sites \(1 of 10\): CL-007 .* 5 sites\.$/);
  assert.match(ask('which clients have fewer than 2 sites?').answer,
    /^Clients with fewer than 2 sites \(7 of 10\): CL-001 .* 1 sites;/);
  assert.match(ask('clients with at least 2 sites').answer,
    /^Clients with at least 2 sites \(3 of 10\): CL-007 .* 5 sites; CL-008 .* 3 sites; CL-005 .* 2 sites\.$/);
  assert.match(ask('clients with exactly 3 sites').answer,
    /^Clients with exactly 3 sites \(1 of 10\): CL-008 .* 3 sites\.$/);
  // Guards: most-sites, role-group ordinal and plain list
  // keep their exact readings.
  assert.match(ask('which client has the most sites?').answer,
    /^Most sites: CL-007 .* \(5 sites, 17 sites across 10 clients\)\.$/);
  assert.match(ask('second manager by sites').answer,
    /^Second distinct level by total sites per manager:/);
  assert.match(ask('sites per client').answer,
    /^Sites per client: 17 sites across 10 clients:/);
});

test('151) ask group sites by city, holder most/fewest/threshold', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-151-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json LOCATED_IN + sites: Metro
  // Vancouver, BC 8 across 4 clients, Fraser Valley, BC 5
  // across 2, Calgary, AB 2 across 2, Portland, OR and
  // Seattle, WA 1 each. Before, the city word was dropped
  // and client-level answers named a client for a city
  // question; holder most named the top client too, and
  // holder fewest/threshold got the unfiltered group list.
  assert.match(ask('which city has the most sites?').answer,
    /^Most sites per city: Metro Vancouver, BC \(8 sites total\)\. Sites by city: Metro Vancouver, BC 8 sites across 4 clients \(/);
  assert.match(ask('sites by city').answer,
    /^Sites by city: Metro Vancouver, BC 8 sites across 4 clients .*; Fraser Valley, BC 5 sites across 2 clients .*; Calgary, AB 2 sites across 2 clients/);
  assert.match(ask('second largest city by sites').answer,
    /^Second distinct level by total sites per city: Fraser Valley, BC \(5 sites total; top level 8 held by Metro Vancouver, BC\)\./);
  assert.match(ask('which city has the fewest sites?').answer,
    /^Fewest sites per city: Portland, OR and Seattle, WA \(1 sites total each\)\./);
  assert.match(ask('cities with more than 4 sites').answer,
    /^Cities with more than 4 sites \(2 of 5\): Metro Vancouver, BC 8 sites across 4 clients; Fraser Valley, BC 5 sites across 2 clients\.$/);
  assert.match(ask('average sites by city').answer,
    /^Sites by city: Fraser Valley, BC 5 sites across 2 clients, average 2\.5 sites per client/);
  assert.match(ask('which manager has the most sites?').answer,
    /^Most sites per manager: Harpreet Gill \(6 sites total\)\. Sites by manager:/);
  assert.match(ask('which manager has the fewest sites?').answer,
    /^Fewest sites per manager: Kevin Nakamura \(1 sites total\)\./);
  assert.match(ask('managers with more than 4 sites').answer,
    /^Managers with more than 4 sites \(3 of 4\): Harpreet Gill 6 sites across 4 clients; Lucia Fernandez 5 sites across 4 clients; Tom Becker 5 sites across 1 client\.$/);
  assert.match(ask('which tech lead has the most sites?').answer,
    /^Most sites per tech lead: Emily Sorensen \(8 sites total\)\./);
  // Guards: client-level and ordinal group forms keep
  // their exact readings.
  assert.match(ask('which client has the most sites?').answer,
    /^Most sites: CL-007 .* \(5 sites, 17 sites across 10 clients\)\.$/);
  assert.match(ask('second manager by sites').answer,
    /^Second distinct level by total sites per manager: Lucia Fernandez and Tom Becker/);
});

test('152) ask group sites by industry', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-152-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json IN_INDUSTRY + sites:
  // Healthcare and dental 6 across 2 clients, Manufacturing
  // and distribution 5 across 3, Engineering and architecture
  // 2 across 1, four industries 1 each (7 industries, 17
  // sites). Before, the industry word was dropped and
  // client-level forms named a client for an industry
  // question ("which industry has the most sites?" -> CL-007).
  assert.match(ask('which industry has the most sites?').answer,
    /^Most sites per industry: Healthcare and dental \(6 sites total\)\. Sites by industry: Healthcare and dental 6 sites across 2 clients \(/);
  assert.match(ask('sites by industry').answer,
    /^Sites by industry: Healthcare and dental 6 sites across 2 clients .*; Manufacturing and distribution 5 sites across 3 clients .*; Engineering and architecture 2 sites across 1 client/);
  assert.match(ask('second largest industry by sites').answer,
    /^Second distinct level by total sites per industry: Manufacturing and distribution \(5 sites total; top level 6 held by Healthcare and dental\)\./);
  assert.match(ask('which industry has the fewest sites?').answer,
    /^Fewest sites per industry: Accounting and finance and Nonprofit and Real estate and property management and Retail and hospitality \(1 sites total each\)\./);
  assert.match(ask('industries with more than 3 sites').answer,
    /^Industries with more than 3 sites \(2 of 7\): Healthcare and dental 6 sites across 2 clients; Manufacturing and distribution 5 sites across 3 clients\.$/);
  assert.match(ask('industries with fewer than 2 sites').answer,
    /^Industries with fewer than 2 sites \(4 of 7\): /);
  assert.match(ask('average sites by industry').answer,
    /^Sites by industry: Healthcare and dental 6 sites across 2 clients, average 3\.0 sites per client/);
  // Guards: client-level, city group and named-industry
  // scope forms keep their exact readings.
  assert.match(ask('which client has the most sites?').answer,
    /^Most sites: CL-007 .* \(5 sites, 17 sites across 10 clients\)\.$/);
  assert.match(ask('which city has the most sites?').answer,
    /^Most sites per city: Metro Vancouver, BC \(8 sites total\)\./);
  assert.match(ask('healthcare average sites').answer,
    /^Sites per client \(in Healthcare and dental\): 6 sites across 2 clients:/);
});

test('153) ask group sites by stack and tier', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-153-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json RUNS_STACK + tier fact + sites:
  // stack Harbour Standard 6 across 2 clients, Lean Essentials
  // 5 across 2, Appliance Continuity 3 across 3, Legacy Mixed
  // 2 across 2, Practical Value 1 (5 stacks, 17 sites); tier
  // Tier 2 (Complete Care) 13 across 6, Tier 3 2 across 2,
  // Tier 1 and Tier 4 1 each (4 tiers). Before, stack fell
  // into the client-level forms ("which stack has the most
  // sites?" -> CL-007) and tier answered client counts per
  // tier with the sites word dropped.
  assert.match(ask('which stack has the most sites?').answer,
    /^Most sites per stack: Decision Record DR-ARCH-01: Harbour Standard \(6 sites total\)\. Sites by stack: Decision Record DR-ARCH-01: Harbour Standard 6 sites across 2 clients \(/);
  assert.match(ask('sites by stack').answer,
    /^Sites by stack: Decision Record DR-ARCH-01: Harbour Standard 6 sites across 2 clients .*; Decision Record DR-ARCH-03: Lean Essentials 5 sites across 2 clients .*; Decision Record DR-ARCH-02: Appliance Continuity 3 sites across 3 clients/);
  assert.match(ask('second largest stack by sites').answer,
    /^Second distinct level by total sites per stack: Decision Record DR-ARCH-03: Lean Essentials \(5 sites total; top level 6 held by Decision Record DR-ARCH-01: Harbour Standard\)\./);
  assert.match(ask('stacks with more than 3 sites').answer,
    /^Stacks with more than 3 sites \(2 of 5\): Decision Record DR-ARCH-01: Harbour Standard 6 sites across 2 clients; Decision Record DR-ARCH-03: Lean Essentials 5 sites across 2 clients\.$/);
  assert.match(ask('average sites by stack').answer,
    /^Sites by stack: Decision Record DR-ARCH-01: Harbour Standard 6 sites across 2 clients, average 3\.0 sites per client/);
  assert.match(ask('which tier has the most sites?').answer,
    /^Most sites per tier: Tier 2 \(Complete Care\) \(13 sites total\)\. Sites by tier: Tier 2 \(Complete Care\) 13 sites across 6 clients \(/);
  assert.match(ask('sites by tier').answer,
    /^Sites by tier: Tier 2 \(Complete Care\) 13 sites across 6 clients .*; Tier 3 \(Advanced Care\) 2 sites across 2 clients/);
  assert.match(ask('second largest tier by sites').answer,
    /^Second distinct level by total sites per tier: Tier 3 \(Advanced Care\) \(2 sites total; top level 13 held by Tier 2 \(Complete Care\)\)\./);
  assert.match(ask('tiers with more than 3 sites').answer,
    /^Tiers with more than 3 sites \(1 of 4\): Tier 2 \(Complete Care\) 13 sites across 6 clients\.$/);
  assert.match(ask('average sites by tier').answer,
    /^Sites by tier: Tier 2 \(Complete Care\) 13 sites across 6 clients, average 2\.2 sites per client/);
  assert.match(ask('tier 2 sites').answer,
    /Total sites across those 6 clients: 13 of 17 sites \(76\.5%\)\.$/);
  // Guards: tier distribution without sites, client-level
  // most, and industry group keep their exact readings.
  assert.match(ask('clients by tier').answer,
    /^Clients by tier: Tier 1 \(Foundation Care\) 1 \(/);
  assert.match(ask('which client has the most sites?').answer,
    /^Most sites: CL-007 .* \(5 sites, 17 sites across 10 clients\)\.$/);
  assert.match(ask('which industry has the most sites?').answer,
    /^Most sites per industry: Healthcare and dental \(6 sites total\)\./);
});

test('154) ask holder/group threshold and tier metric winner', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-154-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived: managers Tom Becker 187, Kevin Nakamura 164,
  // Lucia Fernandez 128, Harpreet Gill 86 users; cities Metro
  // Vancouver 268, Calgary 207 (2 of 5 over 100); stacks
  // Harbour Standard 230, Appliance Continuity 225 (2 of 5
  // over 100); tiers Tier 2 460 users / 700 devices across 6
  // clients, Tier 3 60, Tier 4 40, Tier 1 5. Before, holder
  // and group thresholds were dropped (full ranking, no
  // filter stated) and tier most-users answered only the
  // distribution with no winner named.
  assert.match(ask('managers with more than 100 users').answer,
    /Managers with more than 100 users \(3 of 4\): Tom Becker 187; Kevin Nakamura 164; Lucia Fernandez 128\. Managers by total users:/);
  assert.match(ask('managers with fewer than 100 users').answer,
    /Managers with fewer than 100 users \(1 of 4\): Harpreet Gill 86\./);
  assert.match(ask('cities with more than 100 users').answer,
    /Locations with more than 100 users \(2 of 5\): Metro Vancouver, BC 268; Calgary, AB 207\. Locations by total users:/);
  assert.match(ask('stacks with more than 100 users').answer,
    /Stacks with more than 100 users \(2 of 5\): Decision Record DR-ARCH-01: Harbour Standard 230; Decision Record DR-ARCH-02: Appliance Continuity 225\./);
  assert.match(ask('which tier has the most users?').answer,
    /^Most users by tier: Tier 2 \(Complete Care\) \(460 users total across 6 clients\)\. Clients by tier:/);
  assert.match(ask('which tier has the most devices?').answer,
    /^Most devices by tier: Tier 2 \(Complete Care\) \(700 devices total across 6 clients\)\. Clients by tier:/);
  assert.match(ask('which tier has the fewest users?').answer,
    /^Fewest users by tier: Tier 1 \(Foundation Care\) \(5 users total across 1 client\)\. Clients by tier:/);
  assert.match(ask('tiers with more than 100 users').answer,
    /^Tiers with more than 100 users \(1 of 4\): Tier 2 \(Complete Care\) 460 users across 6 clients\. Clients by tier:/);
  // Guards: bare distribution and most-manager keep readings.
  assert.match(ask('users by tier').answer,
    /^Clients by tier: Tier 1 \(Foundation Care\) 1, 5 users/);
  assert.match(ask('which manager has the most users?').answer,
    /Most users by manager: Tom Becker \(187 users total across 1 client\)\./);
  assert.match(ask('clients with more than 100 users').answer,
    /Clients with more than 100 users \(2 of 10\)/);
});

test('155) ask Hinglish group/tier threshold and ordinal tier by metric', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-155-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: cities Metro Vancouver 268,
  // Calgary 207, Fraser Valley 64, Seattle 21, Portland 5
  // users; devices Seattle 36, Portland 7 (2 of 5 under 50).
  // Tiers users 460/60/40/5, devices 700/94/62/7. Before,
  // Hinglish thresholds dropped on group/tier paths (zyada/kam
  // normalized to a most/fewest headline) and ordinal tier
  // answered only the distribution.
  assert.match(ask('100 se zyada users wale sheher').answer,
    /Locations with more than 100 users \(2 of 5\): Metro Vancouver, BC 268; Calgary, AB 207\. Locations by total users:/);
  assert.match(ask('50 se kam devices wale sheher').answer,
    /Locations with fewer than 50 devices \(2 of 5\): Seattle, WA 36; Portland, OR 7\. Locations by total devices:/);
  assert.match(ask('kam se kam 100 users wale sheher').answer,
    /Locations with at least 100 users \(2 of 5\): Metro Vancouver, BC 268; Calgary, AB 207\./);
  assert.match(ask('100 se zyada users wale tiers').answer,
    /^Tiers with more than 100 users \(1 of 4\): Tier 2 \(Complete Care\) 460 users across 6 clients\. Clients by tier:/);
  assert.match(ask('second tier by users').answer,
    /^Second distinct level by total users per tier: Tier 3 \(Advanced Care\) \(60 users total across 2 clients; top level 460 held by Tier 2 \(Complete Care\)\)\. Clients by tier:/);
  assert.match(ask('third tier by users').answer,
    /^Third distinct level by total users per tier: Tier 4 \(Regulated Assurance\) \(40 users total across 1 client; top level 460 held by Tier 2 \(Complete Care\)\)\./);
  assert.match(ask('second tier by devices').answer,
    /^Second distinct level by total devices per tier: Tier 3 \(Advanced Care\) \(94 devices total across 2 clients; top level 700 held by Tier 2 \(Complete Care\)\)\./);
  assert.match(ask('dusra tier users ke hisaab se').answer,
    /^Second distinct level by total users per tier: Tier 3 \(Advanced Care\)/);
  assert.match(ask('fifth tier by users').answer,
    /^Fifth distinct level by total users per tier: none, there are only 4 distinct levels \(460, 60, 40, 5\)\./);
  // Guards: winner and bare distribution keep readings.
  assert.match(ask('sabse zyada users wala tier').answer,
    /^Most users by tier: Tier 2 \(Complete Care\) \(460 users total across 6 clients\)\./);
  assert.match(ask('users by tier').answer,
    /^Clients by tier: Tier 1 \(Foundation Care\) 1, 5 users/);
});

test('156) ask ordinal maturity/status by metric, Hinglish sites group threshold', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-156-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: maturity users 2/5 246, 3/5
  // 189, 4/5 125, 1/5 5; status devices Active and steady
  // 798, At-risk or remediation 58, Legacy contract 7; sites
  // by city Metro Vancouver 8, Fraser Valley 5, Calgary 2,
  // Portland 1, Seattle 1; by manager Harpreet Gill 6, Lucia
  // Fernandez 5, Tom Becker 5, Kevin Nakamura 1. Before,
  // ordinal maturity/status answered only the distribution
  // and Hinglish sites thresholds dropped to a most headline.
  assert.match(ask('second maturity by users').answer,
    /^Second distinct level by total users per maturity score: maturity 3\/5 \(189 users total across 2 clients; top level 246 held by maturity 2\/5\)\. Clients by maturity:/);
  assert.match(ask('third maturity by users').answer,
    /^Third distinct level by total users per maturity score: maturity 4\/5 \(125 users total across 4 clients; top level 246 held by maturity 2\/5\)\./);
  assert.match(ask('fifth maturity by users').answer,
    /^Fifth distinct level by total users per maturity score: none, there are only 4 distinct levels \(246, 189, 125, 5\)\./);
  assert.match(ask('second status by devices').answer,
    /^Second distinct level by total devices per status: At-risk or remediation \(58 devices total across 1 client; top level 798 held by Active and steady\)\. Clients by status:/);
  assert.match(ask('fourth status by devices').answer,
    /^Fourth distinct level by total devices per status: none, there are only 3 distinct levels \(798, 58, 7\)\./);
  assert.match(ask('3 se zyada sites wale sheher').answer,
    /^Cities with more than 3 sites \(2 of 5\): Metro Vancouver, BC 8 sites across 4 clients; Fraser Valley, BC 5 sites across 2 clients\./);
  assert.match(ask('3 se zyada sites wale managers').answer,
    /^Managers with more than 3 sites \(3 of 4\): Harpreet Gill 6 sites across 4 clients; Lucia Fernandez 5 sites across 4 clients; Tom Becker 5 sites across 1 client\./);
  assert.match(ask('2 se kam sites wale sheher').answer,
    /^Cities with fewer than 2 sites \(2 of 5\): Portland, OR 1 sites across 1 client; Seattle, WA 1 sites across 1 client\./);
  assert.match(ask('kam se kam 5 sites wale sheher').answer,
    /^Cities with at least 5 sites \(2 of 5\): Metro Vancouver, BC 8 sites across 4 clients; Fraser Valley, BC 5 sites across 2 clients\./);
  // Guards: bare distributions and English threshold keep readings.
  assert.match(ask('clients by maturity').answer,
    /^Clients by maturity: 4\/5 4/);
  assert.match(ask('clients by status').answer,
    /^Clients by status: Active and steady 8/);
  assert.match(ask('cities with more than 3 sites').answer,
    /^Cities with more than 3 sites \(2 of 5\):/);
});

test('157) ask ordinal+threshold group, maturity/status threshold', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-157-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: city users Metro Vancouver
  // 268, Calgary 207, Fraser Valley 64, Seattle 21, Portland
  // 5; maturity users 2/5 246, 3/5 189, 4/5 125, 1/5 5;
  // status devices Active and steady 798, At-risk 58, Legacy
  // 7. Before, ordinal+threshold dropped the threshold
  // (Calgary 207 named second for a >250 ask) and
  // maturity/status thresholds answered only the
  // distribution.
  assert.match(ask('second city with more than 250 users').answer,
    /Second distinct level by total users per location with more than 250 users: none, there is only 1 distinct level \(268\) among locations with more than 250 users\./);
  assert.match(ask('dusra sheher 200 se zyada users').answer,
    /Second largest location with more than 200 users by total users: Calgary, AB \(207 users total across 2 clients, rank 2 of 2 locations with more than 200 users\)\./);
  assert.match(ask('second city with fewer than 100 users').answer,
    /Second largest location with fewer than 100 users by total users: Seattle, WA \(21 users total across 1 client, rank 2 of 3 locations with fewer than 100 users\)\./);
  assert.match(ask('maturity with more than 150 users').answer,
    /^Maturity scores with more than 150 users \(2 of 4\): maturity 2\/5 246 users across 3 clients; maturity 3\/5 189 users across 2 clients\. Clients by maturity:/);
  assert.match(ask('150 se zyada users wali maturity').answer,
    /^Maturity scores with more than 150 users \(2 of 4\):/);
  assert.match(ask('clients by status with more than 100 devices').answer,
    /^Statuses with more than 100 devices \(1 of 3\): Active and steady 798 devices across 8 clients\. Clients by status:/);
  assert.match(ask('second status by devices with more than 50 devices').answer,
    /^Second distinct level by total devices per status: At-risk or remediation \(58 devices total across 1 client; top level 798 held by Active and steady\)\./);
  // Guards: plain ordinal and threshold forms keep readings.
  assert.match(ask('second city by users').answer,
    /Second largest location by total users: Calgary, AB \(207 users total across 2 clients, rank 2 of 5 locations\)\./);
  assert.match(ask('cities with more than 100 users').answer,
    /Locations with more than 100 users \(2 of 5\): Metro Vancouver, BC 268; Calgary, AB 207\./);
  assert.match(ask('dusri maturity users ke hisaab se').answer,
    /^Second distinct level by total users per maturity score: maturity 3\/5/);
});

test('158) ask bare status/tier/contract-status threshold+ordinal', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-158-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: status devices Active and
  // steady 798 (8 clients), At-risk or remediation 58,
  // Legacy contract 7; tier devices Tier 2 700, Tier 3 94,
  // Tier 4 62, Tier 1 7. Before, bare status threshold/
  // ordinal was hijacked by the client threshold/ordinal,
  // "statuses" fell to matched-record noise, tier
  // ordinal+threshold dropped the ordinal, Hinglish "dusra
  // tier 200 se zyada devices" answered "Tier 200: none",
  // and contract-status threshold/ordinal got the expiry
  // list.
  assert.match(ask('status with more than 100 devices').answer,
    /^Statuses with more than 100 devices \(1 of 3\): Active and steady 798 devices across 8 clients\. Clients by status:/);
  assert.match(ask('statuses with more than 50 devices').answer,
    /^Statuses with more than 50 devices \(2 of 3\): Active and steady 798 devices across 8 clients; At-risk or remediation 58 devices across 1 client\./);
  assert.match(ask('second status with more than 50 devices').answer,
    /^Second distinct level by total devices per status: At-risk or remediation \(58 devices total across 1 client; top level 798 held by Active and steady\)\./);
  assert.match(ask('dusra status 50 se zyada devices').answer,
    /^Second distinct level by total devices per status: At-risk or remediation/);
  assert.match(ask('second tier with more than 200 devices').answer,
    /^Second distinct level by total devices per tier with more than 200 devices: none, there is only 1 distinct level \(700\) among tiers with more than 200 devices\. Clients by tier:/);
  assert.match(ask('dusra tier 200 se zyada devices').answer,
    /^Second distinct level by total devices per tier with more than 200 devices: none/);
  assert.match(ask('contract status with more than 100 devices').answer,
    /^Contract statuses with more than 100 devices \(1 of 3\): Active and steady 798 devices across 8 clients\. Clients by contract status:/);
  assert.match(ask('second contract status with more than 50 devices').answer,
    /^Second distinct level by total devices per contract status: At-risk or remediation \(58 devices total across 1 client; top level 798 held by Active and steady\)\./);
  // Guards: client threshold/ordinal, named tier, and
  // contract expiry keep their readings.
  assert.match(ask('clients with more than 100 devices').answer,
    /Clients with more than 100 devices \(2 of 10\): CL-002/);
  assert.match(ask('second largest client by devices').answer,
    /Second largest client by devices: CL-007/);
  assert.match(ask('tier 2 clients').answer,
    /^Tier 2 \(Complete Care\) clients \(6 of 10\):/);
  assert.match(ask('contract expiry sabse pehle').answer,
    /Earliest contract expiry: CL-003/);
  assert.match(ask('second tier by devices').answer,
    /^Second distinct level by total devices per tier: Tier 3 \(Advanced Care\) \(94 devices/);
});

test('159) ask bare profile-group ordinal and client-count threshold', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-159-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: maturity by client count
  // 4/5 4, 2/5 3, 3/5 2, 1/5 1; tier counts Tier 2 6,
  // Tier 3 2, Tier 1/4 1; status counts Active and steady
  // 8, Legacy contract 1, At-risk or remediation 1. Before,
  // bare ordinal/count-threshold beside a profile group was
  // dropped (distribution only, fleet totals for status,
  // expiry list for contract status, maturity 2/5 roster
  // for the Hinglish count threshold).
  assert.match(ask('second maturity').answer,
    /^Second distinct level by client count per maturity score: maturity 2\/5 \(3 clients; top level 4 held by maturity 4\/5\)\. Clients by maturity:/);
  assert.match(ask('dusri maturity').answer,
    /^Second distinct level by client count per maturity score: maturity 2\/5/);
  assert.match(ask('top maturity').answer,
    /^Top distinct level by client count per maturity score: maturity 4\/5 \(4 clients/);
  assert.match(ask('maturity with more than 2 clients').answer,
    /^Maturity scores with more than 2 clients \(2 of 4\): maturity 4\/5 4 clients; maturity 2\/5 3 clients\./);
  assert.match(ask('maturity 2 se zyada clients').answer,
    /^Maturity scores with more than 2 clients \(2 of 4\):/);
  assert.match(ask('second tier').answer,
    /^Second distinct level by client count per tier: Tier 3 \(Advanced Care\) \(2 clients; top level 6 held by Tier 2 \(Complete Care\)\)\./);
  assert.match(ask('tier with more than 2 clients').answer,
    /^Tiers with more than 2 clients \(1 of 4\): Tier 2 \(Complete Care\) 6 clients\./);
  assert.match(ask('second status').answer,
    /^Second distinct level by client count per status: Legacy contract and At-risk or remediation \(1 client each; top level 8 held by Active and steady\)\./);
  assert.match(ask('status with more than 1 client').answer,
    /^Statuses with more than 1 client \(1 of 3\): Active and steady 8 clients\./);
  assert.match(ask('dusra contract status').answer,
    /^Second distinct level by client count per contract status: Legacy contract and At-risk or remediation \(1 client each/);
  assert.match(ask('contract status with more than 1 client').answer,
    /^Contract statuses with more than 1 client \(1 of 3\): Active and steady 8 clients\./);
  // Guards: metric forms, named score/tier, expiry keep readings.
  assert.match(ask('second maturity by devices').answer,
    /^Second distinct level by total devices per maturity score: maturity 3\/5/);
  assert.match(ask('maturity 2 clients').answer,
    /^Maturity 2\/5 clients \(3 of 10\):/);
  assert.match(ask('tier 2 clients').answer,
    /^Tier 2 \(Complete Care\) clients \(6 of 10\):/);
  assert.match(ask('contract expiry sabse pehle').answer,
    /Earliest contract expiry: CL-003/);
  assert.match(ask('dusra contract status 50 se zyada devices').answer,
    /^Second distinct level by total devices per contract status: At-risk or remediation/);
});

test('160) ask profile-group superlative by client count', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-160-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json (same counts as test 159):
  // tier Tier 2 6, Tier 3 2, Tier 1/4 1; maturity 4/5 4,
  // 2/5 3, 3/5 2, 1/5 1; status Active and steady 8,
  // Legacy contract 1, At-risk or remediation 1. Before,
  // the bare superlative by client count was dropped:
  // distribution only for tier, highest-score roster for
  // maturity, fleet totals for status, expiry list for
  // contract status. Scope count-threshold and ordinal
  // beside state already answered correctly.
  assert.match(ask('which tier has most clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\. Clients by tier:/);
  assert.match(ask('kis tier mein sabse zyada clients hain').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\./);
  assert.match(ask('tier with fewest clients').answer,
    /^Fewest clients per tier: Tier 1 \(Foundation Care\) and Tier 4 \(Regulated Assurance\) \(1 client each\)\./);
  assert.match(ask('which maturity has most clients').answer,
    /^Most clients per maturity score: maturity 4\/5 \(4 clients\)\. Clients by maturity:/);
  assert.match(ask('maturity with fewest clients').answer,
    /^Fewest clients per maturity score: maturity 1\/5 \(1 client\)\./);
  assert.match(ask('which status has most clients').answer,
    /^Most clients per status: Active and steady \(8 clients\)\. Clients by status:/);
  assert.match(ask('status sabse kam clients').answer,
    /^Fewest clients per status: Legacy contract and At-risk or remediation \(1 client each\)\./);
  assert.match(ask('which contract status has most clients').answer,
    /^Most clients per contract status: Active and steady \(8 clients\)\. Clients by contract status:/);
  // Guards: value superlative, metric superlative, manager
  // ranking and expiry keep their readings.
  assert.match(ask('highest maturity').answer,
    /^Highest maturity: 4\/5 \(4 of 10\):/);
  assert.match(ask('tier with most devices').answer,
    /^Most devices by tier:/);
  assert.match(ask('who manages the most clients?').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  assert.match(ask('contract expiry sabse pehle').answer,
    /Earliest contract expiry: CL-003/);
});

test('161) ask profile-group superlative beside state qualifier', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-161-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: all 10 clients dated
  // 2026-11-24 (37d) so stale pool = fleet (tier Tier 2 6,
  // maturity 4/5 4, status Active and steady 8); missing-info
  // pool 7 (Tier 2 4, Tier 3 2, Tier 1 1, Tier 4 0); BC tier
  // Tier 2 4, Tier 3/4 1 each; Lucia tier four-way tie 1 each.
  // Before, a state word between the superlative and
  // "clients" dropped the superlative: distribution only for
  // tier, highest-score roster for maturity, fleet totals for
  // status, expiry list for contract status. Scope and
  // ordinal+superlative forms already answered correctly.
  assert.match(ask('which tier has most stale clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\. Stale Clients by tier:/);
  assert.match(ask('sabse zyada stale clients kis tier mein').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\./);
  assert.match(ask('which tier has most missing info clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\. Missing info Clients by tier:/);
  assert.match(ask('which tier has most attention clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\. Flagged Clients by tier:/);
  assert.match(ask('which maturity has most stale clients').answer,
    /^Most clients per maturity score: maturity 4\/5 \(4 clients\)\. Clients by maturity:/);
  assert.match(ask('which status has most stale clients').answer,
    /^Most clients per status: Active and steady \(8 clients\)\. Clients by status:/);
  assert.match(ask('which contract status has most stale clients').answer,
    /^Most clients per contract status: Active and steady \(8 clients\)\. Clients by contract status:/);
  assert.match(ask('BC which tier has most clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\. Clients by tier \(in BC\):/);
  assert.match(ask('Lucia which tier has most clients').answer,
    /^Most clients per tier: Tier 1 \(Foundation Care\) and Tier 2 \(Complete Care\) and Tier 3 \(Advanced Care\) and Tier 4 \(Regulated Assurance\) \(1 client each\)\./);
  assert.match(ask('tier with second most clients').answer,
    /^Second distinct level by client count per tier: Tier 3 \(Advanced Care\) \(2 clients;/);
  // Guards: value and metric superlatives keep their readings.
  assert.match(ask('highest maturity').answer,
    /^Highest maturity: 4\/5 \(4 of 10\):/);
  assert.match(ask('tier with most devices').answer,
    /^Most devices by tier:/);
});

test('162) ask profile-group superlative trailing Hinglish and two states', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-162-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: all 10 clients stale (dated
  // 2026-11-24, 37d), tier Tier 2 6 / Tier 3 2 / Tier 1+4 1,
  // maturity 4/5 4, status Active and steady 8; stale and
  // missing-info pool 7 (Tier 2 4, status Active 5). Before,
  // the Hinglish trailing superlative ("clients kis tier
  // mein sabse zyada hain") and two stacked states ("most
  // stale missing info clients") dropped the superlative:
  // distribution only for tier, highest-score roster for
  // maturity, fleet totals or manager roster for status.
  assert.match(ask('clients kis tier mein sabse zyada hain').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\. Clients by tier:/);
  assert.match(ask('stale clients kis tier mein sabse zyada hain').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\. Stale Clients by tier:/);
  assert.match(ask('stale clients kis tier mein sabse kam hain').answer,
    /^Fewest clients per tier: Tier 1 \(Foundation Care\) and Tier 4 \(Regulated Assurance\) \(1 client each\)\./);
  assert.match(ask('clients kis maturity mein sabse zyada hain').answer,
    /^Most clients per maturity score: maturity 4\/5 \(4 clients\)\. Clients by maturity:/);
  assert.match(ask('clients kis status mein sabse zyada hain').answer,
    /^Most clients per status: Active and steady \(8 clients\)\. Clients by status:/);
  assert.match(ask('stale clients kis status mein sabse zyada hain').answer,
    /^Most clients per status: Active and steady \(8 clients\)\./);
  assert.match(ask('clients kis contract status mein sabse zyada hain').answer,
    /^Most clients per contract status: Active and steady \(8 clients\)\./);
  assert.match(ask('which tier has most stale missing info clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\. Stale and missing info Clients by tier:/);
  assert.match(ask('which tier has most missing info stale clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\./);
  assert.match(ask('which status has most stale missing info clients').answer,
    /^Most clients per status: Active and steady \(5 clients\)\. Clients by status:/);
  // Guards: metric and value superlatives keep their readings.
  assert.match(ask('clients kis tier mein sabse zyada devices hain').answer,
    /^Most devices by tier:/);
  assert.match(ask('highest maturity').answer,
    /^Highest maturity: 4\/5 \(4 of 10\):/);
});

test('163) ask profile-group superlative trailing English and three states', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-163-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: tier Tier 2 6 / Tier 3 2 /
  // Tier 1+4 1, maturity 4/5 4, status Active and steady 8,
  // BC tier Tier 2 4; stale+flagged+missing pool Tier 2 4.
  // Before, the English trailing superlative ("clients in
  // which tier are the most") and three stacked states
  // ("most stale flagged missing info clients") dropped the
  // superlative: distribution only for tier, highest-score
  // roster for maturity, fleet totals for status, expiry
  // list for contract status.
  assert.match(ask('clients in which tier are the most').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\. Clients by tier:/);
  assert.match(ask('in which tier are clients the most').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\./);
  assert.match(ask('clients in which tier are the fewest').answer,
    /^Fewest clients per tier: Tier 1 \(Foundation Care\) and Tier 4 \(Regulated Assurance\) \(1 client each\)\./);
  assert.match(ask('clients in which maturity are the most').answer,
    /^Most clients per maturity score: maturity 4\/5 \(4 clients\)\. Clients by maturity:/);
  assert.match(ask('clients in which status are the most').answer,
    /^Most clients per status: Active and steady \(8 clients\)\. Clients by status:/);
  assert.match(ask('clients in which contract status are the most').answer,
    /^Most clients per contract status: Active and steady \(8 clients\)\. Clients by contract status:/);
  assert.match(ask('BC clients in which tier are the most').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\. Clients by tier \(in BC\):/);
  assert.match(ask('which tier has most stale flagged missing info clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\. Stale and flagged and missing info Clients by tier:/);
  assert.match(ask('which tier has most stale and flagged and missing info clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(4 clients\)\./);
  // Guards: metric and value superlatives keep their readings.
  assert.match(ask('clients in which tier have the most devices').answer,
    /^Most devices by tier:/);
  assert.match(ask('highest maturity').answer,
    /^Highest maturity: 4\/5 \(4 of 10\):/);
});

test('164) ask profile-group superlative beside named-client exclusion', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-ask-164-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });
  // QA-derived from graph.json: excluding CL-007 (Tier 2)
  // leaves 9 clients, Tier 2 5 / Tier 3 2 / Tier 1+4 1;
  // BC excluding CL-007 leaves Tier 2 3; Lucia excluding
  // CL-001 leaves Tier 1/2/4 one each. Before, the profile
  // builder bailed on any exclusion, so the excluded client
  // answered as a matched record (or the roster complement
  // dropped the profile word).
  assert.match(ask('which tier has most clients except CL-007').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(5 clients\)\. Clients by tier \(excluding CL-007 · Ahmed Medical Clinic\): Tier 1 \(Foundation Care\) 1 .*Tier 2 \(Complete Care\) 5 /);
  assert.match(ask('clients except CL-007 in which tier are the most').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(5 clients\)\./);
  assert.match(ask('clients except CL-007 kis tier mein sabse zyada hain').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(5 clients\)\./);
  assert.match(ask('sabse zyada clients kis tier mein hain Ahmed ko chhod kar').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(5 clients\)\. Clients by tier \(excluding CL-007/);
  assert.match(ask('fewest clients kis tier mein hain CL-007 ko chhod kar').answer,
    /^Fewest clients per tier: Tier 1 \(Foundation Care\) and Tier 4 \(Regulated Assurance\) \(1 client each\)\./);
  assert.match(ask('second most clients kis tier mein hain CL-007 ko chhod kar').answer,
    /^Second distinct level by client count per tier: Tier 3 \(Advanced Care\) \(2 clients; top level 5 held by Tier 2/);
  assert.match(ask('BC clients in which tier are the most except CL-007').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(3 clients\)\. Clients by tier \(in BC, excluding CL-007/);
  assert.match(ask('Lucia clients kis tier mein sabse zyada hain CL-001 ko chhod kar').answer,
    /^Most clients per tier: Tier 1 \(Foundation Care\) and Tier 2 \(Complete Care\) and Tier 4 \(Regulated Assurance\) \(1 client each\)\. Clients by tier \(Lucia Fernandez manages, excluding CL-001/);
  assert.match(ask('tier 2 clients except CL-007').answer,
    /^Tier 2 \(Complete Care\) clients \(excluding CL-007 · Ahmed Medical Clinic\) \(5 of 9\):/);
  assert.match(ask('maturity distribution except CL-007').answer,
    /^Clients by maturity \(excluding CL-007 · Ahmed Medical Clinic\): 4\/5 4 /);
  assert.match(ask('clients in which contract status are the most except CL-007').answer,
    /^Most clients per contract status: Active and steady \(7 clients\)\./);
  // Unknown named exclusion is honest, not matched-record noise.
  assert.match(ask('which tier has most clients except CL-999').answer,
    /^No synthetic MSP client matching "CL-999" to exclude/);
  assert.match(ask('which tier has most clients except Banana').answer,
    /^No synthetic MSP client matching "banana" to exclude/);
  // Guards: plain roster/person exclusions keep their paths.
  assert.match(ask('list all clients except CL-001').answer,
    /^Clients \(9 of 10\) besides CL-001/);
  assert.match(ask('show Lucia clients except CL-001').answer,
    /^Lucia Fernandez manages 3 other clients besides CL-001/);
  assert.match(ask('which tier has most clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\./);
});

test('165) ask metric superlative beside exclusion, person and state scope', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-165-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Excluded client never answers itself: most devices without
  // CL-002 (276) is CL-007 (272); fewest is the CL-008/CL-010
  // tie at 4; most users without CL-001 is CL-007 (187).
  assert.match(ask('which client has most devices except CL-002').answer,
    /^Most devices \(excluding CL-002 · Alder Manufacturing\): CL-007 · Ahmed Medical Clinic \(272 devices, 187 users\)\./);
  assert.match(ask('which client has fewest devices except CL-002').answer,
    /^Fewest devices \(excluding CL-002 · Alder Manufacturing\): CL-008 · Juniper Machining \(4 devices, 2 users\); CL-010 · Johansson Property Management \(4 devices, 2 users\)\./);
  assert.match(ask('which client has most users except CL-001').answer,
    /^Most users \(excluding CL-001 · Rossi Fabrication\): CL-007 · Ahmed Medical Clinic \(187 users, 272 devices\)\./);
  assert.match(ask('sabse zyada devices kis client ke paas hai CL-002 ke alawa').answer,
    /^Most devices \(excluding CL-002 · Alder Manufacturing\): CL-007/);
  // Unknown excluded ID is honest and subtracts nothing.
  assert.match(ask('which client has most devices except CL-999').answer,
    /^No client CL-999 is recorded, so nothing was excluded for that name\. Most devices: CL-002 · Alder Manufacturing \(276 devices/);
  // Person scope: Lucia's winner by devices is CL-005 (82).
  assert.match(ask('Lucia ke clients mein sabse zyada devices kis ke paas hai').answer,
    /Largest client by devices among those 4 clients: CL-005 · MacLeod & Lindgren Engineering \(82 devices, 62 users\)\./);
  assert.match(ask('which of Lucia clients has most devices').answer,
    /Largest client by devices among those 4 clients: CL-005/);
  assert.match(ask('Lucia ke clients mein sabse kam devices kis ke paas hai').answer,
    /Smallest client by devices among those 4 clients: CL-003 · Rossi Foundation \(7 devices, 5 users\)\./);
  // State scope: all 10 stale, winner CL-002 (276), scope named.
  assert.match(ask('which stale client has most devices').answer,
    /^Most devices \(stale clients\): CL-002 · Alder Manufacturing \(276 devices, 164 users\)\./);
  assert.match(ask('sabse zyada devices wala stale client kaun hai').answer,
    /^Most devices \(stale clients\): CL-002/);
  assert.match(ask('which missing info client has fewest users').answer,
    /^Fewest users \(missing info clients\):/);
  // Guards: bare, BC and healthcare forms keep their paths.
  assert.match(ask('which client has most devices').answer,
    /Most devices: CL-002 · Alder Manufacturing \(276 devices\)/);
  assert.match(ask('which BC client has most devices').answer,
    /Largest client by devices among those 6 clients: CL-007/);
  assert.match(ask('list all clients except CL-001').answer,
    /^Clients \(9 of 10\) besides CL-001/);
});

test('166) ask metric superlative name exclusion and ordinal level', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-166-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Client named as the exclusion, English and Hinglish:
  // without Ahmed (CL-007, 272) the winner is CL-002 (276).
  assert.match(ask('which client has most devices except Ahmed').answer,
    /^Most devices \(excluding CL-007 · Ahmed Medical Clinic\): CL-002 · Alder Manufacturing \(276 devices, 164 users\)\./);
  assert.match(ask('sabse zyada devices kis client ke paas hai Ahmed ke alawa').answer,
    /^Most devices \(excluding CL-007 · Ahmed Medical Clinic\): CL-002/);
  // Person named as the exclusion leaves out her clients;
  // among the remaining 6 the winner is still CL-002.
  assert.match(ask('which client has most devices except Lucia').answer,
    /^Most devices \(excluding Lucia Fernandez's clients\): CL-002 · Alder Manufacturing \(276 devices/);
  // Unknown excluded name is honest and subtracts nothing.
  assert.match(ask('which client has most devices except Banana').answer,
    /^No client banana is recorded, so nothing was excluded for that name\. Most devices: CL-002/);
  // Ordinal ranks distinct levels inside the scoped pool:
  // excluding CL-002, second is CL-005 (82), third is the
  // CL-004/CL-006 tie at 62; stale second is CL-007 (272).
  assert.match(ask('which client has second most devices except CL-002').answer,
    /^Second most devices \(excluding CL-002 · Alder Manufacturing\): CL-005 · MacLeod & Lindgren Engineering \(82 devices, 62 users\)\./);
  assert.match(ask('third most devices except CL-002').answer,
    /^Third most devices \(excluding CL-002 · Alder Manufacturing\): CL-004 · Birchfieldline Hotel \(62 devices, 43 users\); CL-006 · Westbrook Wellness Clinic \(62 devices, 40 users\)\./);
  assert.match(ask('second stale client by devices').answer,
    /^Second most devices \(stale clients\): CL-007 · Ahmed Medical Clinic \(272 devices, 187 users\)\./);
  assert.match(ask('dusra sabse zyada devices wala stale client kaun hai').answer,
    /^Second most devices \(stale clients\): CL-007/);
  // Guards: bare ordinal and person scope keep their paths.
  assert.match(ask('which client has second most devices').answer,
    /Second largest client by devices: CL-007/);
  assert.match(ask('which of Lucia clients has most devices except CL-005').answer,
    /Largest client by devices among those 3 clients: CL-006/);
});

test('167) ask full-name exclusion narrowing, person ordinal, bare ordinal tie levels', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-167-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // A full name narrows a shared name: only CL-001 leaves, CL-003
  // stays in the pool; bare "Rossi" still excludes both, and an
  // unrelated exclusion beside the full name stays excluded.
  assert.match(ask('which client has most devices except Rossi Fabrication').answer,
    /^Most devices \(excluding CL-001 · Rossi Fabrication\): CL-002 · Alder Manufacturing \(276 devices, 164 users\)\. Devices per client among those 9 clients:.*CL-003 · Rossi Foundation 7;/);
  assert.match(ask('sabse zyada devices kis client ke paas hai Rossi Fabrication ke alawa').answer,
    /^Most devices \(excluding CL-001 · Rossi Fabrication\): CL-002/);
  assert.match(ask('which tier has most clients except Rossi Fabrication').answer,
    /Clients by tier \(excluding CL-001 · Rossi Fabrication\): Tier 1 \(Foundation Care\) 1 \(CL-003 · Rossi Foundation\); Tier 2 \(Complete Care\) 6/);
  assert.match(ask('list all clients except Rossi').answer,
    /^Clients \(8 of 10\) besides CL-001 · Rossi Fabrication and CL-003 · Rossi Foundation:/);
  assert.match(ask('which client has most devices except Rossi Fabrication and Ahmed').answer,
    /^Most devices \(excluding CL-001 · Rossi Fabrication and CL-007 · Ahmed Medical Clinic\): CL-002/);
  // Ordinal beside a person superlative ranks distinct levels in
  // her list (82, 62, 36, 7): second is CL-006, second smallest
  // CL-001, fifth is honestly none.
  assert.match(ask('Lucia ke clients mein dusra sabse zyada devices kis ke paas hai').answer,
    /Second largest client by devices among those 4 clients: CL-006 · Westbrook Wellness Clinic \(62 devices, 40 users\)\.$/);
  assert.match(ask('which of Lucia clients has second most devices').answer,
    /Second largest client by devices among those 4 clients: CL-006/);
  assert.match(ask('Lucia ke clients mein dusra sabse kam devices kis ke paas hai').answer,
    /Second smallest client by devices among those 4 clients: CL-001 · Rossi Fabrication \(36 devices, 21 users\)\.$/);
  assert.match(ask('which of Lucia clients has fifth most devices').answer,
    /Fifth largest client by devices among those 4 clients: none, there are only 4 distinct levels \(82, 62, 36, 7\)/);
  // Bare ordinal ranks distinct levels, ties together: devices
  // ascend 4 (CL-008 + CL-010), 7, 36, so second fewest is
  // CL-003 and third fewest CL-001; past the last level is none.
  assert.match(ask('which client has second fewest devices').answer,
    /Second smallest client by devices: CL-003 · Rossi Foundation \(7 devices, distinct level 2 of 8 distinct levels across 10 clients, 863 devices total\)\./);
  assert.match(ask('dusra sabse kam devices wala client kaun hai').answer,
    /Second smallest client by devices: CL-003/);
  assert.match(ask('which client has third fewest devices').answer,
    /Third smallest client by devices: CL-001 · Rossi Fabrication \(36 devices/);
  assert.match(ask('which client has tenth largest devices').answer,
    /Tenth largest client by devices: none, there are only 8 distinct levels/);
  // Guards: plain superlatives keep their paths.
  assert.match(ask('which of Lucia clients has most devices').answer,
    /Largest client by devices among those 4 clients: CL-005/);
  assert.match(ask('which client has second most devices').answer,
    /Second largest client by devices: CL-007/);
});

test('168) ask ordinal share ranking and reversed full-name exclusion', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-168-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Ordinal beside share ranks distinct levels with the
  // percentage: devices 276 (32.0%), 272 (31.5%), 82 (9.5%)
  // of 863; ascending 4 (tie), 7 (0.8%). Before, the edge
  // share branch dropped the ordinal and named the largest.
  assert.match(ask('which client has second most devices share').answer,
    /Second largest client by devices: CL-007 · Ahmed Medical Clinic \(272 devices, 31\.5% of all devices, distinct level 2 of 8 distinct levels across 10 clients, 863 devices total\)\./);
  assert.match(ask('dusra sabse zyada devices share kis client ka hai').answer,
    /Second largest client by devices: CL-007/);
  assert.match(ask('which client has third most devices share').answer,
    /Third largest client by devices: CL-005 · MacLeod & Lindgren Engineering \(82 devices, 9\.5% of all devices/);
  assert.match(ask('which client has second fewest devices share').answer,
    /Second smallest client by devices: CL-003 · Rossi Foundation \(7 devices, 0\.8% of all devices/);
  assert.match(ask('which client has second most users share').answer,
    /Second largest client by users: CL-002 · Alder Manufacturing \(164 users, 29\.0% of all users/);
  // Reversed full name still narrows the shared name: only
  // CL-001 leaves, CL-003 stays; same for Foundation Rossi.
  assert.match(ask('which client has most devices except Fabrication Rossi').answer,
    /^Most devices \(excluding CL-001 · Rossi Fabrication\): CL-002 · Alder Manufacturing \(276 devices, 164 users\)\. Devices per client among those 9 clients:.*CL-003 · Rossi Foundation 7;/);
  assert.match(ask('list all clients except Fabrication Rossi').answer,
    /^Clients \(9 of 10\) besides CL-001 · Rossi Fabrication:/);
  assert.match(ask('which tier has most clients except Fabrication Rossi').answer,
    /Clients by tier \(excluding CL-001 · Rossi Fabrication\): Tier 1 \(Foundation Care\) 1 \(CL-003 · Rossi Foundation\); Tier 2 \(Complete Care\) 6/);
  assert.match(ask('which client has most devices except Foundation Rossi').answer,
    /^Most devices \(excluding CL-003 · Rossi Foundation\): CL-002/);
  // Guards: plain edge share and person sites keep their paths.
  assert.match(ask('which client has most devices share').answer,
    /Largest client by devices: CL-002 · Alder Manufacturing holds 276 of 863 devices \(32\.0% of all devices, across 10 clients\)\./);
  assert.match(ask('Lucia ke clients mein sabse zyada sites kis ke paas hai').answer,
    /^Most sites \(Lucia Fernandez manages\): CL-005 · MacLeod & Lindgren Engineering \(2 sites, 5 sites across 4 clients\)\./);
  assert.match(ask('list all clients except Rossi').answer,
    /^Clients \(8 of 10\) besides CL-001 · Rossi Fabrication and CL-003 · Rossi Foundation:/);
});

test('169) ask ordinal+share+exclusion and person ordinal share', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-169-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Share beside the exclusion-scoped superlative ranks in the
  // remaining pool and states both denominators, labelled:
  // except Alder (276) the levels are 272, 82, 62 tie; CL-005
  // 82 is 9.5% of all 863 and 14% of the remaining 587.
  // Before, the share word vetoed the scoped builder and the
  // matched-record list answered, naming Alder first.
  assert.match(ask('second most devices share except Alder').answer,
    /^Second most devices \(excluding CL-002 · Alder Manufacturing\): CL-005 · MacLeod & Lindgren Engineering \(82 devices, 9\.5% of all devices \(82 of 863\), 14% of the 587 devices in that set, 62 users\)\./);
  assert.match(ask('most devices share except Alder').answer,
    /^Most devices \(excluding CL-002 · Alder Manufacturing\): CL-007 · Ahmed Medical Clinic \(272 devices, 31\.5% of all devices \(272 of 863\), 46\.3% of the 587 devices in that set, 187 users\)\./);
  assert.match(ask('second most users share except Alder').answer,
    /^Second most users \(excluding CL-002 · Alder Manufacturing\): CL-005 · MacLeod & Lindgren Engineering \(62 users, 11% of all users \(62 of 565\), 15\.5% of the 401 users in that set, 82 devices\)\./);
  assert.match(ask('which client has second most devices share except Rossi Fabrication').answer,
    /^Second most devices \(excluding CL-001 · Rossi Fabrication\): CL-007 · Ahmed Medical Clinic \(272 devices, 31\.5% of all devices \(272 of 863\), 32\.9% of the 827 devices in that set, 187 users\)\./);
  // Person ordinal share states the ranked client's own slice,
  // not only the group figure: Lucia group 187/863 = 21.7%,
  // second client CL-006 62 = 7.2% of all, 33.2% of her 187.
  assert.match(ask('Lucia dusra sabse zyada devices share').answer,
    /Second largest client by devices among those 4 clients: CL-006 · Westbrook Wellness Clinic \(62 devices, 7\.2% of all devices \(62 of 863\), 33\.2% of those 4 clients' 187 devices, 40 users\)\./);
  assert.match(ask('Lucia most devices share').answer,
    /Largest client by devices among those 4 clients: CL-005 · MacLeod & Lindgren Engineering \(82 devices, 9\.5% of all devices \(82 of 863\), 43\.9% of those 4 clients' 187 devices, 62 users\)\./);
  // Guards: no-share exclusion and unscoped ordinal share keep
  // their exact earlier wording.
  assert.match(ask('second most devices except Alder').answer,
    /^Second most devices \(excluding CL-002 · Alder Manufacturing\): CL-005 · MacLeod & Lindgren Engineering \(82 devices, 62 users\)\./);
  assert.match(ask('which client has second most devices share').answer,
    /Second largest client by devices: CL-007 · Ahmed Medical Clinic \(272 devices, 31\.5% of all devices, distinct level 2 of 8 distinct levels across 10 clients, 863 devices total\)\./);
});

test('170) ask users/sites superlative beside exclusion, structured flag exposed', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-170-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Bare users superlative beside an exclusion computed the
  // right winner but exposed no structured flag, so the
  // server documentation fallback replaced it live ("most
  // users except Alder" answered with doc hits). The flag
  // now survives in the output beside the answer.
  const mostUsers = ask('most users except Alder');
  assert.match(mostUsers.answer,
    /^Most users \(excluding CL-002 · Alder Manufacturing\): CL-007 · Ahmed Medical Clinic \(187 users, 272 devices\)\./);
  assert.ok(mostUsers.metricSuperlative?.clientIds?.length === 9);
  assert.match(ask('most users share except Alder').answer,
    /^Most users \(excluding CL-002 · Alder Manufacturing\): CL-007 · Ahmed Medical Clinic \(187 users, 33\.1% of all users \(187 of 565\), 46\.6% of the 401 users in that set, 272 devices\)\./);
  assert.match(ask('fewest users share except Alder').answer,
    /^Fewest users \(excluding CL-002 · Alder Manufacturing\): CL-008 · Juniper Machining \(2 users, 0\.4% of all users \(2 of 565\), 0\.5% of the 401 users in that set, 4 devices\); CL-010 · Johansson Property Management \(2 users,/);
  assert.match(ask('second fewest users share except Alder').answer,
    /^Second fewest users \(excluding CL-002 · Alder Manufacturing\): CL-003 · Rossi Foundation \(5 users, 0\.9% of all users \(5 of 565\), 1\.2% of the 401 users in that set, 7 devices\)\./);
  // Sites joins the same scoped ranking: except Alder (1 of
  // 17 sites) CL-007 leads with 5, and the fewest level is
  // the six-way 1-site tie, singular wording kept.
  assert.match(ask('most sites share except Alder').answer,
    /^Most sites \(excluding CL-002 · Alder Manufacturing\): CL-007 · Ahmed Medical Clinic \(5 sites, 29\.4% of all sites \(5 of 17\), 31\.3% of the 16 sites in that set, 272 devices\)\./);
  assert.match(ask('fewest sites except Alder').answer,
    /^Fewest sites \(excluding CL-002 · Alder Manufacturing\): CL-001 · Rossi Fabrication \(1 site, 36 devices\); CL-003 · Rossi Foundation \(1 site, 7 devices\);/);
  // State-scoped sites keeps its earlier builder's wording.
  assert.match(ask('most sites among stale clients').answer,
    /^Stale Most sites: CL-007 · Ahmed Medical Clinic \(5 sites, 17 sites across 10 clients\)\./);
  // Guards: unscoped sites and person sites keep their paths.
  assert.match(ask('Lucia most sites share').answer,
    /^Most sites \(Lucia Fernandez manages\): CL-005 · MacLeod & Lindgren Engineering \(2 sites, 5 sites across 4 clients\)\./);
});

test('171) ask single-client footprint direct, structured flag exposed', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-171-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Footprint-direct answers clear matches and exposed no
  // structured flag, so the server documentation fallback
  // replaced them live ("how many users does CL-001 have"
  // answered with 267 doc hits). The flag now survives.
  const count = ask('how many users does CL-001 have');
  assert.match(count.answer,
    /^CL-001 · Rossi Fabrication: 21 users, 36 devices \(57 combined\)\./);
  assert.equal(count.clientFootprint?.clientId, 'CL-001');
  assert.equal(count.matches.length, 0);
  const ratio = ask('devices per user for CL-001');
  assert.match(ratio.answer, /1\.71 devices per user \(36 devices, 21 users\)/);
  assert.equal(ratio.clientFootprint?.clientId, 'CL-001');
  const share = ask('what percentage of all devices does CL-001 have');
  assert.match(share.answer, /36 devices, which is 4\.2% of all devices \(36 of 863/);
  assert.equal(share.clientFootprint?.clientId, 'CL-001');
  const rank = ask('what is CL-007 rank by devices');
  assert.match(rank.answer, /CL-007 · Ahmed Medical Clinic ranks 2nd of 10 clients by devices \(272 devices\)/);
  assert.equal(rank.clientFootprint?.clientId, 'CL-007');
  // Guard: a non-footprint ask carries no footprint flag.
  assert.equal(ask('most users except Alder').clientFootprint, null);
});

test('172) ask ratio superlative beside exclusion + hissa share by ID', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-172-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Ratio superlative beside an exclusion ranks the remaining
  // pool; before, the excluded client's own footprint card (ID
  // form) or a doc hit (name form) answered. CL-008 and CL-010
  // tie at 2.00, so excluding Juniper leaves Johansson on top.
  assert.match(ask('most devices per user except CL-008').answer,
    /^Most devices per user \(excluding CL-008 · Juniper Machining\): CL-010 · Johansson Property Management \(2\.00 devices per user, 4 devices, 2 users\)\./);
  assert.match(ask('sabse zyada devices per user wala client Juniper ke alawa kaun hai').answer,
    /^Most devices per user \(excluding CL-008 · Juniper Machining\): CL-010 · Johansson Property Management \(2\.00 devices per user/);
  assert.match(ask('second most devices per user except CL-008').answer,
    /^Second most devices per user \(excluding CL-008 · Juniper Machining\): CL-001 · Rossi Fabrication \(1\.71 devices per user, 36 devices, 21 users\)\./);
  assert.match(ask('sabse kam devices per user wala client CL-005 ke alawa kaun hai').answer,
    /^Fewest devices per user \(excluding CL-005 · MacLeod & Lindgren Engineering\): CL-003 · Rossi Foundation \(1\.40 devices per user, 7 devices, 5 users\)\./);
  assert.equal(ask('most devices per user except CL-008').clientFootprint, null);
  // Hinglish hissa by ID is a share ask, not a combined count.
  const hissa = ask('CL-001 ka hissa kitna hai kul devices mein');
  assert.match(hissa.answer,
    /^CL-001 · Rossi Fabrication has 36 devices, which is 4\.2% of all devices \(36 of 863/);
  assert.equal(hissa.clientFootprint?.clientId, 'CL-001');
  assert.match(ask('CL-001 ka hissa kitna hai kul users mein').answer,
    /21 users, which is 3\.7% of all users \(21 of 565/);
  assert.match(ask('CL-002 ka hissa kitna hai').answer,
    /276 devices, which is 32\.0% of all devices \(276 of 863/);
  // Guards: unscoped ratio superlative and plain ID ratio keep
  // their aggregate / direct paths.
  assert.match(ask('which client has the most devices per user').answer,
    /Highest devices per user: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(2\.00 devices per user each\)/);
  assert.match(ask('CL-001 ka devices per user kitna hai').answer,
    /^CL-001 · Rossi Fabrication: 1\.71 devices per user \(36 devices, 21 users\)\./);
});

test('173) ask ratio superlative inside positive scope', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-173-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Positive-scope ratio superlatives re-rank the scope
  // builder's client set by the ratio; before, the raw-metric
  // winner answered (Lucia: CL-005 by devices, not CL-001 by
  // devices per user). QA-derived from graph.json.
  assert.match(ask('most devices per user among Lucia clients').answer,
    /^Most devices per user \(Lucia Fernandez's clients\): CL-001 · Rossi Fabrication \(1\.71 devices per user, 36 devices, 21 users\)\./);
  assert.match(ask('second most devices per user among Lucia clients').answer,
    /^Second most devices per user \(Lucia Fernandez's clients\): CL-006 · Westbrook Wellness Clinic \(1\.55 devices per user, 62 devices, 40 users\)\./);
  assert.match(ask('sabse kam devices per user Lucia ke clients mein').answer,
    /^Fewest devices per user \(Lucia Fernandez's clients\): CL-005 · MacLeod & Lindgren Engineering \(1\.32 devices per user, 82 devices, 62 users\)\./);
  assert.match(ask('most users per device among Lucia clients').answer,
    /^Most users per device \(Lucia Fernandez's clients\): CL-005 · MacLeod & Lindgren Engineering \(0\.76 users per device, 82 devices, 62 users\)\./);
  assert.match(ask('most devices per user among Lucia clients except CL-001').answer,
    /: CL-006 · Westbrook Wellness Clinic \(1\.55 devices per user/);
  assert.match(ask('most devices per user in BC').answer,
    /^Most devices per user \([^)]*BC[^)]*\): CL-008 · Juniper Machining \(2\.00 devices per user, 4 devices, 2 users\); CL-010 · Johansson Property Management \(2\.00 devices per user/);
  assert.match(ask('fewest users per device in BC').answer,
    /^Fewest users per device \([^)]*BC[^)]*\): CL-008 · Juniper Machining \(0\.50 users per device/);
  assert.match(ask('most devices per user among tier 2 clients').answer,
    /^Most devices per user \(tier 2\): CL-008 · Juniper Machining \(2\.00 devices per user/);
  assert.match(ask('most devices per user among healthcare clients').answer,
    /: CL-006 · Westbrook Wellness Clinic \(1\.55 devices per user, 62 devices, 40 users\)\./);
  assert.ok(ask('most devices per user among Lucia clients').metricSuperlative);
  // Guards: group ranking keeps its path; the scoped
  // average ratio is covered in test 177.
  assert.match(ask('which tier has most devices per user').answer,
    /^Most devices per user by tier: Tier 3/);
  assert.match(ask('average devices per user among Lucia clients').answer,
    /^Average devices per user \(Lucia Fernandez's clients\): 1\.46/);
  assert.match(ask('most devices among Lucia clients').answer,
    /Largest client by devices among those 4 clients: CL-005/);
});

test('174) ask threshold-scoped superlative + bare active clients', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-174-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Threshold scope was dropped: the >50-user pool answered
  // with the fleet-wide ratio winners CL-008/CL-010 (2 users
  // each), and the raw form swapped the threshold metric
  // ("most devices among clients with more than 50 users"
  // listed >50-device clients). QA-derived from graph.json:
  // >50 users = CL-002 1.68, CL-007 1.45, CL-005 1.32.
  assert.match(ask('most devices per user among clients with more than 50 users').answer,
    /^Most devices per user \(clients with more than 50 users\): CL-002 · Alder Manufacturing \(1\.68 devices per user, 276 devices, 164 users\)\./);
  assert.match(ask('second most devices per user among clients with more than 50 users').answer,
    /^Second most devices per user \(clients with more than 50 users\): CL-007 · Ahmed Medical Clinic \(1\.45 devices per user/);
  assert.match(ask('fewest devices per user among clients with fewer than 50 users').answer,
    /^Fewest devices per user \(clients with fewer than 50 users\): CL-003 · Rossi Foundation \(1\.40 devices per user, 7 devices, 5 users\)\./);
  assert.match(ask('sabse zyada devices per user 50 se zyada users wale clients mein').answer,
    /^Most devices per user \(clients with more than 50 users\): CL-002/);
  assert.match(ask('most devices per user among clients with 50+ users').answer,
    /^Most devices per user \(clients with at least 50 users\): CL-002/);
  // "at least" is a threshold phrase, not a direction word.
  assert.match(ask('most devices per user among clients with at least 40 users').answer,
    /^Most devices per user \(clients with at least 40 users\): CL-002 · Alder Manufacturing \(1\.68/);
  assert.match(ask('most users per device among clients with more than 50 devices').answer,
    /^Most users per device \(clients with more than 50 devices\): CL-005 · MacLeod & Lindgren Engineering \(0\.76 users per device/);
  assert.match(ask('most devices among clients with more than 50 users').answer,
    /^Most devices \(clients with more than 50 users\): CL-002 · Alder Manufacturing \(276 devices, 164 users\)\./);
  assert.match(ask('fewest devices among clients with more than 50 users').answer,
    /^Fewest devices \(clients with more than 50 users\): CL-005/);
  assert.match(ask('sabse zyada devices 50 se zyada users wale clients mein').answer,
    /^Most devices \(clients with more than 50 users\): CL-002/);
  assert.match(ask('most devices per user among clients with more than 500 users').answer,
    /^No clients with more than 500 users to rank\./);
  assert.ok(ask('most devices per user among clients with more than 50 users').metricSuperlative);
  // Bare "active clients" is the Active-and-steady roster
  // (8 of 10); before, the Aldercrest systems card answered.
  assert.match(ask('how many active clients are there').answer,
    /^Active and steady clients \(8 of 10\):/);
  assert.match(ask('which clients are active').answer,
    /^Active and steady clients \(8 of 10\): CL-001/);
  assert.match(ask('most devices per user among active clients').answer,
    /^Most devices per user \(active and steady clients\): CL-008 · Juniper Machining \(2\.00 devices per user, 4 devices, 2 users\); CL-010 · Johansson Property Management \(2\.00/);
  assert.match(ask('fewest devices per user among active clients').answer,
    /^Fewest devices per user \(active and steady clients\): CL-005 · MacLeod & Lindgren Engineering \(1\.32/);
  assert.match(ask('most devices per user among at-risk clients').answer,
    /^Most devices per user \(at-risk clients\): CL-009/);
  // Guards: plain threshold list, group threshold, average
  // and single-record active forms keep their paths.
  assert.match(ask('clients with more than 50 users').answer,
    /Clients with more than 50 users \(3 of 10\)/);
  assert.match(ask('which tier has clients with more than 50 users').answer,
    /^Tiers with more than 50 users/);
  // Scoped average over the threshold pool (630/413), not
  // the fleet-wide 863/565 that also rounds to 1.53.
  assert.match(ask('average devices per user among clients with more than 50 users').answer,
    /^Average devices per user \(clients with more than 50 users\): 1\.53 devices per user \(630 devices \/ 413 users across 3 clients\)\./);
  assert.match(ask('is CL-001 active').answer, /Matched 1 synthetic MSP record/);
  assert.doesNotMatch(ask('active directory clients').answer,
    /^Active and steady clients/);
});

test('175) ask tier group ratio superlative', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-175-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Tier ratio was dropped and raw device totals answered:
  // Tier 2 (700 devices, 1.52/user) named over Tier 3 (94
  // devices, 1.57/user). QA-derived aggregate ratios from
  // graph.json: Tier 3 94/60=1.57, Tier 4 62/40=1.55,
  // Tier 2 700/460=1.52, Tier 1 7/5=1.40.
  assert.match(ask('which tier has most devices per user').answer,
    /^Most devices per user by tier: Tier 3 \(Advanced Care\) \(1\.57 devices per user, 94 devices \/ 60 users across 2 clients\)\. Tiers by devices per user ratio: Tier 3 \(Advanced Care\) 1\.57/);
  assert.match(ask('which tier has fewest devices per user').answer,
    /^Fewest devices per user by tier: Tier 1 \(Foundation Care\) \(1\.40 devices per user, 7 devices \/ 5 users across 1 client\)\./);
  assert.match(ask('kis tier mein sabse zyada devices per user hain').answer,
    /^Most devices per user by tier: Tier 3/);
  assert.match(ask('sabse kam devices per user kis tier mein hai').answer,
    /^Fewest devices per user by tier: Tier 1/);
  assert.match(ask('which tier has most users per device').answer,
    /^Most users per device by tier: Tier 1 \(Foundation Care\) \(0\.71 users per device, 5 users \/ 7 devices across 1 client\)\./);
  assert.match(ask('second tier by devices per user').answer,
    /^Second distinct level by devices per user per tier: Tier 4 \(Regulated Assurance\) \(1\.55 devices per user/);
  assert.match(ask('top tier by devices per user').answer,
    /^Most devices per user by tier: Tier 3/);
  assert.match(ask('tiers by devices per user').answer,
    /^Tiers by devices per user ratio: Tier 3 \(Advanced Care\) 1\.57 \(94 devices, 60 users, 2 clients\); Tier 4/);
  assert.match(ask('average devices per user by tier').answer,
    /^Tiers by devices per user ratio: Tier 3/);
  assert.ok(ask('which tier has most devices per user').profileFilter);
  // Guards: raw tier totals, named-tier scope and manager
  // group ratio keep their own readings.
  assert.match(ask('which tier has most devices').answer,
    /^Most devices by tier: Tier 2 \(Complete Care\) \(700 devices total/);
  assert.match(ask('most devices per user among tier 2 clients').answer,
    /^Most devices per user \(tier 2\): CL-008/);
  assert.match(ask('which manager has most devices per user').answer,
    /Highest devices per user ratio by manager: Kevin Nakamura \(1\.68/);
});

test('176) ask maturity/status/contract-status group ratio superlative', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-176-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Maturity/contract-status group ratio named a client in
  // the whole pool and status fell to fleet totals; groups
  // now rank by aggregate ratio like tier. QA-derived from
  // graph.json: maturity 2/5 396/246=1.61, 4/5 184/125=1.47,
  // 3/5 276/189=1.46, 1/5 7/5=1.40; status Active and steady
  // 798/521=1.53, At-risk 58/39=1.49, Legacy 7/5=1.40.
  assert.match(ask('which maturity has most devices per user').answer,
    /^Most devices per user by maturity score: maturity 2\/5 \(1\.61 devices per user, 396 devices \/ 246 users across 3 clients\)\. Maturity scores by devices per user ratio: maturity 2\/5 1\.61/);
  assert.match(ask('which maturity has fewest devices per user').answer,
    /^Fewest devices per user by maturity score: maturity 1\/5 \(1\.40 devices per user, 7 devices \/ 5 users across 1 client\)\./);
  assert.match(ask('kis maturity mein sabse zyada devices per user hain').answer,
    /^Most devices per user by maturity score: maturity 2\/5/);
  assert.match(ask('which maturity has most users per device').answer,
    /^Most users per device by maturity score: maturity 1\/5 \(0\.71 users per device, 5 users \/ 7 devices across 1 client\)\./);
  assert.match(ask('second maturity by devices per user').answer,
    /^Second distinct level by devices per user per maturity score: maturity 4\/5 \(1\.47 devices per user/);
  assert.match(ask('average devices per user by maturity').answer,
    /^Maturity scores by devices per user ratio: maturity 2\/5 1\.61/);
  assert.match(ask('which status has most devices per user').answer,
    /^Most devices per user by status: Active and steady \(1\.53 devices per user, 798 devices \/ 521 users across 8 clients\)\. Statuses by devices per user ratio: Active and steady 1\.53/);
  assert.match(ask('sabse kam devices per user kis status mein hai').answer,
    /^Fewest devices per user by status: Legacy contract \(1\.40 devices per user/);
  assert.match(ask('second status by devices per user').answer,
    /^Second distinct level by devices per user per status: At-risk or remediation \(1\.49 devices per user/);
  assert.match(ask('average devices per user by status').answer,
    /^Statuses by devices per user ratio: Active and steady 1\.53/);
  assert.match(ask('which contract status has most devices per user').answer,
    /^Most devices per user by contract status: Active and steady \(1\.53 devices per user, 798 devices \/ 521 users across 8 clients\)\./);
  assert.ok(ask('which status has most devices per user').profileFilter);
  // Guards: named-score scope, score value, client count and
  // average score keep their own readings.
  assert.match(ask('most devices per user among maturity 2 clients').answer,
    /^Most devices per user \(that profile group\): CL-002/);
  assert.match(ask('highest maturity clients').answer,
    /^Highest maturity: 4\/5/);
  assert.match(ask('which status has most clients').answer,
    /^Most clients per status: Active and steady \(8 clients\)\./);
  assert.match(ask('average maturity').answer,
    /^Average maturity: 2\.9\/5 across 10 clients\./);
});

test('177) ask scoped average/median/top/rank ratio inside a resolved scope', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-177-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Scoped average ratio dropped the ratio and answered
  // average users per client; top/rank forms returned the
  // bare roster. QA-derived from graph.json: Lucia clients
  // 187 devices / 128 users = 1.46, BC 482/332 = 1.45,
  // tier 2 700/460 = 1.52, Lucia median per-client ratio
  // (1.55 + 1.40) / 2 = 1.48.
  assert.match(ask('average devices per user among Lucia clients').answer,
    /^Average devices per user \(Lucia Fernandez's clients\): 1\.46 devices per user \(187 devices \/ 128 users across 4 clients\)\. Devices per user per client among those 4 clients: CL-001 .* 1\.71; CL-006 .* 1\.55; CL-003 .* 1\.40; CL-005 .* 1\.32\./);
  assert.match(ask('average users per device among Lucia clients').answer,
    /^Average users per device \(Lucia Fernandez's clients\): 0\.68 users per device \(128 users \/ 187 devices across 4 clients\)\./);
  assert.match(ask('ausat devices per user Lucia clients mein').answer,
    /^Average devices per user \(Lucia Fernandez's clients\): 1\.46/);
  assert.match(ask('median devices per user among Lucia clients').answer,
    /^Median devices per user \(Lucia Fernandez's clients\): 1\.48 devices per user per client \(187 devices \/ 128 users across 4 clients\)\./);
  assert.match(ask('average devices per user in BC').answer,
    /^Average devices per user \(.*BC.*\): 1\.45 devices per user \(482 devices \/ 332 users across 6 clients\)\./);
  assert.match(ask('average devices per user among tier 2 clients').answer,
    /^Average devices per user \(tier 2\): 1\.52 devices per user \(700 devices \/ 460 users across 6 clients\)\./);
  assert.match(ask('average devices per user among clients with more than 40 users').answer,
    /^Average devices per user \(clients with more than 40 users\): 1\.52 devices per user \(692 devices \/ 456 users across 4 clients\)\./);
  assert.match(ask('top 3 Lucia clients by devices per user').answer,
    /^Top 3 by devices per user \(Lucia Fernandez's clients\): CL-001 .* 1\.71 \(36 devices, 21 users\); CL-006 .* 1\.55 \(62 devices, 40 users\); CL-003 .* 1\.40 \(7 devices, 5 users\)\./);
  assert.match(ask('bottom 2 Lucia clients by devices per user').answer,
    /^Bottom 2 by devices per user \(Lucia Fernandez's clients\): CL-005 .* 1\.32 .*; CL-003 .* 1\.40 /);
  assert.match(ask('top 3 clients by devices per user in BC').answer,
    /^Top 3 by devices per user \(.*BC.*\): CL-008 .* 2\.00 .*; CL-010 .* 2\.00 .*; CL-006 .* 1\.55 /);
  assert.match(ask('rank Lucia clients by devices per user').answer,
    /^Ranking by devices per user \(Lucia Fernandez's clients\): CL-001 .* 1\.71 .*; CL-006 .* 1\.55 .*; CL-003 .* 1\.40 .*; CL-005 .* 1\.32 /);
  assert.match(ask('highest average devices per user among Lucia clients').answer,
    /^Most devices per user \(Lucia Fernandez's clients\): CL-001/);
  // Guards: group average, group superlative and the
  // unscoped fleet average keep their own readings.
  assert.match(ask('average devices per user by tier').answer,
    /^Tiers by devices per user ratio: Tier 3/);
  assert.match(ask('which tier has highest average devices per user').answer,
    /^Most devices per user by tier: Tier 3/);
  assert.match(ask('average devices per user').answer,
    /Average devices per user: 1\.53 \(863 devices \/ 565 users across 10 clients\)/);
});
test('178) ask plain-metric top/bottom/rank inside a resolved scope', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-178-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Plain-metric ranking dropped the ranking and the scope
  // builder's bare roster answered. QA-derived from
  // graph.json: BC top users CL-007 187, CL-005 62, CL-006 40
  // (CL-009 39 just misses); tier 2 bottom users tie at 2.
  assert.match(ask('top 3 clients by users in BC').answer,
    /^Top 3 by users \(.*BC.*\): CL-007 .* 187 users \(272 devices, 5 sites\); CL-005 .* 62 users .*; CL-006 .* 40 users /);
  assert.match(ask('rank clients by devices in BC').answer,
    /^Ranking by devices \(.*BC.*\): CL-007 .* 272 devices .*; CL-005 .* 82 devices .*; CL-006 .* 62 devices .*; CL-009 .* 58 devices .*; CL-008 .* 4 devices .*; CL-010 .* 4 devices /);
  assert.match(ask('bottom 3 clients by users among tier 2 clients').answer,
    /^Bottom 3 by users \(tier 2\): CL-008 .* 2 users .*; CL-010 .* 2 users .*; CL-004 .* 43 users /);
  assert.match(ask('top 2 Lucia clients by sites').answer,
    /^Top 2 by sites \(Lucia Fernandez's clients\) \(tie at the cutoff, 4 shown\): CL-005 .* 2 sites .*; CL-001 .* 1 site .*; CL-003 .* 1 site .*; CL-006 .* 1 site /);
  assert.match(ask('rank Lucia clients by users').answer,
    /^Ranking by users \(Lucia Fernandez's clients\): CL-005 .* 62 users .*; CL-006 .* 40 users .*; CL-001 .* 21 users .*; CL-003 .* 5 users /);
  assert.match(ask('bottom 2 clients by devices in BC').answer,
    /^Bottom 2 by devices \(.*BC.*\): CL-008 .* 4 devices .*; CL-010 .* 4 devices /);
  assert.match(ask('top 3 clients by users among clients with more than 40 users').answer,
    /^Top 3 by users \(clients with more than 40 users\): CL-007 .* 187 users .*; CL-002 .* 164 users .*; CL-005 .* 62 users /);
  // Unscoped rank/bottom answer direct; unscoped top keeps
  // the aggregate path with its combined share.
  assert.match(ask('rank clients by devices').answer,
    /^Ranking by devices: CL-002 .* 276 devices .*; CL-007 .* 272 devices /);
  assert.match(ask('bottom 2 clients by sites').answer,
    /^Bottom 2 by sites .*\(tie at the cutoff, 7 shown\)/);
  assert.match(ask('top 3 clients by users').answer,
    /Top 3 clients by users: CL-007 .* 187; CL-002 .* 164; CL-005 .* 62\. Combined: 413 of 565 users/);
  // Guards: ratio ranking and group ranking keep their paths.
  assert.match(ask('top 3 Lucia clients by devices per user').answer,
    /^Top 3 by devices per user \(Lucia Fernandez's clients\): CL-001/);
  assert.match(ask('average sites per client by tier').answer,
    /^Sites by tier:/);
});
test('179) ask plain-metric extreme/range inside a resolved scope', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-179-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Highest/lowest/max/min synonyms and the tier-scope
  // superlative dropped the extreme and the roster/total
  // answered; range/spread never appeared. QA-derived from
  // graph.json: BC users 187/62/40/39/2/2 (range 185),
  // BC devices max 272 min 4 (range 268), tier 2 devices
  // leader CL-002 276, Lucia users 62/40/21/5 (range 57).
  assert.match(ask('highest users in BC').answer,
    /^Largest client by users \(.*BC.*\): CL-007 .* 187 users \(272 devices, 5 sites\)\./);
  assert.match(ask('lowest users in BC').answer,
    /^Smallest client by users \(.*BC.*\): CL-008 .* 2 users .* and CL-010 .* 2 users .* \(tie\)\./);
  assert.match(ask('second highest users in BC').answer,
    /^Second highest by users \(.*BC.*\): CL-005 .* 62 users .* rank 2 of 6\./);
  assert.match(ask('third highest devices in BC').answer,
    /^Third highest by devices \(.*BC.*\): CL-006 .* 62 devices .* rank 3 of 6\./);
  assert.match(ask('maximum users in BC').answer,
    /^Largest client by users \(.*BC.*\): CL-007/);
  assert.match(ask('minimum devices among Lucia clients').answer,
    /^Smallest client by devices \(Lucia Fernandez's clients\): CL-003 .* 7 devices/);
  assert.match(ask('fewest devices among tier 2 clients').answer,
    /^Smallest client by devices \(tier 2\): CL-008 .* 4 devices .* and CL-010 .* 4 devices .* \(tie\)\./);
  assert.match(ask('most devices among tier 2 clients').answer,
    /^Largest client by devices \(tier 2\): CL-002 .* 276 devices/);
  assert.match(ask('smallest client among tier 2 clients').answer,
    /^Smallest client by users \(tier 2\): CL-008 .* 2 users/);
  assert.match(ask('range of users among Lucia clients').answer,
    /^Range of users \(Lucia Fernandez's clients\): 57 users, from 5 \(CL-003 .*\) to 62 \(CL-005 .*\), across 4 clients\./);
  assert.match(ask('range of devices in BC').answer,
    /^Range of devices \(.*BC.*\): 268 devices, from 4 \(CL-008 .* and CL-010 .*\) to 272 \(CL-007 .*\), across 6 clients\./);
  assert.match(ask('difference between highest and lowest users in BC').answer,
    /^Range of users \(.*BC.*\): 185 users/);
  // Guards: working superlative/average forms keep their
  // own readings and format.
  assert.match(ask('most users in BC').answer,
    /Largest client by users among those 6 clients: CL-007/);
  assert.match(ask('fewest users in BC').answer,
    /Smallest client by users among those 6 clients: CL-008/);
  assert.match(ask('average devices in BC').answer,
    /Average devices across those 6 clients: 80\.3 per client\./);
  assert.match(ask('top 3 Lucia clients by devices per user').answer,
    /^Top 3 by devices per user \(Lucia Fernandez's clients\): CL-001/);
});

test('180) ask metric threshold filter inside a resolved scope', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'msp-ask-180-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({
    graph, stateFile: path.join(dir, 'state.json'), q,
    windowDays: 30, asOf: '2026-12-31'
  });
  // Threshold inside a scope the earlier builders resolved
  // (BC / Lucia / tier 2) was dropped and the whole scope
  // roster answered; the bare global threshold already
  // worked. QA-derived from graph.json: BC users
  // 187/62/40/39/2/2, BC devices 272/82/62/58/4/4,
  // Lucia users 62/40/21/5, tier 2 users 187/164/62/43/2/2.
  assert.match(ask('clients with more than 50 users in BC').answer,
    /^Clients with more than 50 users \(.*BC.*\) \(2 of 6\): CL-007 .* 187 users; CL-005 .* 62 users\./);
  assert.match(ask('clients in BC with fewer than 10 users').answer,
    /^Clients with fewer than 10 users \(.*BC.*\) \(2 of 6\): CL-008 .* 2 users; CL-010 .* 2 users\./);
  assert.match(ask('clients with at least 40 users in BC').answer,
    /^Clients with at least 40 users \(.*BC.*\) \(3 of 6\): CL-007 .* 187 users; CL-005 .* 62 users; CL-006 .* 40 users\./);
  assert.match(ask('how many clients in BC have more than 50 users').answer,
    /^Clients with more than 50 users \(.*BC.*\) \(2 of 6\):/);
  assert.match(ask('BC clients with over 50 devices').answer,
    /^Clients with more than 50 devices \(.*BC.*\) \(4 of 6\): CL-007 .* 272 devices; CL-005 .* 82 devices; CL-006 .* 62 devices; CL-009 .* 58 devices\./);
  assert.match(ask('clients in BC with users between 30 and 70').answer,
    /^Clients with between 30 and 70 users \(.*BC.*\) \(3 of 6\): CL-005 .* 62 users; CL-006 .* 40 users; CL-009 .* 39 users\./);
  assert.match(ask('BC mein 50 se zyada users wale clients').answer,
    /^Clients with more than 50 users \(.*BC.*\) \(2 of 6\): CL-007/);
  assert.match(ask('clients with more than 50 users among Lucia clients').answer,
    /^Clients with more than 50 users \(Lucia Fernandez's clients\) \(1 of 4\): CL-005 .* 62 users\./);
  assert.match(ask('tier 2 clients with fewer than 10 users').answer,
    /^Clients with fewer than 10 users \(tier 2\) \(2 of 6\): CL-008 .* 2 users; CL-010 .* 2 users\./);
  assert.match(ask('clients with more than 500 users in BC').answer,
    /^Clients with more than 500 users \(.*BC.*\) \(0 of 6\): none\./);
  // Guards: bare global threshold, superlative-in-scope and
  // aggregate-in-scope forms keep their own readings.
  assert.match(ask('clients with more than 50 users').answer,
    /Clients with more than 50 users \(3 of 10\): CL-007/);
  assert.match(ask('most users in BC').answer,
    /Largest client by users among those 6 clients: CL-007/);
  assert.match(ask('average devices in BC').answer,
    /Average devices across those 6 clients: 80\.3 per client\./);
});

test('183) ask devices/users per site ratio by group and per client', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: tier devices/sites = T4 62/1, T2 700/13,
  // T3 94/2, T1 7/1. Before, the sites list answered and the
  // metric word was dropped.
  assert.match(ask('average devices per site by tier kya hai?').answer,
    /^Devices per site by tier: Tier 4 \(Regulated Assurance\) 62\.00 devices per site \(62 devices \/ 1 sites across 1 client\); Tier 2 \(Complete Care\) 53\.85 devices per site \(700 devices \/ 13 sites across 6 clients\); Tier 3 \(Advanced Care\) 47\.00 devices per site \(94 devices \/ 2 sites across 2 clients\); Tier 1 \(Foundation Care\) 7\.00 devices per site/);
  assert.match(ask('which tier has the most devices per site?').answer,
    /^Most devices per site per tier: Tier 4 \(Regulated Assurance\) \(62\.00 devices per site\)\./);
  assert.match(ask('second tier by devices per site').answer,
    /^Second tier by devices per site: Tier 2 \(Complete Care\) \(53\.85 devices per site\)\./);
  assert.match(ask('fewest devices per site by tier').answer,
    /^Fewest devices per site per tier: Tier 1 \(Foundation Care\) \(7\.00 devices per site\)\./);
  // Per-client form: CL-002 276/1 top, fleet 863/17 = 50.76.
  assert.match(ask('which client has the most devices per site?').answer,
    /^Most devices per site: CL-002 · Alder Manufacturing \(276\.00 devices per site\)\./);
  assert.match(ask('devices per site').answer,
    /Fleet average 50\.76 devices per site \(863 devices \/ 17 sites across 10 clients\)\./);
  // Guards: plain sites forms keep their own readings.
  assert.match(ask('sites by tier').answer, /^Sites by tier: Tier 2/);
  assert.match(ask('which tier has the most sites?').answer, /Most sites per tier: Tier 2/);
});

test('184) ask named-client compare, pair difference and share by full name', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: Ahmed 187 users / 272 devices, Rossi
  // Fabrication 21 / 36, totals 565 users / 863 devices. Before,
  // only the CL-id forms answered; the name forms fell into
  // matched-record noise.
  assert.match(ask('What percentage of total users does Ahmed Medical Clinic account for?').answer,
    /^CL-007 · Ahmed Medical Clinic has 187 users, which is 33\.1% of all users \(187 of 565 users across 10 clients\)\./);
  assert.match(ask('what percentage of total devices does Rossi Fabrication account for?').answer,
    /^CL-001 · Rossi Fabrication has 36 devices, which is 4\.2% of all devices \(36 of 863 devices across 10 clients\)\./);
  assert.match(ask('How many more users does Ahmed Medical Clinic have than Rossi Fabrication?').answer,
    /^CL-007 · Ahmed Medical Clinic has 166 more users than CL-001 · Rossi Fabrication \(187 vs 21 users\)\. Comparing CL-007 vs CL-001:/);
  assert.match(ask('difference in devices between Ahmed Medical Clinic and Rossi Fabrication').answer,
    /^CL-007 · Ahmed Medical Clinic has 236 more devices than CL-001 · Rossi Fabrication \(272 vs 36 devices\)\./);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication').answer,
    /^Comparing CL-007 vs CL-001: CL-007 · Ahmed Medical Clinic/);
  assert.match(ask('which has more users, Ahmed Medical Clinic or Rossi Fabrication?').answer,
    /^CL-007 · Ahmed Medical Clinic has 166 more users than CL-001 · Rossi Fabrication/);
  // Guards: exclusion and bare-name roster forms keep their readings.
  assert.doesNotMatch(ask('list all clients except Ahmed Medical Clinic').answer,
    /^Comparing/);
  assert.match(ask('Ahmed Medical Clinic tier').answer, /CL-007 · Ahmed Medical Clinic: Tier/);
});

test('185) ask two-group compare: tier vs tier and region difference', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: Tier 2 = 6 clients, 460 users, 700
  // devices, 13 sites; Tier 3 = 2 clients, 60 users, 94 devices,
  // 2 sites. BC = 6 clients, 332 users, 482 devices; Alberta =
  // 2 clients, 207 users, 338 devices; Ontario = 0 clients.
  // Before, only the first tier answered and the region
  // difference form merged both regions into one total.
  assert.match(ask('How many more devices does tier 2 have than tier 3?').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3 \(Advanced Care\) \(Tier 2 \(Complete Care\) 700 vs Tier 3 \(Advanced Care\) 94\)\./);
  assert.match(ask('Compare tier 2 and tier 3 by users and devices').answer,
    /^Tier 2 \(Complete Care\) has 400 more users than Tier 3 \(Advanced Care\)/);
  assert.match(ask('tier 2 vs tier 3 devices').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
  assert.match(ask('Tier 2 aur tier 3 mein kitne zyada devices hain tier 2 ke paas?').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
  assert.match(ask('Which tier has more clients, tier 2 or tier 3?').answer,
    /^Tier 2 \(Complete Care\) has 4 more clients than Tier 3/);
  assert.match(ask('How many more devices do BC clients have than Alberta clients?').answer,
    /^BC has 144 more devices than Alberta \(AB\) \(BC 482 vs Alberta \(AB\) 338\)\./);
  // A region with no clients answers honestly as zero.
  assert.match(ask('How many more users do BC clients have than Ontario clients?').answer,
    /Ontario \(ON\): no clients in the synthetic demo \(0 clients, 0 users, 0 devices, 0 sites\)\./);
  // Guards: single-tier roster and region bare-compare keep
  // their own readings.
  assert.match(ask('tier 2 clients').answer, /^Tier 2 \(Complete Care\) clients \(6 of 10\)/);
  assert.match(ask('Compare BC and Alberta clients by devices').answer,
    /BC has more total devices than Alberta \(482 vs 338\)/);
});

test('186) ask two-group compare: industry and status groups', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: Healthcare and dental = 2 clients, 227
  // users, 334 devices, 6 sites; Manufacturing and distribution
  // = 3 clients, 187 users, 316 devices, 5 sites. Active and
  // steady = 8 clients, 521 users, 798 devices; At-risk or
  // remediation = 1 client, 39 users; Legacy contract = 1
  // client, 7 devices. Before, the industry form intersected
  // both industries into 0 clients and the status form
  // answered only the first side.
  assert.match(ask('How many more devices do healthcare clients have than manufacturing clients?').answer,
    /^Healthcare and dental clients have 18 more devices than Manufacturing and distribution clients \(Healthcare and dental clients 334 vs Manufacturing and distribution clients 316\)\./);
  assert.match(ask('Compare healthcare and manufacturing clients by users').answer,
    /^Healthcare and dental clients have 40 more users than Manufacturing and distribution clients/);
  assert.match(ask('healthcare vs manufacturing sites').answer,
    /^Healthcare and dental clients have 1 more site than Manufacturing and distribution clients/);
  assert.match(ask('How many more users do active clients have than at-risk clients?').answer,
    /^Active and steady clients have 482 more users than At-risk or remediation clients \(Active and steady clients 521 vs At-risk or remediation clients 39\)\./);
  assert.match(ask('Compare active and legacy clients by devices').answer,
    /^Active and steady clients have 791 more devices than Legacy contract clients/);
  // Manager compare keeps its existing person-path format.
  assert.match(ask('Lucia vs Harpreet clients').answer,
    /Lucia Fernandez vs Harpreet Gill: tied on clients \(4 each\); Lucia Fernandez ahead on users by 42 \(128 vs 86\); Lucia Fernandez ahead on devices by 59 \(187 vs 128\)\./);
  // Guards: single-group roster, region bare-compare and the
  // named-client compare keep their own readings.
  assert.match(ask('healthcare clients').answer,
    /^Clients in Healthcare and dental \(2\):/);
  assert.match(ask('Compare BC and Alberta clients by devices').answer,
    /BC has more total devices than Alberta \(482 vs 338\)/);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication').answer,
    /^Comparing CL-007 vs CL-001:/);
});

test('187) ask two-group compare: maturity score vs maturity score', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: maturity 2/5 = 3 clients, 246 users,
  // 396 devices, 3 sites; 4/5 = 4 clients, 125 users, 184
  // devices, 7 sites; 3/5 = 2 clients, 189 users, 276 devices,
  // 6 sites; 5/5 = 0 clients. Before, only the first score's
  // roster answered.
  assert.match(ask('How many more devices do maturity 2 clients have than maturity 4 clients?').answer,
    /^Maturity 2\/5 clients have 212 more devices than Maturity 4\/5 clients \(Maturity 2\/5 clients 396 vs Maturity 4\/5 clients 184\)\./);
  assert.match(ask('Compare maturity score 2 and maturity score 4 clients by users').answer,
    /^Maturity 2\/5 clients have 121 more users than Maturity 4\/5 clients/);
  assert.match(ask('maturity 3 vs maturity 2 devices').answer,
    /^Maturity 2\/5 clients have 120 more devices than Maturity 3\/5 clients \(Maturity 3\/5 clients 276 vs Maturity 2\/5 clients 396\)\./);
  assert.match(ask('Which maturity group has more clients, maturity 2 or 3?').answer,
    /^Maturity 2\/5 clients have 1 more client than Maturity 3\/5 clients/);
  // A score with no clients answers honestly as zero.
  assert.match(ask('How many more users do maturity 4 clients have than maturity 5 clients?').answer,
    /Maturity 5\/5 clients: no clients in the synthetic demo \(0 clients, 0 users, 0 devices, 0 sites\)\./);
  // Guards: single-score roster and tier compare keep their
  // own readings.
  assert.match(ask('maturity 2 clients').answer,
    /^Maturity 2\/5 clients \(3 of 10\):/);
  assert.match(ask('tier 2 vs tier 3 devices').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
});

test('188) ask two-group compare: stack vs stack', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json RUNS_STACK: ARCH-02 Appliance Continuity
  // = 3 clients, 225 users, 374 devices, 3 sites; ARCH-01
  // Harbour Standard = 2 clients, 230 users, 334 devices,
  // 6 sites; ARCH-03 = 86 devices, ARCH-08 = 65 devices.
  // Before, both stacks intersected into zero clients.
  assert.match(ask('How many more devices do ARCH-02 clients have than ARCH-01 clients?').answer,
    /^ARCH-02 \(Appliance Continuity\) clients have 40 more devices than ARCH-01 \(Harbour Standard\) clients \(ARCH-02 \(Appliance Continuity\) clients 374 vs ARCH-01 \(Harbour Standard\) clients 334\)\./);
  assert.match(ask('Compare Appliance Continuity and Harbour Standard clients by users').answer,
    /^ARCH-01 \(Harbour Standard\) clients have 5 more users than ARCH-02 \(Appliance Continuity\) clients/);
  assert.match(ask('arch-03 vs arch-08 devices').answer,
    /^ARCH-03 \(Lean Essentials\) clients have 21 more devices than ARCH-08 \(Legacy Mixed\) clients/);
  assert.match(ask('Which stack has more clients, ARCH-02 or ARCH-01?').answer,
    /^ARCH-02 \(Appliance Continuity\) clients have 1 more client than ARCH-01 \(Harbour Standard\) clients/);
  // Guards: single-stack roster and tier compare keep their
  // own readings.
  assert.match(ask('ARCH-02 clients').answer,
    /^Clients running Decision Record DR-ARCH-02: Appliance Continuity \(3\):/);
  assert.match(ask('tier 2 vs tier 3 devices').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
});

test('189) ask two-group compare: compliance vs compliance', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json SUBJECT_TO: BC PIPA privacy = 2 clients,
  // 79 users, 120 devices, 2 sites; PIPEDA privacy = 1 client,
  // 43 users, 62 devices, 1 site; PCI DSS card payments = 43
  // users; Cyber insurance = 2 clients, 226 users, 330 devices.
  // Before, both labels intersected into zero clients.
  assert.match(ask('How many more devices do BC PIPA clients have than PIPEDA clients?').answer,
    /^BC PIPA privacy clients have 58 more devices than PIPEDA privacy clients \(BC PIPA privacy clients 120 vs PIPEDA privacy clients 62\)\./);
  assert.match(ask('Compare PCI DSS and cyber insurance clients by users').answer,
    /^Cyber insurance security requirements clients have 183 more users than PCI DSS card payments clients/);
  assert.match(ask('Which compliance group has more clients, BC PIPA or PIPEDA?').answer,
    /^BC PIPA privacy clients have 1 more client than PIPEDA privacy clients/);
  assert.match(ask('provincial health privacy vs bc pipa devices').answer,
    /^Provincial health privacy law clients have 214 more devices than BC PIPA privacy clients \(Provincial health privacy law clients 334 vs BC PIPA privacy clients 120\)\./);
  // Guards: single-compliance roster and tier compare keep
  // their own readings; bare "BC" stays a region, not PIPA.
  assert.match(ask('BC PIPA clients').answer,
    /^Clients subject to BC PIPA privacy \(2\):/);
  assert.match(ask('tier 2 vs tier 3 devices').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
});

test('190) ask named-client compare: pair ratio verdict, sites share, three-client leader', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: CL-007 Ahmed Medical Clinic 187 users,
  // 272 devices, 5 sites (1.45 devices/user, 0.69 users/device,
  // 29.4% of 17 sites); CL-001 Rossi Fabrication 21/36/1
  // (1.71, 0.58); CL-002 Alder Manufacturing 164/276/1.
  // Before: pair ratio gave only raw gaps, sites share by full
  // name answered the fleet roster at 100%, and a three-client
  // compare fell to the Manufacturing industry scope.
  assert.match(ask('Which has more devices per user, Ahmed Medical Clinic or Rossi Fabrication?').answer,
    /^CL-001 · Rossi Fabrication has more devices per user than CL-007 · Ahmed Medical Clinic \(1\.71 vs 1\.45 devices per user;/);
  assert.match(ask('Which has more users per device, Ahmed Medical Clinic or Rossi Fabrication?').answer,
    /^CL-007 · Ahmed Medical Clinic has more users per device than CL-001 · Rossi Fabrication \(0\.69 vs 0\.58 users per device;/);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication devices per user').answer,
    /^CL-001 · Rossi Fabrication has more devices per user/);
  assert.match(ask('What share of total sites does Ahmed Medical Clinic have?').answer,
    /Its 5 sites are 29\.4% of all sites \(5 of 17 sites across 10 clients\)\./);
  assert.match(ask('What percentage of all sites does Ahmed Medical Clinic have?').answer,
    /29\.4% of all sites/);
  assert.match(ask('Compare Ahmed Medical Clinic, Rossi Fabrication and Alder Manufacturing by users').answer,
    /^CL-007 · Ahmed Medical Clinic leads by users \(CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164; CL-001 · Rossi Fabrication 21 users\)\./);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication vs Alder Manufacturing devices').answer,
    /^CL-002 · Alder Manufacturing leads by devices \(CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272; CL-001 · Rossi Fabrication 36 devices\)\./);
  // Guards: two-group tier compare and Hinglish sites share
  // keep their readings.
  assert.match(ask('tier 2 vs tier 3 devices').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
  assert.match(ask('Ahmed Medical Clinic ka sites mein hissa kitna hai?').answer,
    /29\.4% of all sites/);
});

test('191) ask short-name compare, pair sites lead, three-client ratio leader', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: CL-007 Ahmed 187 users / 272 devices /
  // 5 sites (1.45 devices per user); CL-002 Alder 164/276/1
  // (1.68); CL-001 Rossi Fabrication 21/36/1 (1.71); CL-003
  // Rossi Foundation 5/7/1; CL-005 MacLeod 62/82/2 (1.32).
  // Before: short-name compare fell to matched-record noise,
  // the pair sites gap never led (fleet roster answered the
  // how-many-more form), and a three-client ratio ask led
  // with the raw users/devices leaders.
  assert.match(ask('Ahmed vs Alder devices per user').answer,
    /^CL-002 · Alder Manufacturing has more devices per user than CL-007 · Ahmed Medical Clinic \(1\.68 vs 1\.45 devices per user;/);
  assert.match(ask('Alder vs Ahmed devices').answer,
    /^CL-002 · Alder Manufacturing has 4 more devices than CL-007 · Ahmed Medical Clinic \(276 vs 272 devices\)\./);
  assert.match(ask('Ahmed vs Rossi Fabrication devices per user').answer,
    /^CL-001 · Rossi Fabrication has more devices per user than CL-007 · Ahmed Medical Clinic \(1\.71 vs 1\.45/);
  // Shared head word is never picked silently.
  assert.match(ask('Ahmed vs Rossi devices per user').answer,
    /^"Rossi" matches 2 synthetic MSP clients: CL-001 · Rossi Fabrication and CL-003 · Rossi Foundation\. Say which one \(full name or CL-id\) to compare with CL-007 · Ahmed Medical Clinic\.$/);
  assert.match(ask('How many more sites does Ahmed Medical Clinic have than Rossi Fabrication?').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 more sites than CL-001 · Rossi Fabrication \(5 vs 1 sites\)\./);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication sites difference').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 more sites than CL-001 · Rossi Fabrication \(5 vs 1 sites\)\./);
  assert.match(ask('Compare Ahmed Medical Clinic, Rossi Fabrication and Alder Manufacturing by devices per user').answer,
    /^CL-001 · Rossi Fabrication leads by devices per user \(CL-001 · Rossi Fabrication 1\.71; CL-002 · Alder Manufacturing 1\.68; CL-007 · Ahmed Medical Clinic 1\.45 devices per user\)\./);
  assert.match(ask('Which of Ahmed Medical Clinic, Rossi Fabrication and Alder Manufacturing has most devices per user?').answer,
    /^CL-001 · Rossi Fabrication leads by devices per user/);
  assert.match(ask('Which of Ahmed Medical Clinic, Rossi Fabrication and Alder Manufacturing has fewest devices per user?').answer,
    /^CL-007 · Ahmed Medical Clinic has fewest devices per user \(CL-007 · Ahmed Medical Clinic 1\.45;/);
  assert.match(ask('Ahmed vs Alder vs MacLeod devices per user').answer,
    /^CL-002 · Alder Manufacturing leads by devices per user \(CL-002 · Alder Manufacturing 1\.68; CL-007 · Ahmed Medical Clinic 1\.45; CL-005 · MacLeod & Lindgren Engineering 1\.32 devices per user\)\./);
  assert.match(ask('Which has fewer devices per user, Ahmed Medical Clinic or Rossi Fabrication?').answer,
    /^CL-007 · Ahmed Medical Clinic has fewer devices per user than CL-001 · Rossi Fabrication \(1\.45 vs 1\.71/);
  // Guards: tier group compare, plain named compare, exclusion
  // roster, named profile and manager compare keep readings.
  assert.match(ask('tier 2 vs tier 3 devices').answer,
    /^Tier 2 \(Complete Care\) has 606 more devices than Tier 3/);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication').answer,
    /^Comparing CL-007 vs CL-001:/);
  assert.match(ask('list all clients except Ahmed Medical Clinic').answer,
    /^Clients \(9 of 10\) besides CL-007 · Ahmed Medical Clinic:/);
  assert.match(ask('Ahmed Medical Clinic tier').answer,
    /^CL-007 · Ahmed Medical Clinic: Tier 2/);
  assert.match(ask('Lucia vs Harpreet clients').answer,
    /^Lucia Fernandez vs Harpreet Gill: tied on clients \(4 each\)/);
});

test('192) ask Hinglish pair verdict zyada/kam kiske, short-name share guards', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: CL-007 Ahmed 187 users / 272 devices /
  // 5 sites; CL-002 Alder 164/276/1; CL-001 Rossi Fabrication
  // 21/36/1. Before: the Hinglish pair verdict without kitne
  // ("zyada devices kiske hain") answered only the side-by-side
  // Comparing lines and never stated the winner, while the
  // English more/vs/compare and three-client sabse forms led.
  assert.match(ask('Ahmed aur Alder mein zyada devices kiske hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 fewer devices than CL-002 · Alder Manufacturing \(272 vs 276 devices\)\./);
  assert.match(ask('Ahmed aur Alder mein zyada users kiske hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002 · Alder Manufacturing \(187 vs 164 users\)\./);
  assert.match(ask('Ahmed aur Alder mein kam devices kiske hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 fewer devices than CL-002 · Alder Manufacturing/);
  assert.match(ask('Ahmed aur Alder mein zyada sites kiske hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 more sites than CL-002 · Alder Manufacturing \(5 vs 1 sites\)\./);
  assert.match(ask('kiske zyada devices hain Ahmed ya Alder').answer,
    /has 4 fewer devices than CL-002 · Alder Manufacturing \(272 vs 276 devices\)\./);
  assert.match(ask('Ahmed ya Alder, zyada users kiske').answer,
    /has 23 more users than CL-002 · Alder Manufacturing \(187 vs 164 users\)\./);
  // Guards: short-name share/profile, Hinglish ratio verdict,
  // three-client sabse leader and plain named compare keep
  // their readings.
  assert.match(ask('Ahmed ka hissa kitna hai').answer,
    /CL-007 · Ahmed Medical Clinic: 31\.5% of all devices \(272 of 863\), 33\.1% of all users \(187 of 565\)\./);
  assert.match(ask('Rossi ka hissa kitna hai').answer,
    /"rossi" matches 2 clients: CL-001 · Rossi Fabrication: 4\.2% of all devices/);
  assert.match(ask('Ahmed aur Alder mein zyada devices per user kiske hain').answer,
    /^CL-002 · Alder Manufacturing has more devices per user than CL-007 · Ahmed Medical Clinic \(1\.68 vs 1\.45/);
  assert.match(ask('Ahmed, Alder aur Rossi Fabrication mein sabse zyada devices kiske hain').answer,
    /^CL-002 · Alder Manufacturing leads by devices \(CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272; CL-001 · Rossi Fabrication 36 devices\)\./);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication').answer,
    /^Comparing CL-007 vs CL-001:/);
});

test('193) ask pair bigger-client, Devanagari verdict, maturity/tier pair', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: CL-007 Ahmed 187 users / 272 devices /
  // 5 sites, Tier 2 (Complete Care), maturity 3/5; CL-002 Alder
  // 164/276/1, Tier 2, maturity 2/5; CL-001 Rossi Fabrication
  // Tier 3, maturity 4/5. Before: "bada client kaun hai" was
  // hijacked by the Aldercrest node card, the Devanagari
  // verdict (किसके unmapped) answered side-by-side only, and
  // maturity/tier pair asks got the fleet grouping.
  assert.match(ask('Ahmed aur Alder mein bada client kaun hai').answer,
    /^Neither is bigger on everything: CL-007 · Ahmed Medical Clinic vs CL-002 · Alder Manufacturing — users 187 vs 164 \(CL-007 · Ahmed Medical Clinic leads\); devices 272 vs 276 \(CL-002 · Alder Manufacturing leads\); sites 5 vs 1 \(CL-007 · Ahmed Medical Clinic leads\)\./);
  assert.match(ask('who is the bigger client, Ahmed or Alder').answer,
    /^Neither is bigger on everything:/);
  assert.match(ask('Ahmed aur Alder mein ज़्यादा devices किसके hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 4 fewer devices than CL-002 · Alder Manufacturing \(272 vs 276 devices\)\./);
  assert.match(ask('Ahmed aur Alder mein maturity kiska zyada hai').answer,
    /^Maturity: CL-007 · Ahmed Medical Clinic leads \(CL-007 · Ahmed Medical Clinic 3\/5 vs CL-002 · Alder Manufacturing 2\/5, 1 point ahead\)\./);
  assert.match(ask('which has higher maturity, Ahmed or Alder').answer,
    /^Maturity: CL-007 · Ahmed Medical Clinic leads/);
  assert.match(ask('Ahmed aur Alder mein tier kiska bada hai').answer,
    /^Tier: CL-007 · Ahmed Medical Clinic and CL-002 · Alder Manufacturing are both Tier 2 \(Complete Care\) — tied\./);
  assert.match(ask('Ahmed vs Alder maturity score').answer,
    /^Maturity: CL-007 · Ahmed Medical Clinic leads/);
  assert.match(ask('Ahmed aur Rossi Fabrication mein maturity kiska zyada hai').answer,
    /^Maturity: CL-001 · Rossi Fabrication leads \(CL-007 · Ahmed Medical Clinic 3\/5 vs CL-001 · Rossi Fabrication 4\/5, 1 point ahead\)\./);
  // Guards: fleet tier/maturity groupings and plain named
  // compare keep their readings.
  assert.match(ask('clients by tier').answer, /Clients by tier:/);
  assert.match(ask('clients by maturity').answer, /Clients by maturity:/);
  assert.match(ask('Ahmed Medical Clinic vs Rossi Fabrication').answer,
    /^Comparing CL-007 vs CL-001:/);
});

test('194) ask three-client maturity/tier/status leader, pair status, biggest', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: Ahmed CL-007 maturity 3/5 Tier 2, Alder
  // CL-002 2/5 Tier 2, Rossi Fabrication CL-001 4/5 Tier 3; all
  // three status "Active and steady". Before: three-client
  // maturity/tier/biggest answered side-by-side only, and pair
  // status fell to matched-record noise.
  assert.match(ask('Ahmed, Alder, Rossi Fabrication mein maturity sabse zyada kiska hai').answer,
    /^Maturity: CL-001 · Rossi Fabrication leads \(CL-001 · Rossi Fabrication 4\/5; CL-007 · Ahmed Medical Clinic 3\/5; CL-002 · Alder Manufacturing 2\/5\)\./);
  assert.match(ask('which of Ahmed Medical Clinic, Alder Manufacturing and Rossi Fabrication has the highest maturity').answer,
    /^Maturity: CL-001 · Rossi Fabrication leads/);
  assert.match(ask('which of Ahmed, Alder and Rossi Fabrication has the highest tier').answer,
    /^Tier: CL-001 · Rossi Fabrication is on the highest tier \(CL-001 · Rossi Fabrication Tier 3 \(Advanced Care\);/);
  assert.match(ask('Ahmed aur Alder ka status kya hai').answer,
    /^Status: CL-007 · Ahmed Medical Clinic and CL-002 · Alder Manufacturing are both "Active and steady"\./);
  assert.match(ask('compare Ahmed and Alder status').answer,
    /^Status: CL-007 · Ahmed Medical Clinic and CL-002 · Alder Manufacturing are both "Active and steady"\./);
  assert.match(ask('Ahmed, Alder aur Rossi Fabrication ka status kya hai').answer,
    /^Status: all 3 are "Active and steady"/);
  assert.match(ask('teenon mein sabse bada client kaun hai Ahmed Alder Rossi Fabrication').answer,
    /^No single biggest on everything: users led by CL-007 · Ahmed Medical Clinic \(187\); devices led by CL-002 · Alder Manufacturing \(276\); sites led by CL-007 · Ahmed Medical Clinic \(5\)\./);
  // Devanagari bada pair already worked; keep it pinned.
  assert.match(ask('अहमद और एल्डर में बड़ा क्लाइंट कौन है').answer,
    /^Neither is bigger on everything:/);
  // Guards: fleet groupings keep their readings.
  assert.match(ask('clients by status').answer, /status/i);
  assert.doesNotMatch(ask('clients by status').answer, /^Status: CL-/);
});

test('195) ask named contract expiry pair/three + lowest maturity/tier direction', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: Ahmed CL-007 contract 2023-04-12 to
  // 2029-04-12, maturity 3/5 Tier 2; Alder CL-002 2024-08-28
  // to 2028-08-28, 2/5 Tier 2; Rossi Fabrication CL-001
  // 2019-06-27 to 2028-06-27, 4/5 Tier 3. Before: named
  // contract expiry answered the fleet earliest/latest
  // (CL-003/CL-010), and lowest maturity/tier led with the
  // highest anyway.
  assert.match(ask('which contract ends first Ahmed or Alder').answer,
    /^Contract: CL-002 · Alder Manufacturing ends first \(CL-007 · Ahmed Medical Clinic ends 2029-04-12 \(contract 2023-04-12 to 2029-04-12\); CL-002 · Alder Manufacturing ends 2028-08-28 \(contract 2024-08-28 to 2028-08-28\)\)\./);
  assert.match(ask('Ahmed aur Alder mein contract pehle kiska khatam hoga').answer,
    /^Contract: CL-002 · Alder Manufacturing ends first/);
  assert.match(ask('which contract ends last Ahmed Alder Rossi Fabrication').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic ends last \(CL-007 · Ahmed Medical Clinic ends 2029-04-12/);
  assert.match(ask('Ahmed, Alder, Rossi Fabrication mein contract sabse pehle kiska khatam hoga').answer,
    /^Contract: CL-001 · Rossi Fabrication ends first/);
  assert.match(ask('which contract ends first CL-007 or CL-002').answer,
    /^Contract: CL-002 · Alder Manufacturing ends first/);
  assert.match(ask('Ahmed, Alder, Rossi Fabrication mein maturity sabse kam kiska hai').answer,
    /^Maturity: CL-002 · Alder Manufacturing is lowest \(CL-002 · Alder Manufacturing 2\/5; CL-007 · Ahmed Medical Clinic 3\/5; CL-001 · Rossi Fabrication 4\/5\)\./);
  assert.match(ask('which of Ahmed, Alder and Rossi Fabrication has the lowest maturity').answer,
    /^Maturity: CL-002 · Alder Manufacturing is lowest/);
  assert.match(ask('Ahmed aur Alder mein maturity kam kiska hai').answer,
    /^Maturity: CL-002 · Alder Manufacturing is lowest \(CL-007 · Ahmed Medical Clinic 3\/5 vs CL-002 · Alder Manufacturing 2\/5, 1 point lower\)\./);
  assert.match(ask('Ahmed Alder Rossi Fabrication mein tier sabse kam kiska hai').answer,
    /^Tier: CL-007 · Ahmed Medical Clinic and CL-002 · Alder Manufacturing tie on the lowest tier \(Tier 2;/);
  assert.match(ask('which of Ahmed Alder Rossi Fabrication has lowest tier').answer,
    /tie on the lowest tier/);
  // Guards: fleet expiry and highest direction keep readings.
  assert.match(ask('contract expiry sabse pehle kiski hai').answer,
    /CL-003 · Rossi Foundation 2027-05-13/);
  assert.match(ask('Ahmed, Alder, Rossi Fabrication mein maturity sabse zyada kiska hai').answer,
    /^Maturity: CL-001 · Rossi Fabrication leads/);
});

test('196) ask contract duration + joined/oldest/newest start ranking', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: earliest start CL-001 Rossi
  // Fabrication 2019-06-27 to 2028-06-27 (3,288 days, about
  // 9.0 years, also the longest); latest start CL-004
  // Birchfieldline Hotel 2024-10-17 to 2028-10-17; shortest
  // tie CL-002 Alder Manufacturing and CL-004, 1,461 days
  // (about 4.0 years each). Before: purana/longest answered
  // the expiry list, joined/oldest/newest fell to fleet
  // totals or a matched-record list.
  assert.match(ask('sabse purana contract kiska hai').answer,
    /^Earliest contract start: CL-001 · Rossi Fabrication 2019-06-27 \(contract 2019-06-27 to 2028-06-27\)\./);
  assert.match(ask('sabse purana client kaun hai').answer,
    /^Earliest contract start: CL-001 · Rossi Fabrication 2019-06-27/);
  assert.match(ask('sabse naya client kaun hai').answer,
    /^Latest contract start: CL-004 · Birchfieldline Hotel 2024-10-17 \(contract 2024-10-17 to 2028-10-17\)\./);
  assert.match(ask('which client joined most recently').answer,
    /^Most recently joined: CL-004 · Birchfieldline Hotel 2024-10-17/);
  assert.match(ask('who joined first').answer,
    /^First joined: CL-001 · Rossi Fabrication 2019-06-27/);
  assert.match(ask('sabse pehle join kisne kiya').answer,
    /^First joined: CL-001 · Rossi Fabrication 2019-06-27/);
  assert.match(ask('which client has the longest contract').answer,
    /^Longest contract duration: CL-001 · Rossi Fabrication \(contract 2019-06-27 to 2028-06-27\) — 3,288 days \(about 9\.0 years\)\./);
  assert.match(ask('contract duration sabse lambi kiski hai').answer,
    /^Longest contract duration: CL-001 · Rossi Fabrication/);
  assert.match(ask('shortest contract kiski hai').answer,
    /^Shortest contract duration: CL-002 · Alder Manufacturing \(contract 2024-08-28 to 2028-08-28\) and CL-004 · Birchfieldline Hotel \(contract 2024-10-17 to 2028-10-17\) — 1,461 days \(about 4\.0 years each\)\./);
  assert.match(ask('contract sabse chhota kiska hai').answer,
    /^Shortest contract duration: CL-002 · Alder Manufacturing/);
  // Guards: expiry year/earliest keep their readings.
  assert.match(ask('which contracts expire in 2027').answer,
    /^Contracts expiring in 2027 \(4 of 10\): CL-003 · Rossi Foundation 2027-05-13/);
  assert.match(ask('contract expiry sabse pehle kiski hai').answer,
    /^Earliest contract expiry: CL-003 · Rossi Foundation 2027-05-13/);
});

test('197) ask named contract start-first + duration pair/three', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: Ahmed 2023-04-12 to 2029-04-12
  // (2,192 days, about 6.0 years); Alder 2024-08-28 to
  // 2028-08-28 (1,461 days, about 4.0 years); Rossi
  // Fabrication 2019-06-27 to 2028-06-27 (3,288 days).
  // Before: start/duration words were dropped and the
  // ends-first lead answered (Alder ends first) even though
  // Ahmed started earlier and runs longer.
  assert.match(ask('which contract started first Ahmed or Alder').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic started first — 2023-04-12 vs CL-002 · Alder Manufacturing 2024-08-28/);
  assert.match(ask('Ahmed aur Alder mein contract pehle kisne shuru kiya').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic started first/);
  assert.match(ask('who joined first, Ahmed or Alder').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic started first/);
  assert.match(ask('sabse purana client Ahmed ya Alder').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic started first/);
  assert.match(ask('sabse naya client Ahmed ya Alder').answer,
    /^Contract: CL-002 · Alder Manufacturing started last — 2024-08-28/);
  assert.match(ask('which contract is longer Ahmed or Alder').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic has the longer contract — 2,192 days \(about 6\.0 years\) vs CL-002 · Alder Manufacturing 1,461 days \(about 4\.0 years/);
  assert.match(ask('contract lamba kiska hai Ahmed ya Alder').answer,
    /^Contract: CL-007 · Ahmed Medical Clinic has the longer contract/);
  assert.match(ask('sabse chhota contract Ahmed ya Alder').answer,
    /^Contract: CL-002 · Alder Manufacturing has the shorter contract — 1,461 days/);
  assert.match(ask('Ahmed, Alder, Rossi Fabrication mein sabse lamba contract kiska hai').answer,
    /^Contract: CL-001 · Rossi Fabrication has the longest contract — 3,288 days \(about 9\.0 years/);
  assert.match(ask('Ahmed, Alder, Rossi Fabrication mein contract sabse pehle kisne shuru kiya').answer,
    /^Contract: CL-001 · Rossi Fabrication started first/);
  // Guards: expiry reading and fleet duration keep theirs.
  assert.match(ask('which contract ends first Ahmed or Alder').answer,
    /^Contract: CL-002 · Alder Manufacturing ends first/);
  assert.match(ask('which client has the longest contract').answer,
    /^Longest contract duration: CL-001 · Rossi Fabrication/);
});

test('198) ask bare sites metric + median maturity', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json footprint facts: Ahmed 5 sites, Juniper 3,
  // MacLeod & Lindgren 2, the other seven 1 each (17 total,
  // average 1.7, median 1). Before: "sites" fell into the users
  // metric, so most/total/average/median users answered, and
  // "which client has the most sites" also dragged in the
  // clients-per-manager ranking.
  assert.match(ask('which client has the most sites').answer,
    /^Most sites: CL-007 · Ahmed Medical Clinic \(5 sites, 17 sites across 10 clients\)\./);
  assert.doesNotMatch(ask('which client has the most sites').answer,
    /Clients per manager/);
  assert.match(ask('kis client ke sabse zyada sites hain').answer,
    /^Most sites: CL-007 · Ahmed Medical Clinic \(5 sites, 17 sites across 10 clients\)\./);
  assert.match(ask('total sites across all clients').answer,
    /^Sites per client: 17 sites across 10 clients: CL-007 · Ahmed Medical Clinic 5;/);
  assert.match(ask('average sites per client').answer,
    /Average sites across those 10 clients: 1\.7 per client\./);
  assert.match(ask('median sites per client').answer,
    /Median sites across those 10 clients: 1 per client\./);
  // Guards: users and manager rankings keep their readings.
  assert.match(ask('which client has the most users').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)/);
  assert.match(ask('who has the most clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)/);
  // Median maturity: scores 4,4,4,4,3,3,2,2,2,1 -> median 3,
  // average 2.9. Before, only the distribution roster answered.
  assert.match(ask('median maturity score').answer,
    /^Median maturity: 3\/5 across 10 clients \(average 2\.9\/5\)\./);
  assert.match(ask('average maturity score kya hai').answer,
    /^Average maturity: 2\.9\/5 across 10 clients\./);
});

test('199) ask average/median contract duration + joined-in-year', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json contract dates: durations in days are
  // 3288, 1461, 2191, 1461, 2191, 2192, 2192, 2191, 2922,
  // 3287 (sum 23376, average 2337.6 days ~6.4 years, median
  // (2191+2192)/2 = 2191.5 days ~6.0 years). Before, the
  // longest-contract headline or the expiry roster answered
  // and the average/median word was dropped.
  assert.match(ask('What is the average contract duration?').answer,
    /^Average contract duration: 2,337\.6 days \(about 6\.4 years\) across 10 clients \(median 2,191\.5 days, about 6\.0 years\)\./);
  assert.match(ask('What is the median contract duration?').answer,
    /^Median contract duration: 2,191\.5 days \(about 6\.0 years\) across 10 clients \(average 2,337\.6 days, about 6\.4 years\)\./);
  assert.match(ask('average contract length').answer,
    /^Average contract duration: 2,337\.6 days/);
  assert.match(ask('how long is the average contract').answer,
    /^Average contract duration: 2,337\.6 days/);
  assert.match(ask('contract ki ausat duration kitni hai').answer,
    /^Average contract duration: 2,337\.6 days/);

  // QA joined years: 2024 = Alder 2024-08-28 + Birchfieldline
  // 2024-10-17, 2023 = Ahmed 2023-04-12 only, 2021 = Rossi
  // Foundation + MacLeod & Lindgren + Juniper, 2025 = none.
  // Before, the most-recently-joined headline answered and
  // the year was dropped.
  assert.match(ask('How many clients joined in 2024?').answer,
    /^Clients joined in 2024 \(2 of 10\): CL-002 · Alder Manufacturing 2024-08-28; CL-004 · Birchfieldline Hotel 2024-10-17\./);
  assert.match(ask('clients that joined in 2023').answer,
    /^Clients joined in 2023 \(1 of 10\): CL-007 · Ahmed Medical Clinic 2023-04-12\./);
  assert.match(ask('contracts starting in 2021').answer,
    /^Contracts starting in 2021 \(3 of 10\): CL-003 · Rossi Foundation 2021-05-13; CL-005 · MacLeod & Lindgren Engineering 2021-06-19; CL-008 · Juniper Machining 2021-09-24\./);
  assert.match(ask('joined in 2025 clients').answer,
    /^Clients joined in 2025 \(0 of 10\): none\./);
  assert.match(ask('2024 mein kitne clients join hue').answer,
    /^Clients joined in 2024 \(2 of 10\):/);

  // Guards: superlatives, expiry year and other stats keep
  // their readings.
  assert.match(ask('longest contract').answer,
    /Longest contract duration: CL-001 · Rossi Fabrication/);
  assert.match(ask('which contracts expire in 2027').answer,
    /Contracts expiring in 2027 \(4 of 10\):/);
  assert.match(ask('most recently joined client').answer,
    /Most recently joined: CL-004 · Birchfieldline Hotel 2024-10-17/);
  assert.match(ask('who joined first').answer,
    /First joined: CL-001 · Rossi Fabrication 2019-06-27/);
  assert.match(ask('average users per client').answer,
    /Average users per client: 56\.5/);
});

test('200) ask possessive maturity/tier direction + relative-year expiry', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: lowest maturity CL-003 Rossi
  // Foundation 1/5 (also Tier 1 Foundation Care), highest
  // maturity 4/5 x4, highest tier CL-006 Westbrook Wellness
  // Clinic Tier 4. Before: possessive Hinglish ("kis client
  // ki maturity sabse kam hai") answered fewest-clients-per-
  // score, tier direction answered only the distribution,
  // and relative years ("agle saal") answered the full
  // expiry list.
  assert.match(ask('kis client ki maturity sabse kam hai').answer,
    /^Lowest maturity: 1\/5 \(1 of 10\): CL-003 · Rossi Foundation\.$/);
  assert.match(ask('kis client ki maturity sabse zyada hai').answer,
    /^Highest maturity: 4\/5 \(4 of 10\): CL-001 · Rossi Fabrication;/);
  assert.match(ask('kis client ka tier sabse kam hai').answer,
    /^Lowest tier: Tier 1 \(Foundation Care\) \(1 of 10\): CL-003 · Rossi Foundation\.$/);
  assert.match(ask('kis client ka tier sabse zyada hai').answer,
    /^Highest tier: Tier 4 \(Regulated Assurance\) \(1 of 10\): CL-006 · Westbrook Wellness Clinic\.$/);
  assert.match(ask('which client is on the lowest tier').answer,
    /^Lowest tier: Tier 1 \(Foundation Care\) \(1 of 10\): CL-003/);
  assert.match(ask('highest tier clients').answer,
    /^Highest tier: Tier 4 \(Regulated Assurance\) \(1 of 10\): CL-006/);
  // Relative years resolve against asOf 2026-12-31.
  assert.match(ask('agle saal kitne contracts expire honge').answer,
    /^Contracts expiring in 2027 \(4 of 10\): CL-003 · Rossi Foundation 2027-05-13;/);
  assert.match(ask('next year kitne contracts expire honge').answer,
    /^Contracts expiring in 2027 \(4 of 10\):/);
  assert.match(ask('is saal kitne contracts expire honge').answer,
    /^Contracts expiring in 2026 \(0 of 10\): none\.$/);
  assert.match(ask('pichle saal kitne clients joined hue').answer,
    /^Clients joined in 2025 \(0 of 10\): none\.$/);
  // Guards: group-count and metric forms keep their readings.
  assert.match(ask('clients kis tier mein sabse zyada hain').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\./);
  assert.match(ask('kis maturity mein sabse kam clients hain').answer,
    /^Fewest clients per maturity score: maturity 1\/5 \(1 client\)\./);
  assert.match(ask('which tier has the most users').answer,
    /^Most users by tier: Tier 2 \(Complete Care\) \(460 users total across 6 clients\)\./);
  assert.match(ask('next contract expiry kab hai').answer,
    /Earliest contract expiry: CL-003 · Rossi Foundation 2027-05-13/);
});

test('201) ask simple date/identity + bare risk Hinglish', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Simple questions direct first. Before: "aaj ki date kya
  // hai" answered fleet totals only, "tum kaun ho" a no-match,
  // and bare risk ("sabse zyada risk mein") a matched-record
  // list that never named the at-risk client.
  assert.match(ask('aaj ki date kya hai').answer,
    /^Today is 2026-12-31\./);
  assert.match(ask('what is the date today').answer,
    /^Today is 2026-12-31\./);
  assert.match(ask('tum kaun ho').answer,
    /^I am Second Brain, the living documentation brain/);
  assert.match(ask('who are you').answer,
    /^I am Second Brain, the living documentation brain/);
  assert.match(ask('kaun sa client sabse zyada risk mein hai').answer,
    /^At-risk or remediation clients \(1 of 10\): CL-009 · Clearwaterline Chartered Accountants\./);
  assert.match(ask('riskiest client').answer,
    /^At-risk or remediation clients \(1 of 10\): CL-009/);
  // Guards: verified-date and named-person asks keep paths.
  assert.match(ask('who is Lucia Fernandez').answer,
    /^Lucia Fernandez \(people\):/);
  assert.match(ask('how many clients are at risk').answer,
    /^At-risk or remediation clients \(1 of 10\): CL-009/);
});

test('202) ask people/log/staff as users + compliance labels', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // People/log/staff beside a client is the users metric in
  // plain words. Before: "how many people work at Ahmed"
  // answered a people card, "Ahmed mein kitne log hain" a
  // matched-record list, and fleet forms listed the 9 named
  // people instead of the 565 users.
  assert.match(ask('how many people work at Ahmed').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users \(272 devices\)\./);
  assert.match(ask('Ahmed mein kitne log hain').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users/);
  assert.match(ask('Alder mein kitne log kaam karte hain').answer,
    /CL-002 · Alder Manufacturing: 164 users \(276 devices\)\./);
  assert.match(ask('how many staff does Rossi Fabrication have').answer,
    /CL-001 · Rossi Fabrication: 21 users \(36 devices\)\./);
  assert.match(ask('kitne employees hain Ahmed ke paas').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users/);
  assert.match(ask('team size Ahmed ka kitna hai').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users/);
  assert.match(ask('headcount of Ahmed Medical Clinic').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users/);
  assert.match(ask('how many people in total across all clients').answer,
    /Total users: 565 users total across 10 clients \(average 56\.5 per client, median 39\.5\)\./);
  assert.match(ask('sab clients mein kul kitne log hain').answer,
    /Total users: 565 users total across 10 clients/);
  assert.match(ask('which client has the most people').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)\./);
  assert.match(ask('sabse kam log kis client ke paas hain').answer,
    /Fewest users: CL-008 · Juniper Machining and CL-010 · Johansson Property Management \(2 users each\)\./);
  assert.match(ask('average log per client kitne hain').answer,
    /Average users per client: 56\.5 \(565 users total across 10 clients, median 39\.5\)\./);
  // Compliance labels is the frameworks list; "kaun si" filler
  // no longer drops it into matched-record noise.
  assert.match(ask('compliance labels kaun se hain').answer,
    /Compliance frameworks \(5\): BC PIPA privacy 2/);
  assert.match(ask('kaun kaun si compliance hai').answer,
    /Compliance frameworks \(5\):/);
  assert.match(ask('which compliance labels exist').answer,
    /Compliance frameworks \(5\):/);
  // Guards: bare people asks keep the 9-people domain reading,
  // and the person ranking keeps its path.
  assert.match(ask('show me people').answer, /People \(9\): Lucia Fernandez/);
  assert.match(ask('kitne log hain').answer, /People \(9\): Lucia Fernandez/);
  assert.match(ask('total people kitne hain').answer, /People \(9\):/);
  assert.match(ask('which person works on the most clients').answer,
    /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe/);
});

test('203) ask holder ranking without manager word + staff pair verdict', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Holder ranking with no role word: the Hinglish form
  // normalizes to most+clients+which (paas drops as filler)
  // and "who handles..." carries handles, not has. Before,
  // both fell to matched-record noise while "who has the
  // most clients" answered the tie direct.
  assert.match(ask('sabse zyada clients kis ke paas hain').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('sabse kam clients kis ke paas hain').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('kis ke paas sabse zyada clients hain').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('sabse zyada clients kiske paas hain').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('most clients kis ke hain').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('who handles the most clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('who handles the fewest clients').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  // Staff/log pair verdict: staff vocabulary is the users
  // metric in the pair lead too. Before, only side-by-side
  // lines answered (log form: matched-record list) and the
  // winner was never stated. Ahmed 187 vs Alder 164.
  assert.match(ask('Ahmed aur Alder mein zyada staff kiske hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002 · Alder Manufacturing \(187 vs 164 users\)\./);
  assert.match(ask('Ahmed vs Alder staff').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002/);
  assert.match(ask('which has more staff Ahmed or Alder').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002/);
  assert.match(ask('Ahmed aur Alder mein zyada log kiske hain').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002/);
  assert.match(ask('how many more staff does Ahmed have than Alder').answer,
    /^CL-007 · Ahmed Medical Clinic has 23 more users than CL-002/);
  // Guards: grouping/state rankings and the BC log total
  // keep their own paths.
  assert.match(ask('which tier has the most clients').answer,
    /^Most clients per tier: Tier 2 \(Complete Care\) \(6 clients\)\./);
  assert.match(ask('which city has the most clients').answer,
    /Most clients by location: Metro Vancouver, BC \(4\)\./);
  assert.match(ask('which clients are most stale').answer,
    /Stale records \(10, oldest first\):/);
  assert.match(ask('BC mein kitne log hain').answer,
    /Total users across those 6 clients: 332/);
  assert.match(ask('which person has the most clients').answer,
    /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe/);
});

test('204) ask bare holder roster without role word', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Bare roster names no role and no superlative: before,
  // these fell to matched-record noise while "har manager
  // ke kitne clients" answered the roster. Manager is the
  // default holder (Harpreet/Lucia 4 each, Kevin/Tom 1).
  for (const q of [
    'clients kis ke paas kitne hain',
    'kis ke paas kitne clients hain',
    'clients kis kis ke paas hain',
    'batao kis ke paas kitne clients hain',
    'har bande ke paas kitne clients hain',
    'who manages which clients',
    'kaun kis client ko manage karta hai',
    'how many clients does each person have',
    'clients per person',
  ]) {
    assert.match(ask(q).answer,
      /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\. Clients per manager: Harpreet Gill 4/, q);
  }
  // Guards: metric/state/named/total asks keep their paths.
  assert.match(ask('which clients have many users').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)\./);
  assert.match(ask('kis ke paas kitne devices hain').answer,
    /Most devices: CL-002 · Alder Manufacturing \(276 devices\)\./);
  assert.match(ask('Lucia ke paas kitne clients hain').answer,
    /^Lucia Fernandez manages 4 clients:/);
  assert.match(ask('which clients are stale').answer,
    /Stale records \(10, oldest first\):/);
  assert.match(ask('kitne clients hain total').answer,
    /Counts: 10 clients,/);
  assert.match(ask('tech lead wise clients').answer,
    /Tech leads \(5\): Yuki Tanabe 4/);
});

test('205) ask single-which roster + workload roster + roster word', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Single-which roster names no count word: before, these
  // fell to matched-record noise while the kitne form
  // answered the roster (Harpreet/Lucia 4 each, Kevin/Tom 1).
  for (const q of [
    'clients kis ke paas hain',
    'kis ke paas clients hain',
    'clients किसके पास हैं',
    'क्लाइंट किसके पास कितने हैं',
  ]) {
    assert.match(ask(q).answer,
      /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\. Clients per manager: Harpreet Gill 4/, q);
  }
  // Workload without a role word answered totals only or
  // noise; manager is the default holder and the totals
  // state the weight behind the count (Tom 187 users on
  // 1 client vs Harpreet 86 on 4).
  for (const q of [
    'workload kis kis ka kitna hai',
    'workload kitna hai sab ka',
    'har bande ka workload kitna hai',
    'who has what workload',
    'workload per person',
    'sabse zyada workload kis ka hai',
    'वर्कलोड कितना है सब का',
    'workload',
  ]) {
    assert.match(ask(q).answer,
      /Workload totals per manager: Harpreet Gill 86 users, 128 devices, 6 sites; Lucia Fernandez 128 users, 187 devices, 5 sites; Kevin Nakamura 164 users, 276 devices, 1 site; Tom Becker 187 users, 272 devices, 5 sites\./, q);
  }
  assert.match(ask('sabse kam workload kis ka hai').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  // "roster" is the list ask; unmapped it matched the
  // "master roster" words inside a node fact.
  assert.match(ask('tech lead roster').answer,
    /Tech leads \(5\): Yuki Tanabe 4/);
  assert.match(ask('manager roster').answer,
    /Managers \(4\): Harpreet Gill 4/);
  assert.match(ask('clients roster').answer,
    /Clients \(10\): CL-001 · Rossi Fabrication/);
  // Guards: named/state/metric/tech-lead asks keep paths.
  assert.match(ask('which clients does Lucia have').answer,
    /^Lucia Fernandez manages 4 clients:/);
  assert.match(ask('which clients are stale').answer,
    /Stale records \(10, oldest first\):/);
  assert.match(ask('which clients have the most users').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)\./);
  assert.match(ask('tech lead workload').answer,
    /Tech leads \(5\): Yuki Tanabe 4/);
  assert.match(ask('second manager by workload').answer,
    /Second distinct level by clients per manager: Kevin Nakamura and Tom Becker/);
});

test('206) ask named-person workload + tech-lead workload totals + Gurmukhi roster', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Named-person workload names no client/metric noun, so it
  // fell to the node card + matched list; the totals state
  // the weight behind the count (Lucia 128 users on 4
  // clients, Yuki 227 on 4).
  for (const q of [
    'Lucia ka workload kitna hai',
    'Lucia Fernandez ka workload',
    'how much workload does Lucia have',
    'Lu ka workload',
    'ਲੂਸੀਆ ਦਾ ਵਰਕਲੋਡ ਕਿੰਨਾ ਹੈ',
  ]) {
    assert.match(ask(q).answer,
      /^Lucia Fernandez manages 4 clients:.*Workload totals: 128 users, 187 devices, 5 sites across those 4 clients\./, q);
  }
  assert.match(ask('Yuki ka workload kitna hai').answer,
    /^Yuki Tanabe is tech lead for 4 clients:.*Workload totals: 227 users, 378 devices, 6 sites across those 4 clients\./);
  // Tech-lead workload listed clients only; Emily's 3 carry
  // more users than Yuki's 4 (254 vs 227).
  for (const q of [
    'tech lead workload kitna hai',
    'tech leads ka workload',
    'har tech lead ka workload kitna hai',
  ]) {
    assert.match(ask(q).answer,
      /Workload totals per tech lead: Yuki Tanabe 227 users, 378 devices, 6 sites; Emily Sorensen 254 users, 361 devices, 8 sites; Aisha Bello 39 users, 58 devices, 1 site; Chris Petrakis 2 users, 4 devices, 1 site; Marcus Whitfield 43 users, 62 devices, 1 site\./, q);
  }
  // Gurmukhi roster/workload words fell out of the script
  // map, so these answered matched-record noise while the
  // Devanagari/Roman forms answered the roster.
  for (const q of [
    'ਕਲਾਇੰਟ ਕਿਸਦੇ ਕੋਲ ਹਨ',
    'ਵਰਕਲੋਡ ਕਿਸ ਕਿਸ ਦਾ ਕਿੰਨਾ ਹੈ',
    'ਹਰ ਬੰਦੇ ਦਾ ਵਰਕਲੋਡ ਕਿੰਨਾ ਹੈ',
  ]) {
    assert.match(ask(q).answer,
      /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\. Clients per manager: Harpreet Gill 4/, q);
  }
  assert.match(ask('ਵਰਕਲੋਡ ਕਿਸ ਕਿਸ ਦਾ ਕਿੰਨਾ ਹੈ').answer,
    /Workload totals per manager: Harpreet Gill 86 users, 128 devices, 6 sites;/);
  // Guards: bare list/roster asks gain no totals, identity
  // and named-client paths keep their answers.
  assert.doesNotMatch(ask('Lucia ke clients').answer, /Workload totals/);
  assert.doesNotMatch(ask('tech lead roster').answer, /Workload totals/);
  assert.match(ask('which clients does Lucia have').answer,
    /^Lucia Fernandez manages 4 clients:/);
  assert.match(ask('workload kis kis ka kitna hai').answer,
    /Workload totals per manager: Harpreet Gill 86 users/);
});

test('207) ask busy/light/heavy workload superlatives rank holders', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Busy words were outside the aggregate vocabulary, so
  // these fell to matched-record noise or totals only while
  // "most clients" answered direct. Person form ranks every
  // holder across both roles: Yuki (tech lead) ties the two
  // 4-client managers, a manager-only headline would drop her.
  for (const q of [
    'busiest person',
    'most busy person kaun hai',
    'sabse busy banda kaun hai',
    'who is the busiest',
    'busiest',
  ]) {
    assert.match(ask(q).answer,
      /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe \(4 each, managed \+ tech-led combined\)\./, q);
  }
  for (const q of ['least busy person', 'sabse kam busy banda kaun hai']) {
    assert.match(ask(q).answer,
      /Fewest clients overall: Aisha Bello, Chris Petrakis, Kevin Nakamura, Marcus Whitfield and Tom Becker \(1 each, managed \+ tech-led combined\)\./, q);
  }
  assert.match(ask('second busiest person kaun hai').answer,
    /Second distinct level by clients overall: Emily Sorensen \(3 clients, managed \+ tech-led combined; top level 4 held by Harpreet Gill and Lucia Fernandez and Yuki Tanabe\)\./);
  // Role forms keep their own ranking.
  assert.match(ask('least busy manager').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('busiest tech lead').answer,
    /Most clients: Yuki Tanabe \(4\)\. Tech leads \(5\):/);
  for (const q of ['least busy tech lead', 'sabse free tech lead kaun hai']) {
    assert.match(ask(q).answer,
      /Fewest clients: Aisha Bello and Chris Petrakis and Marcus Whitfield \(1 each\)\./, q);
  }
  // Light/heavy workload keeps the manager-default roster
  // with its weight totals.
  assert.match(ask('who has the lightest workload').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\..*Workload totals per manager: Harpreet Gill 86 users/);
  assert.match(ask('heaviest workload').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  // Guards: metric/group/workload-roster paths unchanged.
  assert.match(ask('which clients have the most users').answer,
    /Most users: CL-007 · Ahmed Medical Clinic \(187 users\)\./);
  assert.match(ask('busiest city').answer,
    /Most clients by location: Metro Vancouver, BC \(4\)\./);
  assert.match(ask('har bande ka workload kitna hai').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\. Clients per manager:/);
});

test('208) ask capacity/free/work/load/balance and next-client assignment rank holders', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Capacity words were outside the aggregate vocabulary,
  // so these fell to matched-record noise or a no-match
  // while "busiest person" answered direct. Person forms
  // rank every holder across both roles.
  for (const q of [
    'who is overloaded',
    'overloaded kaun hai',
    'who is overworked',
    'who has the most work',
    'sabse zyada kaam kiske paas hai',
    'sabse zyada load kiske upar hai',
    'load kis par sabse zyada hai',
    'team mein sabse busy kaun hai',
  ]) {
    assert.match(ask(q).answer,
      /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe \(4 each, managed \+ tech-led combined\)\./, q);
  }
  for (const q of [
    'who has the most free time',
    'sabse zyada free kaun hai',
    'who has spare capacity',
    'capacity kis ke paas hai',
    'who is underutilized',
    'who has the least work',
    'sabse kam kaam kiske paas hai',
  ]) {
    assert.match(ask(q).answer,
      /Fewest clients overall: Aisha Bello, Chris Petrakis, Kevin Nakamura, Marcus Whitfield and Tom Becker \(1 each, managed \+ tech-led combined\)\./, q);
  }
  // Role forms keep their own ranking.
  assert.match(ask('manageron mein sabse busy kaun hai').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('tech leads mein sabse free kaun hai').answer,
    /Fewest clients: Aisha Bello and Chris Petrakis and Marcus Whitfield \(1 each\)\./);
  // Assignment asks land on the fewest-clients managers
  // with the roster, not one invented winner: Kevin and
  // Tom hold 1 client each but the heaviest user loads.
  for (const q of [
    'who should get the next client',
    'who can take another client',
    'naya client kisko dein',
  ]) {
    assert.match(ask(q).answer,
      /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\. Clients per manager:/, q);
  }
  // Balance asks show the workload roster.
  for (const q of [
    'workload balance kaisa hai',
    'is workload balanced',
    'kaam barabar banta hai kya',
  ]) {
    assert.match(ask(q).answer,
      /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\. Clients per manager:/, q);
  }
  // Guards: newest-client, team-size and holder paths keep
  // their answers.
  assert.match(ask('who has the most clients').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('team size Ahmed ka kitna hai').answer,
    /CL-007 · Ahmed Medical Clinic: 187 users/);
  assert.match(ask('busiest person').answer,
    /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe/);
});

test('209) ask loaded/lightest-load + workload spread difference rank holders', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // "loaded" was outside the vocabulary and "lightest load"
  // pushed a second most-busy marker, so these fell to
  // matched-record noise or a no-match while "overloaded"
  // and "lightest workload" answered direct.
  assert.match(ask('who is the most loaded account manager').answer,
    /Most clients: tie between Harpreet Gill and Lucia Fernandez \(4 each\)\./);
  assert.match(ask('who is the least loaded account manager').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('sabse kam loaded account manager kaun hai').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
  assert.match(ask('who is the most loaded tech lead').answer,
    /Most clients: Yuki Tanabe \(4\)\. Tech leads \(5\):/);
  assert.match(ask('least loaded tech lead').answer,
    /Fewest clients: Aisha Bello and Chris Petrakis and Marcus Whitfield \(1 each\)\./);
  for (const q of ['sabse zyada loaded kaun hai', 'who has the heaviest load']) {
    assert.match(ask(q).answer,
      /Most clients overall: tie between Harpreet Gill, Lucia Fernandez and Yuki Tanabe \(4 each, managed \+ tech-led combined\)\./, q);
  }
  for (const q of ['who carries the lightest load', 'who has the lightest load']) {
    assert.match(ask(q).answer,
      /Fewest clients overall: Aisha Bello, Chris Petrakis, Kevin Nakamura, Marcus Whitfield and Tom Becker \(1 each, managed \+ tech-led combined\)\./, q);
  }
  // Spread asks want both ends plus the difference, not
  // only the fewest headline.
  for (const q of [
    'what is the difference between the busiest and least busy account manager',
    'how big is the gap between the most and fewest clients per manager',
    'what is the range of clients per account manager',
    'busiest vs least busy account manager',
    'how many clients does the busiest account manager have compared to the least busy',
    'managers mein sabse zyada aur sabse kam clients ka farak kitna hai',
  ]) {
    assert.match(ask(q).answer,
      /Workload spread per manager: most Harpreet Gill and Lucia Fernandez \(4 each\), fewest Kevin Nakamura and Tom Becker \(1 each\), difference 3 clients\. Clients per manager:/, q);
  }
  for (const q of [
    'what is the difference between the busiest and least busy tech lead',
    'range of clients per tech lead',
  ]) {
    assert.match(ask(q).answer,
      /Workload spread per tech lead: most Yuki Tanabe \(4\), fewest Aisha Bello, Chris Petrakis and Marcus Whitfield \(1 each\), difference 3 clients\. Tech leads \(5\):/, q);
  }
  assert.match(ask('busiest vs least busy person').answer,
    /Workload spread per person overall: most Harpreet Gill, Lucia Fernandez and Yuki Tanabe \(4 each\), fewest Aisha Bello, Chris Petrakis, Kevin Nakamura, Marcus Whitfield and Tom Becker \(1 each\), difference 3 clients \(managed \+ tech-led combined\)\./);
  // Guards: average and single-direction paths unchanged.
  assert.match(ask('average clients per manager').answer,
    /Average clients per manager: 2\.5 \(10 clients across 4 managers, median 2\.5\)\./);
  assert.match(ask('least busy manager').answer,
    /Fewest clients: Kevin Nakamura and Tom Becker \(1 each\)\./);
});

test('210) ask single-site roster, maturity top/bottom-N slice, lowest/highest-N slice', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Single-site forms answered with the per-client sites roster
  // (no count) or a decision record, while multi-site and
  // "exactly 1 site" already answered direct.
  for (const q of [
    'how many clients have only one site',
    'single site clients kitne hain',
    'ek site wale clients kitne hain',
    'single-site clients',
    'which clients are single-site',
  ]) {
    assert.match(ask(q).answer,
      /Single-site clients \(7 of 10\): CL-001 · Rossi Fabrication 1 site; CL-002 · Alder Manufacturing 1 site; CL-003 · Rossi Foundation 1 site; CL-004 · Birchfieldline Hotel 1 site; CL-006 · Westbrook Wellness Clinic 1 site; CL-009 · Clearwaterline Chartered Accountants 1 site; CL-010 · Johansson Property Management 1 site\./, q);
  }
  // Top/bottom-N by maturity dropped the N: distribution or the
  // single extreme level answered. Tie at the cutoff is shown.
  for (const q of ['bottom 3 clients by maturity',
    'sabse kam maturity wale 3 clients']) {
    assert.match(ask(q).answer,
      /Bottom 3 clients by maturity \(4 shown: tie at the cutoff\): CL-003 · Rossi Foundation 1\/5; CL-002 · Alder Manufacturing 2\/5; CL-004 · Birchfieldline Hotel 2\/5; CL-009 · Clearwaterline Chartered Accountants 2\/5\./, q);
  }
  assert.match(ask('top 3 clients by maturity').answer,
    /Top 3 clients by maturity \(4 shown: tie at the cutoff\): CL-001 · Rossi Fabrication 4\/5; CL-005 · MacLeod & Lindgren Engineering 4\/5; CL-006 · Westbrook Wellness Clinic 4\/5; CL-008 · Juniper Machining 4\/5\./);
  // Lowest/highest beside the digit is the same footprint slice
  // as smallest/largest; before, only the edge headline answered.
  assert.match(ask('lowest 3 clients by users').answer,
    /Smallest 3 clients by users: CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2; CL-003 · Rossi Foundation 5\./);
  assert.match(ask('highest 3 clients by users').answer,
    /Top 3 clients by users: CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164; CL-005 · MacLeod & Lindgren Engineering 62\./);
  // Guards: multi-site, exactly-1, distribution and extreme
  // maturity paths unchanged.
  assert.match(ask('multi-site clients kitne hain').answer,
    /Multi-site clients \(3 of 10\): CL-007 · Ahmed Medical Clinic 5 sites; CL-008 · Juniper Machining 3 sites; CL-005 · MacLeod & Lindgren Engineering 2 sites\./);
  assert.match(ask('clients with exactly 1 site').answer,
    /Clients with exactly 1 site \(7 of 10\):/);
  assert.match(ask('clients by maturity').answer,
    /Clients by maturity: 4\/5 4 \(/);
  assert.match(ask('lowest maturity').answer,
    /Lowest maturity: 1\/5 \(1 of 10\): CL-003 · Rossi Foundation\./);
});

test('211) ask maturity score threshold, Hinglish sites threshold, site-roster metric total', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Score threshold filtered nobody: distribution, exact-score
  // roster, top-N slice or lowest level answered instead.
  for (const q of ['clients with maturity at least 3',
    'maturity 3 ya usse zyada wale clients kitne',
    'maturity kam se kam 3 wale clients',
    'clients with maturity more than 2']) {
    assert.match(ask(q).answer,
      /Clients with maturity (at least 3|more than 2)\/5 \(6 of 10\): CL-001 · Rossi Fabrication 4\/5; CL-005 · MacLeod & Lindgren Engineering 4\/5; CL-006 · Westbrook Wellness Clinic 4\/5; CL-008 · Juniper Machining 4\/5; CL-007 · Ahmed Medical Clinic 3\/5; CL-010 · Johansson Property Management 3\/5\./, q);
  }
  for (const q of ['how many clients have maturity below 3',
    'maturity at most 2 clients']) {
    assert.match(ask(q).answer,
      /Clients with maturity (below 3|at most 2)\/5 \(4 of 10\): CL-002 · Alder Manufacturing 2\/5; CL-004 · Birchfieldline Hotel 2\/5; CL-009 · Clearwaterline Chartered Accountants 2\/5; CL-003 · Rossi Foundation 1\/5\./, q);
  }
  assert.match(ask('maturity 4 se kam wale clients').answer,
    /Clients with maturity below 4\/5 \(6 of 10\): CL-007 · Ahmed Medical Clinic 3\/5;/);
  // Hinglish sites threshold: roster / most-sites answered.
  assert.match(ask('2 sites wale clients').answer,
    /Clients with exactly 2 sites \(1 of 10\): CL-005 · MacLeod & Lindgren Engineering 2 sites\./);
  assert.match(ask('2 se zyada sites wale clients').answer,
    /Clients with more than 2 sites \(2 of 10\): CL-007 · Ahmed Medical Clinic 5 sites; CL-008 · Juniper Machining 3 sites\./);
  // Metric beside a site roster states its total too.
  assert.match(ask('total devices of multi-site clients').answer,
    /Multi-site clients \(3 of 10\):.*Total devices across those 3 clients: 358 of 863 devices \(41\.5%\)\./);
  assert.match(ask('single-site clients ke total users').answer,
    /Single-site clients \(7 of 10\):.*Total users across those 7 clients: 314 of 565 users \(55\.6%\)\./);
  // Guards: group client-count threshold, distribution and
  // top-N slice keep their readings.
  assert.match(ask('maturity with more than 2 clients').answer,
    /Maturity scores with more than 2 clients \(2 of 4\)/);
  assert.match(ask('maturity 2 se zyada clients').answer,
    /Maturity scores with more than 2 clients \(2 of 4\)/);
  assert.match(ask('clients by maturity').answer,
    /Clients by maturity: 4\/5 4 \(/);
  assert.match(ask('top 3 clients by maturity').answer,
    /Top 3 clients by maturity \(4 shown: tie at the cutoff\)/);
});

test('212) ask tier number threshold, contract year threshold, joined year threshold', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Tier-number threshold filtered nobody: distribution,
  // exact-tier roster, or the group client-count threshold
  // answered instead ("at most 2 clients" read as tiers with
  // at most 2 clients).
  for (const q of ['clients with tier at least 2',
    'tier 2 ya usse upar wale clients',
    'tier kam se kam 2 wale clients']) {
    assert.match(ask(q).answer,
      /Clients with tier at least 2 \(9 of 10\): CL-006 · Westbrook Wellness Clinic Tier 4 \(Regulated Assurance\); CL-001 · Rossi Fabrication Tier 3 \(Advanced Care\); CL-009 · Clearwaterline Chartered Accountants Tier 3 \(Advanced Care\); CL-002 · Alder Manufacturing Tier 2 \(Complete Care\);/, q);
  }
  for (const q of ['tier at most 2 clients',
    'tier 3 se kam wale clients']) {
    assert.match(ask(q).answer,
      /Clients with tier (at most 2|below 3) \(7 of 10\): CL-002 · Alder Manufacturing Tier 2 \(Complete Care\);.*CL-003 · Rossi Foundation Tier 1 \(Foundation Care\)\./, q);
  }
  assert.match(ask('clients with tier more than 2').answer,
    /Clients with tier more than 2 \(3 of 10\): CL-006 · Westbrook Wellness Clinic Tier 4 \(Regulated Assurance\); CL-001 · Rossi Fabrication Tier 3 \(Advanced Care\); CL-009 · Clearwaterline Chartered Accountants Tier 3 \(Advanced Care\)\./);
  // Year threshold named the wrong year: the exact-year
  // roster answered and before/after was dropped.
  for (const q of ['contracts ending before 2028',
    '2028 se pehle expire hone wale contracts',
    'contracts expiring by 2027',
    'contracts expiring in or before 2027']) {
    assert.match(ask(q).answer,
      /Contracts expiring (before 2028|by 2027|in or before 2027) \(4 of 10\): CL-003 · Rossi Foundation 2027-05-13; CL-005 · MacLeod & Lindgren Engineering 2027-06-19; CL-008 · Juniper Machining 2027-09-24; CL-009 · Clearwaterline Chartered Accountants 2027-10-18\./, q);
  }
  assert.match(ask('contracts expiring after 2027').answer,
    /Contracts expiring after 2027 \(6 of 10\): CL-006 · Westbrook Wellness Clinic 2028-04-10; CL-001 · Rossi Fabrication 2028-06-27; CL-002 · Alder Manufacturing 2028-08-28; CL-004 · Birchfieldline Hotel 2028-10-17; CL-007 · Ahmed Medical Clinic 2029-04-12; CL-010 · Johansson Property Management 2029-08-27\./);
  for (const q of ['how many clients joined before 2024',
    '2024 se pehle joined clients']) {
    assert.match(ask(q).answer,
      /Clients joined before 2024 \(8 of 10\): CL-001 · Rossi Fabrication 2019-06-27; CL-009 · Clearwaterline Chartered Accountants 2019-10-18; CL-010 · Johansson Property Management 2020-08-27; CL-003 · Rossi Foundation 2021-05-13; CL-005 · MacLeod & Lindgren Engineering 2021-06-19; CL-008 · Juniper Machining 2021-09-24; CL-006 · Westbrook Wellness Clinic 2022-04-10; CL-007 · Ahmed Medical Clinic 2023-04-12\./, q);
  }
  assert.match(ask('clients joined after 2024').answer,
    /Clients joined after 2024 \(0 of 10\): none\./);
  assert.match(ask('clients joined since 2025').answer,
    /Clients joined since 2025 \(0 of 10\): none\./);
  // Guards: group client-count threshold, exact tier,
  // exact-year expiry and joined rosters keep their readings.
  assert.match(ask('tiers with more than 2 clients').answer,
    /Tiers with more than 2 clients \(1 of 4\)/);
  assert.match(ask('tier 2 clients').answer,
    /Tier 2 \(Complete Care\) clients \(6 of 10\):/);
  assert.match(ask('contracts expiring in 2027').answer,
    /Contracts expiring in 2027 \(4 of 10\):/);
  assert.match(ask('clients joined in 2024').answer,
    /Clients joined in 2024 \(2 of 10\):/);
});

test('213) ask contract expiry/joined window, contract duration threshold, ratio and per-site thresholds', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Expiry window was dropped: full expiry list or earliest
  // expiry answered. QA: within 1 year of 2026-12-31 is the
  // four 2027 expiries; within 6 months only CL-003/CL-005.
  for (const q of ['contracts expiring within 1 year',
    'contracts expiring in the next 12 months',
    'which contracts expire within 365 days',
    'agla 1 saal mein expire hone wale contracts']) {
    assert.match(ask(q).answer,
      /Contracts expiring within (1 year|12 months|365 days) of 2026-12-31 \(4 of 10\): CL-003 · Rossi Foundation 2027-05-13; CL-005 · MacLeod & Lindgren Engineering 2027-06-19; CL-008 · Juniper Machining 2027-09-24; CL-009 · Clearwaterline Chartered Accountants 2027-10-18\./, q);
  }
  assert.match(ask('contracts expiring in next 6 months').answer,
    /Contracts expiring within 6 months of 2026-12-31 \(2 of 10\): CL-003 · Rossi Foundation 2027-05-13; CL-005 · MacLeod & Lindgren Engineering 2027-06-19\./);
  // Joined window was dropped: most-recently-joined answered.
  assert.match(ask('clients joined in the last 2 years').answer,
    /Clients joined in the last 2 years \(0 of 10\): none\./);
  for (const q of ['clients joined in the last 3 years',
    'pichle 3 saal mein joined clients']) {
    assert.match(ask(q).answer,
      /Clients joined in the last 3 years \(2 of 10\): CL-002 · Alder Manufacturing 2024-08-28; CL-004 · Birchfieldline Hotel 2024-10-17\./, q);
  }
  // Duration threshold was dropped. Calendar anniversaries:
  // longer than 7 / at least 8 years = CL-001 9y, CL-010 9y,
  // CL-009 8y; shorter than 6 years = only the two 4y
  // contracts (the five 6y contracts never split on leap days).
  for (const q of ['clients with contract longer than 7 years',
    '7 saal se lamba contract wale clients']) {
    assert.match(ask(q).answer,
      /Clients with contract longer than 7 years \(3 of 10\): CL-001 · Rossi Fabrication 9 years \(2019-06-27 to 2028-06-27\); CL-010 · Johansson Property Management 9 years \(2020-08-27 to 2029-08-27\); CL-009 · Clearwaterline Chartered Accountants 8 years \(2019-10-18 to 2027-10-18\)\./, q);
  }
  assert.match(ask('contract duration at least 8 years clients').answer,
    /Clients with contract at least 8 years \(3 of 10\):/);
  assert.match(ask('clients whose contract is shorter than 6 years').answer,
    /Clients with contract shorter than 6 years \(2 of 10\): CL-002 · Alder Manufacturing 4 years \(2024-08-28 to 2028-08-28\); CL-004 · Birchfieldline Hotel 4 years \(2024-10-17 to 2028-10-17\)\./);
  assert.match(ask('clients with exactly 6 years contract').answer,
    /Clients with contract exactly 6 years \(5 of 10\):/);
  // Ratio threshold was dropped (average + whole list), and
  // the decimal forms were hijacked: "at least 1.5 clients"
  // read as bottom-5, Hinglish "1.5 se zyada devices" as
  // more-than-5-devices scope. QA: at least / more than 1.5
  // devices per user = 5 clients (CL-009 at 1.49 stays out);
  // more than 2 = none (CL-008/CL-010 are exactly 2.00).
  for (const q of ['clients with more than 1.5 devices per user',
    '1.5 se zyada devices per user wale clients']) {
    assert.match(ask(q).answer,
      /Clients with more than 1\.5 devices per user \(5 of 10\): CL-008 · Juniper Machining 2\.00 .*CL-006 · Westbrook Wellness Clinic 1\.55/, q);
  }
  assert.match(ask('devices per user at least 1.5 clients').answer,
    /Clients with at least 1\.5 devices per user \(5 of 10\):/);
  assert.match(ask('clients with more than 2 devices per user').answer,
    /Clients with more than 2 devices per user \(0 of 10\): none\./);
  // Per-site threshold was dropped: whole list answered.
  // QA: users per site more than 50 = only CL-002 (164.00).
  for (const q of ['users per site more than 50 clients',
    'clients with more than 50 users per site']) {
    assert.match(ask(q).answer,
      /Users per site more than 50 \(1 of 10\): CL-002 · Alder Manufacturing 164\.00 \(164 users \/ 1 sites\)\./, q);
  }
  // Guards: superlatives, exact year, relative year, bare
  // ratio/per-site lists and scoped thresholds keep readings.
  assert.match(ask('longest contract').answer,
    /Longest contract duration: CL-001 · Rossi Fabrication/);
  assert.match(ask('contracts expiring in 2027').answer,
    /Contracts expiring in 2027 \(4 of 10\):/);
  assert.match(ask('next year contracts expiring').answer,
    /Contracts expiring in 2027 \(4 of 10\):/);
  assert.match(ask('average devices per user').answer,
    /Average devices per user: 1\.53 \(863 devices \/ 565 users across 10 clients\)/);
  assert.match(ask('most devices per user among clients with more than 50 users').answer,
    /Most devices per user \(clients with more than 50 users\): CL-002 · Alder Manufacturing \(1\.68 devices per user/);
  assert.match(ask('users per site').answer,
    /Users per site: CL-002 · Alder Manufacturing 164\.00/);
  assert.match(ask('bottom 2 clients by devices').answer,
    /Bottom 2 by devices: CL-008 · Juniper Machining 4 devices/);
  // Device-user gap threshold was dropped (plain devices
  // threshold or node text answered). QA gaps: CL-002 112,
  // CL-007 85, CL-006 22, CL-005 20, CL-004/CL-009 19,
  // CL-001 15, CL-003/CL-008/CL-010 2.
  for (const q of ['which clients have more than 50 extra devices than users',
    '50 se zyada extra devices wale clients']) {
    assert.match(ask(q).answer,
      /Clients with a device-user gap more than 50 \(2 of 10\): CL-002 · Alder Manufacturing gap 112 \(276 devices, 164 users\); CL-007 · Ahmed Medical Clinic gap 85 \(272 devices, 187 users\)\./, q);
  }
  assert.match(ask('clients where devices exceed users by at least 100').answer,
    /Clients with a device-user gap at least 100 \(1 of 10\): CL-002 · Alder Manufacturing gap 112/);
  assert.match(ask('device user gap below 20').answer,
    /Clients with a device-user gap below 20 \(6 of 10\): CL-004 · Birchfieldline Hotel gap 19 .*CL-010 · Johansson Property Management gap 2 \(4 devices, 2 users\)\./);
  // Maturity/tier between-ranges were dropped (whole
  // distribution answered). QA: maturity 3-4 = 6 clients,
  // tier 2-3 = 8 (CL-003 tier 1, CL-006 tier 4 out).
  for (const q of ['clients with maturity between 3 and 4',
    'maturity 3 se 4 ke beech wale clients']) {
    assert.match(ask(q).answer,
      /Clients with maturity between 3\/5 and 4\/5 \(6 of 10\): CL-001 · Rossi Fabrication 4\/5; .*CL-010 · Johansson Property Management 3\/5\./, q);
  }
  assert.match(ask('clients with maturity score between 2 and 3').answer,
    /Clients with maturity between 2\/5 and 3\/5 \(5 of 10\):/);
  for (const q of ['clients with tier between 2 and 3',
    'tier 2 se 3 ke beech wale clients']) {
    assert.match(ask(q).answer,
      /Clients with tier between 2 and 3 \(8 of 10\): CL-001 · Rossi Fabrication Tier 3 \(Advanced Care\); .*CL-010 · Johansson Property Management Tier 2 \(Complete Care\)\./, q);
  }
  assert.match(ask('tier 1 se 2 ke beech wale clients').answer,
    /Clients with tier between 1 and 2 \(7 of 10\):/);
  // Guards: distributions and thresholds keep readings.
  assert.match(ask('how many clients are in each tier').answer,
    /Clients by tier: Tier 1/);
  assert.match(ask('clients with tier at least 3').answer,
    /Clients with tier at least 3 \(3 of 10\):/);
  assert.match(ask('clients with maturity at least 4').answer,
    /Clients with maturity at least 4\/5 \(4 of 10\):/);
});

test('214) ask sites between-range and bare users/devices exceed direction', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Sites between-range was dropped (whole roster answered)
  // and Hinglish "2 se 5 sites wale" was hijacked to exactly
  // 5. QA: sites CL-007 5, CL-008 3, CL-005 2, rest 1, so
  // 2-5 = 3 clients, 1-2 = 8, 6-9 = none.
  for (const q of ['clients with sites between 2 and 5',
    'sites between 2 and 5 clients',
    'clients with between 2 and 5 sites',
    '2 se 5 sites wale clients',
    '2-5 sites clients']) {
    assert.match(ask(q).answer,
      /Clients with sites between 2 and 5 \(3 of 10\): CL-007 · Ahmed Medical Clinic 5 sites; CL-008 · Juniper Machining 3 sites; CL-005 · MacLeod & Lindgren Engineering 2 sites\./, q);
  }
  assert.match(ask('clients with sites between 1 and 2').answer,
    /Clients with sites between 1 and 2 \(8 of 10\): CL-005 · MacLeod & Lindgren Engineering 2 sites;/);
  assert.match(ask('sites between 6 and 9 clients').answer,
    /Clients with sites between 6 and 9 \(0 of 10\): none\./);
  // Bare exceed direction was dropped: most-devices headline
  // answered a users-over-devices ask. QA: every client has
  // more devices than users, so users-lead is none.
  assert.match(ask('clients where users exceed devices').answer,
    /Clients with more users than devices \(0 of 10\): none\./);
  assert.match(ask('devices outnumber users clients').answer,
    /Clients with more devices than users \(10 of 10\): CL-002 · Alder Manufacturing \(164 users, 276 devices\);/);
  // Guards: exact/threshold/roster/group/gap forms keep readings.
  assert.match(ask('clients with exactly 1 site').answer,
    /Clients with exactly 1 site \(7 of 10\):/);
  assert.match(ask('2 sites wale clients').answer,
    /Clients with exactly 2 sites \(1 of 10\): CL-005/);
  assert.match(ask('sites per client').answer,
    /Sites per client: 17 sites across 10 clients:/);
  assert.match(ask('which tier has the most sites').answer,
    /Most sites per tier: Tier 2 \(Complete Care\) \(13 sites total\)/);
  assert.match(ask('devices exceed users by at least 100').answer,
    /Clients with a device-user gap at least 100 \(1 of 10\): CL-002/);
});

test('215) ask equal users/devices roster and metric-middle thresholds', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Equal-count asks answered with industry cards / devices
  // roster. QA: no client has users == devices (0 of 10);
  // closest gap is 2 (CL-003, CL-008, CL-010).
  for (const q of ['clients with equal users and devices',
    'clients where users equal devices',
    'same number of users and devices',
    'users aur devices barabar wale clients']) {
    assert.match(ask(q).answer,
      /Clients with equal users and devices \(0 of 10\): none\. Closest to equal: CL-003 · Rossi Foundation \(5 users, 7 devices, gap 2\); CL-008 · Juniper Machining \(2 users, 4 devices, gap 2\); CL-010 · Johansson Property Management \(2 users, 4 devices, gap 2\)\./, q);
  }
  // Metric-in-the-middle thresholds ("more users than 100")
  // dropped the number and answered the whole roster.
  // QA: users>100 = CL-007 187, CL-002 164; users<40 = 5
  // (CL-006 at exactly 40 excluded); devices>100 = CL-002
  // 276, CL-007 272; devices<60 = 5; sites>2 = CL-007 5,
  // CL-008 3; sites<2 = 7 (CL-005 at exactly 2 excluded).
  assert.match(ask('more users than 100').answer,
    /Clients with more than 100 users \(2 of 10\): CL-007 · Ahmed Medical Clinic 187; CL-002 · Alder Manufacturing 164\./);
  assert.match(ask('fewer users than 40').answer,
    /Clients with fewer than 40 users \(5 of 10\): CL-009 · Clearwaterline Chartered Accountants 39; CL-001 · Rossi Fabrication 21; CL-003 · Rossi Foundation 5; CL-008 · Juniper Machining 2; CL-010 · Johansson Property Management 2\./);
  assert.match(ask('more devices than 100').answer,
    /Clients with more than 100 devices \(2 of 10\): CL-002 · Alder Manufacturing 276; CL-007 · Ahmed Medical Clinic 272\./);
  assert.match(ask('fewer devices than 60').answer,
    /Clients with fewer than 60 devices \(5 of 10\): CL-009 · Clearwaterline Chartered Accountants 58;/);
  assert.match(ask('more sites than 2').answer,
    /Clients with more than 2 sites \(2 of 10\): CL-007 · Ahmed Medical Clinic 5 sites; CL-008 · Juniper Machining 3 sites\./);
  assert.match(ask('fewer sites than 2').answer,
    /Clients with fewer than 2 sites \(7 of 10\): CL-001 · Rossi Fabrication 1 sites;/);
  // Guards: metric-vs-metric and plain threshold forms keep
  // their readings.
  assert.match(ask('which clients have more devices than users').answer,
    /more devices than users \(10 of 10\)/);
  assert.match(ask('clients with more than 100 users').answer,
    /Clients with more than 100 users \(2 of 10\):/);
  assert.match(ask('devices exceed users by at least 100').answer,
    /Clients with a device-user gap at least 100 \(1 of 10\): CL-002/);
});

test('216) ask tier both-metrics + share of total users, median maturity above/below roster', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // Both metrics named: users total was dropped (only devices
  // stated), and "share of total users" answered the unlabeled
  // client-count share (60% for Tier 2, not 81.4% of users).
  assert.match(
    ask('how many users and devices per service tier, and what share of total users is each tier').answer,
    /Tier 1 \(Foundation Care\) 1, 0\.9% of total users, 5 users, 7 devices \(CL-003 · Rossi Foundation\); Tier 2 \(Complete Care\) 6, 81\.4% of total users, 460 users, 700 devices/);
  assert.match(
    ask('users and devices by tier, share of total devices').answer,
    /Tier 2 \(Complete Care\) 6, 81\.1% of total devices, 460 users, 700 devices/);
  // Guards: single-metric and plain share forms keep readings.
  assert.match(ask('clients by tier, share').answer,
    /Tier 2 \(Complete Care\) 6, 60%/);
  assert.match(ask('devices by tier').answer,
    /Tier 2 \(Complete Care\) 6, 700 devices/);

  // Median maturity dropped the above/below roster asked for.
  assert.match(
    ask('what is the median maturity score, and which clients are above the median').answer,
    /Median maturity: 3\/5 across 10 clients \(average 2\.9\/5\)\. Clients above the median \(4\): CL-001 · Rossi Fabrication 4\/5; CL-005 · MacLeod & Lindgren Engineering 4\/5; CL-006 · Westbrook Wellness Clinic 4\/5; CL-008 · Juniper Machining 4\/5\./);
  assert.match(
    ask('median maturity, clients below the median').answer,
    /Clients below the median \(4\): CL-002 · Alder Manufacturing 2\/5; CL-003 · Rossi Foundation 1\/5; CL-004 · Birchfieldline Hotel 2\/5; CL-009 · Clearwaterline Chartered Accountants 2\/5\./);
  // Guard: bare median keeps its short reading.
  assert.match(ask('median maturity').answer,
    /^Median maturity: 3\/5 across 10 clients \(average 2\.9\/5\)\.$/);
});

test('217) ask maturity by tier + above/below/at average and at median roster', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA: tier maturity averages T1 1, T2 3, T3 3, T4 4;
  // medians T1 1, T2 3, T3 3, T4 4. Before, only client
  // counts answered and the maturity figure was dropped.
  assert.match(ask('average maturity by tier').answer,
    /Tier 1 \(Foundation Care\) 1, average maturity 1\/5 \(CL-003 · Rossi Foundation\); Tier 2 \(Complete Care\) 6, average maturity 3\/5/);
  assert.match(ask('median maturity per tier').answer,
    /Tier 3 \(Advanced Care\) 2, median maturity 3\/5/);
  assert.match(ask('which tier has the highest average maturity').answer,
    /^Highest average maturity by tier: Tier 4 \(Regulated Assurance\) \(4\/5 across 1 client\)\. Clients by tier:/);
  assert.match(ask('which tier has the lowest average maturity').answer,
    /^Lowest average maturity by tier: Tier 1 \(Foundation Care\) \(1\/5 across 1 client\)\./);
  // Guards: plain tier distribution and metric forms keep readings.
  assert.match(ask('clients by tier').answer,
    /Tier 2 \(Complete Care\) 6 \(CL-002/);
  assert.match(ask('average users per client by tier').answer,
    /Tier 2 \(Complete Care\) 6, 460 users, average 76\.7 users per client/);

  // Average/median side rosters were dropped before.
  assert.match(ask('which clients are above the average maturity').answer,
    /Average maturity: 2\.9\/5 across 10 clients\. Clients above the average \(6\): CL-001 · Rossi Fabrication 4\/5;/);
  assert.match(ask('how many clients are below average maturity').answer,
    /Clients below the average \(4\): CL-002 · Alder Manufacturing 2\/5; CL-003 · Rossi Foundation 1\/5;/);
  assert.match(ask('clients at average maturity').answer,
    /Clients at the average \(0\): none\./);
  assert.match(ask('which clients are at the median maturity').answer,
    /Median maturity: 3\/5 across 10 clients \(average 2\.9\/5\)\. Clients at the median \(2\): CL-007 · Ahmed Medical Clinic 3\/5; CL-010 · Johansson Property Management 3\/5\./);
  // Guards: bare average/median keep short readings.
  assert.match(ask('average maturity').answer,
    /^Average maturity: 2\.9\/5 across 10 clients\.$/);
  assert.match(ask('median maturity').answer,
    /^Median maturity: 3\/5 across 10 clients \(average 2\.9\/5\)\.$/);
});

test('218) ask maturity by region/status + at median/average metric roster', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: region maturity averages Seattle 4,
  // Calgary 2, Portland 1, Fraser Valley 4, Metro Vancouver 3;
  // status averages Active and steady 3.25, Legacy 1, At-risk 2.
  // Before, only the fleet average/median answered.
  assert.match(ask('average maturity by region').answer,
    /Seattle, WA 1, average maturity 4\/5 \(CL-001 · Rossi Fabrication\); Calgary, AB 2, average maturity 2\/5/);
  assert.match(ask('average maturity by region').answer,
    /Metro Vancouver, BC 4, average maturity 3\/5/);
  assert.match(ask('median maturity by status').answer,
    /Active and steady 8, median maturity 3\.5\/5/);
  assert.match(ask('which region has highest average maturity').answer,
    /^Highest average maturity by region: Seattle, WA and Fraser Valley, BC \(4\/5 each\)\. Clients by region:/);
  assert.match(ask('which status has lowest average maturity').answer,
    /^Lowest average maturity by status: Legacy contract \(1\/5 across 1 client\)\. Clients by status:/);
  // Guards: bare average/median keep short readings.
  assert.match(ask('average maturity').answer,
    /^Average maturity: 2\.9\/5 across 10 clients\.$/);

  // At-benchmark rosters were dropped before (only the figure
  // + full roster answered). QA: median users 39.5 and average
  // devices 86.3 have nobody exactly at them; median sites 1
  // holds the seven single-site clients.
  assert.match(ask('which clients are at the median in users').answer,
    /Clients at the median in users \(0 of 10, median 39\.5 users per client\): none\./);
  assert.match(ask('which clients are at average devices').answer,
    /Clients at the average in devices \(0 of 10, average 86\.3 devices per client\): none\./);
  assert.match(ask('which clients are at median sites').answer,
    /Clients at the median in sites among those 10 \(7 of 10, median 1 sites per client\): CL-001 · Rossi Fabrication 1;/);
  // Guards: above/below benchmark forms keep readings.
  assert.match(ask('which clients have more users than the average?').answer,
    /Clients above average in users \(3 of 10, average 56\.5 users per client\): CL-007 · Ahmed Medical Clinic 187;/);
  assert.match(ask('clients with sites above the median').answer,
    /Clients above the median in sites among those 10 \(3 of 10, median 1 sites per client\): CL-007 · Ahmed Medical Clinic 5;/);
});

test('219) ask maturity by manager/tech lead grouping', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: manager averages Lucia 3.25 (4),
  // Harpreet 2.75 (4), Tom 3 (1), Kevin 2 (1); tech-lead
  // medians Yuki 4, Emily 3, Marcus 2, Aisha 2, Chris 3.
  // Before, only the fleet average/median answered.
  assert.match(ask('average maturity by manager').answer,
    /Lucia Fernandez 4, average maturity 3\.25\/5/);
  assert.match(ask('average maturity by manager').answer,
    /Harpreet Gill 4, average maturity 2\.75\/5/);
  assert.match(ask('which manager has the highest average maturity').answer,
    /^Highest average maturity by manager: Lucia Fernandez \(3\.25\/5 across 4 clients\)\. Clients by manager:/);
  assert.match(ask('median maturity by tech lead').answer,
    /Yuki Tanabe 4, median maturity 4\/5/);
  assert.match(ask('which tech lead has the lowest median maturity').answer,
    /^Lowest median maturity by tech lead: Marcus Whitfield and Aisha Bello \(2\/5 each\)\. Clients by tech lead:/);
  // Scoped grouping keeps the scope.
  assert.match(ask('average maturity by manager in BC').answer,
    /^Clients by manager \(in BC\): Lucia Fernandez 2, average maturity 4\/5/);
  // Guards: person scope and bare average keep readings.
  assert.match(ask('average maturity of clients managed by Lucia').answer,
    /^Average maturity \(Lucia Fernandez manages\): 3\.25\/5 across 4 clients\.$/);
  assert.match(ask('average maturity').answer,
    /^Average maturity: 2\.9\/5 across 10 clients\.$/);
});

test('220) ask maturity by industry/stack grouping', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-search-ask-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadGraph();
  const ask = (q) => askSyntheticRecords({ graph, stateFile, q, windowDays: 30, asOf: '2026-12-31' });

  // QA from graph.json: industry averages Manufacturing 3.33
  // (3), Healthcare 3.5 (2), Engineering 4 (1), Nonprofit 1
  // (1); stack averages DR-ARCH-03 4 (2), DR-ARCH-02 3.33
  // (3), DR-ARCH-08 1.5 (2). Before, only the fleet
  // average/median answered and grouping was dropped.
  assert.match(ask('average maturity by industry').answer,
    /Manufacturing and distribution 3, average maturity 3\.33\/5/);
  assert.match(ask('average maturity by industry').answer,
    /Healthcare and dental 2, average maturity 3\.5\/5/);
  assert.match(ask('median maturity by industry').answer,
    /Manufacturing and distribution 3, median maturity 4\/5/);
  assert.match(ask('which industry has the highest average maturity').answer,
    /^Highest average maturity by industry: Engineering and architecture \(4\/5 across 1 client\)\. Clients by industry:/);
  assert.match(ask('which industry has the lowest average maturity').answer,
    /^Lowest average maturity by industry: Nonprofit \(1\/5 across 1 client\)\. Clients by industry:/);
  assert.match(ask('average maturity by tech stack').answer,
    /Decision Record DR-ARCH-03: Lean Essentials 2, average maturity 4\/5/);
  assert.match(ask('median maturity by stack').answer,
    /Decision Record DR-ARCH-08: Legacy Mixed 2, median maturity 1\.5\/5/);
  assert.match(ask('which stack has the lowest median maturity').answer,
    /^Lowest median maturity by stack: Decision Record DR-ARCH-08: Legacy Mixed \(1\.5\/5 across 2 clients\)\. Clients by stack:/);
  // Hinglish wise forms ride the same grouping.
  assert.match(ask('industry wise average maturity').answer,
    /Clients by industry: Manufacturing and distribution 3, average maturity 3\.33\/5/);
  // Guards: bare average and manager grouping keep readings.
  assert.match(ask('average maturity').answer,
    /^Average maturity: 2\.9\/5 across 10 clients\.$/);
  assert.match(ask('average maturity by manager').answer,
    /Lucia Fernandez 4, average maturity 3\.25\/5/);
});
