# Decision Record DR-ARCH-08: Legacy Mixed

- Status: Active, no new assignments
- Date adopted: 2023-11-06 (recorded retrospectively)
- Owner role: Operations Manager
- Archetype: ARCH-08 (15 of 100 clients)

## Who it suits

Nobody new. This archetype describes inherited environments: clients who arrived through acquisition, clients on older contracts, and clients whose previous provider built on ConnectWise Automate with on-premises habits. It exists so the reality is documented and managed, not so it can be sold.

## Stack snapshot

ConnectWise Automate RMM, ConnectWise Manage PSA, Confluence with an asset database, Acronis backup, Sophos endpoint security, previous generation SonicWall firewalls, Cisco switching, Duo MFA against on-premises Active Directory, Proofpoint Essentials email security, PRTG monitoring, group policy as the only endpoint management, VMware on an older cluster.

## Why this stack

It is not chosen; it is found. Recording it as an archetype lets Aldercrest price the extra labor honestly, target migrations, and stop pretending these clients meet the current standard. Every ARCH-08 client carries a migration note in its master record and at least one open standards exception.

## Trade-offs

Group policy only means no modern device posture signal, so conditional access decisions for these clients are weaker and their MFA record matters more. Older firewall generations miss current inspection features. Automate administration skill is held by two senior engineers, which is a named continuity risk. Documentation in Confluence drifts fastest here because these clients predate the steward discipline.

## Cost band

Moderate on paper, expensive in truth. Planning figure: tooling runs about CAD 11 to 16 per user per month, but labor per ticket runs roughly a third higher than ARCH-01, which is why migration business cases usually clear on labor alone.

## Exit plan

The exit plan is migration, not departure: each client has a target archetype (usually ARCH-01, ARCH-04 where compliance drives it) and a one-project path covering firewall refresh, endpoint management enrollment, and documentation rebuild. For clients who leave Aldercrest instead, offboarding follows the standard record, with extra steps for directory decommissioning because the on-premises domain is often the last Aldercrest-managed asset standing.

## Review

Reviewed at every quarterly business review for every client on it, with a standing goal of shrinking the archetype by at least three clients a year. Next formal review: 2027-02.
