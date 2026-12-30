# 04 — DevOps and operations

## Delivery pipeline

- **Source control is the platform.** One private repo holds code,
  knowledge, law and docs. Knowledge changes land as commits with readable
  diffs; sync runs add immutable timestamped tags (never force-moved).
- **CI (GitHub Actions)** runs three jobs on every push:
  1. **Full test suite** — 123 test files driven by a manifest-checked
     runner. A new failure, or a stale known-failure entry, turns CI red.
  2. **Acceptance** — the 25-point sign-off suite, report-only by design
     (a scheduled promote-or-retire decision governs whether it becomes a
     gate; that decision is owned and dated, not drifting).
  3. **Empty-mode harness — a real gate.** See below.
- **Workflows** also cover: capture intake, portal publish, force sync,
  scheduled pulls, the morning brief, and a watchdog that alarms if the
  nightly report goes stale.

## Empty-mode: the portability proof

The system must work from empty, on someone else's data. A hermetic
harness builds a brand-new instance in a temp directory from the repo
alone (scripts, adapters, schema, seed fixture), scrubs the environment to
a whitelist, and preload-guards every child process: all filesystem paths
are logged and any network attempt is blocked and logged (a positive
control proves the detector fires). It then runs index, doctor and full
capture → validate → merge cycles against foreign, hostile (secret-shaped,
prompt-injection, malformed — each alone) and mixed fixtures. The pass
oracle is **retrievability through the instance's own search**, not merely
"it merged". The capture-to-merge path is asserted to make no LLM/API call.
This job gates CI: a change that breaks a fresh instance does not ship.

## Testing discipline

- Tests are written by a different seat than the builder for any given
  change (the builder never authors the checks for its own build).
- Known failures live in a manifest with owners; the manifest itself is
  checked, so "known failure" cannot become a hiding place.
- Verification is never delegated away: the manager re-runs or spot-checks
  after any change, including text-only changes, before it ships.

## Deployment

- **Backend deploy** copies named files only (no directory sync), verifies
  SHA-256 per file, restarts the service, and probes for HTTP 401. Box data
  lives outside the deploy set and cannot be wiped by a deploy.
- **Portal publish** is fully CI-driven (see pipelines doc): sanitise,
  encrypt, push artefact. No secrets exist on the hosting platform.
- **Rollback copies** are kept for hand-deployed bundles (for example the
  ask bundle keeps a timestamped backup on the box before replacement).

## Observability

- **Heartbeat:** the box emits a live-state file every 15 minutes (beat
  number, node count, inbox depth, failure counters). The portal renders
  it and shows its own sync age.
- **Watchdogs:** a Windows-side watchdog restarts box services; a VM-side
  suite checks box health every 30 minutes (SSH, boot time, unexpected
  shutdown events, service states) and reports only on new-and-bad.
- **Drift detection:** the entire box runtime (20 scripts, systemd units,
  scheduled tasks, cron tables, model files) is captured in a versioned
  ops kit in the repo. A drift check compares repo vs box and reports
  differences; it never auto-fixes.
- **Alarms are loud by design:** nightly failures write a dated alarm file
  into the repo and push it; a stale nightly opens a watchdog issue.
- **Cost observability:** a run ledger (schema v2) records every metered
  run; summaries separate estimates from actuals so predictions improve.

## Backup and restore

- The knowledge repo is the backup of record; the box additionally makes
  hourly git-bundle backups (24 kept).
- The ops kit ships an installer with a **dry-run default**, a restore
  runbook, and a scheduler registry covering all four scheduling layers
  (CI, VM cron, box cron, OS task scheduler).
- **Restore is drilled, not assumed:** a disposable environment was built
  from the kit alone and passed install/restore verification before the
  drill environment was retired.

## Environments and topology discipline

- The box runs an `offline` branch only — it can never push half-finished
  work to the master line; the centre reconciles.
- Preview surfaces are localhost-only; the public tunnel exposes exactly
  the frontend and the authenticated API.
- All remote administration runs over key-only SSH through the private
  network; payloads move by SCP with hash verification (large
  stdin-piped scripts were proven unreliable and are banned by runbook).

## Cost posture

- Core infrastructure: hardware the owner already owns, a private network
  plan, and static hosting — effectively $0 marginal.
- Local models (embeddings, reranking) run on the box; cloud model spend
  is reserved for judgement work and ledgered per run. The standing budget
  envelope for the whole AI operation is roughly $10/month, with a hard
  extreme cap — enforced by seat discipline, not by hope.

## Known operational items (stated plainly)

A credible operations doc lists its own open items:

- One backend service file currently differs between repo and box; the
  drift check has flagged it repeatedly, the service is healthy, and which
  copy is authoritative is an open owner decision.
- A preview service on the box serves an old snapshot and is scheduled for
  refresh or retirement.
- Recent CI history includes a multi-day run of test failures that later
  returned to green without an established root cause; diagnosis is
  explicitly gated on the owner's go, and the failures are on record, not
  hidden.
- Automatic container birth (new domains/dictionaries) was approved by
  the owner on 2026-11-12 and the write protocol amended the same day;
  it is in staged rollout (shadow mode, then the demo instance, then
  the real brain) and is not yet running on the production brain.
