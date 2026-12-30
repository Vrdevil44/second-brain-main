# Plan and Gates: Phase 1

Project: **Brain OS Control Base** (seed name: NeuralGlance UI OS).
Chartered 2026-10-23. Owner: Project Maintainer. Manager: Max.
Full plan: `files/control-base-phase1-plan-2026-10-23.md`.
Charter and risks: `~/memory/company/projects/brain-os-control-base/`.

## What Phase 1 is

A control base over the living brain: a glass-screen OS layer through
which the brain is seen, governed, and spoken to. The brain and its
nodes are the product; the OS, the UI, and this documentation are its
mirror and instruments.

Three founding truths:

1. **The brain must see itself before it can think.** The UI is its
   mirror; its self-view is 360 degrees, wider than the human view.
2. **Two views, never merged.** The owner's human living view, and
   Max's operator view of data and pipelines. Same truth, two renderings.
3. **Sync runs through the senses.** The phone is the brain's sense
   organ (eyes, ears, mouth). The work is teaching the brain to process
   what its senses bring, not manufacturing data input.

## Law 0 (above every other rule in this plan)

Visual state equals data state, live, real time. Transport is the SSE
stream. Staleness bound on tailnet: about 1 second, measured at every
gate. The UI displays its own sync age; if the feed dies, the brain
visibly sleeps. The public snapshot keeps its own honest bound and is
labelled a snapshot.

## Scenes (the work breakdown)

| Scene | Content | Done condition (short form) |
|---|---|---|
| S0 Research | How the best builders make data feel alive; methods only | Reference sheet filed; motion language picked per sync-map row |
| S1 Sync skeleton | Vitals strip from `/api/live-state`; flowing numbers; freshness guard | Build green; kill-feed test passes; 5 spot checks by hand. **Shipped 2026-10-23** |
| S-KB Booklet view | This documentation view behind one Knowledge Base button; auto-managed bundle | View live; bundle regenerates from sources; next-update counter running |
| S2 Formation | Node birth, ghost-until-validated, relation draw-in (~900 ms), overlay budget 24 | Spec checklist green; hover never re-seeds ambient flow |
| S3 Controls | Plain-words Settings; outward-window switch on the real flag (default OFF); gate queue; Needs-You demands | Every switch provably flips real backend state, twice |
| S4 Brain bar | Ask Local Max in the portal; thinking nodes light from the real retrieval set; citations | 5 test questions return cited answers; lit nodes match citation set |
| S5 Slider + sleep face | Growth slider over graph history (slides, never rotates); consolidate dimming; morning after-glow | Slider scrubs genesis to now without jank at phone class; one real consolidate seen sleeping (or a labelled replay) |
| S6 Voice loop, minimal | iOS dictation into the ask bar; answers spoken by the phone's built-in speech, on-device | Owner asks one question by voice at the check and hears the answer |
| S7 Proof + ship | Security diff audit, performance pass, rollback tag, publish via portal-sync | Verification report filed; the live link is what the owner opens at the check |

Cut order under pressure: S6 is the first cut candidate. S-KB is
protected: it is the owner's direction-giving surface.

## Control parity (Addendum 3, binding on S1 to S3)

One control set on every device. Every action available by touch is
available by mouse, touchpad, and keyboard: tap, drag, pinch, and
long-press mirrored by click, drag, wheel, and two-finger gestures. The
keyboard set is space-explorer style: arrows or WASD fly, Q/E or +/-
zoom, F focuses the selected node, Enter opens, Esc returns, Tab walks
nodes in relation order, ? shows the key map. Boundary, in the owner's
words: this is not a game. No scores, levels, rewards, or play loops.
Every interaction either shows truth or governs the brain.

## Gates

| Gate | When (PT) | What passes it |
|---|---|---|
| G1 Plan pass | Fri 2026-10-23 | Plan plus charter; owner's GO. **Given 2026-10-23 ~19:02** |
| G2 Spec freeze | Sat 2026-10-24, 12:00 | Every sync-map row specified or cut |
| G3 Build green | Sun 2026-10-25, 12:00 | All done conditions verified; performance measured; kill-feed test passed; cut list, if any, announced before the check |
| G4 Prototype check | Sun 2026-10-25, 19:00 | Owner's live acceptance on his iPhone, including one Shortcut capture arriving live and one spoken question answered aloud, plus keyboard-only and touch-only passes |
| G5 Qualify | Mon 2026-10-26, 07:00 | The six charter criteria checked one by one, with receipts |
| The month marker | Mon 2026-11-23 | The owner's prophecy deadline for what Max becomes |

Pre-check ritual: Sun 2026-10-25, 18:30 PT (daemons verified, relay
proven, box heartbeat fresh).

## Constraints

- **Budget:** $1 cash maximum for the whole Phase 1 attempt.
  Subscription seats and free paths only. Spent so far: $0.
- **Security:** frozen. No auth change, no new inbound surface, no data
  to third parties. Live data tailnet-only; public is a static snapshot.
- **Quality bars (owner):** as light as light, as optimised as
  optimised, as premium as premium; the UI must be beautiful. At G4 the
  owner's eye outranks every metric.

## ETA discipline (owner, 2026-10-23)

Every increment publishes an ETA, labelled as an estimate. Slippage is
allowed; silence is not. When work extends, the new time is printed with
its reason. The Overview page of this view carries the live
"Next update in" counter, fed by the chain-maintained status block.

## Phase 2 seeds (recorded, not started)

Full voice (the brain speaks in its own voice, LM-4); the brain's
self-imagination surface; operator-view expansion; the OS domain
registry (scene S-OS, chartered 2026-10-23, specced after S3); service
documentation for others, only on the owner's word and only when the
product deserves it.
