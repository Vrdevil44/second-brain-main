# Changelog

Dated record of notable changes to the Context Mesh system and its
documentation. This file starts the changelog discipline for the public
documentation set: from 2026-11-12 onward, every notable system or
documentation change gets a dated entry here, newest first. Entries
before that date are a verified backfill from the system's own records
and the documents in this set, kept at month precision where the record
does not support a day.

## 2026-11-12

- Write protocol amended (SYNC.md section 8): container births approved
  by the owner and permitted through the governed pipeline only
  (proposal, validate, secret scan, merge, doctor; fail-closed gates
  including the provenance rule-of-three and a reuse-first overlap
  check). Rollout is staged: shadow mode, then the demo and empty-mode
  instance, then the real brain.
- Documentation set completed to a full program skeleton: concepts
  (`00-concepts.md`), task guides (`06-guides.md`), reference
  (`07-reference.md`) and this changelog added to the existing
  architecture, pipelines, guardrails, operations and MSP use case
  documents.
- MSP use case document gained the documentation-platform contrast
  table: the mesh positioned as the living layer above documentation,
  not a replacement for it.
- Presentation package prepared alongside the docs: a slide deck and a
  data-flow infographic, grounded in the same verified numbers as this
  set.

## 2026-11-08

- Full platform audit completed across every repository and runtime in
  the system, tools and architecture first, fact content report-only.
- Retrieval consolidated into a single door: one shared ranking core
  serving both the CLI and the hosted ask endpoint, benchmarked on a
  fixed 36-query golden set at 27/34, with the previous best single
  method at 4/34.
- Secret scanning moved ahead of staging in the consolidation pipeline,
  closing a leak path where a secret-bearing proposal could be committed
  before quarantine. Proof test planted a token and showed it appears
  nowhere in the version history.
- Empty-mode harness promoted to a real CI gate: a fresh instance built
  from the repository alone must pass capture, validate and merge cycles
  on foreign and hostile fixtures, judged by retrievability through its
  own search.
- The hosted runtime (scripts, service units, scheduled tasks, model
  files) captured into a versioned operations kit in the repository,
  with a drift check that reports differences and never auto-fixes.
- Cost ledger made real: every metered run appends a schema v2 record,
  estimates kept separate from actuals.

## 2026-10

- System live in production for its owner: governed capture (chat
  curation, phone share sheet and voice capture, media held in a
  separate private store with OCR), nightly consolidation, and the
  box-hosted heartbeat at a 15-minute rhythm.
- Portal publish pipeline live: sanitised graph, AES-256-GCM encryption
  in CI, browser-side decryption after password and TOTP, no plaintext
  data or secrets on the hosting side.
- Fact grammar v3 in force: v2 plus the optional `certainty:` field,
  orthogonal to source strength. Earlier grammar versions remain frozen
  and readable.
- Relation registry at 14 canonical types, with the governed
  self-extension process for provisional types.

## In rollout

- Automatic birth of new containers (domains, dictionaries, pages)
  through the proposal pipeline: owner-approved 2026-11-12, with the
  write protocol amended the same day. Designed fail-closed (provenance
  rule-of-three, overlap checks, budget caps, shadow mode first, owner
  approval for domains, dictionaries and skills). Rollout runs shadow
  mode first, then the demo and empty-mode instance, then the real
  brain. Until a stage is actually running, it is described at its true
  stage here, never as a shipped feature.
