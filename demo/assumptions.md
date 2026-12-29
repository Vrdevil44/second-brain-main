# Assumptions and Honesty Log

This file records every assumption, substitution, and unreachable source in the build, per the honesty rule in the spec. It is updated as the build proceeds.

## Fixed build parameters

- Fixed "as of" date for all timelines: 2026-11-23. Contract dates, renewal dates, and (in later phases) certificate and backup dates are generated relative to this date.
- Random seed: 20261123, recorded in scripts/generate_clients.py and used for every generated value in Phase 3.
- Output language: plain professional English. No em dashes anywhere in generated output.

## Research phase (Phase 1)

- All 27 sources in research/notes.md were reached through web search results and their indexed page extracts during this session. Full raw page text was not archived; the notes record structural ideas only, in the builder's own words, which is what the spec's originality rule requires.
- The Center for Internet Security first-party controls PDF on cisecurity.org was not opened directly. The CIS entry in research/notes.md cites the CIS Implementation Groups handout as mirrored by the Arkansas Department of Education, cross-checked against two independent secondary guides (Kaseya and SoftWSP summaries found in the same search). No CIS wording was copied.
- ISO 27001, SOC 2, HIPAA, PCI DSS, PIPEDA, and British Columbia PIPA were not read from dedicated first-party sources in this phase. They are applied as widely known framework themes (control families, evidence expectations, breach and safeguard duties) and appear in the dataset only as compliance flag labels and library topic names, never as quoted requirements.
- Atlassian Confluence was not read from a first-party page. The Confluence pattern (spaces, page trees, an asset database add-on) is known from the MSP360 comparison and general practice, and Confluence appears in the archetypes as a documentation option on that basis.
- No source was invented. Every URL in research/notes.md came verbatim from a search result returned in this session.

## Framework phase (Phase 2)

- The fictional MSP name, Aldercrest Technology Group, was checked against the spec blocklist only. No trademark or business registry search was performed; the name is used strictly inside this fictional dataset.
- Staff are named only where the dataset needs names (leadership, account managers, technical leads, service desk leads). The remaining headcount is given as role counts that sum to 45.
- Service tier storage: clients.csv carries both service_tier (Tier 1 to Tier 4, matching the spec quota labels exactly so validation is unambiguous) and tier_name (the MSP's own branded tier name). The mapping lives in framework/msp_identity.md.
- Cost bands in the stack decision records are relative bands (Low, Moderate, Elevated, Premium) with rough per-user monthly ranges stated as planning figures invented for this fictional dataset. They are not quotes from any vendor price list.
- The string "Connect" appears in the output only inside ConnectWise and ConnectSecure. Both are product options the spec's own archetype table (section 6) lists as choices to draw from, so they are used as sanctioned. No product named simply "Connect" appears anywhere, and a standalone-name scan confirms this.

## Client master phase (Phase 3)

- Compliance flags: the spec says about 30 clients carry at least one flag. This build sets the count to exactly 30 so the validation output is checkable.
- Plausibility rules applied by the generator (documented in the script): the regulated tier requires at least 25 users and an industry where regulation is credible; 9 or more sites require at least 75 users; 4 to 8 sites require at least 25 users; the legacy archetype is never assigned to the regulated tier; onboarding clients have contract starts inside the 90 days before the as-of date; offboarding clients have renewal dates inside a window around the as-of date.
- Client legal names are combinatorial inventions from industry word lists. Resemblance to any real company name is coincidental; no real company register was consulted or copied.
- Deliberate imperfection (the spec's seeded documentation debt) is NOT planted in Phase 3. The master file carries no record-level defects. Seeded issues belong to the per-client records (certificates, backups, contacts, configurations) that are generated in Phase 4, and they will be recorded in qa/seeded_issues.csv at that time. This is a sequencing decision, not an omission.
- Device counts are modeled as users multiplied by an industry-leaning factor between 1.1 and 1.9, rounded, with a floor of users plus 2 (every client has at least a firewall and a spare). The factor is a modeling choice, not a measured statistic.
