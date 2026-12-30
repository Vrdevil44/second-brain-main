# LIVE consciousness view

The portal's LIVE mode: watch the brain think in real time. Two visual registers:

- **INTERIOR (the mind itself)** — each heartbeat = a pulse emanating from the core
  node (the most-connected fact); echo-touched nodes glow color-coded:
  contradiction ember red, new link green, fresh info cool blue, demand pulsing amber.
  Idle = the core breathes. Never a dead screen.
- **EXTERIOR (the universe)** — arrivals from outside (new facts, new demands) streak
  in from beyond the mesh edge as celestial events: a falling star for knowledge,
  an electric-blue thundercrack for demands. They land, flash, and resolve into the mesh.

Silent by design: no audio anywhere. The core's voice lives in the text ticker only.

## Data flow

```
15-min heartbeat (dream-brain-heartbeat.sh, Phase 3)
  └─> live-state-gen.mjs  →  $HB/live-state.json        (VM-local, staged)
                                    │
publish time (manual): sync-live-state.sh copies it here:
  └─> portal/live-state.json                          (this repo, portal-visual)
                                    │
publish workflow (publish-portal.yml, on merge to master):
  └─> encrypt-graph.mjs → same AES-256-GCM envelope as graph.json → public site
```

- The heartbeat NEVER writes into `portal/` (no per-beat git churn). It stages under
  `~/workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat/` only.
- `portal/live-state.json` in this repo is a **local-demo snapshot** (plaintext, private
  repo). At publish time the workflow encrypts it with `BRAIN_PASSPHRASE` exactly like
  `graph.json` — reusing graph.json's salt so the single in-memory session key decrypts
  both (distinct random IVs per file keep AES-GCM safe). The portal decrypts it
  post-unlock (`app.js` → `loadLiveState`, same key lifetime as the decrypted graph).
- The client polls every 15s (`cache: no-store`, same-origin). Missing/unreadable file →
  badge shows "LIVE · signal pending"; the core keeps breathing.
- Staleness is honest: the badge shows beat age ("just now" / "Nm ago"); older than
  30 minutes → amber "stale" treatment. LIVE is as live as the last publish.

## live-state.json shape (v1)

```json
{
  "v": 1, "beat": 5, "ts": "2026-10-13T07:52:29Z", "head": "d1b416ed",
  "nodes": 425, "inbox": 19, "fail": 0,
  "echo_c": 0, "echo_d": 0, "echo_touched": 0,
  "touched": [{ "id": "F-0420", "kind": "contradiction" }],
  "demands": ["UNACCEPTABLE: F-0420 is SUPERSEDED …"],
  "arrivals": [{ "id": "F-0420", "type": "knowledge", "headline": "…" }]
}
```

- `touched[].kind`: `contradiction` | `newlink` | `fresh` | `demand`
- `arrivals[].type`: `knowledge` (falling star) | `demand` (thundercrack).
  `id` may be `null` (e.g. inbox proposals not yet filed) — then the event flashes
  at the mesh rim and the ticker announces it.
- Deltas are diffed against `$HB/.live-prev.json`; the first run is a quiet baseline
  (no arrival flood), and a corrupt prev-state also falls back to baseline.

## Client

- `universe.js` → LIVE section: `?live=1` auto-enters; the "Live" button toggles.
  `window.BrainLive` exposes `enter/exit/isOn/coreId/inject` — `inject(state)` feeds a
  staged beat through the real render path (screenshot harness only).
- `styles.css` → `.live-badge`, `.live-ticker` (glass, serif-italic voice lines).
- Ticker/headlines render via `textContent` only; capped at 160 chars.
