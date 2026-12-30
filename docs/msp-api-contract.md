# Synthetic MSP Self-Healing API Contract

Local loopback backend (`http://127.0.0.1:3000`, `npm run dev:backend`). Serves **synthetic MSP working-copy data only** (`.brain/synthetic-msp-state.json` + `.brain/synthetic-msp-changelog.jsonl`, seeded lazily from `portal/graph.json`).

> **Hard privacy rule:** `portal/knowledge-base.json` and real setup/personal files are **never** loaded or served (`GET /api/knowledge-base.json` → `HTTP 404`). Original synthetic dataset files (`portal/graph.json`, `demo/clients/master/clients.csv`) are immutable.

---

## 1. `GET /api/msp/graph` (3D Orb Jaali Bridge)

Returns deterministic synthetic `nodes` and `edges` (sorted by `id` / `source|target|relation`) from synthetic records only, with live self-healing state (`status`, `stalenessDays`) attached to every node, guaranteed endpoint integrity (`source` and `target` always exist in `nodes`), plus `counts` and `summary` reconciling 1:1 with `GET /api/msp/summary`.

### Query Parameters
| Param | Type | Default | Validation |
| :--- | :--- | :--- | :--- |
| `windowDays` | integer (`1..3650`) | `30` | Invalid value → `HTTP 400` `{ ok: false, status: 400, error }` (zero state change) |
| `asOf` | `YYYY-MM-DD` (valid calendar date) | Today (UTC) | Invalid format/calendar date → `HTTP 400` `{ ok: false, status: 400, error }` (zero state change) |

### Top-Level Counts Contract (`computeSyntheticCounts` — Single Source of Truth)
Both `GET /api/msp/summary` and `GET /api/msp/graph` (`counts` and `summary`) are computed by the single shared function `computeSyntheticCounts()` in `backend/msp-self-healing.mjs` over the live `.brain/synthetic-msp-state.json` working copy (never sample/mock):
| Field | Exact Definition |
| :--- | :--- |
| `totalRecords` | Total synthetic client records currently in live working state (`10` seeded + any created via `POST /api/msp/records`). |
| `fresh` | Records with zero active staleness or missing-info flags (`!flagged`). |
| `stale` | Flagged records whose `ageDays === null` or `ageDays > windowDays` (past freshness window). |
| `missingInfo` | Flagged records missing a verified date, compliance confirmation, or legacy `ARCH-08` migration plan (**note:** a record can be BOTH `stale` and `missingInfo`, so `fresh + stale + missingInfo` is NOT a disjoint partition of `totalRecords`; `fresh + openQuestions === totalRecords`). |
| `openQuestions` | Total flagged records with an open human verification question (`totalRecords - fresh`). |
| `changelogTotal` | Total audit entries in `.brain/synthetic-msp-changelog.jsonl`. |

> **FOR-CLAUDE (Counts Reconciliation):** Always render top-bar and Focus counts directly from `graph.counts` (or `summary`), never from local fallback/seed counts (`0/10/0`) or by adding `fresh + stale + missingInfo`. On live synthetic state with 1 created record + 4 answered records, `totalRecords=11`, `fresh=4`, `stale=7`, `missingInfo=4`, `openQuestions=7` — `summary` and `graph.counts` are guaranteed 1:1 identical from `computeSyntheticCounts`.

### Node & Edge Shape (Orb Jaali)
- **Every node:** `id`, `name` (also mirrored as `label`), `domain`, `status` (`"fresh" | "stale" | "missing-info"` for client records, `"reference"` for synthetic reference nodes), `stalenessDays` (integer days or `null` when undated, mirrored as `ageDays` on client records), plus `isClientRecord`, `state`, `hasMissingInfo`, `lastVerified`, `reasons`, `openQuestionField`, `openQuestionId`.
- **Every edge:** `source`, `target`, `relation` (also mirrored as `type`), `weight`. Derived from synthetic dataset links plus deterministic `record.relations` matching; unresolved targets are skipped so **every edge endpoint exists in `nodes`**.
- **Top-level counts:** `counts: { totalRecords, fresh, stale, missingInfo, openQuestions, changelogTotal }` reconciles 1:1 with `GET /api/msp/summary` (also returned in `summary`).

