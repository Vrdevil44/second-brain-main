# Second Brain — End-to-End Plan to Deployable Client Product

Canonical product & engineering roadmap for turning **Second Brain** from a verified local synthetic prototype (`HEAD 71fa935`) into a **production-deployable, client-ready living self-healing documentation platform** (IT/MSP first, universal later).

---

## 0. Product Vision & Value Proposition

**The problem:** Documentation in MSPs and growing teams (IT Glue, Hudu, Confluence, Notion) is manual, goes stale silently, and nobody knows what is missing until an outage or onboarding fails.

**What Second Brain sells:**
1. **Living 3D Knowledge Graph:** Every client, system, stack, person, location, and dependency in one interactive visual brain (domains, relations, drag/zoom/click, search, ask).
2. **Continuous Self-Healing Loop:** Automatically checks freshness windows and required fields, flags `stale` and `missing-info` records, and generates the **exact human verification question** needed.
3. **Conversational Updates & Governance:** Answering a question, dropping a Dump, or editing a record immediately clears staleness, updates every view from one source of truth, and writes an immutable audit trail.
4. **Zero Lock-In & Privacy-First:** Client data lives on isolated, encrypted storage (dedicated box / tenant volume) with versioned SHA-256 export/import snapshots — never leaked into public code repos.

---

## 1. Current Baseline (`71fa935`) vs. Client-Ready Gap Analysis

| Area | Built & Verified Today (`71fa935`) | Gap to Paying Client Product |
| :--- | :--- | :--- |
| **3D Portal UI (`portal/`)** | Original 3D graph main on `4173`, brighter relations, node drag, unclipped vitals, local-only Dump/Sync/Ask/Updates/Settings (`71fa935`). | Wire Dump/Sync/Ask/Focus edits/answers directly to live `/api/msp/*` backend (currently static/local-demo mode); client switcher & onboarding UI; remove remaining CSP inline-style warnings. |
| **Backend & Self-Healing (`backend/`)** | Complete synthetic MSP API on `3000` (`/health`, `/summary`, `/graph`, `/records` CRUD + filters, `/staleness`, `/questions`, `/answer`, `/changelog`, `/search`, `/ask`, `/export`, `/import`, `/meta`), single-source `computeSyntheticCounts`, write-token guard, per-IP rate limit, security headers, watchdog `dev:all`, `987/988` tests green. | Multi-tenant storage (`tenantId` isolation), real database backing (SQLite WAL per tenant or Postgres), configurable freshness SLAs per asset type, real user auth & RBAC. |
| **Data & Ingestion** | 10-client synthetic MSP dataset (`45` nodes, `81` facts, `90` relations), immutable seed, `.brain/` JSON persistence, rotated backups + restore drill. | Real CSV / IT Glue / Hudu / RMM/PSA import adapters, structured Dump-to-proposal ingestion pipeline (deterministic + optional LLM with human approval gate). |
| **Security & Privacy** | `knowledge-base.json` hard-blocked `404` on all ports, secret-pattern scanner (`422`), `0` PII in tests/logs. | Remediate tracked `portal/knowledge-base.json` from public repo (Vibhu decision), end-to-end TLS, real auth/SSO, role-based access, encrypted off-box backups. |
| **Deployment & Ops** | Local laptop `dev:all` watchdog, root `vercel.json` prep (no deploy yet), fresh-clone Linux CI parity. | Live Vercel static display deployment, hardened Docker/systemd box data hub with HTTPS, automated off-box backups, uptime alerting, CI/CD GitHub Actions gate. |

---

## 2. Target Production Architecture (4-Layer Split)

