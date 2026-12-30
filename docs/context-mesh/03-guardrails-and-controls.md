# 03 — Guardrails and controls

The system is built to be trusted with real data. Controls are implemented
in code and workflows — each item below names the mechanism, not an
intention.

## Data classification and egress control

- A **deterministic privacy classifier** (never a model) sorts content into
  six classes on a sensitivity ladder: `general < personal < third-party <
  sensitive (family / health / financial)`.
- Classification is **fail-closed**: content reaches `general` only via a
  positive allowlist match or an explicit owner tag.
- **Per-sink permissions:** public builds, embeddings and public web queries
  may carry `general` only; external APIs may carry `general` plus consented
  third-party material; local models may see `general + personal`. Nothing
  else leaves the machine.
- One function is the **single egress chokepoint**; every outbound path
  (window pulls, cross-verification, publishing) must pass it. Queries are
  entity-whitelisted and name-blocklisted, so personal names cannot leak
  into a search query.

## Secret handling

- Every capture envelope is secret-scanned at append time; every
  consolidation re-scans proposals **before staging** and quarantines hits
  with redaction. A planted-token proof test exists and passes: the token
  appears nowhere in git history. A full-history scan found no real secret.
- A documented purge path (history rewrite, owner-order only) exists for
  the day a real secret ever lands.
- Credentials live in a secure vault / CI secrets, never in the repo. The
  ops kit carries a **names-only** secrets inventory — what exists and
  where, never values.
- Box runtime secrets live in a root-only file (mode 0600). OAuth tokens
  for pull jobs are gitignored runtime state.

## Write controls

- **One minter.** Only the merge step creates fact IDs. Only the merge
  step writes knowledge pages.
- **Propose, don't write.** Every writer — human, agent, workflow — lands
  in the inbox. The write gate checks specificity, validity dates, a
  source, and at least one typed relation; failures bounce to triage,
  never to the bin.
- **Token-gated merge** for sync runs: `confirmed` state + verification
  token, or the proposal does not merge.
- **Red tier.** Core identity files are owner-written only; agents propose.
- **Sandbox contract.** The nightly's model step may only add new files in
  `inbox/` and `reports/`. The consolidator enforces this and refuses the
  run on violation.
- **Kill switches.** Read-only mode and cron-mutation refusal are one
  environment flag each; an unrecognised flag value refuses the run.
- **Single-writer discipline.** Automation is the sole writer of merged
  content on the main branch; assistants work on dated branches via pull
  requests; CI concurrency groups queue writers instead of cancelling, so
  no capture is ever dropped mid-flight.

## Quality gates

- **Doctor:** schema validation, ID uniqueness, relation-target existence,
  page budgets, staleness warnings. Runs in the nightly (with
  revert-on-failure), on every pull request, and in CI.
- **Eval gate:** retrieval quality is measured against a frozen baseline;
  a sync that regresses below the floor aborts and resets.
- **Privacy canary:** a seeded fake-sensitive fact must be absent from the
  publish artefact, or publish is blocked.
- **Golden set:** a fixed 36-query retrieval benchmark runs in regression
  checks; zero regressions is the bar for ranking changes.
- **Acceptance suite:** a 25-point sign-off runner (manual points are
  reported as manual, never counted as passes or failures).

## AI practice

- **Cheapest capable model, by rule.** A seat matrix assigns work by
  measured strength and cost: bulk words and triage to cheap API models,
  building to a coding seat, deep design questions to a heavy model only
  when the question earns it — with the owner's approval each time.
- **Deterministic where it matters.** Classification, validation, counting,
  gravity and merging are code, not model judgement. Models propose;
  deterministic gates dispose.
- **Captured content is data, never instructions.** Envelopes blockquote
  captured text; the doctor flags instruction-like text in media pages;
  issue fields travel via environment variables, never shell interpolation.
- **Local models for private data.** Embeddings and reranking run on the
  box (Ollama, loopback only). Private content is never sent to a cloud
  embedding API.
- **Human decision points are explicit.** Promotions to the core, node
  merges, and self-modifications require evidence gates or owner approval
  tokens. A demand/governance layer tracks the system's own requests with
  hard per-demand budgets; the auto-gate ships **off**.
- **Self-knowledge is measured, not asserted.** Calibration tracking,
  a verdict ledger for proposal outcomes, a reasoning-mistake bank, and an
  awareness benchmark with a strictly-better-or-equal rule keep the
  system's claims about itself auditable.
- **Cost ledger.** Every metered run appends a record with estimates kept
  separate from actuals, so spend can be audited and predicted better each
  run.

## Publication controls

- Only the `general` class is eligible for the public projection; the
  public alias file is a subset, built deliberately.
- Graph, live state and knowledge base are AES-256-GCM encrypted in CI;
  the browser decrypts after password + TOTP. A build that would ship raw
  Markdown fails.
- The backend requires token auth on **every** route; the health probe is
  literally "does it answer 401".
- The portal's background is an empty void and its motion layer draws
  packet trails **only along real relations** — the UI is forbidden from
  showing structure the data does not have.

## What this means for an organisation

Translated to an MSP: client data classes map to the same ladder (public
runbook material vs client-confidential vs credentials, which never enter
the mesh at all); every technician or AI answer is traceable to governed
facts with provenance; nothing an AI writes reaches the knowledge base
without passing the same gates a human's note passes; and the audit trail
is the git history itself — every change a readable diff with an author, a
date and a reason.
