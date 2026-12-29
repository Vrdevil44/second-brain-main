# Second Brain Demo: Synthetic MSP Documentation Universe

This repository holds the synthetic dataset for the Second Brain demo instance: a fully fictional managed service provider (MSP) documentation universe, built to exercise a self-hosted second-brain and knowledge-graph system with realistic operational data at production-like scale.

The fictional MSP is **Aldercrest Technology Group**. The dataset describes its 100 fictional client organizations, the technology stacks they run, and the internal documentation library the MSP works from. Everything here is generated. Nothing here is real.

## Why this exists

A personal second brain proves itself on private data that can never be published. This demo universe provides the same shape of data (clients, contacts, configurations, documents, standards, runbooks, relationships) in a form that is safe to share, safe to load into a demo instance, and safe to use for documentation-hygiene audits, automation testing, and training.

## What is loaded now

Phases 1 to 3 of the dataset build are complete and loaded:

| Area | Contents |
| --- | --- |
| `research/notes.md` | Research notes: 27 sources from 19 organizations, structural ideas recorded in original wording |
| `framework/` | Documentation taxonomy, sidebar layout, the MSP identity file, and `asset_type_definitions.json` with 35 flexible asset types |
| `stacks/` | 8 stack archetypes (the tool combinations clients run), each with a written decision record under `stacks/decision_records/` |
| `clients/master/clients.csv` | The validated master list of exactly 100 fictional client organizations |
| `scripts/` | The seeded generator and builder scripts that produced the dataset, so every file can be reproduced |
| `build_log.md` | Phase by phase build log, including the full quota validation output |
| `assumptions.md` | Every assumption and deviation, recorded openly |

## What is coming next

The repository is filled gradually as the remaining build phases land:

- Per-client structured records (locations, contacts, configurations, domains, certificates, vendors, licensing, change logs, backups, vault references)
- Unique narrative documents per client (site overviews, network overviews, backup and recovery narratives, security posture summaries, quarterly review summaries)
- The MSP internal documentation library (standards, SOPs, runbooks, checklists, and templates, indexed by service domain and by lifecycle stage)
- QA reports, including a seeded-issues answer key for documentation-debt detection tests

## Fictional-data guarantee

- Zero personal data. Zero real organizations, real people, or real addresses.
- Domains use reserved suffixes only. Network addresses use RFC 1918 private ranges and RFC 5737 documentation ranges. Phone numbers use the reserved 555-01xx range.
- Credentials never appear. Password material is represented only as vault references, for example `vault://client-042/firewall-admin`.
- Client, person, and company names are invented for this dataset.

## Dataset counts

| Measure | Value |
| --- | --- |
| Client organizations | 100 |
| Flexible asset types defined | 35 |
| Stack archetypes | 8 |
| Industries covered | 12 |
| Clients by size band (users) | 1 to 9: 18, 10 to 24: 30, 25 to 74: 28, 75 to 199: 16, 200 to 500: 8 |
| Clients by service tier | Tier 1: 20, Tier 2: 38, Tier 3: 30, Tier 4 (regulated): 12 |
| Clients by lifecycle status | Active 70, onboarding 10, at-risk 8, offboarding 5, project-only 4, legacy contract 3 |
| Clients with compliance flags | 30 |
| Quota validation | All dimensions sum to exactly 100, plausibility checks passed, see `build_log.md` |

## Reproducing the dataset

The generators in `scripts/` run on a fixed random seed (20261123) against a fixed as-of date (2026-11-23). Re-running `generate_clients.py` reproduces `clients/master/clients.csv` exactly.

## License

Copyright (c) 2026 Vibhu Dikshit. All rights reserved. See `LICENSE`.
