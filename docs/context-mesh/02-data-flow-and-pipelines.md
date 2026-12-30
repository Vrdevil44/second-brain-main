# 02 — Data flow and pipelines

## The flow at a glance

```
 CAPTURE                GOVERN               KNOWLEDGE              SERVE
 ───────                ──────               ─────────              ─────
 chat curation ──┐
 phone share ────┤      quarantine ──► validate ──► merge ──► knowledge pages
 mail digest ────┼──►   (secret scan,   (schema,     (only ID    (one page
 day review ─────┤      dedupe)         write gate)  minter)     per node)
 organiser ──────┤           │               │          │             │
 calendar/mail ──┘           ▼               ▼          ▼             ▼
                        rejected /      triage     doctor +      graph build
                        quarantine      (human)    revert on     + census +
                                                   failure       INDEX
                                                                      │
                        ┌─────────────────────────────────────────────┘
                        ▼
              rewire (relations) ──► publish (encrypt, filter) ──► portal
                        │                                            │
                        └──► heartbeat / live state ──► box API ──► live UI
```

## Ingestion points

Every way data enters the system. **No path writes knowledge directly** —
every path lands in the inbox or the raw archive and passes the same gates.

| # | Ingestion point | Mechanism |
|---|---|---|
| 1 | Owner conversation (primary) | The manager agent curates the owner's raw input and writes one proposal file per item into `inbox/` (frontmatter target, ID-less facts, evidence pointers). Standing rule: the knowledge store never receives raw dumps; curation happens first, duplicates are merged at intake without losing information. |
| 2 | Phone share sheet | An iOS Shortcut requires a short comment ("what is this about?"), then posts a JSON envelope `{client_uuid, captured_at, text, url, media_pointer}` to a GitHub Issue labelled `capture` on the private repo. Offline captures queue on-device; the client UUID is generated once so retries dedupe. |
| 3 | Phone voice capture | A second Shortcut feeds the same Issue path. |
| 4 | Media and binaries | The Shortcut uploads bytes to a **separate private capture repo**; the Issue carries only a pointer. A workflow fetches the media read-only, runs local OCR (tesseract), and attaches the text plus a SHA-256 to the envelope. Binaries never enter the knowledge repo. |
| 5 | Issue adapter | Normalises the Issue into the shared envelope format and appends it to the immutable daily raw archive. Issue text is passed only through environment variables, never interpolated into shell commands. Dedupe runs on `client_uuid`; a secret hit produces a redacted copy in quarantine, overwrites the Issue body, labels it `quarantined` and closes it loudly. |
| 6 | Assistant sessions (second writer) | A coding/chat assistant may write **only** new inbox files, only on its own branch, merged by pull request. It never writes knowledge pages and never mints IDs. |
| 7 | Mail digest (daily) | An autonomous job reads new mail, diffs against a seen-ID store, and files one proposal per genuinely new item (bills, confirmations, failures worth knowing). Noise categories defined by the owner (for example building notices) are ignored entirely. |
| 8 | Day review (nightly) | Reviews the day's main conversation and files proposals for anything durable that was said or decided. |
| 9 | Organiser sweep (daily) | Files stray captures and media (for example photos of people) as proposals. |
| 10 | Scheduled pulls (weekly) | Label-scoped mail pull and a calendar pull (events −7d..+30d, one proposal per event) run in CI. |
| 11 | Raw intake processor | Text staged in `inbox/raw/` is structured into proposals / rejected / triage. The optional structuring-API path ships **disabled**, and CI asserts it is off. |
| 12 | Outward window pull (daily) | For approved questions only, pulls public web text into raw inbox items. Egress is gated (see guardrails): entity-whitelisted queries, a name blocklist, pinned reputable hosts. Personal context never leaves in a query. |
| 13 | Box-to-centre relay | The box clone works only on its `offline` branch. Raw captures travel one way to the centre over SCP with SHA-256 verification (an earlier SSH-stdin design silently lost large payloads; the transport was changed on that evidence). Watcher daemons make the relay near-real-time. |
| 14 | Portal Sync button | A manual trigger that runs the full intake → merge → publish pipeline in CI with the same gates as the nightly. |
| 15 | Direct owner edits | The owner may hand-edit the core tier directly. Any other correctly formatted file dropped in the inbox is treated as a proposal like any other. |

## Pipeline 1 — Nightly consolidation (the heartbeat of the store)