### Trimmed Example Response (`HTTP 200`)
```json
{
  "ok": true,
  "status": 200,
  "source": "synthetic-msp-copy",
  "windowDays": 30,
  "asOf": "2026-12-29",
  "counts": {
    "totalRecords": 10,
    "fresh": 2,
    "stale": 8,
    "missingInfo": 5,
    "openQuestions": 8,
    "changelogTotal": 2
  },
  "summary": {
    "source": "synthetic-msp-copy",
    "windowDays": 30,
    "asOf": "2026-12-29",
    "totalRecords": 10,
    "fresh": 2,
    "stale": 8,
    "missingInfo": 5,
    "openQuestions": 8,
    "changelogTotal": 2
  },
  "nodeCount": 45,
  "edgeCount": 90,
  "nodes": [
    {
      "id": "client-cl-001",
      "name": "CL-001 · Rossi Fabrication",
      "label": "CL-001 · Rossi Fabrication",
      "domain": "projects",
      "status": "fresh",
      "stalenessDays": 0,
      "kind": "project",
      "size": 10,
      "gravity": 0.62,
      "factCount": 4,
      "isClientRecord": true,
      "state": "fresh",
      "hasMissingInfo": false,
      "ageDays": 0,
      "lastVerified": "2026-12-29",
      "reasons": [],
      "openQuestionField": null,
      "openQuestionId": null
    }
  ],
  "edges": [
    { "source": "client-cl-001", "target": "msp-aldercrest", "relation": "SERVED_BY", "type": "SERVED_BY", "weight": 1.5 }
  ]
}
```

---

## 2. Companion Endpoints

