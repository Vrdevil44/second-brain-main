# Second Brain — Full Bottom-Up System & Connectivity Audit (2026-12-30)

**Scope:** 28 concrete features, buttons, routes, pipelines, and data-layer contracts audited bottom-up across `data-layer/`, `backend/`, `scripts/`, `portal/`, and `/root/brain-next` (box). Synthetic data only. Zero personal data or secrets.

---

## Executive Summary
- **Controls & Route Integrity:** `0` unbound HTML buttons across `index.html` (57 controls), `kb.html`, `docs.html`, `hands.html`; `0` portal API calls hitting missing backend routes.
- **Core Bottlenecks Found:** 29 backend routes are built and tested but not yet surfaced in the UI; 2 graph worlds coexist during the v2 migration; `POST /api/portal-ask-confirm` does not yet broadcast SSE to the live graph/KB; `POST /api/msp/dump` does not yet attach `/api/v2/classify` proposals; `/api/settings` has no backend persistence yet; and `/api/outward/check` has only 4 advisories.

---

## Bottom-Up 28-Item Audit Matrix (Foundation → API → Real-Time → UI → Ops)

### Layer 1 — Data Layer & Storage Foundation
| # | Feature / Component | Current State | Gap / Risk | Priority | Action |
|---|---|---|---|---|---|
| 1 | Event-sourced log (`data-layer/out/events.jsonl` + `backend/events-store.mjs`) | `20/20` verify pass; canonical `289` things / `452` relations / `879` facts | Post-append healing detectors (`duplicate-entity`, `unowned-client`) not yet auto-emitting `heal.proposed` | **P0** | Add detectors in `EventsStore.appendEvents()` |
| 2 | Single counter (`countsOf`) | Exact parity across `/api/v2/counts`, `/api/v2/graph`, `/api/v2/timeline` | Legacy `portal/graph.json` + `/api/doc/graph` (`631` nodes) still coexist until portal v2 switch | **P1** | Keep both clean until Claude completes portal v2 switch, then retire legacy dual-graph |
| 3 | Box non-git synthetic isolation (`showMaster`) | Fixed in `baebeb3` (`BRAIN_SYNTHETIC_ONLY=1`); `9/9` E2E passes on box | None — keep `BRAIN_SYNTHETIC_ONLY=1` on box `3200` | Done | Verified `9/9` on box |
| 4 | Immutable seed protection (`portal/graph.json`, `data-layer/out/events.jsonl`) | Hash-verified immutable; working copies in gitignored `.brain/` & `/root/brain-next/data` | None | Done | Enforced by automated tests |
| 5 | Privacy & `knowledge-base.json` 404 gate | Blocked `HTTP 404` on `4173`, `3000`, `4174`, `8190` | Public repo history still contains old `portal/knowledge-base.json` (pending owner decision D3) | **P1** | Fresh private product repo before any client pilot |
| 6 | Shared synthetic seed (`npm run seed:demo`) | 12 synthetic clients idempotent (`780bac1`) | Not yet auto-invoked by `dev:reset` optional flag | **P2** | Keep explicit `npm run seed:demo` after `dev:reset` |

