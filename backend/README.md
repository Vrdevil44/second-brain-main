# backend/ — the box service behind the tailnet door

Version `2026-10-26.1` (see `backend-manifest.json`). Imported verbatim from the
live box (`/root/brain/backend`, 2026-10-26). Before A7 this service existed in the
repo only as `portal/backend-s3.patch` and `portal/backend-s4.patch`.

Those two patches are **superseded history**: the live server already contains every
route they added (plus history/sync/live-state, added later). They stay in place as
the committed record that two guard suites read.

## What it is

`server.mjs` runs as systemd unit `brain-backend`
(`/usr/bin/node /root/brain/backend/server.mjs`), listening on `127.0.0.1:3000`.
Tailscale Serve on the box maps the tailnet door `/api` to it. Tailnet-only.

Routes: `/api/live-state`, `/api/stream` (SSE), `/api/doorbell` (POST), `/api/brain`,
`/room`, `/api/window` (GET/POST), `/api/gate-queue`, `/api/ask` (POST),
`/api/answer` (POST), `/api/portal-ask`, `/api/graph-history.jsonl`,
`/api/sync-status.json`.

## Source vs data

Source (versioned here, byte-exact, hashed in the manifest):

- `server.mjs` — the service
- `brain-room.html` — the room page it serves
- `localmind.sh` — the localmind caller it execs (must stay executable)
- `brain-backend.service` — the systemd unit (not hashed; installed by hand)

Source dependency outside this directory: the ask bundle
`local-max/ask/v1/ask.mjs` (box path `/root/brain/local-max/ask/v1/ask.mjs`), which
`server.mjs` imports. `deploy-backend.sh --check` compares it too.

Data (never in the repo, never touched by deploy):

- `backend/graph-history.jsonl` — produced on the box by the history refresh, served
  read-only by the backend. It lives inside the source directory, so deploy copies
  NAMED files only: no directory sync, no delete.
- runtime state `/root/brain/runtime/*`, `.brain/` repo data, `/root/brain/logs/backend.log`.
- secrets: `/root/.claude-env` (vault-derived, 0600) — never repo content.

## External dependencies

- node 24+ at `/usr/bin/node`
- the `claude` CLI, resolved from PATH (the seat path in `server.mjs`)
- Ollama on `127.0.0.1:11434` and `python3` (used by `localmind.sh`)

## Deploy

```
scripts/deploy-backend.sh --check   # repo vs box sha256; changes nothing; non-zero on drift
scripts/deploy-backend.sh           # copy 3 named files, verify sha256, restart, probe
```

Deploy scp's the files to the box's Windows home, `wsl cp`s them into
`/root/brain/backend/`, verifies each sha256 against the manifest, restarts
`brain-backend`, and probes `/api/live-state` through the tailnet door.

## Rebuild scope (honest)

The backend SERVICE rebuilds from this repo in minutes:

1. Copy `backend/` (the three source files) to `/root/brain/backend/`; `chmod +x localmind.sh`.
2. Copy the ask bundle `local-max/ask/v1/` to `/root/brain/local-max/ask/v1/`.
3. Install `brain-backend.service` into `/etc/systemd/system/`.
4. Create `/root/.claude-env` from the vault and add the `EnvironmentFile` drop-in
   (see the unit file header).
5. `systemctl daemon-reload && systemctl enable --now brain-backend`.
6. Configure Tailscale Serve to map the door's `/api` to `127.0.0.1:3000`.

A whole-brain restore (Ollama models, box repo clone, knowledge data) is the
bootstrap's separate path and is NOT claimed here.
