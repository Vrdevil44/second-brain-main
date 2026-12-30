// ITDock-aligned MSP IT Documentation Template Standard (56 structured templates across 10 categories).
// Reference taxonomy: https://itdock.io/resources/it-documentation-templates/
// Rules:
// - Synthetic structural templates only; ZERO real secrets or personal data.
// - Credentials/MFA/break-glass templates enforce vault-pointer references ONLY (vault://, op://, bw://).
// - Adaptive onboarding: `defaultOnboard: true` marks core templates auto-created per client environment
//   (cloud / hybrid / on-prem + multiSite); optional templates (`defaultOnboard: false`) can be added
//   per client on demand so every organization has only what fits its real footprint.

export const TEMPLATE_CATEGORIES = [
  { id: "network", label: "Network documentation" },
  { id: "servers", label: "Servers and infrastructure" },
  { id: "network-hardware", label: "Firewalls, switches and wireless" },
  { id: "identity-m365", label: "Microsoft 365 and Active Directory" },
  { id: "assets", label: "IT asset inventory" },
  { id: "backup-dr", label: "Backup and disaster recovery" },
  { id: "credentials-security", label: "Credentials and security" },
  { id: "onboarding-offboarding", label: "Client onboarding and offboarding" },
  { id: "sop-kb", label: "Knowledge base and SOPs" },
  { id: "governance", label: "MSP client documentation and governance" }
];

export const TEMPLATE_CATEGORY_IDS = new Set(TEMPLATE_CATEGORIES.map((c) => c.id));

function tpl(id, title, category, level, domain, conditions, defaultOnboard, sections, bodyTemplate) {
  return {
    templateId: `tpl-${id}`,
    title,
    category,
    level,
    domain,
    conditions,
    defaultOnboard,
    contentSource: "itdock-standard-v1",
    sections,
    bodyTemplate
  };
}