| Method & Path | Query / Body | Response Shape | Errors |
| :--- | :--- | :--- | :--- |
| `GET /api/msp/summary` | `?windowDays=30&asOf=YYYY-MM-DD` | `{ source, windowDays, asOf, totalRecords, fresh, stale, missingInfo, openQuestions, changelogTotal }` | `405`, `503` |
| `GET /api/msp/staleness` | `?windowDays=30&asOf=YYYY-MM-DD` | `{ source, windowDays, asOf, totalRecords, flaggedCount, freshCount, records[] }` | `405`, `503` |
| `GET /api/msp/questions` | `?windowDays=30&asOf=YYYY-MM-DD&limit=50` | `{ source, windowDays, asOf, total, count, questionCount, limit, questions[] }` (oldest first, answered excluded) | `405`, `503` |
| `POST /api/msp/answer` | `{ clientId, answer, questionId?, windowDays?, asOf? }` | `{ ok, status, clientId, before, after, remainingQuestions, summary, logEntry }` (persisted atomically; `summary` immediately reflects answered record as `fresh` across restarts) | `400` empty/invalid, `404` unknown client, `413` >2000 chars or >16 KB body, `422` secret refused |
| `GET /api/msp/updates` | `?limit=20&windowDays=30&asOf=YYYY-MM-DD` (`limit` `1..200`) | `{ ok, status, source, triage, counts, summary, recentChangesTotal, recentChangesCount, recentChanges[], openQuestions[], recentDumps[] }` (reconciles 1:1 with `/api/msp/summary`; powers portal Updates drawer) | `400` bad `limit`/`windowDays`/`asOf`, `405` |
| `POST /api/msp/dump` | `{ text, title?, clientId? }` (`text` 1..4000 chars, secret-scanned) | `HTTP 201` `{ ok, status: 201, source, dumpId, dump, linkedClients[], summary, logEntry }` (token-guarded, rate-limited, 16 KB cap; persists to `.brain/synthetic-msp-dumps.jsonl` + changelog) | `400` invalid/unknown field, `401` unauthorized, `404` unknown `clientId`, `413` >4000 chars or >16 KB, `422` secret refused, `429` rate limited |
| `GET /api/msp/dumps` | `?limit=25` (`1..100`) | `{ ok, status, source, total, count, limit, dumps[] }` (newest first) | `400` bad `limit`, `405` |
| `POST /api/msp/sync` | `?windowDays=30&asOf=YYYY-MM-DD` | `{ ok, status, source, syncedAt, counts, summary, openQuestionsCount, nextQuestion, logEntry }` (token-guarded, rate-limited; recomputes live staleness + logs `action: "sync"`) | `400` bad params, `401` unauthorized, `429` rate limited |
| `POST /api/portal-ask` | `{ question }` (original portal Ask contract) | `{ answer, intent, citations[], retrieval_debug, thinker: "self_state", ... }` (deterministic synthetic-only Ask, zero LLM, secret-scanned) | `400` invalid, `422` secret refused |
| `GET /api/msp/changelog` | `?limit=50&windowDays=30&asOf=YYYY-MM-DD` (`limit` integer `1..200`) | `{ ok, status, source, total, count, limit, entries[], summary }` (newest first; sanitized `create`/`patch`/`answer`/`dump`/`sync`/`import` entries only — no tokens or non-synthetic fields; `summary` reconciles 1:1 with `/api/msp/summary`) | `400` bad `limit`, `405` |
| `GET /api/msp/records` | `?state=fresh\|stale\|missing-info\|missing&q=...&sort=oldest\|newest\|id&limit=50&offset=0&windowDays=30&asOf=YYYY-MM-DD` | `{ ok, status, source, windowDays, asOf, total, matched, count, limit, offset, sort, counts, records[] }` (filters use the exact same `isRecordFresh`/`isRecordStale`/`isRecordMissingInfo` predicates as `computeSyntheticCounts`, so `matched` equals `summary.fresh`/`stale`/`missingInfo` 1:1) | `400` bad state/sort/limit/offset/q/date |
| `POST /api/msp/records` | JSON `{ name, domain?, relations?, notes?, status?, lastVerified? }` (strict allow-list; `name` required) | `HTTP 201` `{ ok, status: 201, source, clientId, record, summary, logEntry }` (deterministic unique slug with `-2`/`-3` collision suffix; token-guarded, rate-limited, 16 KB cap; atomic state write + `action: "create"` changelog; immediately reconciles with `summary`/`graph`/`search`) | `400` unknown field/wrong type/empty name/oversized notes (>1000), `401` unauthorized, `409` duplicate exact name, `413` >16 KB body, `422` secret refused, `429` rate limited |
| `GET /api/msp/health` | none | `{ ok, status, source, version, commit, datasetRecordCount, stateStatus, writeAuth, uptimeSeconds }` (no filesystem paths, no secrets; `writeAuth`: `enabled` \| `disabled`) | `405`, `503` |
| `GET /api/msp/meta` | `?windowDays=30&asOf=YYYY-MM-DD` | `{ ok, status, source, schemaVersion, windowDays, asOf, stateSource, seedDatasetHash, counts }` (`counts` reconciles 1:1 with `/api/msp/summary`; `stateSource`: `local-file` \| `seed`; no paths) | `400`, `405`, `503` |
| `GET /api/msp/search` | `?q=<query>&limit=20&windowDays=30&asOf=YYYY-MM-DD` | `{ ok, status, source, q, windowDays, asOf, totalMatches, count, limit, results[] }` (deterministic token match over name/domain/relations/facts/notes; ranked; returns `clientId`, `matchedFields`, `state`, `ageDays`; zero paths/secrets) | `400` empty/oversized `q` (>200 chars) or bad `limit` (`1..100`) |
| `GET /api/msp/ask` | `?q=<query>&limit=5&windowDays=30&asOf=YYYY-MM-DD` | `{ ok, status, source, mode: "deterministic-no-llm", q, totalMatches, matchedCount, staleSummary, openQuestions[], matches[], answer }` (plain synthetic-only answer, honest empty on no match) | `400` empty/oversized `q` (>200 chars) or bad `limit` (`1..20`) |
| `GET /api/msp/export` | none | `{ ok, status, source, schemaVersion, exportedAt, recordCount, changelogCount, checksum, records[], changelog[] }` (`checksum` = SHA-256 of canonical `{ schemaVersion, records, changelog }`; no paths/secrets) | `405`, `503` |
| `POST /api/msp/import` | Exported snapshot JSON (`schemaVersion: "msp-snapshot.v1"`, `checksum`, `records[]`, `changelog[]`) | `{ ok, status, source, schemaVersion, recordCount, checksum, beforeSummary, afterSummary, logEntry }` (token-guarded + rate-limited + 256 KB cap; atomic replace on full pass; appends `action: "import"` changelog entry) | `400` bad schema/checksum/record shape, `401` unauthorized, `413` >256 KB, `422` secret refused, `429` rate limited |
| `GET /api/msp/records/:id` | `?windowDays=30&asOf=YYYY-MM-DD` | `{ ok, status, source, windowDays, asOf, record, summary }` (`record` with `state`, `ageDays`, `openQuestionField`, `openQuestion`, `reasons`, editable field values; `summary` reconciles 1:1 with `/api/msp/summary`) | `400` invalid params, `404` unknown id |
| `PATCH /api/msp/records/:id` | JSON object with allow-listed fields only (`name`, `domain`, `relations`, `notes`, `lastVerified`, `complianceReviewed`, `migrationPlanConfirmed`, `status`) | `{ ok, status, source, clientId, patchedFields, before, after, record, summary, logEntry }` (token-guarded, rate-limited, 16 KB cap; recomputes staleness, logs changelog, reconciles `summary`/`search`, never mutates source files) | `400` empty/unknown field/wrong type/empty value/invalid date/domain/relations/enum, `401` unauthorized, `404` unknown id, `409` duplicate exact `name`, `413` `notes` >1000 chars or body >16 KB, `422` secret refused, `429` rate limited |

