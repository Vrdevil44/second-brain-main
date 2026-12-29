# Fictional MSP Identity: Aldercrest Technology Group

This is the invented service provider whose documentation universe this dataset builds. Every name, address, and person in this file is fictional.

## Brand

- Legal name: Aldercrest Technology Group Ltd.
- Short name: Aldercrest
- Tagline: Steady systems, clear records.
- Founded (fictional): 2011
- Head office (fictional address): Suite 300, 1290 Willowbrook Crescent, Burnaby, British Columbia
- Main line: +1 604-555-0142
- Public domain (reserved, fictional): aldercrest.example
- Documentation platform domain (reserved, fictional): docs.aldercrest.example

## Regions served

| Region | Office pattern | Notes |
| --- | --- | --- |
| Metro Vancouver, BC | Head office, full team | Largest client concentration |
| Fraser Valley, BC | Field team based from head office | Same-day onsite coverage |
| Okanagan, BC | Two field technicians resident | Scheduled weekly rounds |
| Calgary, AB | Small satellite office | Shared project crew with BC |
| Seattle, WA | Satellite office | US clients, US compliance flags |
| Portland, OR | Field coverage from Seattle | Project work and quarterly visits |

## People (45 staff)

Headcount by team. Only client-facing and leadership roles are named; all names are invented.

| Team | Roles | Count |
| --- | --- | --- |
| Leadership and operations | Managing Director (Priya Ramanathan), Operations Manager (Daniel Okafor), finance and administration staff | 4 |
| Service desk | Service Desk Manager (Megan Kowalski), first-line technicians 8, second-line technicians 6 | 15 |
| Projects and field | Senior engineers 5, project engineers 4, field technicians 3 | 12 |
| Security and compliance | Security Lead (Andre Beaulieu), security analysts 2 | 3 |
| Account management | Account managers 4, vCIO consultants 2 | 6 |
| Documentation and quality | Documentation Steward (Sofia Marchetti), documentation specialists 2 | 3 |
| Growth | Business development 1, marketing coordinator 1 | 2 |
| Total |  | 45 |

Named account managers (used in the client master file): Harpreet Gill, Tom Becker, Lucia Fernandez, Kevin Nakamura.
Named technical leads (used in the client master file): Rajan Mehta, Emily Sorensen, Marcus Whitfield, Aisha Bello, Chris Petrakis, Yuki Tanabe.

## Service tiers (own names, cumulative)

Each tier includes everything in the tiers below it, in the same cumulative pattern the research found in the CIS implementation groups.

| Dataset label | Aldercrest tier name | What it adds |
| --- | --- | --- |
| Tier 1 | Foundation Care | Monitoring, patching, service desk in business hours, backup for servers, documentation starter set |
| Tier 2 | Complete Care | Adds endpoint security management, MFA enforcement, after-hours on-call, quarterly documentation review |
| Tier 3 | Advanced Care | Adds vulnerability scanning cycle, security awareness training, vCIO roadmap, DR test twice a year |
| Tier 4 | Regulated Assurance | Adds compliance mapping and evidence packs, incident response retainer, quarterly restore verification with signed evidence, change advisory review for client changes |

## Branded in-house toolset

Vendor tools vary by client stack archetype. These Aldercrest-branded tools are constant across all clients.

| Tool | What it is |
| --- | --- |
| AlderReach | Remote support and unattended access tool used by the service desk |
| AlderGate | Client portal: tickets, approvals, invoices, and shared documents |
| AlderVault | Credential vault. Client records hold vault references only, in the form vault://client-042/firewall-admin |
| AlderLine | Standards alignment checker: compares a client record set against the tier standard and lists exceptions |
| AlderShield | The packaged backup service name. The technology underneath varies by archetype (see stacks/archetypes.md); the service promise, reporting, and test cadence do not |
| AlderWatch | Internal alert triage board that gathers monitoring feeds into one queue for the service desk |

## House process style: Gate and Record

Aldercrest runs a structured style with light ceremony. Four rules define it:

1. Document before you touch. No change starts until the affected records are open and current.
2. Verify before you close. Every procedure ends with a proof step, and the proof is attached to the ticket or record.
3. Gates, not vibes. Work moves through four lifecycle stages (Assess, Establish, Operate, Advance). Each stage ends with a Gate Check, a short artifact checklist signed by the stage owner. Hardware leaves service only through the decommission checkpoint at the end of a stage.
4. One owner per record. Every document, asset, and client record names an owner role and a next review date. Records without an owner are treated as defects in the quarterly hygiene audit.

Escalation runs service desk first line, second line, senior engineer, then Security Lead or Operations Manager by incident class. Client-facing commitments live in the SLA matrix; internal targets live in the service desk practice documents (library, later phase).
