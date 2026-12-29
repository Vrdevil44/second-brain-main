# Brain Office — spare device setup guide

Your spare device becomes the brain's office: always-on, always-connected, running the heartbeat loop and the builders' workspace. You own it, you have physical access, I work on it remotely.

## What you need
- The spare device (any 64-bit machine — even a Raspberry Pi 4 works; 2GB RAM minimum, 20GB disk)
- It stays plugged in, on your home network, lid open or display off (not sleeping)

## Steps

### 1. Install Linux
- Install **Ubuntu Server 24.04 LTS** (simplest, best supported). During install:
  - Create your user, enable **OpenSSH server** when offered
  - Note the device's name — call it `brain-office`

### 2. Stop it from ever sleeping
Run once:
```
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```
- In the BIOS/UEFI settings, find power options and set **"Restore on AC Power Loss"** to **Power On** (so it reboots itself after an outage)

### 3. Install Tailscale (this is how I reach it — no port forwarding, no open ports)
```
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```
- It gives you a login link — sign in with your account. The device joins your private network with a stable name like `brain-office`

### 4. Give me access
Two options, your call:
- **Easiest:** in your Tailscale admin panel, generate an **auth key** and send it to me through the secure flow in chat — I'll join my VM to your network and SSH straight in
- **Or:** tell me the Tailscale IP/hostname and create a login for me via the secure flow

### 5. Tell me "it's ready"
I take it from there:
- Verify SSH, harden it (key-only auth, firewall)
- Install the heartbeat loop, the builders' workspace, the embedding jobs
- First live beat from the office, verified in front of you
- Cutover: the loop moves off my VM, GitHub stays the shared filing room

## Notes
- Cost: $0 — your hardware, your electricity, Tailscale free for personal use
- Nothing on the box is exposed to the internet — Tailscale is a private mesh
- If the box ever dies, everything durable is already in GitHub — we rebuild in an hour
