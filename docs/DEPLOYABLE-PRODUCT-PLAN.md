# Second Brain — Unified End-to-End Plan to Deployable Client Product (v2, Reviewed)

**Status date:** 2026-12-30 · **Owner:** Vibhu · **Manager:** Max · **Seats:** Claude (`portal/`, `ui/orb/`, UI tests, design/plan docs), Antigravity (`backend/`, engine, `scripts/`, DB/tenancy/auth/infra), Max (ops, scans, drills, verification, sales/pilot playbooks).

> **One-line vision:** **Living, self-healing IT documentation.** An interactive 3D knowledge graph shows what is fresh, stale, or missing; the system asks the exact human question needed; your answer updates the record, graph, counts, search, and audit log from one canonical source of truth. MSP/IT first, universal later. **Synthetic data only until Phase 7. No client sees a URL before Phase 0 and Phase 6 are complete.**

---

## 0. Hard Rules (Non-Negotiable Across All Seats)

1. **No client production data on Vibhu's home box — ever.** The home box is for Vibhu's personal dev/demo hub only. Paying clients run on isolated Canadian cloud VMs or their own self-hosted server.
2. **Visual state = data state (Law 0) + Rationale Layer:** One canonical count source (`computeSyntheticCounts`); every mode pill states its consequence (`LIVE` vs `FALLBACK`); every stat tile and Ask answer carries its provenance/counting line; exceptions ("Needs attention") sit under headline totals.
3. **Security before features:** Tenancy isolation, MFA, and immutable audit logging ship in **Phase 1 — before any client import**.
4. **Vault pointers only (v1):** Never store raw client passwords, private keys, or API tokens in documentation records; store references/pointers only and block secret-looking pastes (`HTTP 422`).
5. **AI OFF by default:** Deterministic core (freshness, questions, search, Ask citations, counts) works 100% with AI off. Optional LLM helper is per-tenant opt-in, budget-capped, drafts proposals only, never silent-writes, always logged.
6. **Zero lock-in:** Full per-client export in open formats (JSON/CSV) and certified per-client delete so any client can leave cleanly.
7. **Branding & conflict hygiene:** Call it **IT documentation** — never use third-party vendor names, logos, wording, or screens. Respect employer non-compete/conflict boundaries (no employer clients, data, or time).
8. **Budget discipline:** No paid service, cloud spend, pentest, or legal spend without Vibhu's explicit approval and per-phase budget cap.

---

## 1. Verified Baseline (`71fa935` / `8be5be1`)

- **Main UI (`portal/`, `127.0.0.1:4173`):** Original Second Brain 3D graph portal restored as main (`71fa935`): 45 synthetic things, 81 facts, 90 relations, brighter relation edges, node drag/zoom/click, unclipped vitals strip, local-only Dump/Sync/Ask/Updates/Settings, `DEMO DATA` + `LOCAL` badges. Simplified `ui/orb` parked on `4174` as secondary theme reference only.
- **Backend (`backend/`, `127.0.0.1:3000`):** Synthetic MSP API (`/health`, `/summary`, `/graph`, `/records` CRUD + `fresh`/`stale`/`missing` filters, `/staleness`, `/questions`, `/answer`, `/changelog`, `/search`, `/ask`, `/export`, `/import`, `/meta`), single-source `computeSyntheticCounts`, `MSP_WRITE_TOKEN` guard, per-IP rate limit, security headers, request-id logs (zero tokens/bodies logged), rotated backups + restore drill, watchdog auto-restart (`dev-all.mjs`, <500ms recovery), `knowledge-base.json` hard-blocked `HTTP 404` on all three ports (`4173`, `3000`, `4174`).
- **Tests:** `987/988` core tests (`1` skipped, `0` failed), `2/2` MSP smoke, `9/9` HTTP E2E smoke, `0` PII hits.
- **Laptop sync:** ROG laptop clean and synced on `origin/main` (duplicate `test/portal-local-only.test.mjs` verified identical to `61fb8bc` and removed).

---

## 2. Target Architecture (3 Deployment Shapes, One Codebase)

| Shape | Audience | Frontend | Backend & Data | Rules |
| :--- | :--- | :--- | :--- | :--- |
| **Demo** | Sales & portfolio | Vercel static (`portal/`) | Synthetic seed, resets nightly | Public, zero real data, `DEMO` badge. Gated on Phase 0 repo decision. |
| **Pilot / Self-Host (Recommended first 1–10 MSPs)** | First paying MSPs | Vercel or container-served static | Single-tenant isolated Canadian VM or client server; Postgres (or per-tenant SQLite→Postgres) + HTTPS reverse proxy | Zero cross-tenant blast radius; trivial offboarding; client owns their data. |
| **SaaS (Phase 6+ scale)** | 10+ MSPs | Vercel static | Managed Canadian Postgres with Row-Level Security (`tenant_id` on every row from Day 1) + envelope encryption + PITR backups | Built only after repeatable pilot conversion. |