Runs on the box clone, daily. Eleven named steps:

**collect → validate → merge → index → curate → report → commit → push → doctor → revert-on-failure → summary**

Details that matter:

- **Secret gate before staging.** A sandbox-contract check inspects the
  untouched tree; secret-bearing proposals are quarantined and redacted
  **before any `git add`**; only named clean paths are staged. Unparseable
  gate output stages nothing (fail closed).
- **Merge discipline.** Merge validates each proposal (target node must
  exist, grammar, budgets), mints IDs, moves sources to `inbox/processed/`,
  and sends malformed items to `inbox/rejected/` with their reason kept.
- **Kill switches.** `BRAIN_WRITES=0` makes the run read-only;
  `BRAIN_CRONS=0` refuses scheduler mutations; any other value refuses to
  run at all.
- **Doctor + revert.** If the post-merge doctor check fails, the run
  reverts. Alarms are written to a dated report file, committed and pushed
  best-effort — **alarms are never silent**.
- **Cost line.** Every run appends a cost record (schema v2, estimates kept
  separate from actuals) to the run ledger.
- Recent production runs: four consecutive nights at 11/11 steps OK,
  merging 6–14 proposals (up to 34 facts) per night, doctor OK.

## Pipeline 2 — Rewire (relations maintenance)

- **Daily lite:** change-gated and near-zero cost. Free detection scripts
  find orphan facts and candidate links; cheap model seats judge only the
  flagged cases; safe links are applied as inline relation edits, then
  doctor + commit.
- **Weekly full:** a deeper pass with dual-model judgement and human-tier
  adjudication of hard calls only. A recent weekly run applied 37 links and
  cut orphans from 884 to 842.
- Dormant-node candidates enter through the same proposal flow — proposals
  only, never automatic compression of history.

## Pipeline 3 — Force sync (portal Sync button)

Gate order is fail-closed:

0. Peek gate: if fresh and nothing pending, skip cleanly.
1. Raw intake processing with the API path asserted off.
2. **Token-gated merge:** only proposals in `confirmed` state carrying a
   valid verification token merge. Untokened items are listed, never
   silently dropped, and never block the batch.
3. **Eval gate (blocking):** retrieval recall against a baseline; below the
   floor (35/38) the sync aborts — merge reset, nothing tagged, pushed or
   published.
4. **Privacy canary (blocking):** seeded fake-sensitive items must not
   appear anywhere in the built artefact; if one does, publish stops.
5. Rebuild: graph, index, skill registry, lobes, triggers.
6. Finalise: report, commit, push, and an immutable timestamped tag (tags
   are never force-moved).

## Pipeline 4 — Capture (GitHub-native)

Shortcut → Issue → workflow (serialised by a concurrency group so no
capture is dropped) → adapter normalise → media fetch + OCR → envelope →
append with dedupe and secret scan → daily raw archive → commit/push with
rebase-retry. The nightly pipeline later turns raw captures into governed
facts. Captured text is blockquoted inside envelopes so it can never forge
proposal frontmatter, and the doctor scans media pages for instruction-like
text, treating it as data, not commands.

## Pipeline 5 — Publish

On push to the portal paths:

1. Build the sanitised graph: only the `general` privacy class is eligible
   for the public projection.
2. Copy the portal shell plus the **public alias subset only** (never the
   full alias map).
3. Encrypt the graph, the live-state file and the knowledge base with
   AES-256-GCM. The passphrase and TOTP secret exist only as CI secrets.
   The build fails if any raw Markdown would reach the site.
4. Push the encrypted artefact to the public site repo. The browser
   decrypts locally after password + TOTP. The hosting side never holds
   plaintext data or secrets.

A separate lightweight job keeps the live-state file fresh from the box
heartbeat and appends to the graph-history log (which rejects
non-increasing beat numbers, so history cannot be quietly rewritten).

## Pipeline 6 — Heartbeat and awareness

- The box heartbeat runs every 15 minutes; every ~8th beat runs a "think"
  pass (gravity recompute, gap and demand review) at zero model cost.
- The backend serves live state over REST + SSE; the portal shows its own
  sync age, and the standing quality rule is that visual state must equal
  data state, live (about a second of staleness on the local network).
- Watchdogs run on both sides: scheduler health, drift checks against the
  repo's ops kit, and an Actions watchdog that raises an alarm issue if the
  nightly report goes stale.
