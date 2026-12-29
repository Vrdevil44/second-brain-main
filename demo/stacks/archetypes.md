# Stack Archetypes

Aldercrest does not force one stack on every client. Eight archetypes cover the client base. Each archetype picks one option per category, and no two archetypes are identical in more than a few categories. About 15 percent of clients sit on the legacy archetype (ARCH-08) or on a documented mix; mixes are recorded as standards exceptions, not as new archetypes.

Assignment counts used by the Phase 3 generator: ARCH-01 22 clients, ARCH-02 14, ARCH-03 14, ARCH-04 10, ARCH-05 8, ARCH-06 10, ARCH-07 7, ARCH-08 15. Total 100. Legacy share: 15 percent.

## Matrix

| Category | ARCH-01 Harbour Standard | ARCH-02 Appliance Continuity | ARCH-03 Lean Essentials | ARCH-04 Regulated Assurance | ARCH-05 Creative Mixed Fleet | ARCH-06 WatchGuard Belt | ARCH-07 Practical Value | ARCH-08 Legacy Mixed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| RMM | NinjaOne | Datto RMM | Syncro | N-central | Level | N-central | Atera | ConnectWise Automate |
| PSA | HaloPSA | Autotask | Syncro | ConnectWise Manage | SuperOps | Autotask | SuperOps | ConnectWise Manage |
| Documentation | IT Glue | IT Glue | Hudu | IT Glue | Hudu | Confluence with asset database | Hudu | Confluence with asset database |
| Backup and DR | Cove, Dropsuite for SaaS | Datto BCDR, Keepit for SaaS | Axcient, Dropsuite for SaaS | Veeam, Keepit for SaaS | Acronis, Dropsuite for SaaS | Veeam, Cove for endpoints | Cove, Keepit for SaaS | Acronis |
| Endpoint security | SentinelOne | CrowdStrike | Huntress with Defender for Business | CrowdStrike | Sophos | WatchGuard EPDR | Defender for Business with Huntress | Sophos |
| Firewall | Fortinet | SonicWall | UniFi gateway | Palo Alto | Meraki | WatchGuard | SonicWall | SonicWall, previous generation |
| Switching and Wi-Fi | UniFi | Meraki | UniFi | Aruba | Meraki | Aruba | UniFi | Cisco |
| Identity and MFA | Entra ID with Duo | Entra ID with Duo | JumpCloud | Okta with Duo | JumpCloud | Entra ID with AuthPoint | Entra ID | Duo with on-premises Active Directory |
| Email security and training | Defender for Office 365, KnowBe4 | Mimecast, KnowBe4 | IronScales, KnowBe4 | Proofpoint Essentials, Hoxhunt | Mimecast, Hoxhunt | Defender for Office 365, KnowBe4 | IronScales, Hoxhunt | Proofpoint Essentials |
| Monitoring and scanning | Auvik, Nessus | Auvik, ConnectSecure | PRTG | LogicMonitor, Qualys | Auvik, ConnectSecure | PRTG, Nessus | ConnectSecure | PRTG |
| Endpoint management | Intune with Autopilot | Intune with Autopilot | JumpCloud | Intune with Autopilot | Jamf with Intune | Intune with Autopilot | Intune with Autopilot | Group policy only |
| Hypervisor | Hyper-V | VMware | Proxmox | VMware | None, cloud only | Hyper-V | Proxmox | VMware, older cluster |

## Archetype summaries

- ARCH-01 Harbour Standard: the default for new mid-size clients. Cloud-leaning, Microsoft-first, strong automation, moderate license cost.
- ARCH-02 Appliance Continuity: for clients whose recovery promise is appliance-based local and cloud virtualization. Hardware on site is part of the deal.
- ARCH-03 Lean Essentials: the lowest operating cost coherent stack. Suits small clients who still need real security layering.
- ARCH-04 Regulated Assurance: the evidence-first stack for Tier 4 and compliance-driven Tier 3 clients. Highest cost, deepest logging and scanning.
- ARCH-05 Creative Mixed Fleet: Mac-heavy and cloud-only clients: agencies, studios, schools with mixed devices.
- ARCH-06 WatchGuard Belt: clients standardized on WatchGuard firewalls with AuthPoint identity, common in the Pacific Northwest book.
- ARCH-07 Practical Value: small clients who need the essentials run well, on the thinnest tooling budget that stays safe.
- ARCH-08 Legacy Mixed: inherited environments, mostly from acquisitions and older contracts. Every ARCH-08 client carries a migration note in its master record and at least one standards exception.

## Decision records

One rationale per archetype lives in stacks/decision_records/ (DR-ARCH-01 to DR-ARCH-08). Each record states who the archetype suits, its trade-offs, its cost band, and its exit plan, as the spec requires for tool-stack decision records.
