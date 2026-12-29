# Systems — every sense of everything

Every component of the brain, what it senses, what it outputs, and how they connect. Read this and you feel the whole organism.

## The organism at a glance

```
                    ┌──────────────┐
                    │  THE OFFICE  │  his Linux box (body — always on)
                    │  heartbeat   │── every 15 min: read → echo → demand → signal?
                    └──────┬───────┘
                           │ signal files (via brain-office-state repo)
                    ┌──────▼───────┐
                    │  THE MIND    │  agent runtime (thinks only on signal)
                    │  builders    │── scoped workers, fix things, compound
                    └──────┬───────┘
                           │ inbox/ proposals
                    ┌──────▼───────┐
                    │   MEMORY     │  GitHub: dream-brain (source of truth)
                    │              │  brain-office (this repo — the plan)
                    └──────┬───────┘
                           │ published
                    ┌──────▼───────┐
                    │   THE FACE   │  portal — LIVE consciousness view
                    └──────────────┘
```

## 1. Heartbeat — the pulse
- **Senses:** the brain repo's HEAD (new commits), graph integrity, inbox backlog, eval smoke
- **Outputs:** beat log, DEMANDS sheet, question log, wake/silent signal
- **Character:** demanding, efficiency-OCD, alpha, never satisfied — it doesn't report, it demands
- **Cost:** ~2.4s per beat, $0, no agent involved

## 2. Mesh echo — the perception
- **Senses:** everything connected to anything new — BFS 2 hops over 425 nodes / 355 edges
- **Checks:** contradictions (superseded facts still wired in), staleness (>21d untouched), dangling edges, missing links
- **Outputs:** touched node list per beat, echo_c / echo_d counts → feeds the DEMANDS sheet
- **Proven:** caught F-0044, F-0177 contradictions live on first run

## 3. Builders — the hands
- **Senses:** the DEMANDS sheet (via the thinking pass's builder packets)
- **Rules:** one scoped task, compatibility checklist, inbox/-only writes, never merge/push, append-only log, "next builder should" compounding
- **Depth:** heartbeat → thinking pass → BUILDER → TASK WORKER (hard limit 2)
- **Proven:** B-01 stopped cleanly on stale orders (safety); B-02 found 5 missing links, filed them
- **Runbook:** `hidden_files/builders/RUNBOOK.md` (in the operator's workspace)

## 4. AWAKE-1 — the mirror
- **Senses:** the system's own awareness — can it describe itself, does its echo find what's seeded, are its demands real, can it close a loop
- **Outputs:** live scorecard, 4 components (self-portrait, echo precision, signal quality, closed loop)
- **Gate:** phase 1 passes only at all-green. First scorecard: AMBER (echo GREEN)
- **Rule:** never fakes a score — "insufficient data" over a made-up number

## 5. LIVE view — the face
- **Senses:** `live-state.json` written per beat (touched nodes, arrivals, demand headlines)
- **Shows:** the mind breathing — core pulses, echo glows (contradiction ember-red, new link green, fresh info blue, demand amber), new knowledge arriving as celestial events from beyond the mesh, demand ticker in the core's voice
- **Constraint:** silent. No audio — parked as a later phase. Text ticker is the voice.

## 6. Dev house — the company
- **Senses:** the AWAKE-1 scorecard — everything it builds works toward moving the score
- **Flow:** Max designs → Claude reviews → Claude Code builds → Max verifies
- **Owns:** all build work through the phases, toward progressive awareness

## 7. The core's character — the soul
His ideal self, defined by him: demanding, efficiency-OCD, alpha, progressive, never satisfied. Baked into the voice of every demand, every question, every signal. ("No contradictions this beat. That is the floor, not the ceiling.")

## 8. GitHub — the memory
| Repo | Role |
|---|---|
| `dream-brain` | Source of truth — facts, knowledge, portal. Workers propose via inbox/, nightly merges |
| `brain-office` | This repo — the plan, phases, machine, runbooks. Direction never lost |
| `brain-office-state` | (planned) Machine state — signals, beat logs, scorecards. Keeps dream-brain knowledge-clean |

## 9. The office box — the body
His spare Linux box. Runs everything scheduled, always on. The mind visits; the body never sleeps. See `MACHINE.md`, `SETUP.md`, `MIGRATION.md`.

## 10. The mind — Max
The thinking. Lives in the agent runtime, wakes on signal only, batches questions for his evening sessions. Designs; never grinds.
