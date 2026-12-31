# Second Brain — Main Dev House Plan

Single canonical plan for **Max + Claude + Antigravity + Vibhu**. Every seat appends dated updates to the **Seat Updates Log** below.
For the full phased roadmap to a deployable client product (Phases 0–6, architecture, security/RBAC, multi-tenant box hub, Vercel cutover, and pilot launch), see **[docs/DEPLOYABLE-PRODUCT-PLAN.md](./DEPLOYABLE-PRODUCT-PLAN.md)**.

---

## 1. Architecture (Locked)
- **Code on laptop:** `c:\Users\vrdik\Desktop\Max\second-brain-main` (local Node 24+ dev, zero cloud dependency).
- **Sync via GitHub:** `Vrdevil44/second-brain-main` (`main` branch, LF line endings via `.gitattributes`, clean synthetic history).
- **Display via Vercel (LATER — PREP ONLY):** Static display of the original Second Brain 3D graph portal: root `vercel.json` builds `dist-portal/` from `portal/` via `scripts/build-portal-dist.mjs` (owner direction 2026-12-29 19:43 MST; simplified `ui/orb` is a theme reference only, never the deploy output). **No Vercel deploy or cutover until Vibhu approves.**
- **Data on dedicated box (LATER):** Self-hosted synthetic/operational data hub with durable state, write-token guard (`MSP_WRITE_TOKEN`), rate limiting, export/import snapshots, and rotated backups. **No box migration or real data until Vibhu approves.**

---

## 2. Seat Ownership
| Seat | Owns | Must NOT Touch |
| :--- | :--- | :--- |
| **Claude** | `ui/orb/` visual rebuild, 3D orb/jaali/panels UX, concept docs | `backend/`, `scripts/` |
| **Antigravity** | `backend/`, engine, `scripts/`, `test/`, `docs/msp-api-contract.md`, `docs/local-demo-runbook.md`, root `vercel.json` prep | `ui/orb/` source, `portal/knowledge-base.json` |
| **Max** | Manager, independent GitHub & fresh-clone verification, hourly updates to Vibhu | Direct code edits |
| **Vibhu** | Final eye, product direction, visual approval, Vercel/box cutover & remediation calls | — |

---

## 3. Urgent Visual Target — `[FOR VIBHU REVIEW]`
Vibhu rejected the previous planet-only orb look (*"ye brain nahi lag raha"*). Target sits between the old portal's dense jaali/panels and the approved orb glow:
- **Canvas:** Pure black void background
- **Centerpiece:** Big cortex-folded teal / purple / pink orb with dense node **jaali** (mesh/lattice) and a glowing **star-heart core**
- **Left rail:** Icon sidebar + **Domains / Relations** panel
- **Top bar:** **Dump** / **Sync** / **Synced** controls
- **Right panel:** **Focus** panel
- **Bottom bar:** **Ask** + **Explore / Map / Connect / Analyze** controls
- **Explicit exclusions:** **No lat/lon**
- **Definition of done:** **Screenshot proof required before marking done**

---