```
┌──────────────────────────────────────────────────────────────────────┐
│ 1. CODE & CI (Laptop + GitHub: Vrdevil44/second-brain-main)          │
│    - Clean public/private code repo, zero client data, zero secrets  │
│    - GitHub Actions: npm test + test:msp + test:e2e + PII/secret gate│
└───────────────────────────────┬──────────────────────────────────────┘
                                │
          ┌─────────────────────┴─────────────────────┐
          ▼                                           ▼
┌───────────────────────────────┐   ┌──────────────────────────────────┐
│ 2. DISPLAY LAYER (Vercel)     │   │ 3. DATA & ENGINE HUB (Box / VPS) │
│    - Static portal/ UI only   │◄──┤    - HTTPS API (Caddy / CF / TS) │
│    - Strict CSP, zero secrets │   │    - Multi-tenant Node backend   │
│    - Env-driven API base URL  │   │    - SQLite WAL per tenant (or   │
│    - Demo mode fallback       │   │      Postgres) + JSONL audit log │
└───────────────────────────────┘   │    - Encrypted daily backups +   │
                                    │      automated restore drills    │
                                    └──────────────────────────────────┘
```

**Deployment Model Options for Paying Clients (Phase 5 choice):**
- **Option A — Single-Tenant Box / Container per Client (Recommended for first 1–10 MSPs):** Each client gets an isolated Docker Compose stack + volume on your box (or their own VPS). Zero cross-tenant blast radius, easiest security pitch to MSPs, trivial offboarding (hand over their snapshot).
- **Option B — Multi-Tenant SaaS Hub:** One backend with strict `tenantId` row/DB isolation + subdomain routing (`<client>.brain.yourdomain.com`). Best once onboarding 10+ clients.

---

## 3. Phased End-to-End Roadmap (Phases 0 → 6)

### Phase 0 — Hygiene, Sync & Security Gate (Immediate — This Week)
- **Goal:** Clean baseline across all 3 seats + zero real-data exposure in public repo.
- **Deliverables:**
  1. Laptop synced at `71fa935` and Vibhu visual eye sign-off on http://127.0.0.1:4173 (**Done / Vibhu review**).
  2. **Vibhu decision on `portal/knowledge-base.json`:** Remove/scrub real setup details from public `second-brain-main` (and rewrite history if needed) before any public Vercel display.
  3. Add GitHub Actions CI workflow (`.github/workflows/ci.yml`) running `npm test`, `npm run test:msp`, `npm run test:e2e`, and automated PII/secret scan on every push/PR (**Antigravity**).
- **Exit Gate:** CI green on GitHub, `knowledge-base.json` remediated, Vibhu approves live `4173` baseline.