---

## 3. `GET /api/msp/records/:id` & `PATCH /api/msp/records/:id`

### Allow-Listed Editable Fields (`PATCH`)
| Field | Type / Constraint | Effect on Staleness |
| :--- | :--- | :--- |
| `name` | non-empty string (`1..120` chars, secret-scanned, unique) | Updates record label (`409` if duplicate exact name) |
| `domain` | `projects\|people\|topics\|places\|patterns\|library\|systems` | Updates record domain on working copy |
| `relations` | array of up to 10 strings (`1..120` chars, secret-scanned) | Updates relations & recomputes legacy `ARCH-08` flag |
| `notes` | non-empty string (`1..1000` chars, secret-scanned) | Stored on local synthetic working copy |
| `lastVerified` | `YYYY-MM-DD` valid date | Recomputes `ageDays` against `windowDays` |
| `complianceReviewed` | boolean | Clears `missing_compliance_confirmation` when `true` |
| `migrationPlanConfirmed` | boolean | Clears `legacy_arch08_migration_unconfirmed` when `true` |
| `status` | `"active"` \| `"attention"` \| `"remediation"` | Updates record status on working copy |

### Error Shapes (`PATCH`, zero state or changelog write on failure)
- Unknown field (`400`): `{ "ok": false, "status": 400, "error": "unknown_field", "fields": ["badField"], "allowedFields": [...] }`
- Wrong type (`400`): `{ "ok": false, "status": 400, "error": "invalid_type", "field": "complianceReviewed", "expected": "boolean" }`
- Empty value (`400`): `{ "ok": false, "status": 400, "error": "empty_value", "field": "notes" }`
- Oversized (`413`): `{ "ok": false, "status": 413, "error": "notes exceeds 1000 character limit", "field": "notes", "maxLength": 1000, "actualLength": 1050 }`
- Unknown id (`404`): `{ "ok": false, "status": 404, "error": "synthetic record not found: client-cl-999" }`
- Secret refused (`422`): `{ "ok": false, "status": 422, "error": "privacy_refused", "field": "notes", "patterns": ["github-pat"] }`

CORS on `/api/msp/*` allows `GET, POST, PATCH, OPTIONS` and headers `Content-Type, Authorization, x-msp-write-token` for local orb origins only (`http://127.0.0.1:4173`, `http://localhost:4173`, or `PORTAL_ORIGINS`).

### Optional Write Token Guard (`MSP_WRITE_TOKEN`)
- When `MSP_WRITE_TOKEN` is **unset** (default local dev), `GET /api/msp/health` reports `writeAuth: "disabled"` and write endpoints (`POST /api/msp/answer`, `PATCH /api/msp/records/:id`) work without a token header.
- When `MSP_WRITE_TOKEN` is **set**, `GET /api/msp/health` reports `writeAuth: "enabled"` (never exposing the token) and both write endpoints require a matching `x-msp-write-token` header (timing-safe SHA-256 compare). Missing or wrong token returns `HTTP 401` `{ "ok": false, "status": 401, "error": "unauthorized_write" }` with zero state or changelog writes.
- Both write endpoints enforce a `16 KB` HTTP body size cap (`HTTP 413` `payload_too_large`).