## 4. Current Verified Status (as of 2026-12-31)
- **GitHub `origin/main` baseline:** `93183ed` (verified 2026-12-31 15:52 MST run: Ask maturity by region/status (average/median per group + highest/lowest ranking) and at-median/at-average users/devices/sites rosters landed and pushed; services were down at run start, restarted via `dev:all`, watchdog restarted backend onto new code — 4173 original portal `200`, 4174 orb `200`, backend `3000` health ok at `93183ed`, `knowledge-base.json` `404` on 4173, `msp-search-ask` 218/218, `test:msp` 2/2, `test:e2e` 9/9, screenshot proof read (original coloured node graph, HEAD chip, DEMO DATA, Dump/Ask/Gravity, zero console exceptions). No visual change; owner eye verdict still pending.)
- **Owner direction 2026-12-29 19:43 MST is live:** original Second Brain 3D graph portal (`portal/`) is the MAIN experience at `http://127.0.0.1:4173` (node drag/zoom/click, domains, relations, search, Ask, Dump, Sync, synthetic MSP data: 45 things / 81 facts / 90 relations, 486 nodes / 571 links on canvas); `ui/orb` is a secondary visual theme reference only at `4174`; backend at `3000`. Screenshot proof at HEAD `9263449` checked against the old portal target (dense domain-coloured node jaali on black void, Dump/Sync top bar, Ask bottom right). Owner eye verdict in his own tab still pending — no visual change without it.
- **Verified 2026-12-31:** `4173` root `200`, `4174` root `200`, backend health `200`; `portal/knowledge-base.json` returns `404` on all three ports; `npm run test:msp` 2/2 pass; `npm run test:e2e` 9/9 pass; public synthetic demo `https://vrdevil44.github.io/second-brain-main/` returns `200` (static demo snapshot, not connected to the home backend).
- **Still parked for Vibhu:** `portal/knowledge-base.json` public-repo remediation, pilot hosting/sign-in/first connector, Vercel display cutover, box data-hub deployment.
- Earlier baseline (2026-12-29): `a7fa6b0` (clean LF checkouts verified on both Windows ROG and fresh Linux clone)
- **Key milestones landed:**
  - `75a53e1` — Consolidated `second-brain-demo` (synthetic MSP dataset) + `brain-office` architecture docs
  - `beaead0` — Scrubbed engine, 3D portal, 10-client synthetic MSP demo, 235 unit tests (`0` PII hits)
  - `6baf63a..6dd82da` — Fast Windows/Linux core `npm test`, local `127.0.0.1:3000` backend wiring, self-healing loop (`/staleness`, `/questions`, `/answer`, `/changelog`, `/summary`, `/graph`), E2E flow test, runbook
  - `805c343` / `6347e3a` — Scoped local-orb CORS + one-command `npm run dev:all` serving new Orb (`4173`) + Backend (`3000`) + Legacy Portal (`4174`)
  - `256e685` / `8dc4fad` / `7016c9a` / `6d7cbd0` — `GET/PATCH /api/msp/records/:id`, `GET /api/msp/records`, `GET /api/msp/health`, timing-safe `MSP_WRITE_TOKEN` guard, per-IP write rate limit (`429`), security headers, structured access logs
  - `dd07576` — Cross-platform `.gitattributes` (`eol=lf`) + canonical LF `backend-manifest.json` (verified green on fresh Linux clone)
  - `958d04f` / `a7fa6b0` — State portability (`/export`, `/import`, `/meta`) + rotated backup & isolated restore drill (`npm run backup`, `npm run restore-drill`)
  - `21cfa76` / `df82bf7` / `19cfa22` / `a23c954` / `720dada` / `4b7be6d` — Claude `ui/orb` integration, live API wiring, search/filter, write-token UI, accessibility

---

