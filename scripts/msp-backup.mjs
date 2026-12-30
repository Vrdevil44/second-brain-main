#!/usr/bin/env node
// Synthetic MSP box data-hub backup + restore-drill CLI.
// - Exports versioned synthetic snapshot via backend/msp-self-healing.mjs
//   to gitignored backups/ with timestamped filename + .sha256 sidecar.
// - Verifies file SHA-256 + internal canonical checksum on write.
// - Rotates backups to keep only the newest N (default 5).
// - Restore drill imports a backup into a fresh isolated temp state and
//   verifies summary/meta reconciliation + changelog survival (never touches live state or source datasets).
//
// Usage:
//   npm run backup                     (or: node scripts/msp-backup.mjs)
//   npm run restore-drill              (or: node scripts/msp-backup.mjs --restore-drill [file])
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WINDOW_DAYS,
  computeSnapshotChecksum,
  exportSyntheticSnapshot,
  importSyntheticSnapshot,
  getSyntheticSummary,
  getSyntheticMeta,
  readChangelog
} from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const DEFAULT_STATE_FILE = process.env.BRAIN_SYNTHETIC_STATE_FILE || path.join(ROOT, '.brain', 'synthetic-msp-state.json');
const DEFAULT_CHANGELOG_FILE = process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE || path.join(ROOT, '.brain', 'synthetic-msp-changelog.jsonl');
const DEFAULT_DOC_STORE_FILE = process.env.BRAIN_DOC_STORE_FILE || path.join(ROOT, '.brain', 'msp-doc-store.json');
const DEFAULT_V2_EVENTS_FILE = process.env.BRAIN_V2_EVENTS_FILE || path.join(ROOT, '.brain', 'v2-events.jsonl');
const DEFAULT_SETTINGS_FILE = process.env.BRAIN_SETTINGS_FILE || path.join(ROOT, '.brain', 'settings.json');
const DEFAULT_BACKUP_LOG_FILE = process.env.BRAIN_BACKUP_LOG_FILE || path.join(ROOT, '.brain', 'backup-events.jsonl');
const DEFAULT_BACKUP_DIR = process.env.MSP_BACKUP_DIR || path.join(ROOT, 'backups');
const DEFAULT_KEEP = Math.max(1, Number(process.env.MSP_BACKUP_KEEP) || 5);

const sha256Buf = (buf) => createHash('sha256').update(buf).digest('hex');

function appendBackupEvent(logFile, entry) {
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch {}
}

export function readBackupEvents({ backupEventLogFile = DEFAULT_BACKUP_LOG_FILE, limit = 50 } = {}) {
  const cap = Math.max(1, Math.min(200, Number(limit) || 50));
  if (!backupEventLogFile || !fs.existsSync(backupEventLogFile)) {
    return { ok: true, total: 0, count: 0, entries: [] };
  }
  const all = fs.readFileSync(backupEventLogFile, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean)
    .reverse();
  return { ok: true, total: all.length, count: Math.min(all.length, cap), entries: all.slice(0, cap) };
}

function inspectCompanions({ docStoreFile, v2EventsFile, settingsFile }) {
  const companions = { totpVaultExcluded: true };
  if (docStoreFile && fs.existsSync(docStoreFile)) {
    try {
      const buf = fs.readFileSync(docStoreFile);
      const doc = JSON.parse(buf.toString('utf8'));
      companions.docCore = {
        sha256: sha256Buf(buf),
        organizations: Array.isArray(doc.organizations) ? doc.organizations.length : 0,
        documents: Array.isArray(doc.documents) ? doc.documents.length : 0,
        revisions: Array.isArray(doc.revisions) ? doc.revisions.length : 0
      };
    } catch {}
  }
  if (v2EventsFile && fs.existsSync(v2EventsFile)) {
    try {
      const buf = fs.readFileSync(v2EventsFile);
      const lines = buf.toString('utf8').split('\n').filter((l) => l.trim()).length;
      companions.v2Events = { sha256: sha256Buf(buf), eventCount: lines };
    } catch {}
  }
  if (settingsFile && fs.existsSync(settingsFile)) {
    try {
      const buf = fs.readFileSync(settingsFile);
      companions.settings = { sha256: sha256Buf(buf) };
    } catch {}
  }
  return companions;
}

