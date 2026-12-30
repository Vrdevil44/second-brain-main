# Algorithms and Methods

Every mechanism the OS runs, described as implemented. Each section
names its source file in the brain repo (`~/workspace/company/dream-brain/`)
so the description can be checked against the code. A design rule runs
through all of them: deterministic first. Where a model is used at all,
it is local, on the box, and a deterministic algorithm makes the final
call.

## 1. The write-gate: what may become a fact

- **Source:** `scripts/write-gate.mjs` (version `write-gate/v1`)
- **Job:** deterministic admission gate for fact candidates. Local-only,
  zero-dependency, no model, no network.
- **Four checks, in fixed order:**
  1. **Specificity.** The candidate text is scored against a hedge-word
     lexicon (vague words and phrases such as "maybe", "various",
     "stuff", "many things"). Minimum passing score: 0.30
     (`SPECIFICITY_MIN`). Multi-word phrases match first so a phrase is
     counted once.
  2. **Valid-from.** Every fact carries a validity stamp and a precision
     (day, month, year, unknown). Unknown precision passes only for
     atemporal relation types (INSTANCE, COMPONENT, CONTRADICTS,
     CHALLENGES, EXTENDS, REFINES).
  3. **Source.** The source reference must match a strict path pattern,
     or the `external:` form. Unverifiable sources fail.
  4. **Relations.** Declared relations must resolve to real targets in
     the typed relation vocabulary.
- **Failure handling:** failures bounce to `inbox/triage/<id>.triage.json`.
  Nothing is dropped and nothing is auto-deleted; retention is indefinite.
- **Fail-closed mode:** the gate mode resolves from the `WRITE_GATE`
  environment value; any value other than the recognised ones refuses
  (exit 2) rather than defaulting open.
- **Enforcement points:** intake processing and the brain merge. The gate
  is code, not a prompt instruction: prompts suggest, gates enforce.

## 2. Surprise scoring: what the brain wants to know next

- **Source:** `scripts/surprise-v2.mjs` (version 1.0.0), with the gravity
  floor reproduced from `scripts/core-gravity.mjs`
- **Job:** information-gain ranking of open demand proposals, so the
  brain works on what would teach it the most.
- **Two scores per demand:**
  - **Legacy score** (authoritative today): the gravity ranking the core
    already uses, reproduced per-fact with a floor of 0.10, then max.
  - **V2 score** (experimental): (severity x centrality) + novelty, with
    each component normalised independently. Severity saturates at 3
    distinct contradiction involvements. V2 becomes the sort key only
    if it wins the seeded benchmark; until then legacy rules.
- **Anomaly detection (SEKA-lite):** 2-hop path-pattern analysis over
  new and changed relation edges (edges younger than 30 days). A path
  signature is "dominant" for an edge type when it covers at least 15%
  of that type's edges and at least 5 edges in absolute terms. A new
  edge whose path signature diverges (Jaccard threshold 0.5) is flagged
  as a pattern-breaking anomaly and staged as a proposal.
- **Invariants:** writes only to `.brain/surprise-scores.jsonl`,
  `.brain/seka-anomalies.jsonl`, and anomaly proposals in
  `inbox/proposals/`. Zero model calls, zero network. The scorer reads
  only id, evidence, status, kind, class, and created-at fields from
  demand rows, never their statement text. Fully deterministic: same
  inputs, same rows.

## 3. Core gravity: what pulls toward the centre

- **Source:** `scripts/core-gravity.mjs`
- **Job:** score how strongly each node in the mesh pulls toward the
  centre of the mind. Runs on every heartbeat think-beat and nightly
  before consolidation. Pure signal aggregation: zero dependencies, no
  model calls.
- **Formula (v1):**
  `w = min(1, 0.10 + 0.25 x echo_freq + 0.25 x demand_refs + 0.20 x recency + 0.20 x degree)`
  Nodes named in contradictions or dangling wires are multiplied by 1.5
  (capped at 1.0). Norms are min-max over the mesh. Missing inputs
  degrade to the 0.10 base.
