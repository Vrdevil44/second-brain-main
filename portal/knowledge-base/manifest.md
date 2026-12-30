# Docs Bundle Manifest: Brain OS Control Base, Documentation View (S-KB)

**Purpose.** This bundle is the content layer of the Knowledge Base view
(scene S-KB) inside the brain's portal UI. The view is wiring; this bundle
is the writing. Every section is generated from named source files so the
portal-sync pipeline can regenerate the bundle without hand-edited
duplicate copy.

**Scope law (owner, 2026-10-23 19:44 PT, hard).** This bundle documents
the OPERATING SYSTEM only: architecture, tech stack, algorithms, methods,
pipelines, plan and gates, system status counts, build log, accomplishments,
and project doctrine. The owner's personal data (facts about his life,
people, private lane content) never enters this bundle, in any section,
on any surface. System counts and telemetry are OS documentation and are
allowed.

**Generation rule.** Edit the source, never the bundle. On each portal-sync
run, each section below is rebuilt from its listed sources. The only
hand-maintained record inside the bundle is the NEXT-UPDATE block in
`overview.md`, which the build chain updates at every increment start and
finish (ETA discipline, plan Addendum 2).

## Sections

| # | File | Section in view | Generated from (sources) |
|---|---|---|---|
| 1 | `overview.md` | Overview | `knowledge-base/STATE-OF-THE-BUILD-*.md` (latest), `knowledge-base/REFERENCE.md`, live-state counts from the box backend (`/api/live-state`, snapshot copy at `dream-brain/portal/live-state.json`), chain-maintained NEXT-UPDATE block (in-file) |
| 2 | `architecture.md` | Architecture | `files/backend-ui-sync-map-2026-10-23.md`, `files/control-base-phase1-plan-2026-10-23.md` (idea + Law 0), brain repo layout at `~/workspace/company/dream-brain/` (`core/`, `knowledge/`, `inbox/`, `scripts/`, `portal/`, `local-max/`) |
| 3 | `algorithms.md` | Algorithms and Methods | Brain repo scripts, read at generation time: `scripts/write-gate.mjs`, `scripts/surprise-v2.mjs`, `scripts/core-gravity.mjs`, `scripts/consolidate.mjs`, `scripts/calibration-tracker.mjs`, `scripts/boundary-probe.mjs`, `scripts/verdict-ledger.mjs`, `scripts/prediction-engine.mjs`, `scripts/graph-history.mjs`, `scripts/doorbell.mjs`, `scripts/window-pull.mjs`, `scripts/skill-admission.mjs`, `scripts/local-max-ask.mjs`, `scripts/promotion-gate.mjs`, `scripts/selfmod-guard.mjs`, `scripts/eval-gate.mjs`; portal sync reader `portal/vitals.js` + `window.__brainVitals` export in `portal/app.js` |
| 4 | `tech-stack.md` | Tech Stack | Brain repo tree (`~/workspace/company/dream-brain/`), `portal/` file inventory, `ops/RUNBOOK.md`, plan hard constraints (lightweight budgets) |
| 5 | `plan-and-gates.md` | Plan and Gates | `files/control-base-phase1-plan-2026-10-23.md` (WBS, schedule, gates, Addenda 2 and 3), `knowledge-base/REFERENCE.md` (dates) |
| 6 | `accomplishments.md` | Accomplishments | `dream-brain/knowledge/patterns/ops-log.md` (shipped increments with commits and tags), `knowledge-base/LOG.md`, `hidden_files/backlog.md` (scene completion entries) |
| 7 | `dictionary.md` | Dictionary | `files/THE-BOOKLET.md` Part 8 (project dictionary), `dream-brain/GLOSSARY.md` (system terms) |
| 8 | `log-feed.md` | Log Feed | `knowledge-base/LOG.md` and `dream-brain/knowledge/patterns/ops-log.md`, newest first; format contract defined in the file itself |

## Surfaces

- **Live (tailnet only):** all sections, plus live status values from
  `/api/live-state` and the SSE stream at `/api/stream`.
- **Public snapshot:** the professional subset (Overview, Architecture,
  Algorithms, Tech Stack, Plan and Gates, Accomplishments, Dictionary),
  labelled as a snapshot. No live values are published; counts shown are
  the snapshot counts at publish time.

## Bundle status

Generated 2026-10-23 (Fri) evening PT, ahead of the S-KB UI build, so the
UI work is pure wiring. Bundle version: v1.
