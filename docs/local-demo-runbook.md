# Local Synthetic MSP Demo Runbook

Run everything locally on loopback (`127.0.0.1`) using **synthetic MSP data only** (Aldercrest Technology Group, 10 fictional clients). Original dataset files (`portal/graph.json`, `demo/clients/master/clients.csv`) are never mutated; conversational updates write only to gitignored `.brain/synthetic-msp-state.json` and `.brain/synthetic-msp-changelog.jsonl`.

> **Privacy rule:** `portal/knowledge-base.json` is never loaded or served by the backend (`HTTP 404`).

---

## 1. Start Locally (One Command)

Requires **Node.js 24+** from `c:\Users\vrdik\Desktop\Max\second-brain-main`:

```powershell
# Start Second Brain Portal, original 3D graph (4173) + Backend API (3000) + Orb theme reference (4174) with health checks:
npm.cmd run dev:all

# Or reset synthetic working copy first and start all three:
npm.cmd run dev:reset
```

*(If `ui/orb/dist` has not been built yet, `dev:all` exits cleanly with the build command: `cd ui/orb && npm install && npm run build`.)*

- **Second Brain Portal (main, original 3D graph):** **`http://127.0.0.1:4173`**
- **Synthetic MSP Backend API:** **`http://127.0.0.1:3000`**
- **Orb (secondary theme reference only):** **`http://127.0.0.1:4174`**

Press **`Ctrl+C`** to stop all three servers cleanly and free all ports.

---

## 2. Five `curl` Checks to Eyeball (Starting from Clean Reset State)

Run in PowerShell against `http://127.0.0.1:3000` (`windowDays=30&asOf=2026-12-29`):

```powershell
# 1) Staleness check (before): expect HTTP 200 | totalRecords=10, flaggedCount=10, freshCount=0
curl.exe -s "http://127.0.0.1:3000/api/msp/staleness?windowDays=30&asOf=2026-12-29"

# 2) Oldest open questions (capped): expect HTTP 200 | total=10, count=2, first=client-cl-001 (ageDays=35)
curl.exe -s "http://127.0.0.1:3000/api/msp/questions?windowDays=30&asOf=2026-12-29&limit=2"

# 3) Submit conversational answer for CL-001: expect HTTP 200 | before=stale(35d) -> after=fresh(0d), remainingQuestions=9
'{"clientId":"client-cl-001","answer":"Verified 21 users, 36 devices, ARCH-02 healthy, no compliance obligations apply.","windowDays":30,"asOf":"2026-12-29"}' | `
  curl.exe -s -X POST -H "Content-Type: application/json" --data-binary "@-" "http://127.0.0.1:3000/api/msp/answer"

# 4) Summary & Portal Graph bridge (after): expect HTTP 200 | fresh=1, stale=9, openQuestions=9, changelogTotal=1 (graph & summary match 1:1)
curl.exe -s "http://127.0.0.1:3000/api/msp/summary?windowDays=30&asOf=2026-12-29"
curl.exe -s "http://127.0.0.1:3000/api/msp/graph?windowDays=30&asOf=2026-12-29"

# 5) Changelog (newest first) + records list + health/meta/export + privacy guard:
curl.exe -s "http://127.0.0.1:3000/api/msp/changelog?limit=1"
curl.exe -s "http://127.0.0.1:3000/api/msp/records?state=stale&limit=2&offset=0&windowDays=30&asOf=2026-12-29"
curl.exe -s "http://127.0.0.1:3000/api/msp/health"
curl.exe -s "http://127.0.0.1:3000/api/msp/meta?windowDays=30&asOf=2026-12-29"
curl.exe -s "http://127.0.0.1:3000/api/msp/export" | Out-File -Encoding utf8 snapshot.json
curl.exe -s -o NUL -w "knowledge-base.json -> HTTP %{http_code}`n" "http://127.0.0.1:3000/api/knowledge-base.json"
```

---

## 3. Run Verification Tests

```powershell
npm.cmd test          # Full synthetic-safe core suite (~8s, 0 failures)
npm.cmd run test:msp  # Synthetic MSP portal payload smoke (2/2)
npm.cmd run test:e2e  # 9-step HTTP end-to-end living-documentation smoke (isolated ephemeral ports)
npm.cmd run backup        # Export timestamped snapshot + .sha256 to gitignored backups/ (keeps newest 5)
npm.cmd run restore-drill # Import latest backup into fresh temp state and verify summary/meta reconciliation
```

`npm.cmd run test:e2e` boots isolated temporary backends on loopback (`127.0.0.1`) and proves 9 steps in order:
1. `health` (`200`, `writeAuth=enabled`, `records=10`) + `/api/knowledge-base.json` blocked (`404`)
2. `summary` (`fresh=0`, `stale=10`, `openQuestions=10`)
3. `questions` (surfaces oldest missing-info record `client-cl-001`)
4. `answer` (`401` without token, `200` with token, flips `stale` -> `fresh`, `remainingQuestions=9`)
5. `changelog` (`total=1`, newest=`client-cl-001`, `flagged=false`)
6. `records` (stale count drops `10` -> `9`)
7. `export` (versioned snapshot canonical SHA-256 matches)
8. `import` (imports verified snapshot into a second fresh backend state with token)
9. `meta` (reconciles 1:1 with `summary` on the second backend, `stateSource=local-file`)

---

## 4. Durable State, Stop & Reset

- Answers (`POST /api/msp/answer`) and edits (`PATCH /api/msp/records/:id`) persist across backend restarts in gitignored `.brain/synthetic-msp-state.json` and `.brain/synthetic-msp-changelog.jsonl` (override paths with `BRAIN_SYNTHETIC_STATE_FILE` / `BRAIN_SYNTHETIC_CHANGELOG_FILE`).
- Original dataset files (`portal/graph.json`, `demo/clients/master/clients.csv`) are never modified.
- Optional write protection: set `MSP_WRITE_TOKEN=<secret>` before starting the backend to require `x-msp-write-token: <secret>` on `POST /api/msp/answer` and `PATCH /api/msp/records/:id` (`401` otherwise; `GET /api/msp/health` reports `writeAuth: "enabled"`). Leave unset for open local dev.
- Write rate limit: defaults to `30` writes/min per IP (`MSP_RATE_LIMIT_MAX` / `MSP_RATE_LIMIT_WINDOW_MS`); exceeding returns `HTTP 429` with `Retry-After`. Reads are unaffected. Every `/api/msp/*` response includes `X-Request-Id` and security headers (`nosniff`, `no-store`, `DENY`).
- If the local state file is missing or corrupted, the backend logs a `[msp-self-healing]` warning and cleanly re-seeds from `portal/graph.json` without crashing.

To stop and reset back to the clean flagged seed:

1. Press **`Ctrl+C`** in the terminal running `npm.cmd run dev:all`.
2. Reset state without starting servers (or use `npm.cmd run dev:reset` to reset and immediately restart):

```powershell
node scripts/dev-all.mjs --reset-only
```

3. *(Optional)* Regenerate `portal/graph.json` and portal JSONs from `demo/clients/master/clients.csv`:

```powershell
npm.cmd run build:demo
```
