# Decision Record DR-ARCH-07: Practical Value

- Status: Active, restricted assignment
- Date adopted: 2025-08-18
- Owner role: Service Desk Manager
- Archetype: ARCH-07 (7 of 100 clients)

## Who it suits

The smallest managed clients, typically under 15 users, with simple networks and no compliance drivers: single-site trades offices, small retailers, professional sole practitioners with staff. It exists to keep a safe minimum viable stack honest, rather than letting small clients drift onto whatever tools a previous provider left behind.

## Stack snapshot

Atera RMM, SuperOps PSA, Hudu documentation, Cove backup with Keepit for SaaS data, Defender for Business layered with Huntress, SonicWall firewalls, UniFi switching and wireless, Entra ID identity, IronScales email security with Hoxhunt training, ConnectSecure scanning, Intune with Autopilot, Proxmox where a local host exists.

## Why this stack

Per-technician RMM pricing in Atera removes the per-device cost anxiety that makes small clients resist enrolling every machine. Huntress again supplies the human detection layer. ConnectSecure gives a credible vulnerability story for insurance questionnaires without a Qualys-sized bill. SuperOps keeps ticketing and billing proportionate to the contract size.

## Trade-offs

This archetype has the least headroom: Atera automation is shallower than NinjaOne or N-central, and reporting for QBRs is largely manual. Defender for Business plus Huntress is a sound pairing but neither gives the forensic depth of the premium EDRs, so the incident response plan routes ARCH-07 incidents to the Security Lead early. Assignment is restricted: any client crossing 25 users or gaining a compliance driver is reviewed for migration to ARCH-01 or ARCH-03.

## Cost band

Low. Planning figure: tooling runs about CAD 7 to 11 per user per month. The business case rests on low-touch operations; if a client in this archetype generates project-level ticket volume for two consecutive quarters, the tier and archetype are both reviewed.

## Exit plan

Nothing proprietary accumulates: Hudu exports, Cove restores, and Entra ID identities are all portable by design. Offboarding is the standard record with no archetype-specific steps, which is itself a design goal for this archetype.

## Review

Reviewed annually each August, with the assignment restriction checked at every quarterly business review. Next review: 2027-08.
