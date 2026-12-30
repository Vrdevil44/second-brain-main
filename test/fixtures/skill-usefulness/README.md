# skill-usefulness fixture bank (brain-owned)

These tasks + rubrics are owned by the brain. The admission pipeline selects
one by the candidate's declared tier (never from the candidate itself — the
author must not grade their own skill). The box-local judge model runs the
candidate skill on the task and scores the output against the rubric.

Files: `tier-0.md`, `tier-1.md`, `tier-2.md` — each has a `## Task` and a
`## Rubric` section. Parsed by `scripts/skill-admission.mjs` (`pickFixtureTask`).
In fixture tests the judge is stubbed via `SKILL_ADMISSION_JUDGE_SCORE`
(see `test/skill-admission.test.mjs` header); without the stub and without a
reachable box-local model the pipeline fail-closes with `JUDGE_UNAVAILABLE`.
