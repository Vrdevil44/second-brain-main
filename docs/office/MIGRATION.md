# Brain Office — setup plan

Goal: the heartbeat loop and builders move from my VM to your spare box ("brain-office"). GitHub stays the shared filing room. Rollback-ready at every step.

## Phase 0 — You prepare the box (~30 min, your steps)
From the setup guide you already have:
1. Ubuntu Server 24.04 LTS installed, OpenSSH enabled
2. Sleep disabled, BIOS set to power-on after outage
3. Tailscale installed and joined to your network
4. Access handed to me via the secure flow
5. You say "it's ready"

## Phase 1 — I verify and harden (remote, my steps)
1. SSH in over Tailscale, confirm stable connection
2. Harden: key-only auth, UFW firewall (SSH from tailnet only), unattended security updates
3. Check the box: CPU/RAM/disk, install git + node + base deps
4. Done when: I can reconnect after a reboot without you touching it

## Phase 2 — Deploy the loop (remote, my steps)
1. Clone the dream-brain repo (read-only for the loop)
2. Install: heartbeat script + mesh echo + builders workspace + AWAKE-1 suite (all portable paths, same layout as here)
3. Start the 15-min heartbeat on the box
4. Done when: first 4 consecutive beats land in the box's log, verified by me in front of you

## Phase 3 — Parallel run (24 hours, automatic)
1. The loop runs on BOTH my VM and your box for 24h
2. I compare beat logs for parity (same HEAD, same node counts, same echo results)
3. Cutover: I disable the loop here — your box becomes primary
4. Done when: 24h of clean beats from the box alone

## Phase 4 — Steady state
- Box runs the loop, builders work there, GitHub syncs everything
- I keep remote access for maintenance and upgrades
- You have physical access anytime

## Rollback (if the box ever dies)
1. Everything durable is in GitHub — nothing is lost
2. I re-enable the loop on my VM (minutes)
3. You fix/replace the box, we re-run Phases 1–3

## What I need from you
- Phase 0's 5 steps, then "it's ready"
- Nothing else — I handle 1–4 remotely

## What it costs
$0. Your hardware, your power, Tailscale free.