## 5. Active Task List
| Task | Owner | Status | Marker |
| :--- | :--- | :--- | :--- |
| Visual rebuild of `ui/orb` to match brain jaali/panels target + screenshot proof | Claude | `in_progress` | `[FOR VIBHU REVIEW]` |
| Synthetic MSP backend API, persistence, write guard, rate limit, portability, backup/restore drill | Antigravity | `done` | `[FOR MAX REVIEW]` |
| `docs/MAIN-PLAN.md` + Vercel display prep (`vercel.json` + display-mode privacy test, no deploy) | Antigravity | `done` (`7109cf5`) | `[FOR MAX REVIEW]` |
| End-to-end 9-step living-documentation smoke (`scripts/msp-e2e-smoke.mjs`, `npm run test:e2e`) | Antigravity | `done` (`1868c00`) | `[FOR MAX REVIEW]` |
| Deterministic Ask & Search API (`GET /api/msp/search`, `GET /api/msp/ask`) for orb Ask box | Antigravity | `done` (`0560db4`) | `[FOR MAX REVIEW]` |
| Synthetic record creation (`POST /api/msp/records`, slug + 409/400/422 + graph/summary reconcile) | Antigravity | `done` (`a31d05f`) | `[FOR MAX REVIEW]` |
| Record update parity (`PATCH /api/msp/records/:id` mirroring create guards + search/summary reconcile) | Antigravity | `done` (`3c5fbe9`) | `[FOR MAX REVIEW]` |
| Read-side completeness (`GET /api/msp/records/:id` & `GET /api/msp/changelog` strict limit + summary reconcile) | Antigravity | `done` (`1932683`) | `[FOR MAX REVIEW]` |
| Orb jaali graph (`GET /api/msp/graph` deterministic `id/name/domain/status/stalenessDays`, `source/target/relation` edges, `counts` reconcile, `400` bad params) | Antigravity | `done` (`29a7bea`) | `[FOR MAX REVIEW]` |
| Backend stability & `dev-all.mjs` watchdog (pipe drain to `.brain/dev-all.log`, auto-restart on crash, port-in-use guard, graceful shutdown) | Antigravity | `done` (`987bdc3`) | `[FOR MAX REVIEW]` |
| Live-state rename propagation & single-source `computeSyntheticCounts` parity across graph/summary/search/ask | Antigravity | `done` (`568b2ab`) | `[FOR MAX REVIEW]` |
| 4173 latest `1dabffb` dist SHA verification, 5-min stay-up soak & canonical counts contract (`computeSyntheticCounts`) | Antigravity | `done` (`4709da9`) | `[FOR MAX REVIEW]` |
| Missing-filter predicate unification (`state=missing`/`missing-info`) & `POST /api/msp/answer` summary + restart persistence parity | Antigravity | `done` (`8b889a6`) | `[FOR MAX REVIEW]` |
| Owner Direction Change (7:43 PM MST): swap `dev-all.mjs` so original `portal/` = MAIN (`4173`), `ui/orb` = secondary (`4174`), `backend` = `3000`, `knowledge-base.json` `404` on all ports | Antigravity | `done` | `[FOR MAX REVIEW]` |
| Remediation decision on `portal/knowledge-base.json` (currently blocked `404` on backend & excluded from display) | Vibhu | `parked` | `[FOR VIBHU REVIEW]` |
| Vercel display cutover & box data-hub deployment | Vibhu + Max | `parked` (later) | `[FOR VIBHU REVIEW]` |

---

## 6. Definitions, Review Markers & Scope-Creep Guard
- **Review markers:**
  - `[FOR MAX REVIEW]` — Ready for manager verification (tests, hashes, fresh-clone check).
  - `[FOR VIBHU REVIEW]` — Requires owner eye/decision (visual sign-off, cutover, remediation).
- **Hard guardrails (never violated):**
  1. **Synthetic data only:** Zero personal data, family names, personal hosts, or real credentials in repo, logs, or API responses.
  2. **`portal/knowledge-base.json` blocked:** Never loaded or served by backend (`HTTP 404`) and excluded from the Vercel deploy bundle (`dist-portal/`, enforced by `scripts/build-portal-dist.mjs`).
  3. **Immutability:** `portal/graph.json` and `demo/clients/master/clients.csv` are never mutated by runtime writes (writes go only to gitignored `.brain/`).
  4. **Lane discipline:** Never edit another seat's active directory; always `git pull --rebase` before pushing.
  5. **Scope-creep guard:** No new frameworks, no premature Vercel deploy, no box migration, no speculative endpoints outside the active manager call.

---

