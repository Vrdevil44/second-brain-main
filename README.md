# Second Brain

Living, self-healing documentation tool — concept, architecture, engine, 3D knowledge-graph portal, and synthetic MSP demo dataset.

## Quick Start (Local Living Brain Orb + Synthetic MSP Backend)

Requires **Node.js 24+**:

```bash
# One-command spin-up: Living Brain Orb (127.0.0.1:4173) + Backend API (127.0.0.1:3000) + Legacy Portal (127.0.0.1:4174)
npm run dev:all

# Reset synthetic working copy and start fresh
npm run dev:reset

# Rebuild synthetic MSP portal payloads (default: 10 clients; scalable up to 100)
npm run build:demo
```

Open **`http://127.0.0.1:4173`** for the new Living Brain Orb (wired to the synthetic MSP backend at `http://127.0.0.1:3000`). The legacy 3D portal is available at `http://127.0.0.1:4174`.

## Structure

- [`portal/`](./portal/) — Interactive 3D knowledge-graph portal (`index.html`, `app.js`, `universe.js`, `styles.css`, `vendor/3d-force-graph.min.js`) wired to the synthetic MSP demo dataset (`GATE_OFF: true`, no personal data).
- [`demo/`](./demo/) — Synthetic MSP documentation universe (**Aldercrest Technology Group**: 100 fictional clients, 35 flexible asset types, 8 stack archetypes, and seeded Python generators; migrated from `second-brain-demo`).
- [`backend/`](./backend/) — Self-hosted backend service (`server.mjs`, SSE stream, thread ops, portal auth, room UI).
- [`scripts/`](./scripts/) — Core graph engine, consolidation, validation, and synthetic MSP demo builder (`build-msp-demo-portal.mjs`, `serve-portal.mjs`).
- [`adapters/`](./adapters/), [`schema/`](./schema/), [`prompts/`](./prompts/) — Fact schemas (`v1`–`v3`), issue adapters, and prompt templates.
- [`docs/office/`](./docs/office/) & [`docs/context-mesh/`](./docs/context-mesh/) — Architecture, always-on office node design, MSP use-case docs, roadmap, and setup guides.
- [`test/`](./test/) — Scrubbed synthetic & unit test suite (including `test/msp-demo-portal.test.mjs`).

> **Data policy:** This repository contains code, architecture docs, and fictional synthetic data only. Zero personal data or credentials are stored here.