- **Output:** `.brain/gravity.json`, written atomically.
- **Visible consequence (the 0.8 rule):** a node whose confidence
  reaches 0.8 or above earns a direct core link and migrates inward in
  the UI, keeping all its previous links. New nodes are born at the
  edge and migrate only when the core has refined them.

## 4. Consolidate: the sleep cycle

- **Source:** `scripts/consolidate.mjs`
- **Job:** the nightly mechanical consolidation. The model step runs
  before it and may only add new files to `inbox/` and `reports/`; this
  script validates, merges, doctors, and pushes. Zero dependencies.
- **The 11 steps, in order:** collect, validate, merge, index, curate,
  report, commit, push, doctor, revert-on-failure, summary.
- **Safety switches (fail-closed):** `BRAIN_CRONS=0` refuses all
  cron-triggered mutations; `BRAIN_WRITES=0` forces read-only mode
  (validate and report only, refusals recorded in the run report, never
  silent). Any value other than 0 or 1 refuses the run.
- **Housekeeping constants:** zombie threshold 60 days; the hot summary
  file is capped at 500 words; push retries up to 3 attempts; page-size
  budgets enforced per knowledge directory.
- **Failure handling:** a failure writes an alarm to `reports/` and the
  revert-on-failure step restores the tree; alarms are never silent.

## 5. Calibration: does the brain know how sure it is (KP2)

- **Source:** `scripts/calibration-tracker.mjs` (version 1.0.0)
- **Job:** every confidence the brain assigns is recorded as a
  prediction. Each prediction resolves against a deterministic external
  outcome, never against the brain judging itself. Hit-rate per
  confidence bin produces a correction curve in `.brain/calibration.json`.
- **Rules:** raw confidence is never modified anywhere; the curve is a
  separate file. Look-ahead is banned (a prediction whose outcome is
  already decided at track time is never tracked). Outcome rows are
  ground truth 0 or 1 only; "abstain" is rejected by design, so stale
  predictions stay open rather than being resolved by guesswork.
  History is append-only and never rewritten.

## 6. Boundary probe: mapping known, shaky, unknown (KP1)

- **Source:** `scripts/boundary-probe.mjs` (version 1.0.0)
- **Method:** discrete semantic entropy (Kuhn et al. 2023). Each open
  question is asked 5 times of the box-local model (qwen2.5:1.5b via
  Ollama on loopback). The answers are clustered by meaning with a
  deterministic algorithm; the entropy across clusters tags the
  question known, shaky, or unknown-zone.
- **Consequence:** unknown-zone questions stage a demand proposal
  through the proposal convention. The probe never writes demands
  directly; the demand auto-gate decides.
- **Privacy invariants:** the only network destination is loopback
  (127.0.0.1:11434); any other destination is refused. Sensitive content
  tiers are refused from every non-local sink: such questions are
  skipped and counted, never sent. Model failure never writes partial
  state.

## 7. Verdict ledger: judging proposals without self-deception (KP3)

- **Source:** `scripts/verdict-ledger.mjs`
- **Method:** the Reflexion pattern (Shinn et al. 2023) with a
  deterministic external evaluator: proposal (actor), rule-based verdict
  (evaluator), a 1 to 2 sentence templated reflection, and the ledger
  itself as episodic memory (`.brain/verdict-ledger.jsonl`, append-only).
- **Boundary rule:** the evaluator never reads reflection text. Ledger
  rows are field-stripped on load, so no reasoning narrative can leak
  back into evaluation. Matching is regex-exact on fact-id tokens, no
  fuzzy matching.
- **Fail-closed:** a corrupt ledger or input refuses with zero writes.
  Same-day re-runs are idempotent.

## 8. Prediction engine: saying what happens next, then scoring it