## 7. Seat Updates Log (Append-Only)
- **2026-12-29 18:40 MST — Antigravity:** Created `docs/MAIN-PLAN.md`, added Vercel display prep (`vercel.json` targeting `ui/orb/dist`, `docs/vercel-display-env.example`, and `test/vercel-display-prep.test.mjs` proving `knowledge-base.json` is never exposed in display mode). `[FOR MAX REVIEW]`
- **2026-12-29 18:45 MST — Antigravity:** Added 9-step HTTP end-to-end living-documentation smoke (`scripts/msp-e2e-smoke.mjs`, `npm run test:e2e`, `test/msp-e2e-smoke.test.mjs`) covering health/404 guard -> summary -> questions -> token-guarded answer -> changelog -> records stale drop -> export SHA-256 -> import to second fresh state -> meta reconciliation. `[FOR MAX REVIEW]`
- **2026-12-29 18:50 MST — Antigravity:** Added deterministic no-LLM `GET /api/msp/search` and `GET /api/msp/ask` endpoints for the orb Ask box with strict 400 validation, synthetic-only citations, and `test/msp-search-ask.test.mjs`. `[FOR MAX REVIEW]`
- **2026-12-29 18:55 MST — Antigravity:** Added `POST /api/msp/records` (201 creation, strict allow-list, deterministic slug + collision suffix, duplicate exact name 409, 400/422/401/429 guards, immediate graph/summary/search reconciliation, `test/msp-create-record.test.mjs`). **FOR-CLAUDE:** Create Record UI can wire to `POST /api/msp/records` later (see `docs/msp-api-contract.md`). `[FOR MAX REVIEW]`
- **2026-12-29 19:00 MST — Antigravity:** Upgraded `PATCH /api/msp/records/:id` to full create-guard parity (`name` with `409` dup guard, `domain`, `relations`, `notes`, `lastVerified`, `complianceReviewed`, `migrationPlanConfirmed`, `status`, returning reconciled `summary` + immediate `search` sync). **FOR-CLAUDE:** Edit Record UI in `ui/orb` can PATCH any of those 8 fields directly (see `docs/msp-api-contract.md`). `[FOR MAX REVIEW]`
- **2026-12-29 19:04 MST — Antigravity:** Hardened read-side completeness on `GET /api/msp/records/:id` (reconciled `summary` + calm `404`) and `GET /api/msp/changelog` (strict `1..200` `limit` returning `400`, sanitized `create`/`patch`/`answer` entries with zero token leaks, reconciled `summary`, `test/msp-read-completeness.test.mjs`). **FOR-CLAUDE:** Focus History UI can wire directly to `GET /api/msp/records/:id` and `GET /api/msp/changelog?limit=20`. `[FOR MAX REVIEW]`
- **2026-12-29 19:08 MST — Antigravity:** Upgraded `GET /api/msp/graph` for the orb jaali: deterministic `nodes[]` (`id`, `name`, `domain`, `status`, `stalenessDays` + `label`/`state`/`ageDays` aliases), deterministic `edges[]` (`source`, `target`, `relation` derived from synthetic links + `record.relations`, 100% verified endpoint existence), `counts` + `summary` reconciling 1:1 with `/api/msp/summary`, strict `windowDays`/`asOf` calendar validation returning `400` zero-change, and `test/msp-orb-jaali-graph.test.mjs`. **FOR-CLAUDE:** Orb jaali can read `nodes[].{id,name,domain,status,stalenessDays}`, `edges[].{source,target,relation}`, and `counts` directly from `GET /api/msp/graph` (see `docs/msp-api-contract.md`). `[FOR MAX REVIEW]`
- **2026-12-29 19:11 MST — Antigravity:** Hardened `scripts/dev-all.mjs` and `backend/server.mjs` after the 7:03 PM MST live-check outage: root-caused (1) daemon restart kill during Vibhu's check + (2) un-drained `stdio` pipes in `dev-all.mjs` (64 KB buffer stall risk on structured logs) + zero crash watchdog/log file/port-in-use guard. Added persistent `.brain/dev-all.log` draining all child output, `.brain/dev-all-pids.json`, pre-flight port-in-use check, automatic restart-on-crash watchdog with backoff & health verification, graceful `SIGTERM`/`SIGINT` shutdown, and `test/dev-all-watchdog.test.mjs`. `[FOR MAX REVIEW]`
- **2026-12-29 19:15 MST — Antigravity:** Unified live-state rename/domain propagation across `GET /api/msp/graph`, `GET /api/msp/search`, `GET /api/msp/ask`, and `GET /api/msp/records/:id` (fixing stale static `gNode.domain` in search/ask), extracted single-source `computeSyntheticCounts` shared by `summary` and `graph`, and added `test/msp-rename-and-counts-parity.test.mjs` proving rename propagation + 1:1 counts equality across create/PATCH/answer mutations. `[FOR MAX REVIEW]`
- **2026-12-29 19:22 MST — Antigravity:** Verified `http://127.0.0.1:4173/` serves exact `1dabffb` `ui/orb/dist/index.html` (`657,123 B`, `sha256=7a9ee457...`), documented canonical counts contract (`totalRecords`, `fresh`, `stale`, `missingInfo`, `openQuestions`, `changelogTotal`; single-source `computeSyntheticCounts` shared by `summary` and `graph`; `fresh + openQuestions === totalRecords` while `stale` and `missingInfo` can overlap), and completed 5-minute 30s-interval stay-up soak across `4173`/`3000`/`4174`. **FOR-CLAUDE:** Read top-bar & Focus counts directly from `GET /api/msp/graph` (`counts`) or `GET /api/msp/summary` (never local `0/10/0` seed fallback); see `docs/msp-api-contract.md`. `[FOR MAX REVIEW]`
- **2026-12-29 19:27 MST — Antigravity:** Unified `isRecordFresh` / `isRecordStale` / `isRecordMissingInfo` predicates across `computeSyntheticCounts` and `GET /api/msp/records` (adding `state=missing` alias for `missing-info` so `matched === summary.missingInfo` 1:1), added reconciled `summary` to `POST /api/msp/answer` response, added `test/msp-counts-missing-and-answer-parity.test.mjs`, and proved live `answer -> summary -> graph -> records -> dev:all restart -> summary` persistence parity. `[FOR MAX REVIEW]`
- **2026-12-29 19:52 MST — Antigravity:** Applied Owner Direction Change (7:43 PM MST): swapped `scripts/dev-all.mjs` so original `portal/` is MAIN at `http://127.0.0.1:4173`, `ui/orb` is secondary/theme reference at `http://127.0.0.1:4174`, and `backend` stays at `http://127.0.0.1:3000` (watchdog/logging intact); hardened `scripts/serve-portal.mjs` so `knowledge-base.json` returns `HTTP 404` on every port (`4173`, `3000`, `4174`). `[FOR MAX REVIEW]`
- **2026-12-29 21:58 MST — Antigravity:** Merged Claude's v2 reviewed plan, Max's product/pricing/pilot/no-home-box-client-data rules, and Rationale Layer UI principles into a single unified `docs/DEPLOYABLE-PRODUCT-PLAN.md` (Phases 0–7: security/tenancy/MFA/audit moved to Phase 1 before any client import, fresh private `product` repo recommended in Phase 0, vault pointers only, AI off by default, 3-2-1 backups + written restore drill, PIPEDA/BC PIPA + pentest + insurance in Phase 6, decisions D1–D11). `[FOR VIBHU REVIEW]`
- **2026-12-30 12:00 MST — Antigravity:** Audited original Vercel `second-brain` deployment (`dpl_2sbWj2QcxiejjytxoKGxkHN9PKx1`, `b107149c`) and closed backend gaps in synthetic mode: upgraded `POST /api/portal-ask` (`backend/ask-stub.mjs`) from `503` stub to live deterministic `self_state` answers with citations, and added `POST /api/msp/dump`, `GET /api/msp/dumps`, `POST /api/msp/sync`, and `GET /api/msp/updates` (all token-guarded/rate-limited/secret-scanned/reconciled 1:1 with `/api/msp/summary`, `test/msp-portal-bridge-endpoints.test.mjs`). **FOR-CLAUDE:** Original portal's Ask, Dump, Sync, and Updates drawer can now wire directly to `/api/portal-ask`, `/api/msp/dump`, `/api/msp/sync`, and `/api/msp/updates` on `127.0.0.1:3000`. `[FOR MAX REVIEW]`
- **2026-12-30 12:08 MST — Antigravity:** Built the basic-first-but-advanced MSP Documentation Core (`backend/msp-doc-core.mjs`, wired under `/api/doc/*` in `backend/server.mjs`): Organizations, 3-level Documents (`guide` / `client-profile` / `user-profile`) with immutable Revisions (also projectable as separate graph nodes via `?includeRevisions=true`), Vault-Pointer Passwords (`HTTP 422` refusal on plaintext password fields or secret values), Configurations, Templates (honestly flagged `awaiting-knock-knock-msp-guides` — zero invented guide prose), Adaptive Onboarding (`GET /api/doc/onboard/questions`, `POST /api/doc/onboard` adapting domains/docs/vault-slots/configs to `cloud` / `hybrid` / `on-prem`), and Brain Graph projection (`GET /api/doc/graph`, `GET /api/doc/orgs/:orgId/graph`), verified in `test/msp-doc-core.test.mjs`. **FOR-CLAUDE:** Portal can wire client-domain view, manual doc/password/config editing, and adaptive onboarding flow to `/api/doc/*` on `127.0.0.1:3000`. `[FOR MAX REVIEW]`
- **2026-12-30 12:14 MST — Antigravity:** Built Screen Hands Phase 2 (`scripts/screen-hands-uia.ps1` + `backend/screen-hands.mjs` + `/api/screen-hands/*` in `backend/server.mjs` + `test/screen-hands.test.mjs`): real Windows UI Automation (accessibility-tree) executor reading elements (not pixels), batched single-loop execution, Esc kill switch (`GetAsyncKeyState(0x1B)`), password-field redaction at OS UIA boundary, clean-room Freefall-pattern planner + safety gate (asks before `send`/`delete`/`pay`/`credential`/`quit_close`), dry-run default, procedure record/replay, and append-only audit log. **FOR-CLAUDE:** Procedure recorder/viewer UI can wire to `GET/POST /api/screen-hands/procedures`, `POST /api/screen-hands/replay`, `GET /api/screen-hands/inspect`, and `GET /api/screen-hands/audit`. `[FOR MAX REVIEW]`
- **2026-12-30 12:35 MST — Antigravity:** Completed speed-run backend sprint: (1) Env-only Tailnet Box bridge (`backend/box-bridge.mjs`, `docs/box-tailnet-env.example`, `/api/box/status`, `/api/box/health`, `POST /api/box/roundtrip`, zero secrets/hostnames in repo, honest local fallback, raw DB never exposed); (2) Real-time typed SSE Change Event Bus + 200-event replay ring buffer (`backend/msp-sse-bus.mjs`, `GET /api/msp/stream` with `Last-Event-ID`/`?since=` + `core.pulse`, `GET /api/msp/events`); (3) Downloadable exports (`GET /api/doc/export`, `GET /api/screen-hands/export` with `Content-Disposition: attachment`); (4) Screen Hands Phase 2+ UIA `snapshot` with `@eN` refs (`GET /api/screen-hands/snapshot`) + background instant commands (`POST /api/screen-hands/instant`). `[FOR MAX REVIEW]`
- **2026-12-31 07:28 MST — Max:** Verified owner direction 2026-12-29 19:43 MST still holds at HEAD `9263449`: original 3D graph portal main on `4173` (screenshot proof checked, synthetic data, Dump/Sync/Ask/search present), orb secondary theme reference on `4174`, backend `3000`, `knowledge-base.json` `404` on all ports, `test:msp` 2/2 and `test:e2e` 9/9 green, public synthetic demo `200`. Refreshed Section 4 of this plan to the 2026-12-31 verified state (it still showed the 2026-12-29 baseline). No visual change made; owner eye verdict, kb.json remediation, pilot and cutover decisions remain parked for Vibhu. `[FOR VIBHU REVIEW]`
