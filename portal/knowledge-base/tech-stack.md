# Tech Stack

What the OS is built from. The stack is deliberately small: plain files,
deterministic scripts, and the platform the owner already runs. Free
paths and subscription seats only; Phase 1 cash budget is $1 total.

## Runtime and languages

| Layer | Technology | Notes |
|---|---|---|
| Brain machinery | Node.js (ES modules, `.mjs`) | Zero or near-zero dependencies by design; Node built-ins preferred |
| Portal UI | Plain JavaScript, HTML, CSS | `portal/app.js`, `portal/universe.js`, `portal/vitals.js`; no framework, no build step |
| Graph rendering | Canvas-based renderer in `portal/universe.js` | UI-2.1 renderer, owner-accepted; reused, not replaced |
| Data formats | JSON, JSONL, Markdown | Facts and relations as JSONL; knowledge pages and all documentation as Markdown |
| Version control | Git + GitHub | Master is the durable body; feature branches for builds; rollback tags per scene |

## The brain box

| Item | Detail |
|---|---|
| Machine | Owner's home machine, Windows 11 Pro host |
| Brain environment | WSL2, Ubuntu 24.04 |
| Backend service | Node HTTP service, systemd unit `brain-backend`, bound to 127.0.0.1:3000 |
| Endpoints | `GET /api/live-state`, `GET /api/stream` (SSE), `POST /api/doorbell` (write-only intake) |
| Local model | Ollama on loopback (127.0.0.1:11434), qwen2.5:1.5b for boundary probing and on-box judging |
| OCR sense | Tesseract 5.3.4 (screen text path, `scripts/screen-ocr.mjs`) |

## Networking and access

| Path | Mechanism |
|---|---|
| Live surface | Tailscale Serve: the machine's tailnet URL maps `/api` to the local backend. Tailnet-only |
| VM to box | SSH over the Tailscale proxy path; root-owned brain paths read as the WSL root user |
| Public surface | GitHub Pages: encrypted static snapshot of the portal, published by the portal-sync pipeline |
| Portal gate | Password plus TOTP (WebAuthn-style MFA flow in the portal envelope, live since 2026-10-08) |

## Pipelines and scheduling

| Job | Mechanism | Cadence |
|---|---|---|
| Build driver | Scheduled agent chain (plan, review, build, verify) | Every 30 minutes |
| Brain bridge relay | Shell relay, VM to box inbox, hash-verified | Every 15 minutes |
| Consolidate | `scripts/consolidate.mjs` on the box | Nightly |
| Portal sync | Publish pipeline (snapshot capture, graph history append, encrypt, push) | On master change |
| Watch daemons | Doorbell watch, inbox watch, relay fastpoll | Continuous, 30 second sweeps |

## Worker seats (the dev house)

Dispatch is by scene, not by project: each kind of work goes to the seat
that holds the right tool.

| Seat | Used for |
|---|---|
| Max (manager) | Plans, handouts, verification, merge and ship decisions |
| Claude Code CLI | Code builds, in isolated worktrees, Sonnet model |
| Claude chat | Deep review of plans (announced before use, one project only) |
| Gemini Spark | Delegated research and Google-side tasks (owner's account only) |
| API seats | Cheap single-turn words: Claude Haiku, Gemini Flash-Lite |

## Lightweight budgets (Phase 1, binding)

- Reuse the UI-2.1 renderer; no new heavy library without a written
  reason in the scene handout.
- Ambient particle budget capped; frame time measured on phone-class
  hardware at gate G3.
- The vitals reader polls a local export at 250 ms and animates with
  compositor-only transforms; it opens no extra network connections.
- Every brain script runs offline by default; the only network paths
  are loopback, the tailnet, and the gated outward window.
