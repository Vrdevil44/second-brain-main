# Session Report - 2026-12-30 (Antigravity Backend Lane)

**Scope:** Synthetic data only. Zero personal/client data committed. Zero secrets printed. `knowledge-base.json` blocked (`HTTP 404`) on every port (`4173`, `3000`, `4174`, and box `8190`).

---

## 1. Achieved

### Target 1: Box SSH Access (Inside Guardrails)
- **PASS:** Verified `ssh -i C:\Users\vrdik\.ssh\box_antigravity -o IdentitiesOnly=yes test@100.106.133.39` (`wsl -u root`) operating strictly inside `/root/brain-next`.
- Confirmed `/root/brain-next/node/bin/node` (`v24.24.0`), zero reads/writes outside `/root/brain-next`, zero deletes, zero secrets/tokens printed, and `brain-backend` untouched.

### Target 2: Backend & Data-Layer Tests
- **PASS:** `node data-layer/src/verify.mjs` → **20/20 pass** (both on laptop Node `v24.16.0` and on box `/root/brain-next/node/bin/node` `v24.24.0`).
- **PASS:** `npm run test:msp` → **2/2 pass**.
- **PASS:** `npm run test:e2e` → **9/9 steps OK** on laptop.
- **PASS:** `node --test test/ask-actions.test.mjs` → **5/5 pass**.
- **PASS:** `npm test` (core suite on `8b51b91`) → **126 files, 1,122 tests, 1,121 passed, 0 failed, 1 skipped** (`16.57s`).

### Target 3: Box `/root/brain-next` Instance on Ports `3200` / `8190`
- **PASS:** Synced latest `5a2a918` code (`backend/`, `data-layer/`, `portal/`, `scripts/`, `training/`, `package.json`) into `/root/brain-next/repo` (additive tar extract, zero deletes).
- **PASS:** Restarted only the `/root/brain-next/node/bin/node` processes on ports `3200` and `8190` (`brain-backend` untouched, `/root/brain-next/auth.json` and `/root/brain-next/data` preserved).
- **PASS:** Verified live on the box:
  - `127.0.0.1:8190`: `/` (`200`), `/kb.html` (`200`), `/docs.html` (`200`), `/hands.html` (`200`), `/knowledge-base.json` (`404`).
  - `127.0.0.1:3200`: listening and auth-gated (`HTTP 401` on unauthenticated `/api/msp/health`).
  - Box Node `v24.24.0` test verification: `data-layer/src/verify.mjs` (`20/20`), `test/v2-events-api.test.mjs` (`PASS`: `289` things / `452` relations / `879` facts), `test/kb-live-board.test.mjs` (`PASS`).

### Target 4: Local `127.0.0.1:4173` Verification & Ask Propose-Then-Confirm Flow (`5a2a918`)
- **PASS (4/4 steps, 0 console errors, 0 failed network requests across 50 requests):**
  - Loaded `http://127.0.0.1:4173/` (`HEAD 5a2a918 · 631 nodes · 722 links`).
  - Step 1: Submitted `note: UI-AUDIT test, safe to ignore` → confirm card appeared (`Confirm and save` / `Cancel`, `"Nothing is saved until you confirm."`).
  - Step 2: Clicked `Cancel` → `"Cancelled. Nothing was saved."`.
  - Step 3: Re-submitted `note: UI-AUDIT test, safe to ignore` → confirm card reappeared cleanly.
  - Step 4: Clicked `Confirm and save` → `"Saved. No client was named, so it is filed unlinked."` (`DUMP-d07dc01b7b`).

### Major Backend Milestones Landed Today
- **Org Menu, Templates Apply, Onboarding Reconciliation & Audit Null Fix (`740564f`):** `GET /api/doc/orgs/:orgId/menu` (6 generic MSP groups), `POST /api/doc/orgs/:orgId/templates/apply`, `48 vs 22` template/onboard reconciliation, `POST /api/msp/dump` ingest + SSE, Screen Hands audit newest-first non-null fix.
- **Technical Plan Services (`5326094`, `838f918`, `ad00ddd`):** `/api/kb/*` telemetry + 1-beat growth replay, `/api/graph/unified` (`Core -> Company -> Clients -> projects/contacts/environments/sub-clients`), Screen Hands share-screen recording sessions (`/api/screen-hands/sessions/*`), local-only RFC 6238 TOTP vault (`/api/totp/*`, secrets never returned/exported), Outward Window privacy-gated advisory checks (`/api/outward/*`), Ask doc & dump reader, pre-create onboarding preview (`/api/doc/onboard/preview`), `/api/stream` SSE broadcast bridge.
- **KB Live Board Part A (`0596a2f`):** `/api/kb/board`, `/api/kb/growth` (multi-series + restarts), `/api/kb/lifecycle`, `/api/kb/facts`, `/api/kb/activity`, `/api/kb/standing`, `/api/kb/stage/:id/events`, `/api/kb/build`, and `/api/stream` `event: kb` pulses.
- **Shared Synthetic Seed (`780bac1`):** Idempotent `npm run seed:demo` (`scripts/seed-demo.mjs` + `backend/data/demo-clients.json`, 12 synthetic MSP clients).
- **Event-Sourced Data Layer & `/api/v2/*` (`491fb49`):** Imported `data-layer/` (`20/20 pass`), built `backend/events-store.mjs` backed by `data-layer/src/fold.mjs` (`countsOf` single counter: `289` things, `452` relations, `879` facts, `14` open asks), wired `/api/v2/{counts,graph,registry,timeline,events,entity/:id,search,path,classify,health,stream}`.
- **GPU Training Lane Backend (`13c466d`):** `backend/training-lane.mjs` + `/api/training/{status,chunks,runs,gate,rollback}` enforcing `10h/wk` and `4h/run` caps, `chunk-001` SHA-256 verification, `scripts/distill-gate.mjs` eval gate, `local-max-vN` versioning, and instant rollback.

