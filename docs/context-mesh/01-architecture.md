# 01 — Architecture

## System shape

The system has four layers:

1. **Governance layer (the law).** A written write protocol (`SYNC.md`), a
   fact grammar (`schema/fact.v3.md`), a relation registry (14 canonical
   types), a glossary, and a constitution with a lock file. Every automated
   writer obeys these files; they are versioned with the data they govern.
2. **Knowledge store.** Plain-text knowledge pages (one per node) grouped in
   domain directories, a small core tier (identity, priorities, live state),
   an inbox for proposals, an immutable raw-capture archive, and derived
   state (search index, gravity scores, logs) that can always be rebuilt
   from the text.
3. **Machinery.** One CLI (`brain.mjs`, ~50 subcommands) is the single entry
   point for reading, proposing, merging, validating and reporting. Around
   it sit single-purpose scripts: consolidation, capture handling, indexing,
   graph building, censusing, relation rewiring, retrieval, and a family of
   self-knowledge engines (gap detection, contradiction checks, calibration,
   boundary probing).
4. **Surfaces.** A live visual portal (3D/2D graph, live state over SSE), a
   local backend API with token auth on every route, and a question door
   ("ask") that answers from the graph with sources.

## Storage model

### Facts

A fact is one line inside a node's page:

```
[F-0000] recorded:YYYY-MM-DD valid:START..END|none status:active
| text of the fact → RELATION [F-0000] | src:<recorder> conf:stated|observed|inferred key:<slug> ev:<evidence pointer>
```

- IDs are minted **only** by the merge step. No writer invents an ID.
- `conf` is provenance strength: `stated` (the owner said it, needs an
  evidence pointer) > `observed` > `inferred`. Inferred facts expire by
  default after 90 days unless re-confirmed.
- Facts are never deleted. A corrected fact is marked `superseded` and
  points at its successor; working views show active facts only.
- One assertion per fact. A splitter checks compound claims and runs
  clash detection (negation swaps, number clashes) before merge.

### Nodes and domains

- One Markdown page per node in `knowledge/<domain>/`. The page is a title
  and reference for one thing; its facts live inside it.
- Domains are directories, discovered automatically by the graph builder.
  The reference build runs six: people, places, topics, patterns (portable
  if-then rules), projects, library.
- Page size budgets are enforced by the doctor (people/projects ~2 KB,
  topics ~6 KB) so nodes stay sharp instead of becoming document dumps.

### Relations

Relations are written inline at the end of a fact: `→ TYPE [F-XXXX]`.
The target must exist. The graph's edges are **derived** from these lines by
the graph builder on every build — there is no separate edge store to drift
out of sync. The registry can grow through a governed self-extension
process: a provisional type that is used fewer than 3 times in 30 days is
merged back into a canonical type.

### Confidence and gravity

Three separate axes, never conflated:

| Axis | What it is | Where it lives |
|---|---|---|
| `conf:` | Provenance strength of the source | In the fact line |
| `certainty:` | Optional assertion strength (high/medium/low) | In the fact line |
| Gravity | Computed 0..1 score: `min(1, 0.10 + 0.25·echo + 0.25·demand + 0.20·recency + 0.20·degree)`, boosted ×1.5 when a fact touches a contradiction or a dangling reference | Derived state, recomputed on a schedule |

Gravity drives position in the portal: high-gravity facts sit near their
domain core. At gravity ≥ 0.8 a fact becomes **eligible** for a direct core
link, but promotion still has to pass an evidence gate (owner token, or two
independent sightings, or cross-verification). A calibration tracker bins
predicted confidence against outcomes so the scores stay honest.

### Core tier

A small, owner-written tier holds identity, purpose, preferences and live
working state (`now` / `hot` files with owner and generated zones; the
doctor warns if either zone is stale beyond 48 hours). Agents may propose
changes to the core only through the inbox. The core is the "central core"
that domain cores relate to.

### Dictionaries, library, skills

- **Dictionaries:** curated term definitions per domain, stored in the
  library (reference build: 3 dictionaries). Lookups resolve internally
  first — the cheapest rung of the knowledge-resolution ladder.
- **Library:** longer reference material and the alias map. Only a public
  alias subset may ever leave the private store.
- **Skills:** versioned playbooks inside the repo (intake processing,
  dictionary lookup, retrieval). Acquired skills pass an admission pipeline:
  verify, sandboxed first run, then admit or retire. The registry is
  generated from skill frontmatter, never hand-maintained.

## Runtime topology

| Host | Role |
|---|---|
| Agent workstation (VM) | Runs the manager agent, all scheduled jobs (mail digest, day review, organiser, rewire), build work, and the bridge daemons that watch the inbox. Holds the master-branch clone. |
| Home/office box (a dedicated small PC) | The system's body: runs an `offline`-branch clone, the nightly consolidation, a 15-minute heartbeat, the local backend API, a local LLM (Ollama: embedding models plus a small reranker), and a box-resident agent that wakes on a schedule and works under an allowlist. |
| GitHub (private repos) | Source of truth for code and knowledge; CI; capture intake via Issues; a separate private repo holds captured media binaries so the knowledge repo stays text-only. A public repo receives only the encrypted, filtered portal output. |
| Hosting (static frontend) | Serves the portal shell only. **No data and no secrets live on the host** — the browser fetches encrypted data and decrypts locally with the owner's password + TOTP, and live data comes from the box backend over a private tunnel. |

Key properties of this topology:

- The knowledge repo is private; the published portal is a
  **permission-filtered, encrypted projection**, never the store itself.
- The backend deploy copies named files only, verifies SHA-256, restarts,
  and probes for HTTP 401 (auth alive). A deploy cannot wipe box data by
  construction.
- Event-driven first: inbox watchers react within seconds; polling exists
  only as a degraded fallback.

## The retrieval door

Retrieval was deliberately consolidated from seven overlapping
implementations into **one door**: fused keyword + semantic ranking
(reciprocal rank fusion over a shared pure ranking core), a local small-model
reranker, and an answer contract that returns sources. It is benchmarked on
a fixed 36-query golden set (27/34 correct at last measurement, zero
regressions tolerated; the previous best single method scored 4/34). The
same ranking core serves both the CLI and the box's ask endpoint, so there
is exactly one place where ranking behaviour lives.
