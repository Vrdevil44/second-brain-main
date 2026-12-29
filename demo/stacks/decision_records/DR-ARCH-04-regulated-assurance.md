# Decision Record DR-ARCH-04: Regulated Assurance

- Status: Active, restricted assignment
- Date adopted: 2024-09-09
- Owner role: Security Lead
- Archetype: ARCH-04 (10 of 100 clients)

## Who it suits

Tier 4 clients and compliance-driven Tier 3 clients: health and dental groups with privacy duties, law firms with client confidentiality clauses, finance firms, and any client whose cyber insurance or customer contracts demand evidence, not assurances. Assignment requires Security Lead approval.

## Stack snapshot

N-central RMM, ConnectWise Manage PSA, IT Glue documentation, Veeam backup with Keepit for SaaS data, CrowdStrike endpoint security, Palo Alto firewalls, Aruba switching and wireless, Okta identity with Duo MFA, Proofpoint Essentials email security with Hoxhunt training, LogicMonitor infrastructure monitoring with Qualys scanning, Intune with Autopilot, VMware virtualization.

## Why this stack

Every layer produces audit-grade evidence: Qualys gives scheduled, reportable vulnerability results; LogicMonitor retains the long monitoring history assessors ask for; Okta gives the identity reporting and lifecycle rules that access reviews need. Veeam's immutability options and isolated restore testing satisfy the backup clauses now standard in insurance renewals.

## Trade-offs

This is the most expensive stack to buy and to run. N-central and ConnectWise Manage both demand specialist administration; Aldercrest carries two named administrators per platform so knowledge is never single-person. Palo Alto licensing tiers confuse clients at renewal and must be explained in the QBR with the compliance mapping open on the table.

## Cost band

Premium. Planning figure: tooling runs about CAD 24 to 34 per user per month, before assessment labor. The band is defensible only where a regulator, insurer, or contract requires the evidence; the compliance mapping record must name that driver.

## Exit plan

Evidence portability is designed in: scan history, monitoring history, and access review exports are produced quarterly and stored in the client record set, so a departing client takes its evidence chain with it. Veeam restores are format-standard. Okta identities federate back to the client's own directory during offboarding under the standard credential rotation steps.

## Review

Reviewed twice a year, March and September, because the compliance drivers move faster than the tools. Next review: 2027-03.
