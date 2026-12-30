# Synthetic MSP Self-Healing API Contract

Local loopback backend (`http://127.0.0.1:3000`, `npm run dev:backend`). Serves **synthetic MSP working-copy data only** (`.brain/synthetic-msp-state.json` + `.brain/synthetic-msp-changelog.jsonl`, seeded lazily from `portal/graph.json`).

> **Hard privacy rule:** `portal/knowledge-base.json` and real setup/personal files are **never** loaded or served (`GET /api/knowledge-base.json` → `HTTP 404`). Original synthetic dataset files (`portal/graph.json`, `demo/clients/master/clients.csv`) are immutable.

---

## 1. `GET /api/msp/graph` (3D Orb Bridge)

Returns deterministic synthetic `nodes` and `edges` (sorted by `id` / `source|target|type`) with live self-healing state attached to every client record node (`isClientRecord: true`), plus a reconciled `summary` block computed from the exact same logic as `GET /api/msp/summary`.

### Query Parameters
| Param | Type | Default | Validation |
| :--- | :--- | :--- | :--- |
| `windowDays` | integer (`1..3650`) | `30` | Invalid value → `HTTP 400` `{ ok: false, status: 400, error }` |
| `asOf` | `YYYY-MM-DD` | Today (UTC) | Invalid format/date → `HTTP 400` `{ ok: false, status: 400, error }` |

### Client Node State Semantics
- `state: "fresh"` — no staleness or missing-info reasons (`openQuestionField: null`, `openQuestionId: null`)
- `state: "stale"` — `ageDays === null` or `ageDays > windowDays`
- `state: "missing-info"` — within freshness window, but missing compliance confirmation or legacy `ARCH-08` migration plan
- `hasMissingInfo: boolean` — true whenever any missing-info reason applies (reconciles 1:1 with `summary.missingInfo`)

### Trimmed Example Response (`HTTP 200`)
```json
{
  "ok": true,
  "status": 200,
  "source": "synthetic-msp-copy",
  "windowDays": 30,
  "asOf": "2026-12-29",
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
      "label": "CL-001 · Rossi Fabrication",
      "domain": "projects",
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
    },
    {
      "id": "client-cl-003",
      "label": "CL-003 · Rossi Foundation",
      "domain": "projects",
      "kind": "project",
      "size": 10,
      "gravity": 0.78,
      "factCount": 4,
      "isClientRecord": true,
      "state": "stale",
      "hasMissingInfo": true,
      "ageDays": 35,
      "lastVerified": "2026-11-24",
      "reasons": [
        "stale_past_30d_window",
        "missing_compliance_confirmation",
        "legacy_arch08_migration_unconfirmed"
      ],
      "openQuestionField": "lastVerified",
      "openQuestionId": "Q-client-cl-003"
    }
  ],
  "edges": [
    { "source": "client-cl-001", "target": "msp-aldercrest", "type": "SERVED_BY", "weight": 1.5 }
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
| `POST /api/msp/answer` | `{ clientId, answer, questionId?, windowDays?, asOf? }` | `{ ok, status, clientId, before, after, remainingQuestions, logEntry }` | `400` empty/invalid, `404` unknown client, `413` >2000 chars or >16 KB body, `422` secret refused |
| `GET /api/msp/changelog` | `?limit=50` (`1..200`) | `{ source, total, count, limit, entries[] }` (newest first) | `405` |
