# GPU training lane (Kaggle, behaviour-only LoRA)

Owner rules (from Vibhu/Max): synthetic MSP data only on the product side; no personal or client data;
facts never go into weights (behaviour only: answer from state, say what is missing, ask follow-ups,
place notes in the graph); chunks, never all data at once; the personal brain trains in a separate lane
with its own approval.

## Where things run
| Step | Where | Why |
| --- | --- | --- |
| Backend + database + inference (Ollama) | Box (i5-8250U, 7.9 GB, no GPU) | always on, tailnet |
| Light portal / dev | Laptop (RTX 3070 8 GB, 31 GB RAM) | optional local LoRA smoke tests |
| LoRA training | Kaggle free GPU | weekly quota; cap below |
| Eval gate, versioning, rollback | Box | adapters come home, inference stays local |

## Caps
- At most 10 GPU hours per week (own cap, below Kaggle's weekly quota). Today's real quota is read from the
  Kaggle account page by Vibhu's signed-in session before any run; never assumed from an old number.
- Any run past 4 hours is stopped. Fix the run's `--timeout` accordingly.
- Refresh trigger: 50 new facts or 7 days, whichever first. No daily runs.
- Past usage was about 0.15 GPU h, one refresh live and one that failed its gate.

## Chunk 001 (built, not yet trained)
`training/chunks/chunk-001/`: 56 train rows, 16 sealed eval rows, 5 behaviours, built by
`node scripts/synth-chunk.mjs --clients <demo-clients.json> --out training/chunks/chunk-001`.
Sealed eval clients never appear in train (tests behaviour, not memory). Hashes in `manifest.json`.

## Frozen eval and gate
1. Candidate and incumbent answer the same 16 sealed rows; `scripts/chunk-eval.mjs` scores
   (must-include / must-not-include, no invented numbers, no em-dash) -> `everyday_pass/total`.
2. Holdout perplexity on generic text, base vs merged, from the notebook (same protocol).
3. `node scripts/distill-gate.mjs candidate.json incumbent.json`: reject if everyday score drops below the
   incumbent or holdout perplexity worsens by more than 5% (forgetting).
4. Pass -> tag `local-max-vN`, keep the previous adapter as instant rollback (`ollama` model alias swap).
   Vibhu does final acceptance from his tab. Fail -> discard adapter, log reasons.

## Proof for Vibhu at every step
Quota screenshot/number, chunk manifest hashes, run id and GPU minutes, gate JSON, head-to-head table, version tag.