### Layer 2 — Backend APIs, Guards & Pipelines
| # | Feature / Component | Current State | Gap / Risk | Priority | Action |
|---|---|---|---|---|---|
| 7 | `POST /api/portal-ask-confirm` (`backend/server.mjs`) | Executes confirmed Ask note saves (`5a2a918`) | Does **not** emit `mspEventBus.emit("msp.dump", ...)` so graph & KB don't pulse on Ask-confirmed notes | **P0** | Emit `mspEventBus.emit("msp.dump", ...)` + `event: kb` on confirmed save |
| 8 | `POST /api/msp/dump` (`backend/server.mjs` + `msp-self-healing.mjs`) | Ingests text, links clients, indexes in Ask (`ad00ddd`) | Does **not** attach `v2Store.classify({ text })` structured proposal (`Vendor`/`Contract`/`Incident`/`Asset`) | **P0** | Attach `classification` proposal from `v2Store.classify` on every dump response |
| 9 | Unified Settings API (`GET/PATCH /api/settings`) | Missing — Settings panel in `index.html` stores only in browser `localStorage` | Freshness SLA days, Outward Window on/off, AI-off toggle, and idle timeout aren't synced to backend | **P0** | Build `backend/settings-store.mjs` + `GET/PATCH /api/settings` (gitignored `.brain/settings.json`, AI default OFF) |
| 10 | Outward Window (`backend/outward-window.mjs`, `/api/outward/*`) | Privacy gate (`422` on passwords/emails/names) live | Only 4 advisories; needs full 14-topic MSP advisory catalog (Firewall, M365, Entra, Backup, AD, Intune, VMware/Hyper-V, Wi-Fi/Switch, DNS/DMARC, RMM, Endpoint, VPN, Licensing, Compliance) | **P0** | Expand deterministic MSP advisory catalog + add opt-in `enabled` setting check |
| 11 | Local-only TOTP Vault (`backend/totp-vault.mjs`, `/api/totp/*`) | Pure RFC 6238 HMAC-SHA1, secrets local-only never returned | Not surfaced in KB Command Center or Docs | **P1** | Wire `/api/totp/entries` status into KB Command Center (metadata only, zero secrets) |
| 12 | Tailnet Box Bridge (`backend/box-bridge.mjs`, `/api/box/*`) | Env-only config, `/api/box/status`, `/api/box/health`, `/api/box/roundtrip` | Not surfaced in KB Command Center | **P1** | Surface live Box Bridge status + 1-click synthetic roundtrip in KB Command Center |
| 13 | Documentation Core (`/api/doc/*`) | 56 ITDock templates, org menu (6 groups), `templates/apply`, `onboard/preview`, immutable revisions | Waiting on owner's 50-60 "knock-knock" SOP guide pack import | **P2** | Import guide pack via `/api/doc/templates` once provided |
| 14 | Screen Hands Phase 2 (`/api/screen-hands/*`) | Windows UIA executor (`48.7ms`), safety gate (`409`), Esc kill, password block (`422`), share-screen recording sessions | Needs live replay progress SSE frames per step | **P2** | Emit per-step SSE progress during real replay |
| 15 | GPU Training Lane (`/api/training/*`) | `10h/wk` + `4h/run` caps, `chunk-001` SHA-256 verification, `distill-gate.mjs` eval gate, `local-max-vN` rollback | First Kaggle LoRA run awaits Vibhu's live Kaggle quota check | **P2** | Launch `chunk-001` run after quota confirmation |
| 16 | Write Auth, Rate Limiting & Security Headers | `MSP_WRITE_TOKEN` timing-safe compare, per-IP `429`, `nosniff`/`no-store`/CORS allow-list | Add `PATCH /api/settings` under same write guard | **P0** | Guard `/api/settings` writes with `verifyMspWriteToken` + rate limiter |

### Layer 3 — Real-Time SSE & Graph Connectivity
| # | Feature / Component | Current State | Gap / Risk | Priority | Action |
|---|---|---|---|---|---|
| 17 | `/api/stream` SSE bridge (`backend/msp-sse-bus.mjs`) | Broadcasts `event: graph` + `event: kb` on doc/msp writes | Ask-confirm & settings changes didn't emit yet | **P0** | Emit `kb` + `graph` on Ask-confirm, outward checks, settings updates |
| 18 | `/api/v2/stream` SSE (`backend/events-store.mjs`) | Emits `ready`, `event`, `heartbeat` | Wire `v2.events_appended` into `kb` stage `consolidation` | **P1** | Map `v2.*` in `mapEventTypeToKbStage` |
| 19 | `GET /api/graph/unified` (`Core -> Company -> Clients -> ...`) | `199` nodes / `255` edges, `15/15` clients linked | Retire once portal switches to `/api/v2/graph` | **P2** | Keep working until Claude completes v2 graph switch |

