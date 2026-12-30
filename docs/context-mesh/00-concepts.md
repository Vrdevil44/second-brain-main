# 00: Concepts

Read this first. Every later document uses these words in exactly these
meanings. Each concept is explained in plain language with one small
example. All examples are fictional.

## Node

One thing gets one node. A node is a single page that stands for a single
thing: a client, a server, a person, a process, a fix. Everything known
about that thing lives inside its node and nowhere else. If the same
information appears in two places, one of them is wrong by definition.

Example: a fictional client, Harbour Dental, is one node. Its contacts,
its servers, its backup schedule and its quirks are all facts inside that
one node, not scattered across five documents.

## Fact

A fact is one line inside a node. It states one assertion, carries the
date it was recorded, the window it is valid for, where it came from, and
how strong its source is. A fact is the smallest unit of knowledge in the
system. Pages are not knowledge; facts are.

Example: inside the Harbour Dental node, one fact line says the file
server was replaced in March, who stated it, and the ticket that proves
it.

## Relation

A relation is a typed link from one fact to another fact. The type comes
from a fixed registry (see the reference document), and the target must
exist. Relations are never decoration: if a link is drawn, a fact states
it. The graph you see in the portal is built from these lines and nothing
else.

Example: the fact "the backup job runs at 23:00" carries a relation of
type COMPONENT pointing at the fact that describes the file server it
protects.

## Domain

A domain is a neighbourhood of related nodes, shown as a hub in the
graph. Clients can be domains. Service lines can be domains. In the
reference build the domains are people, places, topics, patterns,
projects and library. A node sits in a domain because its facts relate to
that neighbourhood, and its position inside the domain reflects how
established it is.

Example: every server, contact and contract belonging to Harbour Dental
gathers under the Harbour Dental hub.

## Core

The core is the small centre tier of the system: identity, purpose,
standing preferences and live working state. It is written by the owner,
not by automation. Agents may propose changes to the core, but only
through the same proposal path as everything else. Domain hubs relate to
this central core, and the most established facts earn a direct link to
it through the promotion gate described below.

Example: in a company deployment, the core holds the service standards
and escalation policy that every client domain is measured against.

## Confidence, certainty and gravity

Three different measurements, never mixed up:

- **Confidence (`conf:`)** is about the source. `stated` means a person
  said it directly and an evidence pointer backs it. `observed` means the
  system saw it happen. `inferred` means the system concluded it. Stated
  is stronger than observed, which is stronger than inferred.
- **Certainty** is about the assertion itself: how sure the asserter is,
  high, medium or low. A directly stated quote can still carry low
  certainty if the person was guessing.
- **Gravity** is computed by the system, never typed by anyone. It scores
  how established a fact is, from how often it is echoed, how often other
  work refers to it, how recent it is, and how many relations it has. At
  gravity 0.8 or above, a fact becomes eligible for a direct core link,
  and promotion still needs evidence: an owner token, two independent
  sightings, or a cross-check.

Example: a technician states that a client's VPN drops every Friday
(confidence: stated). Three weeks of ticket history echo the same
pattern, so the fact's gravity climbs. A guess typed into a ticket would
start as inferred with low gravity and stay at the edge until evidence
arrives.

## Proposal and merge

Nothing writes knowledge directly. Everything arrives as a **proposal**:
a file in the inbox that asks for facts to be added to a named node.
A proposal is a claim, not a fact. The **merge** is the single governed
step that checks proposals, mints fact IDs, and writes them into the
knowledge pages. Merge is the only writer and the only ID minter in the
system. A proposal that fails its checks is rejected with the reason
kept, or held in triage for a human. It is never silently dropped and
never silently accepted.

Example: after a site visit, a technician's notes become a proposal
targeting the Harbour Dental node. That night the merge accepts four
facts, rejects one as malformed, and holds one in triage because its
target node does not exist yet.

## Supersede

Facts are never deleted and never edited in place. When a fact stops
being true, a new fact replaces it and the old line is marked
`superseded`, pointing at its successor. Working views show only active
facts, so the face of the system always shows current truth, while the
full history stays in the record for audit.

Example: "the backup window is 23:00" is superseded by "the backup
window is 01:00" after a schedule change. The old line remains, marked,
with a pointer to the new one.

## Doctor

The doctor is the system's health check, a deterministic validator, not
a model. It checks the fact grammar, that every ID is unique, that every
relation target exists, that pages stay within their size budgets, and
that live-state files are not stale. It runs inside the nightly
consolidation, on every pull request, and in CI. If the doctor fails
after a merge, the run reverts.

Example: a proposal merges cleanly but a relation points at a fact that
was itself rejected. The doctor flags the dangling target and the
nightly run rolls back instead of leaving a broken graph.

## Beat

A beat is one cycle of the system's heartbeat. The dedicated machine that
hosts the system wakes on a fixed rhythm (every 15 minutes in the
reference build), checks its own health, refreshes the live state, and
about every eighth beat runs a deeper think pass: recompute gravity,
review gaps, review open demands. Beats are numbered and the history log
refuses non-increasing beat numbers, so the sequence cannot be quietly
rewritten.

Example: beat 412 records inbox depth zero, no failures, and a think
pass that raised two facts above the core-link threshold for review.

## The god-thread agent

One coordinating agent thread watches the whole mesh. It routes new
captures to the right proposals, proposes relations between facts,
notices gaps and turns them into questions, keeps the heartbeat going,
and maintains the live feed of what the system is doing. It does not
decide contested questions: it queues them for a human, with the evidence
attached. The division of labour is deliberate. The machine does the
bookkeeping; humans keep the decisions.

Example: the agent notices that three recent tickets mention a printer
model that has no node, and files a gap question instead of inventing a
node for it.

## Dictionary

A dictionary is a curated list of term definitions for one area, stored
in the library. When the system meets an unknown term, it looks in its
own dictionaries first, before asking anyone or searching anywhere. That
order is policy: internal lookups first, people last.

Example: the networking dictionary defines how this organisation uses
the words failover, standby and cold spare, so two technicians stop
using them to mean three different things.

## Skill

A skill is a versioned, repeatable procedure stored in the system: a
playbook that a human or an agent can run the same way every time. New
skills enter through an admission pipeline: verify what the skill
claims, run it once in a sandbox, then admit it or retire it. The skill
registry is generated from the skills themselves, never maintained by
hand.

Example: a skill called "new starter device setup" holds the exact
steps, checks and sign-offs for provisioning a laptop, and the mesh can
cite it when a ticket asks how onboarding works.

## Library

The library is the domain for longer reference material: dictionaries,
guides and the alias map that lets the system know that two names refer
to the same thing. Only a small public alias subset may ever leave the
private store; the full map stays inside.

Example: a vendor's full product manual summary lives in the library,
while the short facts a technician needs day to day live in the vendor's
own node and point into the library entry.

## Where to go next

- Architecture: `01-architecture.md`
- Data flow and pipelines: `02-data-flow-and-pipelines.md`
- Guides: `06-guides.md`
- Reference: `07-reference.md`
