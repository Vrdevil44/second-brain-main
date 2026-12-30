import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'os';

/**
 * Compute sha256 hex of a string.
 */
function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Compute the token from an approval line (first 16 hex of sha256).
 */
function computeToken(line) {
  const trimmed = line.trim();
  const hash = sha256(trimmed);
  return 'T-' + hash.slice(0, 16);
}

let importSeq = 0;

/**
 * Set up a temp fixture directory with the given structure.
 * Returns {root, teardown, addApproval}.
 */
async function setupFixture(initialConstitution, initialBrain, initialLock) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dream-brain-test-'));

  // Create core subdirs
  await fs.mkdir(path.join(tmpDir, 'core', 'approvals'), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'core', 'staging'), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'brain'), { recursive: true });

  // Write constitution.md
  if (initialConstitution) {
    await fs.writeFile(
      path.join(tmpDir, 'core', 'constitution.md'),
      initialConstitution,
      'utf8'
    );
  }

  // Write brain-constitution.md
  if (initialBrain !== null) {
    await fs.writeFile(
      path.join(tmpDir, 'brain', 'brain-constitution.md'),
      initialBrain,
      'utf8'
    );
  }

  // Write constitution.lock.json
  if (initialLock) {
    await fs.writeFile(
      path.join(tmpDir, 'core', 'constitution.lock.json'),
      JSON.stringify(initialLock),
      'utf8'
    );
  }

  // Create empty data files so check() doesn't fail on missing files
  await fs.writeFile(path.join(tmpDir, 'core', 'facts.jsonl'), '', 'utf8');
  await fs.writeFile(
    path.join(tmpDir, 'core', 'relations.jsonl'),
    '',
    'utf8'
  );
  await fs.writeFile(
    path.join(tmpDir, 'core', 'staging', 'ledger.jsonl'),
    '',
    'utf8'
  );

  // Empty session log (approval lines appended per test via addApproval)
  await fs.writeFile(
    path.join(tmpDir, 'core', 'approvals', 'session-log.md'),
    '# approvals\n',
    'utf8'
  );

  const addApproval = async (line) => {
    await fs.appendFile(
      path.join(tmpDir, 'core', 'approvals', 'session-log.md'),
      line.trim() + '\n',
      'utf8'
    );
  };

  const teardown = async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  };

  return { root: tmpDir, teardown, addApproval };
}

/**
 * Import core.mjs with BRAIN_ROOT set to the fixture BEFORE import
 * (core.mjs resolves paths at module load). Cache-busted per call.
 */
async function importCore(root) {
  const old = process.env.BRAIN_ROOT;
  process.env.BRAIN_ROOT = root;
  const coreUrl = new URL(
    `file://${path.resolve(process.cwd(), 'scripts/core.mjs')}?t=${Date.now()}-${importSeq++}`
  );
  const module = await import(coreUrl.href);
  return { module, restoreEnv: () => { if (old !== undefined) process.env.BRAIN_ROOT = old; else delete process.env.BRAIN_ROOT; } };
}

// Fixture constitution text carries the PENDING-HIS-CONFIRM marker so the
// R8 auto-gate rule (unrelated to this feature) does not add findings.
const CORE_TEXT = 'version: 0.1.0\nCore constitution\nPENDING-HIS-CONFIRM\n';
const BRAIN_TEXT = 'Brain constitution';