function formatStamp(now = new Date()) {
  const iso = new Date(now).toISOString();
  return iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, (m) => m.slice(1));
}

function listBackupFiles(backupDir) {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => /^msp-backup-.*\.json$/.test(f))
    .sort()
    .reverse(); // newest first by lexicographical UTC stamp
}

export function createBackup({
  graphPath = DEFAULT_GRAPH_PATH,
  stateFile = DEFAULT_STATE_FILE,
  changelogFile = DEFAULT_CHANGELOG_FILE,
  docStoreFile = DEFAULT_DOC_STORE_FILE,
  v2EventsFile = DEFAULT_V2_EVENTS_FILE,
  settingsFile = DEFAULT_SETTINGS_FILE,
  backupEventLogFile = DEFAULT_BACKUP_LOG_FILE,
  backupDir = DEFAULT_BACKUP_DIR,
  keep = DEFAULT_KEEP,
  now = new Date(),
  tag = ''
} = {}) {
  const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
  const snapshot = exportSyntheticSnapshot({ graph, stateFile, changelogFile });
  snapshot.companions = inspectCompanions({ docStoreFile, v2EventsFile, settingsFile });

  fs.mkdirSync(backupDir, { recursive: true });
  const suffix = tag ? `-${tag}` : '';
  const filename = `msp-backup-${formatStamp(now)}${suffix}.json`;
  const filePath = path.join(backupDir, filename);
  const sidecarPath = `${filePath}.sha256`;

  const body = JSON.stringify(snapshot, null, 2) + '\n';
  const tmpFile = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, body, 'utf8');
  fs.renameSync(tmpFile, filePath);

  const writtenBuf = fs.readFileSync(filePath);
  const fileSha = sha256Buf(writtenBuf);
  fs.writeFileSync(sidecarPath, `${fileSha}  ${filename}\n`, 'utf8');

  // Verify on write: both file SHA-256 and internal canonical payload checksum
  const verifyBuf = fs.readFileSync(filePath);
  const verifyFileSha = sha256Buf(verifyBuf);
  const sidecarSha = fs.readFileSync(sidecarPath, 'utf8').trim().split(/\s+/)[0];
  if (verifyFileSha !== sidecarSha) {
    throw new Error('backup file sha256 verification failed after write');
  }
  const parsed = JSON.parse(verifyBuf.toString('utf8'));
  const recomputed = computeSnapshotChecksum({
    schemaVersion: parsed.schemaVersion,
    records: parsed.records,
    changelog: parsed.changelog
  });
  if (recomputed !== parsed.checksum) {
    throw new Error('backup internal checksum verification failed after write');
  }

  // Rotation: keep newest `keep` backup pairs (.json + .sha256)
  const cap = Math.max(1, Math.floor(Number(keep) || DEFAULT_KEEP));
  const all = listBackupFiles(backupDir);
  const rotated = [];
  for (const oldName of all.slice(cap)) {
    const oldJson = path.join(backupDir, oldName);
    const oldSha = `${oldJson}.sha256`;
    try { fs.rmSync(oldJson, { force: true }); } catch {}
    try { fs.rmSync(oldSha, { force: true }); } catch {}
    rotated.push(oldName);
  }

  appendBackupEvent(backupEventLogFile, {
    action: 'backup_created',
    filename,
    fileSha256: fileSha,
    payloadChecksum: parsed.checksum,
    recordCount: parsed.recordCount,
    changelogCount: parsed.changelogCount,
    companions: parsed.companions || {}
  });

  return {
    ok: true,
    filename,
    filePath,
    sidecarPath,
    fileSha256: fileSha,
    payloadChecksum: parsed.checksum,
    recordCount: parsed.recordCount,
    changelogCount: parsed.changelogCount,
    companions: parsed.companions || {},
    keptCount: Math.min(all.length, cap),
    rotated
  };
}

