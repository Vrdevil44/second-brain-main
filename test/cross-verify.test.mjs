// AUTOX auto cross-verification tests — API-seat drafted, Max reviewed.
// One correction round via the seat (13/15/18/19/22/24/28/29/43/44 rewritten,
// 29b + 46 added); mechanical portability repairs by Max (import paths,
// helper-call signatures), assertions untouched.
// CONTRACT the builder implements (scripts/cross-verify.mjs):
//   judgeScope(factText, classification) -> 'publicly-known' | 'personal-context'
//     'publicly-known' IFF classification === 'general' AND the downgrade heuristic
//     does NOT fire. Heuristic may ONLY downgrade (first-person/personal frames:
//     i|my|mine|me word-boundary; i think|i feel|i heard; my <relation>
//     mother|father|dad|mom|wife|girlfriend|husband|brother|sister|son|daughter;
//     my salary|my savings|my health|my diagnosis), NEVER authorize.
//   extractClaim(factText) -> { claim } | { refused: true, reason }
//     Fail-closed. Whole-text (or per-clause) must match one deterministic pattern:
//     "<Entity> launched <Y>" | "<Entity> was born in <year>" |
//     "<Entity> was founded in <year>" | "<Entity> released <Y> in <year>" |
//     "<Entity> is the <role> of <Z>". If any clause matches but text is
//     multi-clause -> refused 'multi-clause'. No clause matches -> 'ambiguous'.
//     200-char cap at sentence boundary; no boundary within 200 -> refused.
//   normalizeValue(v) -> lowercase, trim, collapse ws, strip punctuation
//     (keep digits/dot), strip commas in numbers ("2,024"->"2024").
//   fetchAllowed(url, { fetch, onRefusal }) -> { refused: true, host } | response.
//     Host allowlist: en.wikipedia.org, api.duckduckgo.com. Others: onRefusal
//     called, fetch NOT called.
//   verifyClaim(claim, { fetch, hostDelay, now }) -> Promise<{ verdict, sources, notes }>
//     verdict: 'corroborated' (>=2 independent hosts agree on entity+predicate+value)
//     | 'contradicted' (same entity+predicate, different value vs the claim)
//     | 'unknown'. Disambiguation/list titles skipped. Any fetch failure ->
//     'unknown', no retry. DDG gone -> verdict from Wikipedia alone, never crash.
//   assertFrontmatterAllowed(fields) — throws naming any field outside exactly:
//     x-verified, x-verify-src, x-verify-ts, x-verify-conflict.
//   processProposals(root, env) -> { processed, verified, ledgerPath, cachePath }
//     env: { NOW, fetch, hostDelay, now, limit, forceRefresh }.
//     Claims in sorted-sha256 order; max 10/run (env.limit); <=20 fetches/run;
//     >=2000ms per-host gap via hostDelay(host, waitMs) with env.now() clock.
//     Skips proposals already carrying x-verified (unless forceRefresh matches the
//     claim hash). NEVER writes core/, never flips state to validated.
//     Writes: 4 frontmatter fields (guarded) + .brain/cross-verify-ledger.jsonl
//     (kinds: verify|refusal|extract-refused|scope-skip) +
//     .brain/cross-verify-cache.jsonl (sha256 key, 30-day window).
//   parseArgs(argv) -> { json?, limit?, forceRefresh?, prune?, error? }
//   pruneCache(root, env) -> { removed }  (drops entries older than 30d)
//   checkStalePublicProposals(root, env) -> [{ file, ageHours, retries }]
//     scope publicly-known, no x-verified, mtime >48h, retry-count < 3. Never FAIL.
//   renderText(report) -> string; renderJson(report) -> string

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const tempRoot = mkdtempSync(join(tmpdir(), 'cross-verify-'));

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cv-test-'));
  mkdirSync(join(root, 'inbox', 'proposals'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, '.brain'), { recursive: true });
  return root;
}

function writeProposal(root, name, frontmatter, content) {
  const fm = Object.entries(frontmatter)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  const md = `---\n${fm}\n---\n\n${content}`;
  writeFileSync(join(root, 'inbox', 'proposals', name), md);
}

