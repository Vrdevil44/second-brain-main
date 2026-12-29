# Decision Record DR-ARCH-05: Creative Mixed Fleet

- Status: Active
- Date adopted: 2025-05-26
- Owner role: Operations Manager
- Archetype: ARCH-05 (8 of 100 clients)

## Who it suits

Mac-heavy and cloud-only clients: design and marketing agencies, architecture studios, small schools and training firms, and any client whose staff would revolt at a domain-joined Windows fleet. There is deliberately no hypervisor in this archetype; workloads live in SaaS and cloud platforms.

## Stack snapshot

Level for RMM, SuperOps for PSA, Hudu documentation, Acronis for endpoint and server-class backup with Dropsuite for SaaS data, Sophos endpoint security, Meraki firewall and switching, JumpCloud identity, Mimecast email security with Hoxhunt training, Auvik monitoring with ConnectSecure scanning, Jamf for Apple devices alongside Intune for the Windows minority.

## Why this stack

Jamf is the only Apple management layer Aldercrest trusts at fleet scale, and JumpCloud gives one identity across Mac, Windows, and Linux without pretending a domain exists. Level's browser-first RMM suits a fleet that is rarely on a LAN. Meraki keeps multi-site retail and studio networks manageable by non-specialists at the client.

## Trade-offs

Two device management planes (Jamf and Intune) means two enrollment runbooks and a standing risk of policy drift between them; the quarterly hygiene audit samples both. Acronis backup breadth is wide but its restore interface is the slowest of the archetypes, so restore tests in this archetype are scheduled, not opportunistic. No local hypervisor means any future on-premises workload triggers an archetype review.

## Cost band

Moderate. Planning figure: tooling runs about CAD 13 to 18 per user per month. Meraki hardware licensing is the swing item for multi-site clients.

## Exit plan

Device management is the exit friction: Jamf and Intune enrollment profiles are removed by the standard offboarding record, and devices are released to the client's own Apple Business Manager or Intune tenant with a documented transfer. SaaS backup data exports in standard formats. Nothing in this stack holds client data hostage by design.

## Review

Reviewed annually each May. Next review: 2027-05.