### Layer 4 — Frontend Pages & Interactive Controls
| # | Feature / Component | Current State | Gap / Risk | Priority | Action |
|---|---|---|---|---|---|
| 20 | Knowledge Base Bento Command Center (`portal/kb.js`) | Upgraded (`baebeb3`): Sync now, Rebuild graph, GPU Training, Outward check, live SSE `kb` pulses, stage drawers | Add **Box Bridge**, **v2 Event Store Health** (`open_asks`, `open_heals`, `stale_fields`, `count_drift`), **TOTP Vault count**, and **Settings** controls into Machine Room | **P1** | Wire all 4 into `portal/kb.js` Machine Room |
| 21 | Main 3D Brain Portal (`portal/index.html`, `app.js`, `universe.js`) | Faint shell + centre-of-mass drag + grey outward node (`3d68a91`); Ask propose/cancel/confirm 4/4 PASS (`5a2a918`) | Claude's lane — do not edit `universe.js`/`live.js`/Ask files | Hold | Hand off v2 `/api/v2/graph` + `/api/v2/timeline` readiness to Claude at 5:20 |
| 22 | Documentation UI (`portal/docs.html`, `docs.js`) | Live on `/api/doc/*` with pre-create counts (`8d7d670`) | Wire `GET /api/doc/orgs/:orgId/menu` 6-group badges in next Claude pass | Hold | Backend endpoint already live & verified |
| 23 | Screen Hands UI (`portal/hands.html`, `hands.js`) | Procedures, approval prompt, audit newest-first, record-and-learn tab (`8d7d670`) | Working cleanly | Done | Verified |

### Layer 5 — Box, Watchdog & Operations
| # | Feature / Component | Current State | Gap / Risk | Priority | Action |
|---|---|---|---|---|---|
| 24 | Box `/root/brain-next` (`3200` + `8190`) | Node `v24.24.0`, `3200` auth-gated `401`, `8190` `200`, `9/9` E2E + `20/20` verify pass | Sync every new backend batch via base64-tar (zero deletes, zero secrets) | **P0** | Sync after each pushed batch |
| 25 | Local `dev:all` watchdog (`scripts/dev-all.mjs`) | Supervises `4173` / `3000` / `4174`, <500ms crash recovery, `.brain/dev-all.log` | Also log `/api/v2/counts` summary on startup | **P2** | Optional enhancement |
| 26 | Backups & Restore Drill (`scripts/msp-backup.mjs`) | Rotated 5 snapshots + SHA-256 sidecar + restore drill | Extend backup script to also snapshot `.brain/v2-events.jsonl` and `.brain/msp-doc-store.json` | **P1** | Add v2 + doc-core snapshot support in next pass |

### Layer 6 — AI & Sellable Readiness
| # | Feature / Component | Current State | Gap / Risk | Priority | Action |
|---|---|---|---|---|---|
| 27 | Local Ollama AI Hookup | Rules engine only (AI OFF by default) | Wire optional Ollama adapter reading ONLY `/api/v2/entity/:id` context packs + `/api/v2/search` | **P2** | Gated behind Settings `aiEnabled: false` default |
| 28 | Multi-Tenant / Cloud Pilot Security Gate | Single-tenant synthetic local/box | Fresh private repo, isolated Canadian VMs, MFA + RBAC, immutable audit, PIPEDA/BC PIPA, pentest | **P3** | Per `docs/DEPLOYABLE-PRODUCT-PLAN.md` |

---

## Execution Order (Starting Immediately — Bottom-Up)
1. **Batch 1 (Foundation & Backend — Items #1, #7, #8, #9, #10, #16, #17, #18):**
   - `backend/settings-store.mjs` (`GET/PATCH /api/settings` with freshness SLAs, outward-window toggle, AI-off default, auto-lock minutes).
   - `backend/events-store.mjs` post-append healing detectors (`duplicate-entity`, `unowned-client` → `heal.proposed`).
   - `backend/outward-window.mjs` expanded 14-topic MSP advisory catalog + settings toggle check.
   - `backend/server.mjs`: emit SSE `graph` + `kb` on `POST /api/portal-ask-confirm`, attach `v2Store.classify` proposal to `POST /api/msp/dump`, wire `GET/PATCH /api/settings`, map `v2.*` in `kb-board.mjs`.
2. **Batch 2 (KB Command Center Full Visibility — Items #11, #12, #20):**
   - Wire `/api/v2/health`, `/api/box/status`, `/api/totp/entries` (metadata only), and `/api/settings` (live Outward Window toggle + AI-off status + freshness SLA) into `portal/kb.js` Machine Room.
3. **Verify, Push & Sync to Box (`3200`/`8190`) + Browser Proof (`4173/kb.html`).**