export function runRestoreDrill({
  backupFile = null,
  backupDir = DEFAULT_BACKUP_DIR,
  backupEventLogFile = DEFAULT_BACKUP_LOG_FILE,
  graphPath = DEFAULT_GRAPH_PATH,
  targetStateFile = null,
  targetChangelogFile = null,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf = new Date().toISOString().slice(0, 10)
} = {}) {
  let target = backupFile;
  if (!target) {
    const files = listBackupFiles(backupDir);
    if (files.length === 0) {
      return { ok: false, error: 'no_backups_found' };
    }
    target = path.join(backupDir, files[0]);
  }
  if (!fs.existsSync(target)) {
    return { ok: false, error: 'backup_file_not_found' };
  }

  // 1. Verify .sha256 sidecar if present
  const sidecarPath = `${target}.sha256`;
  const rawBuf = fs.readFileSync(target);
  const actualFileSha = sha256Buf(rawBuf);
  if (fs.existsSync(sidecarPath)) {
    const expectedFileSha = fs.readFileSync(sidecarPath, 'utf8').trim().split(/\s+/)[0];
    if (actualFileSha !== expectedFileSha) {
      return { ok: false, error: 'sidecar_sha256_mismatch' };
    }
  }

  // 2. Parse snapshot JSON
  let snapshot;
  try {
    snapshot = JSON.parse(rawBuf.toString('utf8'));
  } catch (e) {
    return { ok: false, error: 'corrupt_backup_json' };
  }

  // 3. Import into isolated temp state (or caller-supplied temp state)
  const ownTmp = !targetStateFile;
  const drillDir = ownTmp ? fs.mkdtempSync(path.join(tmpdir(), 'msp-restore-drill-')) : null;
  const drillState = targetStateFile || path.join(drillDir, 'state.json');
  const drillLog = targetChangelogFile || path.join(drillDir, 'changelog.jsonl');

  try {
    const graphBuf = fs.readFileSync(graphPath);
    const graph = JSON.parse(graphBuf.toString('utf8'));

    const imp = importSyntheticSnapshot({
      graph,
      stateFile: drillState,
      changelogFile: drillLog,
      snapshot,
      windowDays,
      asOf
    });
    if (!imp.ok) {
      return { ok: false, error: imp.error, status: imp.status };
    }

    const summary = getSyntheticSummary({
      graph,
      stateFile: drillState,
      changelogFile: drillLog,
      windowDays,
      asOf
    });
    const meta = getSyntheticMeta({
      graph,
      graphRawBuffer: graphBuf,
      stateFile: drillState,
      changelogFile: drillLog,
      windowDays,
      asOf
    });
    const log = readChangelog({ changelogFile: drillLog, limit: 200 });

    const reconciled =
      meta.counts.totalRecords === summary.totalRecords &&
      meta.counts.fresh === summary.fresh &&
      meta.counts.stale === summary.stale &&
      meta.counts.missingInfo === summary.missingInfo &&
      meta.counts.openQuestions === summary.openQuestions &&
      meta.counts.changelogTotal === summary.changelogTotal;

    const expectedLogCount = (Array.isArray(snapshot.changelog) ? snapshot.changelog.length : 0) + 1;
    const changelogSurvived = log.total === expectedLogCount && log.entries[0]?.action === 'import';

    if (!reconciled || !changelogSurvived) {
      appendBackupEvent(backupEventLogFile, {
        action: 'restore_drill_failed',
        filename: path.basename(target),
        error: 'reconciliation_failed'
      });
      return { ok: false, error: 'reconciliation_failed', reconciled, changelogSurvived };
    }

    appendBackupEvent(backupEventLogFile, {
      action: 'restore_drill_ok',
      filename: path.basename(target),
      fileSha256: actualFileSha,
      payloadChecksum: imp.checksum,
      reconciled,
      changelogSurvived
    });

    return {
      ok: true,
      backupFile: path.basename(target),
      fileSha256: actualFileSha,
      payloadChecksum: imp.checksum,
      reconciled,
      changelogSurvived,
      summary,
      metaCounts: meta.counts
    };
  } finally {
    if (drillDir) {
      try { fs.rmSync(drillDir, { recursive: true, force: true }); } catch {}
    }
  }
}

// CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--restore-drill')) {
    const fileArg = argv.find((a) => !a.startsWith('--')) || null;
    const res = runRestoreDrill({ backupFile: fileArg });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } else {
    const res = createBackup();
    console.log(JSON.stringify({
      ok: res.ok,
      filename: res.filename,
      fileSha256: res.fileSha256,
      payloadChecksum: res.payloadChecksum,
      recordCount: res.recordCount,
      changelogCount: res.changelogCount,
      keptCount: res.keptCount,
      rotatedCount: res.rotated.length
    }, null, 2));
    process.exit(0);
  }
}