### Phase 1 — Full Live Portal ↔ Backend Wiring (Week 1)
- **Goal:** Turn the `4173` portal from static/local-demo into a true live living-documentation app backed by `127.0.0.1:3000`.
- **Deliverables:**
  1. **Backend (`Antigravity`):**
     - Add `POST /api/msp/dump` (accepts freeform note/dump text, scans for secrets `422`, creates a structured pending proposal or updates target record with audit log).
     - Add `POST /api/msp/sync` (runs staleness check + graph recompute + returns fresh counts, open questions, and last-synced timestamp).
     - Add `GET /api/msp/updates` (clean feed of recent verified changes + open self-healing questions for the portal's `Updates` drawer).
     - Full regression tests + contract doc updates (`docs/msp-api-contract.md`).
  2. **Portal UI (`Claude`):**
     - Wire `portal/` graph, vitals, Focus panel, Ask/Search, Dump, Sync, and Updates drawer to live `/api/msp/*` endpoints (with clean offline fallback only when backend is unreachable).
     - Surface `Fresh / Stale / Missing` indicators and 1-click conversational answer directly inside node Focus without cluttering the 3D graph.
     - Clean up the 8 CSP inline-style warnings.
- **Exit Gate:** User opens `4173` → clicks stale node → answers question → graph, vitals, Updates list, and Search update live → reload & backend restart preserve everything 100%.

### Phase 2 — Client Workspace Model & Import Adapters (Week 2)
- **Goal:** Move beyond hardcoded 10-client CSV seed so any real MSP client can be onboarded in minutes.
- **Deliverables (`Antigravity` backend + `Claude` UI):**
  1. **Storage upgrade:** Replace single JSON working file with **per-tenant SQLite (WAL mode)** or structured tenant directory (`data/tenants/<tenantId>/`) while preserving the exact same `/api/msp/*` HTTP contract and SHA-256 export/import format.
  2. **Configurable Freshness Policies:** Per-domain/asset-type SLA windows (e.g., Backups `14d`, Firewall/Network `30d`, Compliance `90d`, Contacts `180d`) + custom required fields that auto-generate missing-info questions.
  3. **Import Adapters (`scripts/importers/`):**
     - Generic CSV/JSON client & asset importer with dry-run validation + secret refusal (`422`).
     - IT Glue / Hudu CSV export mapper (maps organizations, configurations, flexible assets, contacts into Second Brain graph nodes + relations).
  4. **Client Onboarding UI:** Upload/import wizard + "Reset Demo Tenant" button for sales demos.
- **Exit Gate:** Import a fresh synthetic 25-client MSP CSV in <10 seconds → graph renders all nodes/relations → staleness flags fire automatically according to policy.

### Phase 3 — Authentication, RBAC & Audit Governance (Week 3)
- **Goal:** Safe for real MSP teams and external client viewers.
- **Deliverables (`Antigravity` backend + `Claude` UI):**
  1. **User Auth & Sessions:** Replace single shared `MSP_WRITE_TOKEN` with proper session/JWT auth (email magic link / password + TOTP or Clerk/Auth0 via Vercel Marketplace — Vibhu choice).
  2. **Role-Based Access Control (RBAC):**
     - `Owner` (full tenant config, user management, export/import, delete)
     - `Admin / Tech` (create/edit/answer/dump/sync records)
     - `Client Viewer` (read-only view scoped to their own client subgraph + ability to submit verification answers for review)
  3. **Signed Audit Trail:** Every `create`, `patch`, `answer`, `dump`, `import` records `actorId`, `role`, `timestamp`, `before`, `after` — exportable as CSV/JSON for MSP compliance audits (SOC 2 / cyber-insurance).
  4. **Enhanced Secret Guard:** Block passwords, private keys, API tokens, and SSNs/CCs from being pasted into notes/dumps (`422`), directing techs to store only metadata + vault link references.
- **Exit Gate:** Unauthenticated requests blocked, `Client Viewer` cannot edit or view other clients, every mutation carries verified `actorId` in audit log.

### Phase 4 — Conversational Self-Healing & Proactive Nudges (Week 4)
- **Goal:** Make the "self-healing" promise effortless in daily MSP operations.
- **Deliverables (`Antigravity` engine + `Claude` UI):**
  1. **Proposal-Gated AI Ingestion (Optional LLM, Deterministic Fallback):**
     - Keep deterministic no-LLM `/api/msp/ask` and `/api/msp/search` as the guaranteed zero-hallucination baseline.
     - Add optional LLM-assisted Dump parser: paste a ticket note, email thread, or meeting transcript → extracts proposed node/fact/relation updates → human approves with 1 click before committing to graph.
  2. **Scheduled Freshness Digests & Nudges:**
     - Weekly/daily digest (Email / Slack / Microsoft Teams webhook) listing the top 5 oldest stale or missing-info items with direct deep links to answer them in 10 seconds.
  3. **Drift Hooks (Optional RMM/PSA Webhooks):**
     - Webhook endpoint to flag a client node `attention` when an external tool (NinjaOne, ConnectWise, Datto, HaloPSA) reports a config change.
- **Exit Gate:** Pasting a realistic ticket note produces an accurate, reviewable graph update proposal; digest webhook delivers exact top-5 stale questions matching `/api/msp/questions`.

### Phase 5 — Production Deployment: Vercel Display + Box Data Hub (Week 5)
- **Goal:** Live, HTTPS-secured, zero-downtime production stack ready for real client onboarding.
- **Deliverables (`Antigravity` infra + `Max` verification + `Vibhu` cutover approval):**
  1. **Box Data Hub Packaging:**
     - `Dockerfile` + `docker-compose.prod.yml` (Node 24 non-root container, persistent volume, healthcheck, restart policy).
     - Reverse proxy with automatic HTTPS (Caddy or Cloudflare Tunnel), strict CORS locked to the production Vercel/custom domain, rate limits, structured JSON logs.
     - Automated daily encrypted off-box backup (`age`/GPG + S3/R2/Backblaze) + weekly automated restore-drill check with alert on failure.
  2. **Vercel Display Cutover:**
     - Deploy `portal/` static frontend to Vercel (pointing `VITE_API_BASE` / `config.js` to the HTTPS box API).
     - Custom domain setup (e.g., `app.<yourdomain>.com` for UI, `api.<yourdomain>.com` for box hub).
  3. **Observability:** Uptime monitor on `/api/msp/health`, disk/memory alerts, error-rate logging (zero secrets in logs).
- **Exit Gate:** Live HTTPS URL loads in <2s, full end-to-end login → answer → reload → container restart passes with 0 data loss, restore drill verified on a clean container.

### Phase 6 — Client Pilot & Commercial Launch (Week 6+)
- **Goal:** Onboard first 1–3 real MSP pilot clients smoothly and repeatably.
- **Deliverables:**
  1. **1-Click Sales Demo Environment:** Public read/resettable synthetic MSP demo URL (`demo.<yourdomain>.com`) that resets cleanly every night so prospects can click, search, ask, and answer without touching real data.
  2. **Client Onboarding Kit:** 15-minute onboarding checklist, CSV template, security/privacy one-pager (explaining isolated storage, zero-secret-in-notes policy, and 1-click full data export).
  3. **Pilot Telemetry & Feedback Loop:** Track Weekly Active Verifications, Stale-to-Fresh resolution time, and open-question burn-down rate per client.

---

## 4. Immediate Next 3 Sprints (Ready to Execute)

| Sprint | Antigravity (Backend / Infra / Tests) | Claude (`portal/` UI) | Max (Manager / QA) |
| :--- | :--- | :--- | :--- |
| **Sprint 1 (Now)** | Add `.github/workflows/ci.yml` + `POST /api/msp/dump`, `POST /api/msp/sync`, `GET /api/msp/updates` + tests | Wire `portal/` Dump, Sync, Ask, Updates, and Focus answer to live `/api/msp/*` + fix 8 CSP style warnings | Verify CI green, screenshot live `4173` end-to-end loop, report to Vibhu |
| **Sprint 2** | Per-tenant SQLite storage (`data/tenants/<id>`), configurable freshness SLAs, CSV/IT-Glue importer + tests | Client/tenant switcher, CSV import modal, freshness-SLA settings view | Fresh-clone Linux test + 25-client import soak test |
| **Sprint 3** | Auth/RBAC middleware, signed actor audit log, Docker Compose + Caddy HTTPS box bundle + encrypted backup drill | Login screen, role-aware controls, audit history view | Security checklist review + staging deployment verification |

---

## 5. Open Decisions Needed from Vibhu

1. **`portal/knowledge-base.json` remediation:** Approve removing/scrubbing the tracked file from public `second-brain-main` before any Vercel display cutover?
2. **Client hosting model:** Start with **Option A (isolated container/tenant per client on your box)** for the first 1–10 MSPs, or go straight to **Option B (multi-tenant SaaS)**?
3. **Auth preference for Phase 3:** Lightweight built-in email/password + TOTP on the box, or **Clerk** (managed auth with native Vercel integration)?
4. **First pilot target:** When do you want the first live HTTPS demo URL ready to show a prospective MSP client?
