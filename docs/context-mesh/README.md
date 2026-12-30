# Context Mesh — a living knowledge system for an MSP

**One line:** Most organisations do not have a documentation problem. They have a
context problem. Knowledge is scattered across tickets, chat, email, shared
drives and people's heads, and it walks out of the door every time someone
leaves. The Context Mesh turns that scattered material into one living,
self-maintaining knowledge graph: every fact lives in exactly one node, earns
a confidence value, finds its real relations, and migrates toward the right
domain core — or the central core — as the system refines it.

This documentation set describes a **working system**, not a concept. The
reference implementation has been running in production for its owner since
October 2026: 1,800+ governed facts, 900+ nodes, 1,200+ typed relations,
nightly self-consolidation, contradiction detection, a live visual portal,
and a total infrastructure cost close to zero. Everything described as
"implemented" below was verified against the running code. Anything not yet
fully live is labelled with its true stage, plainly.

## Read in this order

1. [Concepts](00-concepts.md): the words first. Node, fact, relation, domain, core, confidence, proposal, merge, and the rest, each with a small example.
2. [Architecture](01-architecture.md): components, storage model, runtime topology.
3. [Data flow and pipelines](02-data-flow-and-pipelines.md): every ingestion point, and the pipelines that turn raw input into governed knowledge.
4. [Guardrails and controls](03-guardrails-and-controls.md): data protection, AI safety practices, write gates, human decision points.
5. [DevOps and operations](04-devops-and-operations.md): CI/CD, testing, monitoring, drift detection, backup and restore, cost discipline.
6. [The MSP use case](05-msp-use-case.md): how a Managed Services Provider uses this to become a Managed Intelligence Provider, starting with a living knowledge base.
7. [Guides](06-guides.md): task guides for daily work: ingest a client, ask a question, work the feed, run a health review, build a QBR pack.
8. [Reference](07-reference.md): fact grammar, the 14 relation types, the gravity formula, pipeline step lists, kill switches, CLI exit codes.
9. [Changelog](CHANGELOG.md): dated record of what changed, newest first, with work still in rollout kept separate from what has shipped.

## The model in 60 seconds

- **Node law.** One thing = one node. A client, a server, a process, a person,
  a fix. All data about that thing lives inside its node and is added, updated
  or corrected there. Nothing is duplicated across documents.
- **Relations.** Nodes connect only through real, typed relations
  (a fixed registry of 14 types). Relations are never invented to make a
  picture look nice; the graph is the data, and the data is the graph.
- **Confidence.** Every fact carries a provenance strength
  (stated > observed > inferred) and the system computes a gravity score per
  fact from echo frequency, demand references, recency and relation degree.
  A node's cumulative standing decides its position: near its domain core, or
  promoted to a direct link with the central core at gravity 0.8+, behind an
  evidence gate.
- **Domains.** Related nodes gather under domain hubs (in the reference
  build: people, places, topics, patterns, projects, library). Domains are
  where knowledge becomes navigable.
- **Libraries, skills, dictionaries.** The mesh defines its own reusable
  layers on top of the graph: dictionaries of domain terms, a library of
  proven material, and skills — repeatable procedures that agents and humans
  can run.
- **Self-healing.** A nightly consolidation validates, merges, deduplicates,
  flags contradictions, marks stale facts superseded (history is never
  deleted), and runs a doctor check; a failed check reverts the run.
- **The orchestrating agent (the "god thread").** One coordinating thread
  watches the whole mesh: it routes captures, proposes relations, detects
  gaps, queues questions for humans only where a decision is genuinely
  needed, and keeps a live heartbeat. Humans stay in charge of decisions;
  the machine does the bookkeeping.

## Design principles

1. **Plain text is the database.** Facts are lines in Markdown files under
   version control. No proprietary store, no lock-in, every change is a
   diff a human can read.
2. **One writer, many readers.** A single governed merge path mints IDs and
   writes knowledge. Everything else proposes.
3. **Fail closed.** Invalid input is quarantined or rejected, never silently
   absorbed. A failed gate stops the pipeline, loudly.
4. **History is never deleted.** Facts are superseded, not erased. The
   working face shows current truth; the backend keeps the full record.
5. **Zero-dependency core.** The reference implementation runs on Node.js
   with no npm dependencies. Fewer dependencies, fewer surprises.
6. **Cost is a design input.** The core runs on hardware the owner already
   has; metered AI spend is ledgered per run, with estimates kept separate
   from actuals.

## Honest status

Shipped and running: the full pipeline set in document 02, all guardrails in
document 03, the CI/test/restore machinery in document 04.

**Approved 2026-11-12, in staged rollout**: automatic birth of new
containers (new domains, dictionaries, pages) through the same proposal
pipeline, permitted by the write protocol as amended the same day. The
design is fail-closed: provenance rule-of-three, overlap checks (a birth
must first fail the update-existing test), budget caps, shadow mode first,
owner approval for new domains, dictionaries and skills. Rollout order:
shadow mode, then the demo and empty-mode instance, then the real brain.
It is documented here at its true stage because a serious system says what
stage each piece is at.