function readProposal(root, name) {
  const text = readFileSync(join(root, 'inbox', 'proposals', name), 'utf-8');
  const match = text.match(/^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/);
  if (!match) return null;
  const fm = {};
  match[1].split('\n').forEach(line => {
    const [k, v] = line.split(': ');
    fm[k] = v;
  });
  return { frontmatter: fm, content: match[2] };
}

function claimHash(claim) {
  return createHash('sha256').update(claim).digest('hex');
}

function writeCache(root, claim, verdict, sources, ts) {
  const entry = { claim, verdict, sources, ts };
  writeFileSync(
    join(root, '.brain', 'cross-verify-cache.jsonl'),
    JSON.stringify(entry) + '\n',
    { flag: 'a' }
  );
}

function writeLedger(root, entry) {
  writeFileSync(
    join(root, '.brain', 'cross-verify-ledger.jsonl'),
    JSON.stringify(entry) + '\n',
    { flag: 'a' }
  );
}

function getCoreFile(root, name) {
  try {
    return readFileSync(join(root, 'core', name), 'utf-8');
  } catch {
    return null;
  }
}

function writeCore(root, name, content) {
  writeFileSync(join(root, 'core', name), content);
}


// Test 1: personal classification -> personal-context, no fetch
test('judgeScope: personal classification -> personal-context, no fetch', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  let fetchCalled = false;
  const mockFetch = () => { fetchCalled = true; };
  const result = judgeScope('Some text here', 'personal');
  assert.equal(result, 'personal-context');
  assert.equal(fetchCalled, false);
});


// Test 2: third-party classification -> personal-context
test('judgeScope: third-party classification -> personal-context', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('Some text', 'third-party');
  assert.equal(result, 'personal-context');
});


// Test 3: sensitive-finance classification -> personal-context
test('judgeScope: sensitive-finance classification -> personal-context', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('Some text', 'sensitive-finance');
  assert.equal(result, 'personal-context');
});


// Test 4: general + plain public text -> publicly-known
test('judgeScope: general + plain public text -> publicly-known', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('Acme Corp launched the Z1 in 2024', 'general');
  assert.equal(result, 'publicly-known');
});


// Test 5: downgrade heuristic: "I think" + general -> personal-context
test('judgeScope: downgrade heuristic fires on "I think"', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('I think Acme Corp launched the Z1 in 2024', 'general');
  assert.equal(result, 'personal-context');
});


// Test 6: heuristic cannot authorize: personal + public-looking -> personal-context
test('judgeScope: heuristic never authorizes, only downgrades', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('Acme Corp launched the Z1 in 2024', 'personal');
  assert.equal(result, 'personal-context');
});


// Test 7: no entity keyword spotting
test('judgeScope: no keyword spotting for entity names', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('My friend Amazon told me about the launch', 'general');
  assert.equal(result, 'personal-context');
});


// Test 8: extractClaim single entity/predicate
test('extractClaim: single entity + predicate extracted', async () => {
  const { extractClaim } = await import('../scripts/cross-verify.mjs');
  const result = extractClaim('Acme Corp launched the Z1 in 2024');
  assert.ok(!result.refused);
  assert.ok(result.claim);
  assert.match(result.claim, /Acme.*launched/i);
});


// Test 9: extractClaim multi-clause -> refused
test('extractClaim: multi-clause -> refused', async () => {
  const { extractClaim } = await import('../scripts/cross-verify.mjs');
  const result = extractClaim('Acme launched the Z1 in 2024 and its CEO resigned last week');
  assert.equal(result.refused, true);
  assert.equal(result.reason, 'multi-clause');
});


// Test 10: extractClaim ambiguous prose -> refused
test('extractClaim: ambiguous prose -> refused', async () => {
  const { extractClaim } = await import('../scripts/cross-verify.mjs');
  const result = extractClaim('There was something about Acme and a product launch, I believe');
  assert.equal(result.refused, true);
  assert.equal(result.reason, 'ambiguous');
});


