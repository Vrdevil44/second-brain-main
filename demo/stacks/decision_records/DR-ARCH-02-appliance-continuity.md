# Decision Record DR-ARCH-02: Appliance Continuity

- Status: Active
- Date adopted: 2024-06-03
- Owner role: Operations Manager
- Archetype: ARCH-02 (14 of 100 clients)

## Who it suits

Clients whose business stops when servers stop: small manufacturers, clinics with on-premises line-of-business systems, and firms with poor internet service where cloud-only recovery would be too slow. The selling point is a recovery promise measured in minutes, delivered by an appliance on site.

## Stack snapshot

Datto RMM and Autotask from the same vendor family, IT Glue documentation, Datto BCDR appliances for backup with Keepit for SaaS data, CrowdStrike endpoint security, SonicWall firewalls, Meraki switching and wireless, Entra ID with Duo, Mimecast email security with KnowBe4 training, Auvik monitoring with ConnectSecure scanning, Intune with Autopilot, VMware virtualization.

## Why this stack

The appliance gives local virtualization of a failed server on the backup device itself, plus cloud virtualization when the site is lost. Screenshot verification of backups gives the service desk daily proof without manual checks. Keeping RMM, PSA, and backup inside one vendor family reduces integration breakage during vendor updates.

## Trade-offs

Hardware dependence is the price: appliances need refresh capital every four to five years and a rack position with clean power. Vendor concentration is a real risk; a single vendor outage or licensing change touches three layers at once. Meraki licensing stops the network when it lapses, so renewal dates are tracked as certificates are.

## Cost band

Elevated. Planning figure: tooling and appliance amortization run about CAD 19 to 26 per user per month, higher for server-dense clients. The band is justified only where downtime cost is demonstrably high; the vCIO must record that reasoning in the client roadmap.

## Exit plan

Backups are the lock-in risk, so the exit plan is rehearsed: image exports of protected systems are produced quarterly for Tier 3 and above and stored outside the appliance chain, giving a vendor-neutral restore path. Documentation and PSA data export in full. Appliance buyout terms are recorded in the contract exception record at signing, not discovered at exit.

## Review

Reviewed annually each June. Next review: 2027-06.
