# Decision Record DR-ARCH-06: WatchGuard Belt

- Status: Active
- Date adopted: 2024-02-12
- Owner role: Security Lead
- Archetype: ARCH-06 (10 of 100 clients)

## Who it suits

Clients standardized on WatchGuard firewalls, a common pattern in Aldercrest's Pacific Northwest book, where the firewall, its endpoint agent, and MFA come from one vendor and one management cloud. Also suits clients replacing a firewall anyway who want the simplest possible vendor map.

## Stack snapshot

N-central RMM, Autotask PSA, Confluence with an asset database for documentation, Veeam backup with Cove for endpoints, WatchGuard EPDR endpoint security, WatchGuard firewalls, Aruba switching and wireless, Entra ID with WatchGuard AuthPoint for MFA, Defender for Office 365 with KnowBe4 training, PRTG monitoring with Nessus scanning, Intune with Autopilot, Hyper-V virtualization.

## Why this stack

One vendor across firewall, endpoint, and MFA gives a single pane for the security story and a single throat to choke in an incident. AuthPoint covers the VPN and workstation logon cases that app-only MFA misses. Confluence suits these clients because several keep their own internal wikis there already, and the asset database add-on keeps structured records beside the prose.

## Trade-offs

Vendor concentration cuts both ways: a WatchGuard platform incident touches three layers at once, so the vendor outage playbook names this archetype explicitly. Confluence documentation needs more steward discipline than a purpose-built platform; the Documentation Steward audits these clients first each quarter. EPDR tuning is specialist work and is restricted to the security team.

## Cost band

Moderate. Planning figure: tooling runs about CAD 14 to 20 per user per month. WatchGuard hardware refresh is client-owned on a five year cycle, and the security services bundle tier must be quoted at the highest level or EPDR features silently narrow.

## Exit plan

Firewall configurations are exported after every change and stored in the client record set, so a successor can rebuild policy on another platform from readable files, not from a proprietary backup alone. Veeam restores are standard. AuthPoint tokens are re-issued against the successor MFA during offboarding, with a two week overlap window in the standard record.

## Review

Reviewed annually each February. Next review: 2027-02.