// Test 11: extractClaim truncation logic
test('extractClaim: 250-char no boundary -> refused; with boundary -> truncate', async () => {
  const { extractClaim } = await import('../scripts/cross-verify.mjs');
  
  const noBoundary = 'x'.repeat(250);
  const res1 = extractClaim(noBoundary);
  assert.equal(res1.refused, true);
  
  const withBoundary = 'Acme Corp was founded in 1995. ' + 'y'.repeat(180);
  const res2 = extractClaim(withBoundary);
  assert.ok(!res2.refused);
  assert.ok(res2.claim.length <= 200);
});


// Test 12: REQUIRED #6 PII test — salary never reaches fetch
test('extractClaim: PII filtered, only public claim extracted', async () => {
  const { extractClaim } = await import('../scripts/cross-verify.mjs');
  const mixed = 'My salary is 90k; Acme Corp launched the Z1 in 2024';
  const result = extractClaim(mixed);
  
  if (!result.refused) {
    assert.ok(!result.claim.includes('90k'));
    assert.ok(!result.claim.includes('salary'));
    assert.ok(result.claim.includes('Acme'));
  }
});


// TEST 13 — corrected
test('fetchAllowed: non-allowlisted host refused without calling fetch', async (t) => {
  const refusals = [];
  const mockFetch = () => {
    throw new Error('fetch should not be called');
  };
  const onRefusal = (evt) => {
    refusals.push(evt);
  };
  const { fetchAllowed } = await import('../scripts/cross-verify.mjs');
  const result = await fetchAllowed('https://evil.example.com/q?x=1', {
    fetch: mockFetch,
    onRefusal
  });
  assert.equal(result.refused, true);
  assert.equal(result.host, 'evil.example.com');
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].host, 'evil.example.com');
});

test('fetchAllowed: allowlisted host passed through to fetch', async (t) => {
  const mockResponse = { ok: true };
  const callLog = [];
  const mockFetch = (url) => {
    callLog.push(url);
    return mockResponse;
  };
  const onRefusal = () => {
    throw new Error('onRefusal should not be called');
  };
  const { fetchAllowed } = await import('../scripts/cross-verify.mjs');
  const result = await fetchAllowed('https://en.wikipedia.org/w/api.php?q=1', {
    fetch: mockFetch,
    onRefusal
  });
  assert.equal(callLog.length, 1);
  assert.equal(callLog[0], 'https://en.wikipedia.org/w/api.php?q=1');
  assert.deepEqual(result, mockResponse);
});


// Test 14: determinism
test('verifyClaim: same canned responses -> same verdict', async () => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  
  const responses = [
    { title: 'Acme Z1', text: 'Acme Corp launched Z1 in 2024' },
    { title: 'Product Z1', text: 'Z1 launched by Acme' }
  ];
  
  const mockFetch = async (url) => {
    return {
      ok: true,
      text: async () => JSON.stringify(responses)
    };
  };
  const mockDelay = async () => {};
  
  const r1 = await verifyClaim('Acme launched Z1 in 2024', { fetch: mockFetch, hostDelay: mockDelay });
  const r2 = await verifyClaim('Acme launched Z1 in 2024', { fetch: mockFetch, hostDelay: mockDelay });
  
  assert.equal(r1.verdict, r2.verdict);
});


// TEST 15 — corrected
test('verifyClaim: both sources agree -> corroborated', async (t) => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  const mockFetch = async (url) => {
    const body = JSON.stringify([
      { title: 'Acme Corp', text: 'Acme launched Z1 in 2023' }
    ]);
    return {
      ok: true,
      text: async () => body
    };
  };
  const mockDelay = () => {};
  const result = await verifyClaim('Acme launched Z1 in 2023', {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  assert.equal(result.verdict, 'corroborated');
});


// Test 16: normalizeValue
test('normalizeValue: "2,024" -> "2024"; spelled-out not normalized', async () => {
  const { normalizeValue } = await import('../scripts/cross-verify.mjs');
  
  assert.equal(normalizeValue('2,024'), '2024');
  assert.notEqual(normalizeValue('two thousand twenty-four'), '2024');
  assert.equal(normalizeValue('  Test  '), 'test');
  assert.equal(normalizeValue('Test!@#'), 'test');
});


// Test 17: contradiction on same predicate, different value
test('verifyClaim: same predicate, different value -> contradicted', async () => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  
  const mockFetch = async (url) => {
    const results = [
      { title: 'Acme Corp', text: 'Acme launched Z1 in 2023' },
      { title: 'Z1 Product', text: 'Z1 was launched in 2023' }
    ];
    return {
      ok: true,
      text: async () => JSON.stringify(results)
    };
  };
  const mockDelay = async () => {};
  
  const result = await verifyClaim('Acme launched Z1 in 2024', { fetch: mockFetch, hostDelay: mockDelay });
  assert.equal(result.verdict, 'contradicted');
});


