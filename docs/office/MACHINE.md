# Machine context — "brain-office"

## Role
The office: runs the heartbeat loop, the builders' workspace, embedding jobs, and the AWAKE-1 suite. The agent runtime (thinking) stays on the operator's VM; GitHub stays the source of truth.

## Requirements
- Any 64-bit machine (spare laptop, mini-PC, Raspberry Pi 4+)
- 2GB RAM minimum, 20GB disk
- Always plugged in, always on the network, never sleeping

## Software
- Ubuntu Server 24.04 LTS
- OpenSSH server (key-only after hardening)
- Tailscale (private mesh — the only remote-access path, no open ports)
- git, node 20+

## Layout (mirrors the VM prototype)
```
/home/<user>/
  hooks/scripts/dream-brain-heartbeat.sh
  hooks/scripts/mesh-echo.mjs
  workspace/goals/dream-virtual-brain-build/hidden_files/
    heartbeat/   # log.md, requirements.md, questions.md, watermark
    awareness/   # awake-1.mjs, scorecards
    builders/    # RUNBOOK.md, builder logs
```

## What moves here vs stays
| Moves to the box | Stays |
|---|---|
| Heartbeat loop + mesh echo | Agent runtime (the thinking) |
| Builders' workspace | Chat interface |
| Embedding jobs | — |
| AWAKE-1 suite | — |
| — | GitHub = source of truth + filing |

## Cutover rule
24h parallel run (box + VM beating side by side, logs compared) → cutover → rollback ready (loop re-enables on VM in minutes if the box dies; everything durable is in GitHub).
