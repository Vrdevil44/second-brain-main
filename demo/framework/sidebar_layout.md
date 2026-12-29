# Per-Client Sidebar Layout

The fixed navigation every client organization shows in the documentation platform. Group names and ordering are Aldercrest's own. Items marked (record) are anchor records; items marked (shaped) are flexible asset types from asset_type_definitions.json; items marked (docs) open the client's narrative documents in that area.

## Group 1: At a Glance

- Site Summary (shaped)
- Locations (record)
- Contacts (record)
- After-Hours Access (shaped)
- Onsite Notes (docs)

## Group 2: Agreements and Exceptions

- Standards Exceptions (shaped)
- Contract Exceptions (shaped)
- Requests for Change (shaped)
- Change Log (record set)
- Maintenance Windows (shaped)
- Known Issues (shaped)
- Compliance Mapping (shaped)

## Group 3: Infrastructure Register

Quick views over the configuration records, filtered by kind:

- Firewalls
- Servers
- Hypervisor Hosts
- Switches and Routers
- Workstations
- Laptops
- Printers
- UPS Units

Plus the registers that are not devices:

- Networks (shaped: network plan)
- Domains (shaped)
- Certificates (shaped)
- Passwords (vault references only)

## Group 4: Network Detail

- LAN and Subnet Plan (shaped: network plan)
- WAN and Circuits (shaped)
- Wireless (shaped)
- Remote Access VPN (shaped)
- Site-to-Site VPN (shaped)
- File Sharing (shaped)
- NAS and SAN (shaped: file sharing, storage section)
- Out-of-Band Management (shaped: network plan, management section)
- Printer Management (shaped: printer records)

## Group 5: Services and Applications

- Directory Services (shaped)
- Email and Mail Flow (shaped)
- Identity and MFA (shaped)
- Applications (shaped)
- Line-of-Business Applications (shaped)
- Licensing (shaped)
- Security Services (shaped: endpoint security)
- Voice (shaped)
- Vendors (shaped)
- Collaboration Sites (docs)

## Group 6: Protection

- Backup Jobs (shaped)
- DR Plan (shaped)
- DR Test Log (shaped)

## Group 7: Lifecycle Records

- Onboarding Record (shaped)
- Offboarding Record (shaped)
- Quarterly Reviews (docs)
- Strategy and Roadmap (docs)

## Group 8: Lab

- Sandbox Layouts: experimental asset layouts and draft structures under test. Nothing in the Lab is used in service delivery, and Lab content is excluded from hygiene audits and from client exports.

## Layout rules

1. Group order is fixed across all clients so a technician's muscle memory transfers between organizations.
2. A group renders only when the client has at least one item in it, except At a Glance and Agreements and Exceptions, which always render.
3. Shaped types declare sidebar: true or false and their group in asset_type_definitions.json; this file is the human-readable summary of that data and the two must agree.
4. The MSP's own organization uses the same groups, at larger scale (roughly 1,000 contacts and well over 1,000 documents), plus the internal library tree from the taxonomy.