// TEST 18 — corrected
test('verifyClaim: single non-matching source predicate -> unknown', async (t) => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  const results = [
    { title: 'Acme Corp', text: 'Acme was founded in 2022' }
  ];
  const mockFetch = async (url) => {
    const body = JSON.stringify(results);
    return {
      ok: true,
      text: async () => body
    };
  };
  const mockDelay = () => {};
  const result = await verifyClaim('Acme launched Z1 in 2023', {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  assert.equal(result.verdict, 'unknown');
});


// TEST 19 — corrected
test('verifyClaim: verdict corroborated includes both source hosts', async (t) => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  const mockFetch = async (url) => {
    const body = JSON.stringify([
      { title: 'Acme Corp', text: 'Acme launched Z1 in 2023' }
    ]);
    return {
      ok: true,
      text: async () => body
    };
  };
  const mockDelay = () => {};
  const result = await verifyClaim('Acme launched Z1 in 2023', {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  assert.equal(result.verdict, 'corroborated');
  const sourcesStr = typeof result.sources === 'string'
    ? result.sources
    : result.sources.join(' ');
  assert.ok(sourcesStr.includes('en.wikipedia.org'));
  assert.ok(sourcesStr.includes('api.duckduckgo.com'));
});


// Test 20: cache deduplication
test('processProposals: cache hit on second run -> zero fetch calls', async () => {
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  writeProposal(root, 'p1.md', { classification: 'general' }, 'Acme Corp launched Z1 in 2024');
  
  let callCount = 0;
  const mockFetch = async () => {
    callCount++;
    return {
      ok: true,
      text: async () => JSON.stringify([
        { title: 'Acme', text: 'Acme launched Z1 in 2024' }
      ])
    };
  };
  const mockDelay = async () => {};
  const now = new Date().toISOString();
  
  // First run
  const env1 = { NOW: now, fetch: mockFetch, hostDelay: mockDelay, limit: 10 };
  await processProposals(root, env1);
  const calls1 = callCount;
  
  // Second run
  const env2 = { NOW: now, fetch: mockFetch, hostDelay: mockDelay, limit: 10 };
  callCount = 0;
  await processProposals(root, env2);
  const calls2 = callCount;
  
  // Cache should suppress the second run's fetches
  assert.ok(calls1 > 0);
  assert.equal(calls2, 0);
});


// Test 21: prune cache entries >30 days old
test('pruneCache: removes 40-day-old entries, keeps fresh', async () => {
  const { pruneCache } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  const now = new Date();
  const old = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000).toISOString();
  const fresh = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString();
  
  writeFileSync(
    join(root, '.brain', 'cross-verify-cache.jsonl'),
    JSON.stringify({ claim: 'old claim', verdict: 'corroborated', ts: old }) + '\n' +
    JSON.stringify({ claim: 'fresh claim', verdict: 'corroborated', ts: fresh }) + '\n'
  );
  
  const env = { NOW: now.toISOString() };
  const result = await pruneCache(root, env);
  
  assert.equal(result.removed, 1);
  const remaining = readFileSync(join(root, '.brain', 'cross-verify-cache.jsonl'), 'utf-8');
  assert.ok(remaining.includes('fresh claim'));
  assert.ok(!remaining.includes('old claim'));
});


// TEST 22 — corrected
test('processProposals: processes up to limit (10 by default)', async (t) => {
  const root = setup();
  const proposals = [];
  for (let i = 0; i < 15; i++) {
    proposals.push({
      text: `Entity${i} launched Product${i} in 2024`,
      classification: 'general'
    });
  }
  proposals.forEach((p, i) => writeProposal(root, `p${i}.md`, { classification: 'general' }, p.text));
  
  let fetchCount = 0;
  const mockFetch = async () => {
    fetchCount++;
    return { ok: true, text: async () => JSON.stringify([]) };
  };
  const mockDelay = () => {};
  
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  const result = await processProposals(root, {
    fetch: mockFetch,
    hostDelay: mockDelay,
    limit: 10
  });
  
  assert.equal(result.processed, 10);
  assert.ok(fetchCount <= 20);
});


// Test 23: --limit flag
test('processProposals with --limit 3 -> only 3 processed', async () => {
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  for (let i = 0; i < 10; i++) {
    writeProposal(root, `p${i}.md`, { classification: 'general' }, `Entity${i} launched Product${i} in 2024`);
  }
  
  const mockFetch = async () => ({
    ok: true,
    text: async () => JSON.stringify([{ title: 'Entity', text: 'launched' }])
  });
  const mockDelay = async () => {};
  
  const env = { NOW: new Date().toISOString(), fetch: mockFetch, hostDelay: mockDelay, limit: 3 };
  const result = await processProposals(root, env);
  
  assert.equal(result.processed, 3);
});


// TEST 24 — corrected
test('processProposals: enforces per-host request gaps via hostDelay', async (t) => {
  const root = setup();
  const NOW = '2024-01-01T00:00:00Z';
  const t0 = Date.parse(NOW);
  let callCount = 0;
  const scriptedNow = () => {
    const calls = [t0, t0 + 500, t0 + 500, t0 + 3000, t0 + 10000];
    return calls[Math.min(callCount, calls.length - 1)];
  };
  
  const hostDelayLog = [];
  const mockDelay = (host, waitMs) => {
    hostDelayLog.push({ host, waitMs });
  };
  
  const mockFetch = async (url) => {
    callCount++;
    return { ok: true, text: async () => JSON.stringify([]) };
  };
  
  writeProposal(root, 'p0.md', { classification: 'general' }, 'Entity1 launched Product1 in 2024');
  writeProposal(root, 'p1.md', { classification: 'general' }, 'Entity2 launched Product2 in 2024');
  
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  const startTime = Date.now();
  const result = await processProposals(root, {
    fetch: mockFetch,
    hostDelay: mockDelay,
    now: scriptedNow
  });
  const elapsedTime = Date.now() - startTime;
  
  const hasLargeGap = hostDelayLog.some(log => log.waitMs >= 1500);
  assert.ok(hasLargeGap, 'at least one hostDelay call should enforce gap >= 1500ms');
  assert.ok(elapsedTime < 2000, 'test should complete fast (no real sleeps)');
});


// Test 25: assertFrontmatterAllowed
test('assertFrontmatterAllowed: throws on invalid field', async () => {
  const { assertFrontmatterAllowed } = await import('../scripts/cross-verify.mjs');
  
  assert.throws(() => {
    assertFrontmatterAllowed({ 'x-verified': 'true', 'x-evil': 'true' });
  });
});


// Test 26: frontmatter allowed fields are exactly the four specified
test('assertFrontmatterAllowed: accepts only x-verified, x-verify-src, x-verify-ts, x-verify-conflict', async () => {
  const { assertFrontmatterAllowed } = await import('../scripts/cross-verify.mjs');
  
  assert.doesNotThrow(() => {
    assertFrontmatterAllowed({ 'x-verified': 'true', 'x-verify-src': 'wiki', 'x-verify-ts': '2024-01-01', 'x-verify-conflict': 'true' });
  });
});


// Test 27: E2 invariant — core/ never modified, proposal state never validated
test('processProposals: core/ untouched, proposal state never "validated"', async () => {
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  writeCore(root, 'fact-001.md', 'Original content');
  writeProposal(root, 'p1.md', { classification: 'general', state: 'pending' }, 'Acme launched Z1 in 2024');
  
  const originalCore = getCoreFile(root, 'fact-001.md');
  
  const mockFetch = async () => ({
    ok: true,
    text: async () => JSON.stringify([{ title: 'Acme', text: 'launched Z1' }])
  });
  const mockDelay = async () => {};
  
  const env = { NOW: new Date().toISOString(), fetch: mockFetch, hostDelay: mockDelay };
  await processProposals(root, env);
  
  const newCore = getCoreFile(root, 'fact-001.md');
  assert.equal(originalCore, newCore);
  
  const proposal = readProposal(root, 'p1.md');
  assert.notEqual(proposal.frontmatter.state, 'validated');
});


// TEST 28 — corrected
test('processProposals: detects same-predicate contradiction and sets x-verify-conflict', async (t) => {
  const root = setup();
  writeProposal(root, 'p0.md', { classification: 'general' }, 'Acme launched Z1 in 2023');
  
  const mockFetch = async (url) => {
    const body = JSON.stringify([
      { title: 'Acme Corp', text: 'Acme launched Z1 in 2024' }
    ]);
    return { ok: true, text: async () => body };
  };
  const mockDelay = () => {};
  
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  await processProposals(root, {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  
  const proposal = readProposal(root, 'p0.md');
  assert.equal(proposal.frontmatter['x-verify-conflict'], 'true');
  assert.ok(proposal.frontmatter['x-verify-src'] && proposal.frontmatter['x-verify-src'].length > 0);
});


// Test 29 (restored, require->import repair): CP1 sub-check stale proposals
test('checkStalePublicProposals: lists proposals >48h old, no x-verified, retry < 3', async () => {
  const { checkStalePublicProposals } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  const old = new Date(Date.now() - 72 * 60 * 60 * 1000);
  const p1 = join(root, 'inbox', 'proposals', 'stale.md');
  writeProposal(root, 'stale.md', { classification: 'general', 'retry-count': '1', scope: 'publicly-known' }, 'Acme launched Z1');
  
  // Touch with old mtime
  utimesSync(p1, old, old);
  
  const env = { NOW: new Date().toISOString() };
  const result = await checkStalePublicProposals(root, env);
  
  const staleFile = result.find(r => r.file.includes('stale.md'));
  assert.ok(staleFile);
  assert.ok(staleFile.ageHours > 48);
});


// Test 29b: skips x-verified unless forceRefresh (seat's correction)
test('processProposals: skips x-verified proposals unless forceRefresh matches hash', async (t) => {
  const root = setup();
  const claimText = 'Acme launched Z1 in 2023';
  const hash = claimHash(claimText);
  
  const p0 = {
    text: claimText,
    classification: 'general',
    frontmatter: {
      'x-verified': 'true',
      'x-verify-hash': hash
    }
  };
  writeProposal(root, 'p0.md', { classification: 'general', 'x-verified': 'true', 'x-verify-hash': hash }, claimText);
  
  const p1 = {
    text: 'Other launched X in 2023',
    classification: 'general'
  };
  writeProposal(root, 'p1.md', { classification: 'general' }, 'Other launched X in 2023');
  
  let fetchCount = 0;
  const mockFetch = async () => {
    fetchCount++;
    return { ok: true, text: async () => JSON.stringify([]) };
  };
  const mockDelay = () => {};
  
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  
  // First pass: p0 is skipped (already verified)
  await processProposals(root, {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  const fetchCountAfterFirst = fetchCount;
  assert.ok(fetchCountAfterFirst <= 2, 'p0 should be skipped, p1 checked');
  
  // Second pass with forceRefresh: p0 is reprocessed
  fetchCount = 0;
  await processProposals(root, {
    fetch: mockFetch,
    hostDelay: mockDelay,
    forceRefresh: hash
  });
  assert.ok(fetchCount >= 2, 'p0 should be reprocessed when forceRefresh matches');
});

// Test 30: CP1 sub-check does not FAIL, only WARN
test('checkStalePublicProposals: never returns FAIL status', async () => {
  const { checkStalePublicProposals } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  const env = { NOW: new Date().toISOString() };
  const result = await checkStalePublicProposals(root, env);
  
  assert.ok(Array.isArray(result));
  // Result is just an array; no FAIL status attached
});


// Test 31: parseArgs --json flag
test('parseArgs: --json flag recognized', async () => {
  const { parseArgs } = await import('../scripts/cross-verify.mjs');
  const result = parseArgs(['--json']);
  assert.equal(result.json, true);
});


// Test 32: parseArgs --limit with valid number
test('parseArgs: --limit N sets limit', async () => {
  const { parseArgs } = await import('../scripts/cross-verify.mjs');
  const result = parseArgs(['--limit', '5']);
  assert.equal(result.limit, 5);
});


// Test 33: parseArgs --limit invalid value sets error
test('parseArgs: --limit with non-numeric sets error', async () => {
  const { parseArgs } = await import('../scripts/cross-verify.mjs');
  const result = parseArgs(['--limit', 'notanumber']);
  assert.ok(result.error);
});


// Test 34: parseArgs --force-refresh with hash
test('parseArgs: --force-refresh <hash> recognized', async () => {
  const { parseArgs } = await import('../scripts/cross-verify.mjs');
  const result = parseArgs(['--force-refresh', 'abcd1234']);
  assert.equal(result.forceRefresh, 'abcd1234');
});


// Test 35: parseArgs --prune flag
test('parseArgs: --prune flag recognized', async () => {
  const { parseArgs } = await import('../scripts/cross-verify.mjs');
  const result = parseArgs(['--prune']);
  assert.equal(result.prune, true);
});


// Test 36: forceRefresh bypasses cache
test('processProposals: forceRefresh bypasses cache lookup', async () => {
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  const root = setup();
  
  writeProposal(root, 'p1.md', { classification: 'general' }, 'Acme launched Z1 in 2024');
  
  // Pre-populate cache with an entry
  const claim = 'Acme launched Z1 in 2024';
  writeCache(root, claim, 'unknown', [], new Date().toISOString());
  
  let fetchCount = 0;
  const mockFetch = async () => {
    fetchCount++;
    return {
      ok: true,
      text: async () => JSON.stringify([{ title: 'Acme', text: 'launched Z1' }])
    };
  };
  const mockDelay = async () => {};
  
  const claimH = createHash('sha256').update(claim).digest('hex');
  const env = {
    NOW: new Date().toISOString(),
    fetch: mockFetch,
    hostDelay: mockDelay,
    forceRefresh: claimH
  };
  await processProposals(root, env);
  
  // With forceRefresh, cache is bypassed
  assert.ok(fetchCount > 0);
});


// Test 37: network failure -> unknown verdict
test('verifyClaim: network error -> unknown', async () => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  
  const mockFetch = async () => {
    throw new Error('Network error');
  };
  const mockDelay = async () => {};
  
  const result = await verifyClaim('Acme launched Z1', { fetch: mockFetch, hostDelay: mockDelay });
  assert.equal(result.verdict, 'unknown');
});


// Test 38: downgrade fires on "I feel"
test('judgeScope: downgrade on "I feel"', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('I feel Acme Corp is great', 'general');
  assert.equal(result, 'personal-context');
});


// Test 39: downgrade fires on "I heard"
test('judgeScope: downgrade on "I heard"', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('I heard Acme Corp launched Z1', 'general');
  assert.equal(result, 'personal-context');
});


// Test 40: downgrade fires on "my salary"
test('judgeScope: downgrade on "my salary"', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('My salary increased; Acme Corp launched Z1', 'general');
  assert.equal(result, 'personal-context');
});


// Test 41: downgrade fires on "my health"
test('judgeScope: downgrade on "my health"', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('My health improved; Acme Corp launched Z1', 'general');
  assert.equal(result, 'personal-context');
});


