# Decision Record DR-ARCH-01: Harbour Standard

- Status: Active, default for new clients
- Date adopted: 2025-03-14
- Owner role: Operations Manager
- Archetype: ARCH-01 (22 of 100 clients)

## Who it suits

New and renewing clients between roughly 25 and 200 users who are already invested in Microsoft 365, have no strong firewall vendor loyalty, and want one predictable monthly tooling cost. It is the stack Aldercrest quotes first unless a client requirement points elsewhere.

## Stack snapshot

NinjaOne for RMM, HaloPSA for PSA, IT Glue for documentation, Cove for server and workstation backup with Dropsuite for SaaS data, SentinelOne for endpoint security, Fortinet firewalls, UniFi switching and wireless, Entra ID with Duo for MFA, Defender for Office 365 with KnowBe4 training, Auvik for network monitoring with Nessus for vulnerability scanning, Intune with Autopilot for endpoint management, Hyper-V for virtualization.

## Why this stack

The pieces integrate without custom glue: NinjaOne pushes inventory into the documentation platform, Intune and Entra ID share one identity plane, and Cove keeps backup licensing simple across servers and workstations. Fortinet gives a real security fabric at mid-size prices, and UniFi keeps switching costs low enough that clients replace aging switches instead of nursing them.

## Trade-offs

Two backup products (Cove and Dropsuite) means two consoles for restore work. UniFi wireless is weak in very dense venues. HaloPSA reporting is adequate, not deep; finance leans on exports. SentinelOne and NinjaOne overlap slightly on device health data, which the service desk must reconcile rather than duplicate.

## Cost band

Moderate. Planning figure: tooling runs about CAD 14 to 19 per user per month at 2026 list prices, excluding Aldercrest labor. Firewall and switching hardware is client-owned and refreshed on a five year cycle.

## Exit plan

All data planes are exportable: documentation exports to CSV and PDF, Cove restores to standard virtual disk formats, and Intune policies are documented as shaped records so a successor provider can rebuild them in another MDM within one project cycle. Contract language keeps client data ownership with the client, and offboarding follows the standard record in the library.

## Review

Reviewed annually each March, or when any component changes its licensing model. Next review: 2027-03.
