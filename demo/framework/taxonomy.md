# Documentation Taxonomy

How Aldercrest organizes everything it knows. This taxonomy is the framework the dataset is generated against. Names, ordering, and numbering here are Aldercrest's own.

## 1. Three record families

| Family | What belongs in it | Rule |
| --- | --- | --- |
| Anchor records | Organizations, locations, contacts, configurations (devices), domains, certificates | Fixed field sets. Populated first, mostly by sync from the PSA (organizations, contacts) and the RMM (configurations). Everything else links back to an anchor. |
| Shaped records | The flexible asset types defined in asset_type_definitions.json | Field sets designed by Aldercrest per type. A shaped record never carries a secret and never carries long prose; it points at vault entries and documents instead. |
| Narrative documents | Procedures, policies, checklists, overviews, review summaries | Prose with a fixed document template (see section 7). Documents describe; records state. If a fact can be a field, it does not live in prose. |

## 2. Audience split (first cut of the whole tree)

1. Internal library: how Aldercrest works. Never shared with clients.
2. Client-shared: material a client may read about its own environment (site summaries, review summaries, how-to guides for its staff).
3. Client records: the anchor and shaped records for one organization. Visible to Aldercrest staff; a read-only subset surfaces in AlderGate for Tier 2 and above.

Every container, internal and per-client, has an Intake tray at the top. Unfiled drafts sit in Intake with a flag naming what they still need (facts, review, approval, or client confirmation). The Documentation Steward clears Intake weekly.

## 3. Identifier and naming conventions

- Clients: CL-001 to CL-100, assigned in master-file order and never reused.
- Internal documents: a two or three letter area code, a hyphen, and a three digit sequence. Area codes: GOV governance, SVC service catalog, ONB onboarding, DSK service desk, RMM monitoring and automation, IDN identity and cloud, END endpoint, SRV server and virtualization, NET network, SEC security, BKP backup and recovery, DOM domains and certificates, OFF offboarding, OPS internal operations, HYG documentation hygiene.
- Client narrative documents: the client ID, a hyphen, and a short type code (OVR overview, NTW network, BKR backup and recovery, SEC security posture, ONN onboarding notes, QBR quarterly review). Example: CL-042-QBR.
- Hostnames: two letter site code, a role code, and a two digit sequence, all lowercase. Example: hv-srv-01 (head office site code HV is avoided in practice; real site codes come from the client's first site initials, such as bv-dc-01). Role codes: dc domain controller, fs file server, rds remote desktop host, sql database server, hv hypervisor host, fw firewall, sw switch, ap access point, ws workstation prefix is not used in hostnames, wk is used for workstations in asset tags only.
- Vault references: vault://client-NNN/slug, where the slug names the system and role, for example vault://client-042/firewall-admin. No other credential form is permitted anywhere in the dataset.
- Domains in client data: reserved suffixes only (.example, .test, .invalid). Client public domains are written as name.example.

## 4. Lifecycle view (second cut of the internal library)

The library is published twice: by service domain (the folder tree in section 6) and by lifecycle stage. The stages are Aldercrest's own:

| Stage | Name | Purpose | Gate artifact | Decommission checkpoint |
| --- | --- | --- | --- | --- |
| 1 | Assess | Understand a client or a system before committing to work | Discovery pack signed by the technical lead | Retire the outgoing provider's access and tools |
| 2 | Establish | Build to standard: tooling, baselines, documentation starter set | Baseline evidence pack signed by the project engineer | Retire replaced hardware and temporary accounts |
| 3 | Operate | Run the service: desk, monitoring, patching, backup, review | Quarterly service review signed by the account manager | Retire end-of-life devices on the refresh list |
| 4 | Advance | Improve: roadmap projects, maturity steps, contract growth or orderly exit | Roadmap or exit pack signed by the vCIO consultant | Full decommission and data return on exit |

## 5. Inline markers

Documents and records carry markers in a fixed vocabulary:

- START HERE: the entry document for an area or a client.
- SUPERSEDED: a newer standard exists; kept for history, linked to its replacement.
- RARELY TOUCHED: project engineers only; service desk should escalate rather than improvise.
- DECISION: a conditional note of the form: if condition A and condition B both exist, follow A. Decision notes name the condition, the ruling, and who ruled it.
- AUDIENCE: internal, client-shared, or client record.
- REVIEW OVERDUE: set automatically when a record passes its next review date.

## 6. Internal library domains

Governance and standards; service catalog and commercial; sales to onboarding; service desk; monitoring and automation; identity and cloud productivity; endpoint; server and virtualization; network; security; backup and recovery; domains, DNS and certificates; offboarding; internal operations; documentation hygiene. Folder names and the document list are built in the library phase. The program and services catalog itself is maintained outside the documentation tool, in the PSA, and is only summarized in the library.

## 7. Document template (all narrative documents)

ID; title; owner role; version; last review; next review; audience; applies to (tiers, archetypes); prerequisites; tools; numbered steps with one action each; decision notes; verification; rollback; escalation; QC checklist; pitfalls; related documents (at least 3); change history. Checklists are runnable: each item is a yes or no question with an evidence field.

## 8. Relationships

- Every shaped record links to its organization; most link to a location and to at least one related record (see relates_to in asset_type_definitions.json).
- A firewall record relates to the network plan, the remote access VPN record, and the security services record. A backup job relates to the systems it protects and to the DR plan. A certificate relates to its domain. These are the minimum links; the generator adds more where the pattern is natural.
- Documents link to the records they govern through the applies-to field and the related documents list.

## 9. Source of truth and drift control

| Record family | Source of truth | Sync direction |
| --- | --- | --- |
| Organizations, contacts, contracts | PSA | PSA to documentation |
| Configurations | RMM | RMM to documentation |
| Domains, certificates | Registrar and monitoring feed | Feed to documentation |
| Shaped records | Documentation platform | Manual, verified quarterly |
| Narrative documents | Documentation platform | Manual, reviewed on cadence |

Each shaped record carries a last_verified date. AlderLine compares record sets against the tier standard quarterly and raises standards exceptions for gaps; that audit loop is the dataset's main defense against silent staleness.

## 10. Improvements carried beyond the reference shape

The taxonomy reserves first-class places for: RACI chart (governance), SLA matrix (service catalog), escalation tree (service desk), incident response plan and ransomware playbook (security), change advisory board (governance), vendor management register (governance), QBR summaries and vCIO roadmaps (per-client documents), compliance mapping record (shaped asset type), DR test log (shaped asset type), business continuity plan (internal library), billing and license reconciliation (internal operations, with the license record reconciled to user counts), tool-stack decision records (stacks/decision_records), documentation hygiene audits (hygiene domain), and an AI-use policy for technicians (governance).