- **Source:** `scripts/prediction-engine.mjs`
- **Job:** for key nodes (top degree centrality plus configured
  interests), generate 2 to 3 scenario rows (baseline, favorable,
  adverse), each with a predicted outcome, contributing factors with a
  weight and confidence per factor, and a time horizon.
- **Scoring:** resolution compares scenarios against deterministic
  ground truth (hit, miss, expired). Misses append to the prediction
  mistake bank. Reports include hit-rate, Brier scores, and an ASCII
  calibration table.
- **Standing:** predictions are advisory only. They never enter the
  proposal pipeline and no daemon consumes them automatically.

## 9. Promotion gate: what may rise into the core

- **Source:** `scripts/promotion-gate.mjs`
- **Job:** the hard gate a fact must pass to be promoted to identity
  level. Local-only, no model calls, writes nothing to `knowledge/`.
- **Criteria, first match wins, fixed order:**
  - **G2, direct confirmation:** a session-log approval naming the fact,
    or identity permanence tier of 0.9 or above.
  - **G1, two or more independent sightings:** distinct (channel, date)
    pairs across captures, proposals, demand-question references, and
    session-log lines. The system's own echoes never count.
  - **G3, corroborating source:** a cross-verify verdict of
    "corroborated", and only that verdict.
- **Relation upgrades** of causal types additionally require the owner's
  promote token; the check throws (fail-closed) without it.

## 10. Graph history: the memory of growth

- **Source:** `scripts/graph-history.mjs`; data at
  `portal/graph-history.jsonl`
- **Job:** append-only birth log of the graph at sync beats. Rows carry
  fact ids, beats, timestamps, and counts only, never labels or fact
  text, so the history file is safe to publish with the portal.
- **Backfill:** history was reconstructed across beats 97 to 597;
  genesis beat 97 held 574 nodes. Capture appends to the working tree
  and never commits; the portal-sync commit stages the file.
- **Visible consequence:** the growth slider scrubs this history at
  10-beat adaptive steps (it slides; it never rotates).

## 11. The doorbell: exactly-once notice of arrivals

- **Source:** `scripts/doorbell.mjs`
- **Job:** watch the detection streams (inbox watch, fastpoll relay) and
  ring once for every new detection, immediately. Notice only: the
  doorbell never moves, parses, or processes files.
- **Exactly-once method:** every detection line is hashed (sha12). A
  marker file is written atomically BEFORE the event is emitted, so a
  restart sees the marker and skips: duplicates are impossible, and the
  worst crash case is at-most-once emission with the marker itself
  holding the full event for audit. Markers older than 30 days are
  pruned at the end of each run.
- **Fanout:** a best-effort POST to the backend's write-only
  `/api/doorbell` intake, which fans out to SSE. A network failure is
  recorded on the event and never breaks the run.

## 12. The live sync mechanism, and Law 0 as implemented

- **Sources:** box backend `/root/brain/backend/server.mjs` (systemd
  `brain-backend`); portal reader `portal/vitals.js` with the additive
  `window.__brainVitals` export in `portal/app.js` (shipped in S1,
  commit 2c8c0a2).
- **Transport:** the backend serves current state at `/api/live-state`
  and streams changes over Server-Sent Events at `/api/stream`.
  Tailscale Serve maps the tailnet URL to the backend. Live data never
  leaves the tailnet; the public portal receives a static snapshot.
- **Law 0 (the rule):** visual state equals data state, live. The
  Phase 1 staleness bound is about 1 second on tailnet. The UI shows
  its own sync age; it never hides it.
- **The reader (S1):** `vitals.js` reads only through
  `window.__brainVitals.read()` on a 250 ms requestAnimationFrame loop.
  It opens no listeners on the feed and makes no network calls. Digits
  roll with compositor-only transforms; only changed digit columns
  animate.
