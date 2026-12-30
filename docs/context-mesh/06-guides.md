# 06: Guides

Task guides for the people who run the mesh day to day. Each guide is a
short set of numbered steps with a "before you start" line. Names in the
examples are fictional. The words proposal, merge, fact, node, domain,
doctor and feed are used in the senses defined in `00-concepts.md`.

## Guide A: Ingest a new client or domain from existing documentation

Before you start: you need the client's current documentation export
(articles, asset lists, contract notes) and agreement on which material
is in scope. Credentials are never ingested; the mesh stores pointers to
the vault, not secrets.

1. Create the client as a domain with one node for the client itself.
2. Create one node per thing the documentation describes: sites, servers,
   key contacts, contracts, recurring services. One thing per node.
3. Feed the source material through an ingestion point. Documents and
   ticket exports land in the inbox as raw items, never straight into
   knowledge pages.
4. Review the proposals the intake process drafts. Each proposal names
   its target node. Correct the target where the draft guessed wrong.
5. Watch for items the intake holds back: secret-shaped content goes to
   quarantine, and material about a node that does not exist yet goes to
   triage. Create the missing node first, then release the item.
6. Let the nightly consolidation merge, or run a manual sync if the
   client is needed today. The merge mints fact IDs and writes the facts
   into the nodes.
7. Read the run report. Note anything rejected and why; fix the source
   material rather than retyping facts by hand.
8. Run the doctor. Resolve dangling relations before calling the ingest
   done.
9. Ask the mesh two or three questions you already know the answers to
   (see Guide B) and confirm the answers cite the new facts.

## Guide B: Ask the mesh a question and read provenance

Before you start: you need access to the ask door (portal or CLI) and a
question with a checkable answer.

1. Ask the question in plain words, naming the client or domain if the
   question is about one client.
2. Read the answer, then read its sources. Every claim in the answer
   traces to a fact, and every fact shows its recorder, its date and its
   source strength (`conf:` stated, observed or inferred).
3. Weigh the answer by its provenance. An answer built on stated facts
   with evidence pointers is stronger than one built on inferred facts.
4. If the door answers "unrecorded", believe it. That is the system
   saying the knowledge is not governed yet. The gap is worth more than
   a guessed answer.
5. If an answer rests on an inferred fact that matters, go and confirm
   it at the source, then file the confirmation as a proposal so the
   fact can be strengthened or superseded.

## Guide C: Read the activity feed and act on a proposal

Before you start: you need the portal open on its live view, or the
latest run report, and a few minutes without interruptions. Proposals
are decisions; do not clear them on autopilot.

1. Open the live feed. It lists what the system has done and found, in
   order: arrivals, merges, rejections, contradiction flags, gap
   questions and beat summaries.
2. Work the items that need a human in this order: contradictions first,
   then triage items, then gap questions, then promotion candidates.
3. For a contradiction, open both facts and their evidence. Decide which
   is current. The loser is superseded by the winner; nothing is
   deleted.
4. For a triage item, the usual cause is a missing target node or a
   malformed fact. Create the node or fix the proposal, then release it
   for the next merge.
5. For a gap question, either supply the answer as a proposal, point the
   system at a source it may read, or dismiss the question with a reason.
6. For a promotion candidate (a fact at gravity 0.8 or above), check the
   evidence behind it. Approve the core link only if the evidence gate
   is met: owner token, two independent sightings, or a cross-check.
7. Leave a short note on anything you decided. The feed is the audit
   trail the next person will read.

## Guide D: Run a knowledge health review

Before you start: pick the scope (one client domain, one service line,
or the whole mesh) and set aside time to act on findings. A review that
produces a list nobody works is worse than no review.

1. Pull the census for the scope: fact counts by status (active,
   superseded, contested), node counts and orphan counts.
2. List duplicates: facts with the same key in the same node, and nodes
   that describe the same thing twice. Merge nodes through the governed
   node-merge path, which needs an approval line; never merge by
   deleting a page.
3. List contradictions: fact pairs marked as contesting each other. Work
   them as in Guide C, step 3.
4. List stale items: facts whose validity window has lapsed and inferred
   facts older than their 90-day default that were never re-confirmed.
   Re-confirm, supersede or let them expire through the curate step.
5. List gaps: entities mentioned in three or more facts with no node of
   their own, and open questions the system has queued. Decide which
   gaps deserve a node or an answer this cycle.
6. Check page budgets. Nodes over budget are usually two things wearing
   one name; split them by proposal.
7. Record the review in the run report: counts before and after, what
   was merged, what was superseded, what stays open and why.

## Guide E: Prepare a QBR pack from a client domain

Before you start: confirm the review period, and make sure the client
domain has had a health review recently (Guide D). A QBR built on stale
facts embarrasses everyone.

1. Open the client domain and pull its current picture: active nodes,
   the highest-gravity facts, and anything that changed in the period.
2. Pull the period's arrivals: facts recorded in the window, grouped by
   node. This is the factual backbone of "what changed in your
   environment".
3. Pull recurring issues: facts with high echo counts, meaning the same
   pattern kept being referred to. Echo is the system's evidence that an
   issue is a pattern, not an incident.
4. Pull risks: contested facts, facts nearing the end of their validity
   window (contracts, warranties, certificates), and open gaps where the
   mesh knows it does not know.
5. Pull recommendations the mesh supports: superseded procedures that
   tickets still cite, ageing equipment facts, and dictionary or skill
   entries the client's work relies on.
6. Assemble the pack in your usual QBR format. Every claim in the pack
   should trace to a fact you can open. If a claim has no fact behind
   it, it does not go in the pack.
7. After the meeting, file the decisions and any new information from
   the client as proposals the same day, while provenance is still easy
   to state.