---

## 2. Failed
- **`scripts/msp-e2e-smoke.mjs` on box `/root/brain-next/repo`:** Returned `AssertionError: 0 !== 10` on the box because `/root/brain-next/repo` is an unpacked copy without `.git` (so `showMaster("portal/graph.json")` behaves differently from a git clone). Core v2 + KB board tests passed on the box (`3/3`), and `npm run test:e2e` passed `9/9` on the laptop. Next cleanup: make `showMaster` fall back directly to `portal/graph.json` on disk when `.git` is absent.

---

## 3. Unverified
- **Authenticated HTTP calls against box `127.0.0.1:3200`:** Unauthenticated requests returned `HTTP 401` as expected; authenticated calls were intentionally skipped to strictly honor the rule never to read `/root/brain-next/auth.json`.
- **Live Kaggle GPU weekly quota:** Requires Vibhu's signed-in browser session on Kaggle before launching the first `chunk-001` LoRA run (never assumed from old numbers).

---

## 4. Commit Reference
- **Base HEAD before this report:** `8b51b91` (including Antigravity commits `740564f`, `5326094`, `838f918`, `ad00ddd`, `0596a2f`, `780bac1`, `491fb49`, `cd3f6ee`, `3d68a91`, `13c466d`, plus Claude portal/Ask commits through `8b51b91`).

---

## 5. Next Steps

### 5.1 AI Model Hookup
- Wire local Ollama inference on the box (`i5-8250U`) strictly against `/api/v2/entity/:id` context packs, `/api/v2/search`, `/api/v2/path`, and `/api/v2/counts` (never raw event logs; always cite entity IDs and say `"Unrecorded"` when absent).
- Keep AI **OFF by default** with an explicit opt-in toggle and budget/latency guard.
- Run the first behaviour-only LoRA on Kaggle for `training/chunks/chunk-001` after Vibhu confirms live Kaggle quota, then gate via `POST /api/training/gate` (`scripts/distill-gate.mjs`) before promoting `local-max-v1`.

### 5.2 Naming and Tool Purpose
- Lock the product's external name and positioning: a **living, self-healing MSP documentation platform** (deep IT-documentation core underneath + 3D knowledge-graph brain and adaptive onboarding on top).
- Keep **Screen Hands** strictly as the name of the accessibility-tree screen-control/procedure feature, not the documentation tool itself.

### 5.3 Documentation
- Import Vibhu's trusted MSP standard guide pack ("knock-knock" 50-60 SOP/operations guides) into `/api/doc/templates` alongside the 56 ITDock structural templates.
- Once Claude completes the portal switch to `/api/v2/graph` and `/api/v2/timeline`, retire the legacy `/api/doc` + `/api/msp` dual-graph sources per `data-layer/BUILD-SPEC.md` Section 5.
- Fix `showMaster` non-git fallback so `scripts/msp-e2e-smoke.mjs` runs `9/9` cleanly on unpacked box deploys too.

### 5.4 Outward Window Purpose and On-Demand Fetch
- Keep the Outward Window strictly scoped to **generic tool, procedure, firmware, and CVE vulnerability advisories** — never sending passwords, secrets, personal names, emails, or client PII (`422` privacy gate already enforced in `backend/outward-window.mjs`).
- Add opt-in **on-demand live fetch** behind `POST /api/outward/check` targeting allow-listed public vendor/NVD/advisory endpoints (with timeout, rate limit, and response sanitization) so the grey outward node pulses only during real lookups.

### 5.5 Settings Features
- Build a unified Settings panel backed by clean local config endpoints:
  - Write-token (`MSP_WRITE_TOKEN`) status and rotation helper
  - Configurable freshness SLA windows per asset/domain type (e.g., Backups `14d`, Network `30d`, Compliance `90d`)
  - Backup trigger + restore drill status (`scripts/msp-backup.mjs`)
  - Outward Window on/off switch and allowed advisory sources
  - Local-only TOTP vault management (`/api/totp/*`, never exporting secrets)
  - AI inference toggle (default OFF) and active adapter version / rollback control (`/api/training/status` & `/api/training/rollback`)

### 5.6 Sellable Readiness
- **Repository boundary:** Create a fresh private product repository; keep public `second-brain-main` strictly synthetic demo + docs.
- **Multi-tenant & hosting boundary:** Provision isolated single-tenant Canadian cloud VMs (never host paying client production data on the home box).
- **Security before first client:** Real authentication with MFA, RBAC (`Owner`, `Admin/Tech`, `Read-Only`), per-tenant database isolation with cross-tenant tests, immutable audit log, vault pointers only (zero plaintext credentials), encrypted 3-2-1 backups with a written restore drill, per-client open export + certified delete, PIPEDA/BC PIPA legal/insurance review, and an external pentest gate.
