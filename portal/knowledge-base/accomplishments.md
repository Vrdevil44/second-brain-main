# Accomplishments

Shipped milestones, newest first, each with its evidence. Sources: the
brain repo ops-log (`knowledge/patterns/ops-log.md`), the knowledge base
LOG, and the build backlog. If an entry here cannot be traced to a
commit, tag, or test count in those sources, it does not belong here.

## Phase 1: Brain OS Control Base (2026-10-23 onward)

| Date (PT) | Milestone | Evidence |
|---|---|---|
| 2026-10-23 | S1 sync skeleton shipped: vitals strip (facts, relations, beats, open demands, gate queue, sync age) and freshness guard live on the existing UI | Merge 516c53b; repair 2c8c0a2; rollback tag `rollback/s1-sync-skeleton-2026-10-23`; 10 of 10 acceptance tests green |
| 2026-10-23 | S1 binding audit completed: 28 bindings traced from UI elements to backend fields, 7 untraced rows converted into S2 to S7 cards | `portal/binding-audit-s1.md` |
| 2026-10-23 | S0 research completed: 13 sources studied, adopted motion table filed (birth 240 ms, relation draw-in ~900 ms, critically damped migration springs, rolling-reel counters) | `hidden_files/s0-motion-reference-pass1.md`, `hidden_files/s0-research-pass2-subagent.md` |
| 2026-10-23 | S1 build packet stage-3 reviewed and approved with changes; 8 deltas applied before dispatch | `hidden_files/s1-sync-skeleton-build-packet.md` |
| 2026-10-23 | Project chartered with PMP discipline: charter, risk register (R1 to R12), Phase 1 plan with scenes S0 to S7 and gates G1 to G5 | `~/memory/company/projects/brain-os-control-base/` |
| 2026-10-23 | G1 GO given by the owner; the chain started the same evening | Knowledge base LOG, 2026-10-23 ~19:02 PT |

## Backend production (completed 2026-10-22, announced 2026-10-23 ~02:23 PT)

The backend the control base stands on. All items verified on
origin/master at announcement.

| Area | What shipped |
|---|---|
| Write path | Write-gate enforcement at intake and merge; 50-fact batch hard-stop; approval tokens |
| Memory quality | Surprise scoring v2 with SEKA-lite anomaly detection; calibration tracker (KP2); boundary probe (KP1); verdict ledger (KP3); prediction engine |
| Constitution | KP4 amendment applied: locked budget rule, approval split, bias-checked training permission; core hash unchanged |
| Senses | Doorbell intake with SSH-relay fanout to the box; OCR screen-text path (Tesseract 5.3.4, 27 of 27 tests); box `/api/doorbell` live |
| Conversation | Local Max ask endpoint (`/api/ask`) with citations (tag `local-max-ask-shipped-2026-10-22`) |
| Outward sight | Outward window one-shot pull: bounded, egress-gated, RAW staging only (tag `outward-window-shipped-2026-10-22`, 31 of 31 tests) |
| Growth record | Graph history: append-only birth log, backfill of 15 rows, beats 97 to 597 reconstructed |
| Learning | Skills admission pipeline (verify, sandbox, admit, improve) |
| Test state at completion | Suite 1675 run, 1673 pass, 2 documented environment items deferred to the joint review by the owner's word |

## Standing state

- Portal live since 2026-10-08 (password plus TOTP); public surface is
  a static snapshot, live surface is tailnet-only.
- UI-2.1 owner-accepted as the base the control base builds on.
- Brain bridge relay running every 15 minutes; box backend healthy
  under systemd with self-healing watchdog.