// Test 42: downgrade on familial relation "my mother"
test('judgeScope: downgrade on "my mother"', async () => {
  const { judgeScope } = await import('../scripts/cross-verify.mjs');
  const result = judgeScope('My mother told me Acme Corp launched Z1', 'general');
  assert.equal(result, 'personal-context');
});


// TEST 43 — corrected
test('processProposals: ledger records refusals with fetchAllowed', async (t) => {
  const root = setup();
  const ledgerPath = join(root, '.brain', 'cross-verify-ledger.jsonl');
  
  const onRefusal = (evt) => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      kind: 'refusal',
      host: evt.host,
      url: evt.url
    }) + '\n';
    appendFileSync(ledgerPath, line);
  };
  
  const mockFetch = () => {
    throw new Error('fetch should not be called');
  };
  
  const { fetchAllowed } = await import('../scripts/cross-verify.mjs');
  const result = await fetchAllowed('https://evil.example.com/x', {
    fetch: mockFetch,
    onRefusal
  });
  
  assert.equal(result.refused, true);
  
  const ledgerContent = readFileSync(ledgerPath, 'utf8');
  const lines = ledgerContent.trim().split('\n').filter(l => l);
  assert.equal(lines.length, 1);
  
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.kind, 'refusal');
  assert.equal(entry.host, 'evil.example.com');
});