export const ITDOCK_TEMPLATES = [
  // 1. Network documentation (5)
  tpl("net-overview", "Network Documentation Overview", "network", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], true,
    ["Subnets & VLANs", "IP Addressing Plan", "Routing & Gateways", "Topology Notes"],
    "Network baseline for {{orgName}} ({{identityModel}}, sites: {{sites}}). Document subnets, VLANs, and primary gateways."),
  tpl("net-dns", "DNS Documentation", "network", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], true,
    ["External DNS Registrar & Host", "Internal DNS Forwarders", "SPF / DKIM / DMARC Records", "Critical A / CNAME / MX Records"],
    "DNS configuration for {{orgName}}. Verify external registrar, mail auth records (SPF/DKIM/DMARC), and internal DNS."),
  tpl("net-dhcp", "DHCP Documentation", "network", "client-profile", "configurations", ["hybrid", "on-prem"], true,
    ["DHCP Server / Firewall Host", "Scopes & Pools", "Static Reservations", "Lease Duration & Options"],
    "DHCP scopes and reservations for {{orgName}} ({{identityModel}}). Confirm scope utilization and reservations."),
  tpl("net-vpn", "VPN Documentation", "network", "client-profile", "security", ["cloud", "hybrid", "on-prem"], false,
    ["Site-to-Site Tunnels", "Remote Access Client VPN", "Authentication & MFA", "Split-Tunnel & Routing Rules"],
    "VPN tunnels and remote-access policy for {{orgName}}. Store pre-shared keys as vault pointers only."),
  tpl("net-isp", "ISP Circuit Documentation", "network", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], true,
    ["Primary & Failover Carriers", "Account & Circuit IDs", "Static IP Blocks", "Demarc & Escalation Support"],
    "ISP circuits for {{orgName}} (sites: {{sites}}). Confirm carrier escalation contacts and failover test date."),

  // 2. Servers and infrastructure (6)
  tpl("srv-inventory", "Server Documentation", "servers", "client-profile", "configurations", ["hybrid", "on-prem"], true,
    ["Hostname & Role", "OS & Patch Window", "CPU / RAM / Storage", "Dependencies & Maintenance Owner"],
    "Server inventory for {{orgName}} ({{identityModel}}). Verify OS version, patching schedule, and backup coverage."),
  tpl("srv-vmware", "VMware ESXi Documentation", "servers", "client-profile", "configurations", ["hybrid", "on-prem"], false,
    ["Hosts & vCenter", "Datastores & Networking", "Licensing & Support", "Host Backup & Patching"],
    "VMware ESXi host and cluster details for {{orgName}}. Reference management credentials via vault pointers only."),
  tpl("srv-hyperv", "Hyper-V Documentation", "servers", "client-profile", "configurations", ["hybrid", "on-prem"], false,
    ["Hyper-V Hosts & Cluster", "Virtual Switches & Storage", "Guest VM Inventory", "Replication & Checkpoints"],
    "Hyper-V host and guest documentation for {{orgName}}. Confirm host patching and VM backup jobs."),
  tpl("srv-ups", "UPS & Server Room Power", "servers", "client-profile", "configurations", ["hybrid", "on-prem"], false,
    ["UPS Model & Capacity", "Connected Loads", "Battery Replacement Date", "Graceful Shutdown Triggers"],
    "UPS and power protection for {{orgName}} server closet(s). Record battery age and runtime test."),
  tpl("srv-cloud-inv", "Cloud Services Inventory", "servers", "client-profile", "configurations", ["cloud", "hybrid"], true,
    ["SaaS & PaaS Platforms", "Owner & Billing Contact", "SSO / MFA Status", "Data Residency & Offboarding Steps"],
    "Cloud services inventory for {{orgName}} ({{identityModel}}). Confirm SSO/MFA enforcement per platform."),
  tpl("srv-azure-aws", "Azure & AWS Environment Workbook", "servers", "client-profile", "configurations", ["cloud", "hybrid"], false,
    ["Subscriptions / Accounts", "Regions & Resource Groups", "Networking & Peering", "Cost Guardrails & IAM Roles"],
    "Cloud IaaS workbook for {{orgName}}. Document subscriptions, IAM boundaries, and budget alerts."),

  // 3. Firewalls, switches and wireless (5)
  tpl("hw-firewall", "Firewall Documentation", "network-hardware", "client-profile", "security", ["cloud", "hybrid", "on-prem"], true,
    ["Model & Serial", "Firmware & Support Expiry", "WAN / LAN / VLAN Interfaces", "Inbound Rules & Natting", "Config Backup Location"],
    "Primary firewall documentation for {{orgName}} (sites: {{sites}}). Confirm firmware currency and config backup."),
  tpl("hw-switch", "Switch Documentation", "network-hardware", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], false,
    ["Switch Models & Uplinks", "Management VLAN", "PoE Budget", "Port Profiles & Spanning Tree"],
    "Managed switch documentation for {{orgName}}. Record uplinks, VLAN tagging, and PoE load."),
  tpl("hw-wireless", "Wireless Network Documentation", "network-hardware", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], false,
    ["Controller & AP Inventory", "SSIDs (Corp / Guest / IoT)", "Security & VLAN Mapping", "Coverage & Channel Plan"],
    "Wireless SSID and AP layout for {{orgName}}. Confirm guest isolation; store PSKs via vault pointers only."),
  tpl("hw-patch-panel", "Patch Panel & Port-Map", "network-hardware", "client-profile", "configurations", ["hybrid", "on-prem"], false,
    ["Rack Layout", "Patch Panel Numbering", "Switch Port Mapping", "Wall Jack Labels"],
    "Physical patch panel and port mapping for {{orgName}}."),
  tpl("hw-printers", "Printer Fleet Documentation", "network-hardware", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], false,
    ["Device Model & IP", "Print Server / Cloud Print", "Scan-to-Email Config", "Managed Print Vendor"],
    "Printer and scanner fleet inventory for {{orgName}}."),

  // 4. Microsoft 365 and Active Directory (9)
  tpl("id-m365", "Microsoft 365 Documentation", "identity-m365", "client-profile", "microsoft-365", ["cloud", "hybrid"], true,
    ["Tenant ID & Primary Domain", "Licensing Baseline", "Exchange / SharePoint / Teams", "Security Defaults / CA Baseline"],
    "Microsoft 365 documentation for {{orgName}} ({{identityModel}}). Confirm verified domains, licensing, and admin roles."),
  tpl("id-m365-tenant", "M365 Tenant Workbook", "identity-m365", "client-profile", "microsoft-365", ["cloud", "hybrid"], false,
    ["Verified Domains", "Connectors & Mail Flow", "Retention & Archiving", "Partner GDAP / Admin Relationships"],
    "Detailed M365 tenant workbook for {{orgName}}. Verify GDAP roles and mail flow rules."),
  tpl("id-ad", "Active Directory Documentation", "identity-m365", "client-profile", "configurations", ["hybrid", "on-prem"], true,
    ["Forest & Domain Functional Level", "Domain Controllers & FSMO Roles", "OU Structure", "AD Connect Sync (if Hybrid)"],
    "Active Directory documentation for {{orgName}} ({{identityModel}}). Confirm FSMO holders, OU layout, and replication health."),
  tpl("id-gpo", "Group Policy Documentation", "identity-m365", "client-profile", "security", ["hybrid", "on-prem"], false,
    ["Core Security GPOs", "Drive / Printer / App GPOs", "Linked OUs & Filters", "Change Control Notes"],
    "Active Directory Group Policy baseline for {{orgName}}."),
  tpl("id-entra", "Microsoft Entra ID Documentation", "identity-m365", "client-profile", "microsoft-365", ["cloud", "hybrid"], true,
    ["Identity Sync Model", "App Registrations & Enterprise Apps", "Named Locations", "PIM & Admin Roles"],
    "Microsoft Entra ID configuration for {{orgName}} ({{identityModel}}). Verify admin role assignments and app consents."),
  tpl("id-ca", "Conditional Access Policy", "identity-m365", "client-profile", "mfa", ["cloud", "hybrid"], true,
    ["MFA Enforcement Policies", "Legacy Auth Block", "Geo / Device Compliance Rules", "Break-Glass Exclusions"],
    "Conditional Access baseline for {{orgName}}. Verify legacy auth block and break-glass exclusions."),
  tpl("id-intune", "Microsoft Intune Documentation", "identity-m365", "client-profile", "configurations", ["cloud", "hybrid"], false,
    ["Enrollment & Autopilot Profiles", "Compliance Policies", "Configuration & BitLocker Profiles", "Managed App List"],
    "Microsoft Intune endpoint management profile for {{orgName}}."),
  tpl("id-shared-mailbox", "M365 Shared Mailbox Documentation", "identity-m365", "user-profile", "microsoft-365", ["cloud", "hybrid"], false,
    ["Shared Mailbox Address", "Full Access / Send-As Members", "Auto-Mapping & Retention", "Business Owner"],
    "Shared mailbox ownership and membership matrix for {{orgName}}."),
  tpl("id-breakglass", "Break-Glass Account Documentation", "identity-m365", "client-profile", "passwords", ["cloud", "hybrid"], true,
    ["Break-Glass Account UPN(s)", "Vault Pointer Reference (NO plaintext)", "FIDO2 / MFA Method", "Alerting & Quarterly Test Log"],
    "Break-glass emergency access plan for {{orgName}}. Reference vault pointer only (vault://...); never store raw credentials."),

  // 5. IT asset inventory (2)
  tpl("asset-inventory", "IT Asset Inventory Workbook", "assets", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], true,
    ["Workstations & Laptops", "Servers & Network Gear", "Warranty & Lifecycle Dates", "RMM / Asset Tag Mapping"],
    "Hardware asset inventory for {{orgName}} (~{{userCount}} users). Confirm RMM coverage and lifecycle dates."),
  tpl("asset-licenses", "Software License Tracker", "assets", "client-profile", "documents", ["cloud", "hybrid", "on-prem"], false,
    ["Software / SaaS Title", "Seat Count & Renewal Date", "Vendor & Billing Owner", "True-Up / Offboarding Notes"],
    "Software license and renewal tracker for {{orgName}}."),

  // 6. Backup and disaster recovery (3)
  tpl("bdr-backup", "Backup Documentation Workbook", "backup-dr", "client-profile", "security", ["cloud", "hybrid", "on-prem"], true,
    ["Backup Platform & Targets", "Protected Workloads", "Retention & Immutability", "Last Verified Restore Test"],
    "Backup documentation for {{orgName}} (Platform: {{backupPlatform}}). Verify immutability and last restore drill date."),
  tpl("bdr-dr", "Disaster Recovery Workbook", "backup-dr", "client-profile", "security", ["cloud", "hybrid", "on-prem"], true,
    ["RTO / RPO Targets", "Recovery Priority Order", "Failover Runbook", "Vendor & Leadership Escalation"],
    "Disaster recovery plan for {{orgName}}. Confirm RTO/RPO targets and failover steps."),
  tpl("bdr-bia", "IT Business Impact Analysis", "backup-dr", "client-profile", "documents", ["cloud", "hybrid", "on-prem"], false,
    ["Critical Business Processes", "Supporting IT Systems", "Maximum Tolerable Downtime", "Manual Workarounds"],
    "Business impact analysis for {{orgName}}."),

  // 7. Credentials and security (8 — ALL vault-pointer only!)
  tpl("sec-vault-index", "Client Password Vault Index", "credentials-security", "client-profile", "passwords", ["cloud", "hybrid", "on-prem"], true,
    ["Vault Provider & Collection", "Vault Pointer Conventions (vault://)", "Rotation Cadence", "Access Scope"],
    "Vault pointer index for {{orgName}}. Store vault references only — NEVER plaintext passwords or keys."),
  tpl("sec-pw-policy", "Password Documentation Policy", "credentials-security", "guide", "passwords", ["cloud", "hybrid", "on-prem"], false,
    ["Vault-Only Rule", "Rotation & Complexity Standards", "Shared Credential Handling", "Revocation on Tech Exit"],
    "Password hygiene and vault-pointer policy for {{orgName}}."),
  tpl("sec-svc-accounts", "Service Account Inventory", "credentials-security", "client-profile", "passwords", ["hybrid", "on-prem", "cloud"], false,
    ["Account Name & Purpose", "Dependent Services", "Vault Pointer", "Rotation & Monitoring"],
    "Service account inventory for {{orgName}}. Link every credential strictly via vault pointer."),
  tpl("sec-priv-accounts", "Privileged Account Inventory", "credentials-security", "client-profile", "passwords", ["cloud", "hybrid", "on-prem"], true,
    ["Admin Role & Account", "MFA / PIM Requirement", "Vault Pointer", "Last Access Review"],
    "Privileged admin account inventory for {{orgName}}. Confirm MFA enforcement and quarterly review."),
  tpl("sec-mfa", "MFA Documentation", "credentials-security", "client-profile", "mfa", ["cloud", "hybrid", "on-prem"], true,
    ["MFA Provider & Scope", "Allowed Methods (Authenticator / FIDO2)", "Enrollment & Reset Verification", "Exclusions & Risk Sign-Off"],
    "MFA configuration for {{orgName}} (Provider: {{mfaProvider}}). Confirm enforcement scope and identity-verification reset rules."),
  tpl("sec-sso", "SSO Documentation", "credentials-security", "client-profile", "mfa", ["cloud", "hybrid"], false,
    ["Identity Provider (IdP)", "Integrated SaaS Apps", "SAML / OIDC Cert Expiry", "Provisioning (SCIM)"],
    "SSO app federation and certificate expiry tracker for {{orgName}}."),
  tpl("sec-cyber", "Cybersecurity Documentation", "credentials-security", "client-profile", "security", ["cloud", "hybrid", "on-prem"], true,
    ["EDR / MDR & SIEM", "Email Filtering & DNS Security", "Vulnerability Scanning & Patching", "Compliance & Cyber-Insurance Controls"],
    "Cybersecurity stack and posture for {{orgName}}. Verify EDR coverage, email security, and compliance requirements."),
  tpl("sec-domains-ssl", "Domains & SSL Certificate Inventory", "credentials-security", "client-profile", "security", ["cloud", "hybrid", "on-prem"], false,
    ["Domain Name & Registrar", "Auto-Renew & Lock Status", "SSL Certificates & Expiry", "Renewal Owner"],
    "Domain registrar and SSL certificate expiry inventory for {{orgName}}."),

  // 8. Client onboarding and offboarding (4)
  tpl("onb-user-create", "User Onboarding & Creation Guide", "onboarding-offboarding", "guide", "operations", ["cloud", "hybrid", "on-prem"], true,
    ["Request & Manager Approval", "Identity Creation (Cloud / Hybrid / On-Prem)", "Licensing, Groups & Shared Mailboxes", "MFA & Device Provisioning", "First-Day Verification"],
    "User creation guide for {{orgName}} (Identity: {{identityModel}}). Follow conditional steps for {{identityModel}} provisioning, licensing, and MFA."),
  tpl("onb-user-offboard", "User Offboarding Guide", "onboarding-offboarding", "guide", "security", ["cloud", "hybrid", "on-prem"], true,
    ["Authorization & Timing", "Revoke Sessions & Block Sign-In", "Convert Mailbox / Archive Data", "Reclaim Licenses & Hardware", "Audit Sign-Off"],
    "User offboarding checklist for {{orgName}} ({{identityModel}}). Revoke sessions immediately and document data retention."),
  tpl("onb-client-overview", "Client Environment Overview", "onboarding-offboarding", "client-profile", "documents", ["cloud", "hybrid", "on-prem"], true,
    ["Company & Sites", "Identity & Stack Summary", "Key Stakeholders & Approvers", "SLA & Support Hours"],
    "Environment overview for {{orgName}} ({{identityModel}}, ~{{userCount}} users, sites: {{sites}})."),
  tpl("onb-handoff", "Client Documentation Handoff Workbook", "onboarding-offboarding", "client-profile", "documents", ["cloud", "hybrid", "on-prem"], false,
    ["Completed Baseline Checklist", "Open Risks & Exceptions", "Service Desk Readiness Sign-Off", "Transition Notes"],
    "Onboarding-to-operations handoff checklist for {{orgName}}."),

  // 9. Knowledge base and SOPs (8)
  tpl("sop-standard", "IT SOP Template", "sop-kb", "guide", "operations", ["cloud", "hybrid", "on-prem"], false,
    ["Purpose & Scope", "Prerequisites & Access", "Step-by-Step Procedure", "Verification & Rollback"],
    "Standard operating procedure template for {{orgName}}."),
  tpl("sop-kb-article", "Knowledge Base Article Template", "sop-kb", "guide", "documents", ["cloud", "hybrid", "on-prem"], false,
    ["Symptoms / Context", "Root Cause", "Resolution Steps", "Related Articles"],
    "Reusable knowledge base article template for {{orgName}}."),
  tpl("sop-troubleshooting", "Troubleshooting Guide", "sop-kb", "guide", "operations", ["cloud", "hybrid", "on-prem"], false,
    ["Triage Checks", "Diagnostic Commands", "Known Fixes", "Escalation Criteria"],
    "Troubleshooting guide for {{orgName}}."),
  tpl("sop-incident", "Incident Report Template", "sop-kb", "guide", "operations", ["cloud", "hybrid", "on-prem"], false,
    ["Incident Summary & Severity", "Timeline", "Impact & Containment", "Resolution & Follow-Up"],
    "Incident report template for {{orgName}}."),
  tpl("sop-pir", "Post-Incident Review (RCA)", "sop-kb", "guide", "governance", ["cloud", "hybrid", "on-prem"], false,
    ["What Happened", "Root Cause Analysis", "What Went Well / Gaps", "Preventive Action Items"],
    "Post-incident root cause analysis template for {{orgName}}."),
  tpl("sop-escalation", "IT Escalation Procedure", "sop-kb", "guide", "operations", ["cloud", "hybrid", "on-prem"], true,
    ["Tier 1 / Tier 2 / Tier 3 Matrix", "After-Hours On-Call", "Vendor Escalation Contacts", "Client Executive Notification"],
    "Escalation matrix and SLA routing for {{orgName}}."),
  tpl("sop-noc", "MSP NOC Operations Runbook", "sop-kb", "guide", "operations", ["cloud", "hybrid", "on-prem"], false,
    ["Monitoring Alerts & Thresholds", "Automated Remediation", "Patch & Backup Checks", "Shift Handover"],
    "NOC operations runbook for {{orgName}}."),
  tpl("sop-pw-reset", "Password Reset SOP", "sop-kb", "guide", "security", ["cloud", "hybrid", "on-prem"], true,
    ["Caller Identity Verification (Mandatory)", "Reset Procedure (Cloud / Hybrid / On-Prem)", "MFA Re-Registration", "Ticket & Audit Logging"],
    "Password reset SOP for {{orgName}} ({{identityModel}}). Always verify caller identity out-of-band before resetting."),

  // 10. MSP client documentation and governance (6)
  tpl("gov-standards", "MSP Documentation Standards", "governance", "guide", "documents", ["cloud", "hybrid", "on-prem"], false,
    ["Naming Conventions", "Freshness SLA Windows", "Vault-Pointer Rules", "Quarterly Hygiene Audit"],
    "Documentation governance and freshness standards for {{orgName}}."),
  tpl("gov-qbr", "QBR Client Technology Review", "governance", "client-profile", "documents", ["cloud", "hybrid", "on-prem"], false,
    ["Executive Health Summary", "Security & Backup Score", "Lifecycle & Budget Roadmap", "Open Risks & Approvals"],
    "Quarterly business review deck/notes for {{orgName}}."),
  tpl("gov-site", "Physical Site Documentation", "governance", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], true,
    ["Site Address & Hours", "Server Closet / Access Instructions", "ISP Demarc & Power", "Local On-Site Contact"],
    "Physical site documentation for {{orgName}} (sites: {{sites}})."),
  tpl("gov-multisite", "Multi-Site Documentation Workbook", "governance", "client-profile", "configurations", ["cloud", "hybrid", "on-prem"], false,
    ["Site Matrix", "Inter-Site Connectivity / SD-WAN", "Per-Site Local Contacts", "Failover Dependencies"],
    "Multi-site matrix for {{orgName}} (sites: {{sites}})."),
  tpl("gov-raci", "Shared Cybersecurity Responsibility Matrix", "governance", "client-profile", "security", ["cloud", "hybrid", "on-prem"], false,
    ["MSP Responsibilities", "Client Responsibilities", "Third-Party Vendor Boundaries", "Annual Sign-Off"],
    "Shared cybersecurity responsibility matrix for {{orgName}}."),
  tpl("gov-vendor-risk", "Vendor Risk Assessment Questionnaire", "governance", "client-profile", "security", ["cloud", "hybrid", "on-prem"], false,
    ["Vendor & Data Classification", "SOC 2 / Compliance Evidence", "Access & Breach Notification Terms", "Review Status"],
    "Vendor risk assessment record for {{orgName}}.")
];

// Normalize domain for any template that referenced "governance" -> "documents"
for (const t of ITDOCK_TEMPLATES) {
  if (t.domain === "governance") t.domain = "documents";
}
