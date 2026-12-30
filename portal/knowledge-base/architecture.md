# Architecture: Brain OS Control Base

The system in one page: what the parts are, how information moves, and
where the boundaries sit. All mechanisms named here are implemented in
the brain repo at `~/workspace/company/dream-brain/`; file paths are
given so any claim can be checked against the code.

## The two halves: mind and body

| Half | Where it lives | What it is |
|---|---|---|
| The BRAIN (mind) | The owner's home machine (WSL2 Ubuntu 24.04), brain home `/root/brain` | The living system: backend, memory stores, nightly consolidation, senses |
| The BODY | GitHub repo `dream-brain` (master) | Ingestion, durable storage, publishing, the immune system (gates and tests) |

One product, two halves. The repo on this machine
(`~/workspace/company/dream-brain/`, with a bridge copy at
`~/workspace/brain-bridge/dream-brain/`) is the working tree the build
chain operates on.

## Core components

| Component | Location | Role |
|---|---|---|
| Core store | `core/` (`facts.jsonl`, `relations.jsonl`, `constitution.md`, `identity.md`) | The brain's self: identity-bearing, slow-changing memory |
| Knowledge pages | `knowledge/` (people, projects, topics, places, patterns, library) | Nodes that facts attach to; the graph the portal renders |
| Inbox pipeline | `inbox/` (raw, proposals, processed, rejected, held) | Every arrival lands here first, as a claim, never as a fact |
| Scripts (the machinery) | `scripts/` (Node.js, zero or near-zero dependencies) | Gates, scorers, consolidation, sync, senses: see `algorithms.md` |
| Portal (the face) | `portal/` (`app.js`, `universe.js`, `vitals.js`, `index.html`, `styles.css`) | The control base UI: living graph, vitals strip, and this documentation view |
| Local Max | `local-max/` + `scripts/local-max-ask.mjs` | The on-box ask endpoint (`/api/ask`): answers from the fact corpus with citations |
| Backend service | Box: `/root/brain/backend/server.mjs` (systemd `brain-backend`, 127.0.0.1:3000) | Serves `/api/live-state` and the SSE stream `/api/stream`; accepts the write-only `/api/doorbell` intake |

## How information moves

**In (the senses).** A capture arrives (phone Shortcut, chat, issue) and
rings the doorbell (`scripts/doorbell.mjs`): notice only, exactly once.
The item lands in the inbox as RAW material. Intake processing turns it
into candidate claims. Nothing enters memory directly.

**Through the membrane (the write-gate).** Every candidate passes the
deterministic write-gate (`scripts/write-gate.mjs`): specificity,
valid-from, source, relations. Passing candidates merge as facts;
failures bounce to triage and are never silently dropped. A batch
hard-stop (50 facts) and human approval tokens bound every merge.

**Sleep (consolidate).** Nightly, `scripts/consolidate.mjs` runs its 11
steps: collect, validate, merge, index, curate, report, commit, push,
doctor, revert-on-failure, summary. This is the visible sleep cycle in
the sync map: the brain dims while it consolidates.

**Growth (rewire and history).** Relations are proposed, agreed, and
drawn in; usage thickens exercised relations (plasticity). Every sync
beat appends to the append-only graph history
(`scripts/graph-history.mjs`, `portal/graph-history.jsonl`), which the
growth slider later scrubs.

**Out (the face).** The box backend publishes live state at
`/api/live-state` and streams changes over SSE at `/api/stream`.
Tailscale Serve maps the tailnet URL to the backend. The portal reads
the state and renders it; the public site receives only an encrypted
static snapshot through the portal-sync publish pipeline.

## The two views (never merged)

| View | For whom | What it shows |
|---|---|---|
| Human view | The owner | The living being: graph, flowing vitals, demands in plain words, this documentation |
| Operator view | Max | Data and pipelines: what is green, what is stuck, seat and sync health |

Both render the same `/api/live-state` truth. They are two renderings of
one state, not two states.

## Access and safety boundaries

- **Consent gate.** The brain accepts only whom the owner grants:
  portal password plus TOTP (live since 2026-10-08), live data
  tailnet-only, public surface is a static snapshot. Phase 1 changed no
  auth and added no inbound surface.
- **Egress discipline.** Code-level classification (`scripts/classify.mjs`)
  decides what may leave the machine and to which sink. The outward
  window is the only web pull path: default OFF, one-shot, bounded,
  results staged RAW outside the membrane.
- **Fail-closed gates.** Every gate in the system refuses on error
  rather than guessing: write-gate, eval-gate, promotion-gate,
  selfmod-guard. Prompts suggest; gates enforce.
- **Kill switches.** `BRAIN_WRITES=0` forces read-only mode;
  `BRAIN_CRONS=0` refuses cron-triggered mutations. Invalid values are
  refused, never defaulted open.

## The OS domain (seeded, scene S-OS, after S3)

A registry through which the brain talks to its own OS: demands,
settings, and controls as first-class registered objects. The brain may
register a new control (a dial for one of its own parameters) and surface
it in the UI; the owner sets the range and the locks, and turns the
dial. Design-changing registrations cross the existing approval split
and the self-modification guard (`scripts/selfmod-guard.mjs`). Chartered
2026-10-23; specced as its own handout after S3 controls ship.