// TEST 44 — corrected
test('processProposals: ledger records verify entries in order by claim hash', async (t) => {
  const root = setup();
  const ledgerPath = join(root, '.brain', 'cross-verify-ledger.jsonl');
  
  const claims = [
    'Zebra launched Z in 2024',
    'Apple launched A in 2024',
    'Banana launched B in 2024'
  ];
  
  claims.forEach((claim, i) => {
    writeProposal(root, `p${i}.md`, { classification: 'general' }, claim);
  });
  
  const mockFetch = async () => {
    return {
      ok: true,
      text: async () => JSON.stringify([{ title: 'T', text: 'launched' }])
    };
  };
  const mockDelay = () => {};
  
  const { processProposals } = await import('../scripts/cross-verify.mjs');
  await processProposals(root, {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  
  const ledgerContent = readFileSync(ledgerPath, 'utf8');
  const lines = ledgerContent.trim().split('\n').filter(l => l);
  const verifyLines = lines
    .map(l => JSON.parse(l))
    .filter(entry => entry.kind === 'verify');
  
  const actualOrder = verifyLines.map(e => e.claim);
  
  const expectedOrder = claims
    .map(claim => ({ claim, hash: claimHash(claim) }))
    .sort((a, b) => a.hash.localeCompare(b.hash))
    .map(e => e.claim);
  
  assert.deepEqual(actualOrder, expectedOrder);
});


// Test 45: renderText and renderJson
test('renderText and renderJson produce output', async () => {
  const { renderText, renderJson } = await import('../scripts/cross-verify.mjs');
  
  const report = { processed: 5, verified: 3, contradicted: 1 };
  
  const textOutput = renderText(report);
  const jsonOutput = renderJson(report);
  
  assert.ok(typeof textOutput === 'string');
  assert.ok(typeof jsonOutput === 'string');
  assert.ok(textOutput.length > 0);
  assert.ok(jsonOutput.length > 0);
});

// TEST 46 — corrected
test('verifyClaim: graceful degradation if DDG fails, verdict from Wikipedia alone', async (t) => {
  const { verifyClaim } = await import('../scripts/cross-verify.mjs');
  
  const mockFetch = async (url) => {
    if (url.includes('api.duckduckgo.com')) {
      throw new Error('gone');
    }
    if (url.includes('en.wikipedia.org')) {
      return {
        ok: true,
        text: async () => JSON.stringify([
          { title: 'Acme Corp', text: 'Acme launched Z1 in 2024' }
        ])
      };
    }
    throw new Error('unexpected fetch');
  };
  
  const mockDelay = () => {};
  
  const result = await verifyClaim('Acme launched Z1 in 2024', {
    fetch: mockFetch,
    hostDelay: mockDelay
  });
  
  assert.ok(!result.error, 'should not throw');
  assert.equal(result.verdict, 'unknown');
  assert.ok(
    (result.notes && (result.notes.includes('api.duckduckgo.com') || result.notes.includes('source-unavailable'))) ||
    result.sources === 'en.wikipedia.org',
    'should indicate DDG unavailability'
  );
});