test('constitution amendment: old lock without brain fields', async (t) => {
  const coreHash = sha256(CORE_TEXT);
  const brainHash = sha256(BRAIN_TEXT);

  const { root, teardown } = await setupFixture(
    CORE_TEXT,
    BRAIN_TEXT,
    {
      version: '0.1.0',
      sha256: coreHash,
      approval: 'old-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    const { module, restoreEnv } = await importCore(root);
    const { constitutionInfo, check, status } = module;

    const info = constitutionInfo();
    assert.equal(info.brainHash, brainHash, 'brainHash should be the 64-hex of brain file');
    assert.equal(info.brainLockActive, false, 'old lock without brain fields: brainLockActive=false');
    assert.equal(info.brainHashMatches, true, 'old lock without brain fields: brainHashMatches=true (vacuous)');

    const findings = check();
    const brainFindings = findings.filter(f => f.file && f.file.includes('brain-constitution'));
    assert.equal(brainFindings.length, 0, 'old lock: no brain-constitution findings');

    const st = status();
    assert(st.constitution, 'status().constitution exists');

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: lockConstitution refuses old-style token (core hash only)', async (t) => {
  const coreHash = sha256(CORE_TEXT);

  const { root, teardown, addApproval } = await setupFixture(
    CORE_TEXT,
    BRAIN_TEXT,
    {
      version: '0.1.0',
      sha256: coreHash,
      approval: 'old-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    // Record an approval line with only the core hash in the fixture session log
    const approvalLine = `APPROVAL 2026-01-01T00:00:00Z | scope:constitution | ids:sha256:${coreHash} | session:test-session | said:"test"`;
    await addApproval(approvalLine);
    const token = computeToken(approvalLine);

    const { module, restoreEnv } = await importCore(root);
    const { lockConstitution } = module;

    // Attempt to lock with a token that only covers the core hash
    assert.throws(
      () => lockConstitution(token),
      /token does not cover/i,
      'lockConstitution should refuse a token that only covers core hash'
    );

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: lockConstitution with both-hashes token', async (t) => {
  const coreHash = sha256(CORE_TEXT);
  const brainHash = sha256(BRAIN_TEXT);

  const { root, teardown, addApproval } = await setupFixture(
    CORE_TEXT,
    BRAIN_TEXT,
    {
      version: '0.1.0',
      sha256: coreHash,
      approval: 'old-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    // Record an approval line with both hashes in the fixture session log
    const approvalLine = `APPROVAL 2026-01-01T00:00:00Z | scope:constitution | ids:sha256:${coreHash},sha256:${brainHash} | session:test-session | said:"test"`;
    await addApproval(approvalLine);
    const token = computeToken(approvalLine);

    const { module, restoreEnv } = await importCore(root);
    const { lockConstitution, constitutionInfo, check } = module;

    // Lock the constitution
    const result = lockConstitution(token);
    assert.equal(result.version, '0.1.0');
    assert.equal(result.sha256, coreHash);
    assert.equal(result.brain_constitution_sha256, brainHash);

    // Verify the lock file was updated
    const info = constitutionInfo();
    assert.equal(info.brainLockActive, true, 'after locking with both hashes: brainLockActive=true');
    assert.equal(info.brainHashMatches, true, 'after locking: brainHashMatches=true');

    // check() should be clean on constitution
    const findings = check();
    const constitutionFindings = findings.filter(f => f.code === 'core-constitution');
    assert.equal(constitutionFindings.length, 0, 'check() should be clean after locking with both hashes');

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: detect unapproved brain file edit', async (t) => {
  const coreHash = sha256(CORE_TEXT);
  const brainHash = sha256(BRAIN_TEXT);

  const { root, teardown } = await setupFixture(
    CORE_TEXT,
    BRAIN_TEXT,
    {
      version: '0.1.0',
      sha256: coreHash,
      brain_constitution_sha256: brainHash,
      approval: 'locked-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    const { module, restoreEnv } = await importCore(root);
    const { check, status } = module;

    // Tamper with brain file
    await fs.writeFile(
      path.join(root, 'brain', 'brain-constitution.md'),
      'Brain constitution MODIFIED',
      'utf8'
    );

    // check() should report unapproved edit
    const findings = check();
    const brainFindings = findings.filter(
      f => f.file && f.file.includes('brain-constitution')
    );
    assert(brainFindings.length > 0, 'check() should report brain-constitution findings');
    assert(
      brainFindings.some(f => f.msg && f.msg.includes('hash differs')),
      'finding should mention hash differs'
    );

    // status() should show brainLockMatches === false
    const st = status();
    assert.equal(st.constitution.brainLockMatches, false, 'status().constitution.brainLockMatches should be false after tampering');

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: lockConstitution dies if brain file missing', async (t) => {
  const coreHash = sha256(CORE_TEXT);

  const { root, teardown, addApproval } = await setupFixture(
    CORE_TEXT,
    null, // no brain file
    {
      version: '0.1.0',
      sha256: coreHash,
      approval: 'old-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    const approvalLine = `APPROVAL 2026-01-01T00:00:00Z | scope:constitution | ids:sha256:${coreHash},sha256:0000000000000000000000000000000000000000000000000000000000000000 | session:test-session | said:"test"`;
    await addApproval(approvalLine);
    const token = computeToken(approvalLine);

    const { module, restoreEnv } = await importCore(root);
    const { lockConstitution } = module;

    // Should throw about missing brain file
    assert.throws(
      () => lockConstitution(token),
      /brain.*missing/i,
      'lockConstitution should throw about missing brain/brain-constitution.md'
    );

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: status() reports brainSha256 and brainLockMatches', async (t) => {
  const coreHash = sha256(CORE_TEXT);
  const brainHash = sha256(BRAIN_TEXT);

  const { root, teardown } = await setupFixture(
    CORE_TEXT,
    BRAIN_TEXT,
    {
      version: '0.1.0',
      sha256: coreHash,
      brain_constitution_sha256: brainHash,
      approval: 'locked-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    const { module, restoreEnv } = await importCore(root);
    const { status } = module;

    const st = status();
    assert.equal(st.constitution.brainSha256, brainHash, 'status().constitution.brainSha256 should match brain file hash');
    assert.equal(st.constitution.brainLockMatches, true, 'status().constitution.brainLockMatches should be true when in sync');

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: constitutionInfo returns brainHash even without lock', async (t) => {
  const coreHash = sha256(CORE_TEXT);

  const { root, teardown } = await setupFixture(
    CORE_TEXT,
    BRAIN_TEXT,
    {
      version: '0.1.0',
      sha256: coreHash,
      approval: 'old-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    const { module, restoreEnv } = await importCore(root);
    const { constitutionInfo } = module;

    const info = constitutionInfo();
    assert(info.brainHash, 'brainHash should be present');
    assert.equal(info.brainHash.length, 64, 'brainHash should be 64-hex');

    restoreEnv();
  } finally {
    await teardown();
  }
});

test('constitution amendment: check() reports missing brain file as error', async (t) => {
  const coreHash = sha256(CORE_TEXT);

  const { root, teardown } = await setupFixture(
    CORE_TEXT,
    null, // no brain file
    {
      version: '0.1.0',
      sha256: coreHash,
      brain_constitution_sha256: 'expected-hash-here',
      approval: 'locked-token',
      locked_at: '2026-01-01T00:00:00Z',
    }
  );

  try {
    const { module, restoreEnv } = await importCore(root);
    const { check } = module;

    const findings = check();
    const brainFindings = findings.filter(
      f => f.code === 'core-constitution' && f.file && f.file.includes('brain-constitution')
    );
    assert(brainFindings.length > 0, 'check() should report missing brain file');
    assert(
      brainFindings.some(f => f.msg && f.msg.includes('missing')),
      'finding should indicate file is missing'
    );

    restoreEnv();
  } finally {
    await teardown();
  }
});