- **The freshness guard:** sync age is computed from the newest of the
  state timestamp, the sync timestamp, and the last local contact time.
  If contact is lost for 60 seconds, and only while the portal is
  unlocked, the brain visibly sleeps (a `.sleeping` state on the
  universe and graph elements) and the age counter keeps climbing. The
  mirror never pretends to be live when it is not.
- **Gate test:** at G3, and re-run at G4 and G5, one real fact is
  changed in the backend by hand and the UI must move, timed, in front
  of witnesses (the kill-the-feed test).

## 13. The outward window: bounded sight, RAW staging only

- **Source:** `scripts/window-pull.mjs`
- **Job:** data-in only. Pulls public factual text for approved demands
  and unknown-zone questions, and stages it as RAW inbox items for the
  normal intake machinery. Nothing is written to knowledge pages.
- **Bounds per run:** at most 20 fetches; 15 second timeout per fetch;
  500 KB maximum per fetch; 2 second gap between fetches; at most 10
  claims staged per pull.
- **Egress discipline:** the source item must pass the egress classifier
  for the public-web sink. Queries are built from a strict
  capitalised-entity whitelist with a name blocklist. Hosts are the
  pinned Tier-1 allowlist, or Tier-2 hosts carrying a scope approval
  record. Default state of the window: OFF.

## 14. Skills admission: how the brain learns a new skill safely

- **Source:** `scripts/skill-admission.mjs`
- **Pipeline:** VERIFY (frontmatter gate, reserved keys, slug collision,
  static scan, advisory de-duplication, classification), then SANDBOX
  (isolated first run of declared tests, a tree-escape invariant, a
  usefulness gate for prompt-only skills), then ADMIT (freshness and
  hash binding, approval token required for script skills, install via
  the skill registry), then CONTINUOUS IMPROVEMENT (usage votes,
  periodic re-tests, retirement of skills that stop earning their keep).
- **Boundary:** local-only; the only model call is the box-local
  usefulness judge on loopback. Skill content never leaves the box.

## 15. Local Max ask: retrieval with citations

- **Source:** `local-max/ask/v1/ask.mjs` (the canonical bundle; the shipped box library). `scripts/local-max-ask.mjs` is now only the bundle build/check tool.
- **Job:** `POST /api/ask` answers questions from the brain's fact
  corpus and cites fact ids. Check order inside the handler: parse,
  concurrency mutex, rate limit, seat decision, identity, freshness,
  history, retrieval, think, citations, chat-log append. Authentication
  runs before all of it, so an unauthenticated caller can never hold
  the mutex or consume a rate slot.
- **Seat rule:** an external model seat is used only when the request
  explicitly asks for it, the seat-enabled switch file exists, the
  daily cap is not reached, and the caller passed auth. A seat request
  with the switch absent is refused, never silently downgraded. Only a
  person pressing a button in a UI may request the seat; no scheduler
  may.

## 16. Self-modification guard: the brain may not rewrite itself freely

- **Source:** `scripts/selfmod-guard.mjs`
- **Job:** process gate answering one question: may this
  self-modification land? Changes to the brain's own machinery
  (`scripts/`, `config/`, `core/`) are allowed only on a feature branch.
  Merging to master requires a council approval token bound to the
  branch name and its tree hash, fail-closed on any drift. Package
  installs are checked against a pinned allowlist.
- **Enforcement:** a pre-push git hook, a coordinator check before any
  merge of a self-modification branch, and the token verification at
  merge. The guard is read-only over content; its only writes are
  refusal rows in its own log.

## 17. Eval gate: quality that blocks, not reports

- **Source:** `scripts/eval-gate.mjs`, runner `scripts/eval-v0.mjs`
- **Job:** run the evaluation suite against the brain root and compare
  with the recorded baseline (`.brain/eval/baseline.json`). The gate
  fails closed: exit 1 if the score falls below the 35 of 38 floor,
  below the baseline, shows any new failure against the baseline, or
  contains any false memory. On failure the sync workflow aborts: the
  merge is reset, no tag, no push, no publish.
