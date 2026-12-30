# 05 — The MSP use case: from MSP to MIP

## The problem every MSP recognises

- Knowledge lives in tickets, a documentation platform nobody trusts,
  OneNote, chat threads and senior technicians' heads.
- Search returns documents, not answers. A technician still has to read
  five articles and guess which one matches this client's environment.
- Documentation rots silently. Nobody knows which article is stale until
  it causes a mistake at a client site.
- When a senior person leaves, their context leaves with them. Onboarding
  a replacement takes months of shadowing.
- Every AI tool the industry is selling assumes this problem is already
  solved. A chatbot over a rotten knowledge base produces confident,
  wrong answers with no provenance.

## The shift: Managed Services → Managed Intelligence

An MSP sells fixes and uptime. A **Managed Intelligence Provider (MIP)**
sells something stronger: it *knows* — every client environment, every
recurring pattern, every proven fix — in a form that is current, sourced
and queryable. The Context Mesh is the layer that makes that possible:

- Each **client becomes a domain**. Their environment, contacts, systems,
  history and quirks are nodes under that domain, related and current.
- Each **service line becomes a domain**: networking, security, cloud,
  backup — with its own dictionary of terms and its library of proven
  procedures.
- **Skills** are the runbooks, except executable: versioned, admitted
  through a gate, and improved by the same self-healing loop that maintains
  the knowledge.
- The **central core** holds the company's operating picture: standards,
  vendor relationships, escalation policy, and the facts with enough
  confidence to sit at the centre.

## What changes day to day

1. **A living knowledge base, not a document graveyard.** Tickets, project
   notes, vendor docs and technician observations enter through governed
   ingestion (the same pipelines in document 02, fed by the PSA and
   documentation tools instead of a phone). The nightly consolidation
   deduplicates, flags contradictions between articles, marks stale
   procedures superseded, and reports gaps as questions: "three tickets
   mention a VPN model we have no node for."
2. **Answers with provenance.** A technician asks the door a question and
   gets an answer built from governed facts, each with its source and
   confidence — and the system says "unrecorded" when the knowledge is not
   there, instead of improvising.
3. **Onboarding in days, not months.** A new technician inherits the mesh:
   the client domains, the relations, the history. The context that used
   to live in a departing senior's head is already in the system.
4. **QBRs and account management from live data.** A client domain's
   gravity and relation picture shows recurring issues, ageing facts and
   open gaps — the QBR deck writes its first draft itself.
5. **AI that is safe to deploy.** Any future agent — ticket triage,
   after-hours assistant, project coordinator — works from the mesh
   through the same egress and write gates. AI output enters as proposals
   and earns its way in; it never writes the record directly.

## Data controls, in client terms

- Client-confidential material is classified and never leaves the
  controlled environment; embeddings and reranking run on local models.
- Credentials never enter the mesh — the store holds pointers, not secrets,
  and secret-shaped content is quarantined on sight.
- Every fact carries provenance (who/what stated it, when, with what
  evidence). The audit trail is the version history itself.
- Per-client domains give natural access boundaries: a technician sees the
  domains their role allows.

## Not another documentation tool

Most MSPs already own a documentation platform (IT Glue is the common
one). This is not a replacement pitch for that category, and the pilot does
not ask anyone to rip out their documentation platform on day one. The
categories are different:

| | Documentation platform | Context Mesh |
|---|---|---|
| Unit of knowledge | A document / article | A fact inside a node, one thing per node |
| Upkeep | Manual — someone must remember to update the article | Nightly self-consolidation: dedupe, contradiction flags, stale items superseded, gaps raised as questions |
| Search result | A list of documents to read and judge | An answer built from governed facts, each with source and confidence — or an honest "unrecorded" |
| Relations | Folders, tags, links typed by hand | Typed relations derived from the facts themselves; the graph is the data |
| Freshness signal | None — rot is silent | Confidence/gravity per fact, staleness warnings, a measurable health report |
| When someone leaves | Their context leaves with them | Their context is already in the mesh |

The mesh is the living layer above documentation: it can ingest from the
existing platform while proving what that platform cannot do.

## The 30-day pilot

Deliberately small, safe and measurable:

- **Scope:** one internal domain only — for example the company's own
  internal IT, or a single service line. Read-only intake from existing
  documentation and closed tickets. No live client data in phase one.
- **Build:** node/domain structure for that scope, ingestion from the
  existing tools, the consolidation and doctor loop running nightly, the
  ask door available to the pilot group.
- **Deliverables:** a working mesh for the pilot domain; a demo answering
  real questions the team actually asks; and a **knowledge health report**
  — duplicates found, contradictions flagged, stale items counted, gaps
  listed. That report alone is worth the pilot: most MSPs have never seen
  their knowledge base measured.
- **Success measures:** time-to-answer for pilot technicians vs today;
  percentage of system-proposed relations and merges accepted by humans;
  number of stale/duplicate articles identified; pilot group satisfaction.
- **Decision at day 30:** expand to one client domain as the first
  MIP-style offering, or stop with the health report in hand.

## Ownership, stated upfront

The reference implementation is the presenter's personal work, built and
run outside company systems on his own time and hardware. What is being
proposed to the company is the **architecture, the method, and a pilot
built on company data inside company systems** — scoped and agreed in
writing before any build starts. The prototype's role is proof: the person
proposing this has already built it, runs it daily, and can show it
working.

## The ask

1. A named sponsor for the pilot.
2. A 30-minute presentation slot with the decision group, while the
   manager who proposed this referral is still with the company.
3. On approval: the presenter leads the pilot with a defined portion of
   his time — a concrete step toward the AI / DevOps side of the business,
   with the pilot's measures as the evidence.