---

## 3. Phased Roadmap (Phases 0 → 7) — Every Phase Ends in a Clickable Demo + Written Gate + Owner Yes

*Stop rule: any phase not converging after two review cycles pauses and escalates to Vibhu.*

### Phase 0 — Clean Base, Scans & Repo Decisions (1–2 Weeks) `[CURRENT]`
- **Full history scan of `second-brain-main`** (secrets, emails, private IPs, personal strings, binaries — counts & paths only) — **Max**.
- **SPDX licence inventory** of every dependency & vendored file (including 3D/theme assets); replace anything unlicensed/conflicting — **Claude + Max**.
- **Repo decision (D3):** Recommended **fresh private `product` repo** seeded from scanned code import; keep public `second-brain-main` strictly for synthetic demo + docs; treat `portal/knowledge-base.json` in public history as exposed (old repos deleted only on Vibhu's explicit yes after export).
- **CI gates (`.github/workflows/ci.yml`):** Automated tests, PII/secret scan, licence check, branch protection + PR review from another lane; Vibhu merges security-relevant changes — **Antigravity**.
- **Threat model v1** + confirm exact external calls of Ask and Sync (none unless consented) — **Claude + Antigravity**.
- **Vibhu visual eye verdict** on synced ROG `http://127.0.0.1:4173` (graph density, labels, Rationale Layer UI polish).
- **Exit gate:** Fresh clone builds, CI green, 0 scan findings, 0 unknown licences, decisions D1–D11 answered.

### Phase 1 — Tenancy, Auth, MFA & Immutable Audit Log (Before Any Import)
- **Database & tenant isolation:** Postgres (or per-tenant DB) with `tenant_id` on every table and server-side enforcement at the data-access layer — **Antigravity**.
- **Auth & RBAC:** Email/password + MFA (TOTP / WebAuthn) + optional M365/Google OIDC via vetted library; roles `owner`, `admin`, `editor/tech`, `read-only`, `auditor`; invite & offboarding; session idle auto-lock with 60s warning banner (Rationale Layer) — **Antigravity + Claude**.
- **Immutable audit log:** Append-only log of logins, edits, answers, exports, admin changes, and secret-pointer views (`actorId`, `role`, `before`, `after`, `timestamp`, hashed IP).
- **Exit gate:** Automated cross-tenant isolation & IDOR tests fail the build if any cross-tenant read/write/search/graph leak succeeds; every login & mutation appears in the audit log.

### Phase 2 — Core Living Documentation & Portal Wiring
- **Live Portal ↔ Backend full loop:** Wire `portal/` graph, vitals, Focus panel, answer-a-stale-question flow, Updates list from changelog, Dump (`POST /api/msp/dump`), Sync (`POST /api/msp/sync`), Ask/Search with proof blocks — **Claude + Antigravity**.
- **Seven MVP surfaces:** (1) Graph home + Rationale Layer mode/provenance lines, (2) Clients & per-client health, (3) Generic record table with fresh/stale/missing filters, (4) Record detail/edit + history/diff + "Verify" button, (5) Deterministic Search/Ask with citations, (6) Questions & Proposed-Updates inbox, (7) Minimal Settings (org, users, freshness rules, auto-lock, backups/export, audit log).
- **20-client dense synthetic seed** with mixed fresh/stale/missing states and rich relation types.
- **Safe import/export/delete:** CSV & IT Glue/Hudu export importer with dry-run preview diff + undo (only after Phase 1); full per-client open-format export + certified per-client delete.
- **Exit gate:** A tester onboards a fake 20-client MSP end-to-end, answers stale questions, sees live graph/count reconciliation, exports everything, and deletes a client cleanly.

### Phase 3 — Secrets Hygiene & Security Hardening
- **Vault pointers only (v1):** Store references to 1Password/Bitwarden/vault items, never plaintext secrets. Reject secret-looking pastes (`422`) with automated scan tests. (If encrypted secrets are ever added later: per-tenant envelope encryption with keys outside DB, reveal logged, auto-hide.)
- **Hardening:** Strict HTTPS/HSTS, zero-warning CSP (clean up remaining inline styles), security headers, rate limits, dependency + container image scanning, SBOM generation.
- **Exit gate:** Internal security review closed with zero open high/critical findings.

### Phase 4 — Living Self-Healing Automation & MSP Connectors
- **Priority connectors (read-only → Proposed Updates inbox → human approval, never silent overwrite):**
  1. Microsoft 365 / Entra ID (users, licenses, MFA, domains)
  2. One RMM or PSA matching first pilot's stack (NinjaOne / Datto / ConnectWise / HaloPSA)
  3. Backup status & cert/domain expiry monitors
- **Scheduled freshness & nudges:** Automated staleness/drift checks, per-owner question queues, weekly email/Teams/Slack top-5 stale digests with deep links.
- **Optional AI helper (OFF by default):** Per-tenant opt-in with hard monthly budget cap & DPA; drafts structured patches from dumps/tickets for human approval, never writes silently, always logged.
- **Graph scale:** Level-of-detail rendering smooth at thousands of records.
- **Exit gate:** Seeded drift cases 100% detected, approve-and-apply audited, graph smooth at target scale.

### Phase 5 — Production Deployment & Operations (Vercel Display + Canadian VM / Client Box)
- **Container & IaC bundle:** Non-root `Dockerfile`, `docker-compose.prod.yml`, Caddy/HTTPS reverse proxy, VPN-only admin access, disk encryption, auto-updates, signed releases, tested one-command rollback.
- **Environments:** `dev` (laptop), `staging` (synthetic only, auth on), `prod` (client data only there — never home box).
- **3-2-1 Encrypted Backups:** Nightly encrypted, 1 copy off-box, 1 immutable, encryption key stored separately. Target **RPO 24h / RTO 8h** for pilot.
- **Mandatory restore drill:** Full restore onto a clean server must pass and be documented **before any client data is loaded**, repeated quarterly.
- **Vercel Display:** Static `portal/` deployed to Vercel pointing at HTTPS API with zero secrets in frontend env.
- **Exit gate:** New client server stood up from scratch in <1 day from runbook; restore drill passed and written up.

### Phase 6 — Assurance, Legal, Insurance & Cost Gate
- **Third-party pentest:** Completed with zero open high/critical findings.
- **Legal & privacy:** Privacy policy, DPA, EULA/MSA, SLA, breach-response runbook, retention & deletion process, PIPEDA & BC PIPA compliance (GDPR if EU client) — lawyer-reviewed once.
- **Commercial:** Business registration, GST/HST, cyber + E&O insurance, employment-contract/IP check.
- **Exit gate:** Pentest clean, legal docs reviewed, insurance active, Vibhu signs off.

### Phase 7 — First Friendly Pilot & Commercial Launch
- **14-day pilot playbook:** 1 friendly MSP (10–25 clients, real data only on their isolated server), weekly health-delta check-ins (e.g., stale −40%, missing critical fields −60%), 30 days with zero data incidents, verified backups, written feedback → go/no-go on paid conversion.
- **Pricing hypothesis (CAD, per documented client — not per tech seat):**
  - **Pilot (90d):** `$1,500–$3,000` flat (credited to annual)
  - **Team:** `$15–$30 / client / month` (min floor)
  - **Pro / Self-Host:** `$35–$60 / client / month` or annual self-host licence + setup
- **Sales demo:** 10-minute synthetic-only demo tenant (`demo.<domain>`) with nightly reset.

---

## 4. Open Decisions Needed from Vibhu (D1–D11)

| ID | Decision | Recommendation |
| :--- | :--- | :--- |
| **D1** | Single-tenant per client vs shared SaaS | **Single-tenant per client** for first 1–10 MSPs |
| **D2** | Pilot hosting: client box vs Canadian cloud VM | **Small Canadian cloud VM** (never home box) |
| **D3** | Public repo & `knowledge-base.json` | **Fresh private `product` repo**; public stays synthetic demo |
| **D4** | Secrets handling in v1 | **Vault pointers only** (never store raw secrets) |
| **D5** | AI features default | **OFF by default** (opt-in with budget cap + DPA) |
| **D6** | Business entity, product licence & insurance | Confirm timeline before Phase 6 |
| **D7** | Commercial product name | Confirm (never use third-party vendor names) |
| **D8** | Phase budget caps + pentest budget | Set explicit CAD cap per phase |
| **D9** | Merge rule for private `product` repo | PR + 1 cross-lane review; Vibhu merges security PRs |
| **D10** | First connector & target client country | Pick IT Glue/Hudu CSV + M365 or RMM; Canada first |
| **D11** | Pilot type | Synthetic pilot first, then 1 friendly MSP |