### Rate Limiting, Security Headers & Structured Logs
- **Per-IP write rate limit** (`POST /api/msp/answer`, `PATCH /api/msp/records/:id`): default `30` writes per `60000 ms` per IP (tunable via `MSP_RATE_LIMIT_MAX` and `MSP_RATE_LIMIT_WINDOW_MS`). Exceeding returns `HTTP 429` `{ "ok": false, "status": 429, "error": "rate_limited", "retryAfterSec": N }` with `Retry-After` header and zero state/changelog writes. Read endpoints (`GET /api/msp/*`) are unaffected.
- **Security headers** on all `/api/msp/*` responses: `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Request-Id: <id>` (preserving local-orb CORS).
- **Structured access logs:** one JSON line per `/api/msp/*` request (`type`, `requestId`, `method`, `path` without query string, `status`, `ms`) — never logs query params, tokens, headers, or request bodies.

---

## 4. Durable Local State, Reset & Corrupt Fallback

- **Default paths (gitignored under `.brain/`):**
  - Working state: `.brain/synthetic-msp-state.json` (overridable via `BRAIN_SYNTHETIC_STATE_FILE`)
  - Audit changelog: `.brain/synthetic-msp-changelog.jsonl` (overridable via `BRAIN_SYNTHETIC_CHANGELOG_FILE`)
- **Durability:** Answers (`POST /api/msp/answer`) and edits (`PATCH /api/msp/records/:id`) are written atomically (`tmp` + rename) to the working copy and appended to the changelog. Restarting `backend/server.mjs` preserves all `fresh` states and changelog history.
- **Immutability:** Original synthetic dataset files (`portal/graph.json`, `demo/clients/master/clients.csv`) are **never** mutated.
- **Reset:** `npm run dev:reset` (or `node scripts/dev-all.mjs --reset-only`) removes the gitignored state & changelog files so the next request re-seeds cleanly back to the initial flagged synthetic state.
- **Backup & Restore Drill:** `npm run backup` writes a timestamped snapshot + `.sha256` sidecar to gitignored `backups/`, verifies checksums on write, and rotates to keep the newest `5` (`MSP_BACKUP_KEEP`). `npm run restore-drill` imports the latest backup into an isolated temp state and verifies `summary`/`meta` reconciliation + changelog survival without touching live state.
- **Corrupt / missing fallback:** If the state file is missing or contains invalid JSON, the backend logs a `[msp-self-healing] corrupt state file ... falling back to synthetic seed` warning and re-seeds cleanly from `portal/graph.json` without crashing.

> **FOR-CLAUDE:** State is now durable across backend restarts on `127.0.0.1:3000`. The orb UI does **not** need its own `localStorage` cache for record states—simply fetch `GET /api/msp/graph` and `GET /api/msp/summary` on mount and after any `POST /api/msp/answer`, `PATCH /api/msp/records/:id`, or `POST /api/msp/records` mutation, and the UI will always stay in sync across reloads, restarts, and `dev:reset`. For the **Orb Jaali Graph**, `GET /api/msp/graph?windowDays=30&asOf=YYYY-MM-DD` returns deterministic `nodes[]` (`id`, `name`, `domain`, `status`, `stalenessDays`, plus backward-compatible `label`/`state`/`ageDays`), `edges[]` (`source`, `target`, `relation`, `type`, `weight` — guaranteed valid endpoints in `nodes[]`, including edges derived from `record.relations`), and `counts` + `summary` reconciling 1:1 with `/api/msp/summary`. For the **Edit Record UI** in `ui/orb`, `PATCH /api/msp/records/:id` accepts the full allow-list (`name`, `domain`, `relations`, `notes`, `lastVerified`, `complianceReviewed`, `migrationPlanConfirmed`, `status`), returns updated `record` + `summary` immediately, and returns clean `400`/`401`/`404`/`409`/`413`/`422`/`429` error objects. For the **Create Record UI**, send `{ name, domain?, relations?, notes?, status?, lastVerified? }` to `POST /api/msp/records` (with `x-msp-write-token` when `health.writeAuth === "enabled"`). For the **Focus History UI**, fetch `GET /api/msp/records/:id` (returns `record` + reconciled `summary`, calm `404` on unknown id) and `GET /api/msp/changelog?limit=20` (newest-first, `limit` `1..200`, `400` on invalid limit, explicit `action` in `create`/`patch`/`answer`/`import`, sanitized synthetic fields only, plus reconciled `summary`).
