# Decision Record DR-ARCH-03: Lean Essentials

- Status: Active
- Date adopted: 2025-01-20
- Owner role: Service Desk Manager
- Archetype: ARCH-03 (14 of 100 clients)

## Who it suits

Small clients, roughly 5 to 30 users, who need genuine security layering on a tight budget: trades firms, small nonprofits, independent retailers. It exists so that price pressure never becomes an excuse for a stack with no EDR oversight or no tested backup.

## Stack snapshot

Syncro as combined RMM and PSA, Hudu documentation, Axcient for backup with Dropsuite for SaaS data, Huntress layered over Defender for Business, UniFi gateway and switching, JumpCloud for identity and device management, IronScales email security with KnowBe4 training, PRTG monitoring, Proxmox virtualization.

## Why this stack

One combined RMM and PSA removes a whole integration and a whole invoice. Huntress gives a human-managed detection layer that small clients could never staff themselves, which covers the stack's biggest skill gap. JumpCloud handles the mixed Windows, Mac, and Linux fleets common in this segment without a domain controller. Proxmox avoids hypervisor licensing cost where a single host is enough.

## Trade-offs

Syncro reporting and project features are thin; larger clients outgrow it and migrate to ARCH-01. PRTG needs sensor discipline or it becomes noise. Proxmox support depends on community and Aldercrest's own depth, so only two engineers are assigned to it and their runbooks must stay current. Defender for Business alone would be light; the Huntress layer is not optional in this archetype.

## Cost band

Low. Planning figure: tooling runs about CAD 8 to 12 per user per month. Labor efficiency, not license savings, is the real return: one console for tickets, monitoring, and billing.

## Exit plan

Hudu exports fully to structured files, Axcient restores to standard formats, and JumpCloud directory data exports to CSV. A client leaving this archetype for another provider loses nothing except the Syncro agent, which is removed by the standard offboarding record. Migration to ARCH-01 inside Aldercrest is a documented one-project move.

## Review

Reviewed annually each January. Next review: 2027-01.
