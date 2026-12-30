# Dictionary

The words this OS uses, each with one definition. When a document uses
a different word for the same thing, the document changes, not the term.
Sources: the Booklet, Part 8, and the brain repo glossary (`GLOSSARY.md`).

## System terms

| Term | Definition |
|---|---|
| Beat | One heartbeat cycle of the brain; also one recorded moment of graph history, the unit the growth slider steps through |
| Boundary probe (KP1) | The brain asking itself its open questions repeatedly (5 samples, semantic entropy) to map known, shaky, and unknown; unknowns become demand proposals |
| Brain | The whole system: repo, scripts, schedules, portal. The mind; GitHub is the body |
| Brain bar | The ask surface (Local Max) inside the control base |
| Calibration (KP2) | Binning the brain's confidence scores and tracking hit-rate per bin, so stated confidence can be corrected against outcomes |
| Capture | One item arriving through the doorbell intake |
| Claim | An unaccepted assertion: an inbox proposal not yet through the gate. Claims are never quoted as facts |
| Consolidate | The nightly mechanical job: inbox proposals validated, merged, indexed, reported, committed, pushed, doctored |
| Control base | The OS layer over the brain: glass screen, two views, consent gate. Seed name: NeuralGlance UI OS |
| Core | The identity-bearing centre: the `core/` files plus promoted memory. The brain's self; stable, slow-changing |
| Demand | A work item the brain raises for itself or the dev house, from a gap it found. Tracked, budgeted, closed with evidence |
| Doorbell | The capture intake that rings when something arrives: notice only, exactly-once, never processes the item itself |
| Fact | One accepted, evidence-backed line in the core store, with source, confidence, and validity window |
| Gate | Deterministic code that allows or refuses an action. Gates fail closed. Prompts suggest; gates enforce |
| Ghost | A node shown translucent until the write-gate validates it: proposed, not yet true |
| Graph history | The append-only birth log of the graph at sync beats; ids, beats, timestamps, counts only |
| Law 0 | Visual state equals data state, live, real time; the UI shows its own sync age and visibly sleeps when the feed dies |
| Local Max | The on-box ask endpoint (`/api/ask`): answers from the fact corpus, with citations |
| Membrane | The brain's surface where arrivals wait as ghosts until the gate admits them |
| Needs-You | Demands only the owner can answer; shown amber in his view |
| Node | A page in `knowledge/` that facts attach to, and its rendering in the graph |
| Outward window | The brain's bounded web sight: default OFF, one-shot, switch-gated, logged, results staged RAW |
| Portal | The visualisation surface. A permission-filtered projection of the graph for viewing: not the store, not the truth |
| Relation | A typed link between facts, from the fixed relation vocabulary |
| Seat | A capability slot in the dev house (a worker identity with a budget and an owner) |
| Skill | A playbook the brain or an agent reads at run time. Safety lives in code, never in a skill |
| Surprise | The information-gain score that orders the demand queue: what would teach the brain the most |
| Sync age | Seconds since the UI's last live event. Displayed, never hidden |
| Verdict ledger (KP3) | The append-only record of deterministic proposal verdicts, each with a short reflection the evaluator never reads |
| Write-gate | The deterministic judgment checkpoint every fact candidate passes before it becomes knowledge |

## Project terms

| Term | Definition |
|---|---|
| Circuit breaker | 2 failed rounds on one blocker: change approach or reassign; never grind a third |
| Gate (G1 to G5) | A decision checkpoint in Phase 1: plan pass, spec freeze, build green, owner live acceptance, qualify |
| Handout | The written work order every seat needs before starting: plan section, scope fence, done condition, checks |
| Peak live smartness | The owner's shorthand for the whole build: the smartest the brain can be, alive, in real time, with no limit to its learning |
| Plasticity | Relations strengthening with use, drawn thicker in the owner's view |
| Scene (S0 to S7, S-KB, S-OS) | One work-breakdown unit of the build, with one owner and one done condition |
| Wajah rule | Every delay gets its reason, stated plainly, with a new time. Applied to ETAs by the ETA discipline |
