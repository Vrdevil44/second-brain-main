#!/usr/bin/env python3
"""Generate Phase 4 structured per-client records into clients/import/.

Seeded and reproducible. Seed: 20261123 (stream label "20261123-phase4", the
same fixed seed as Phase 3 with a phase-specific stream). As-of date for all
timelines: 2026-11-23.

Clients are processed in scripted batches of 10. After each batch the full
cumulative dataset is validated (foreign keys, uniqueness of domains,
hostnames and IPs within a client, subnet overlap within a client, date
coherence against the as-of date, license plausibility, and the spec section 8
count ranges) and a batch line is appended to build_log.md.

Deliberate documentation debt is planted in exactly 10 clients (10 percent)
from a fixed plan computed before generation, and every planted issue is
recorded in qa/seeded_issues.csv. The records themselves never mention the
planting; they only show the data a real audit would find.

Dedicated tracker files (domains, certificates, vendors, licensing, rfcs,
known_issues, backups) carry the same records as the matching
flexible_assets_<type>.csv files, with the same asset IDs, in the flat shape
an import tool expects per record family.
"""
import csv
import json
import os
import random
import re
from datetime import date, timedelta
from ipaddress import ip_network

SEED = 20261123
AS_OF = date(2026, 11, 23)
rng = random.Random(f"{SEED}-phase4")
plan_rng = random.Random(SEED)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMPORT_DIR = os.path.join(ROOT, "clients", "import")
QA_DIR = os.path.join(ROOT, "qa")
BUILD_LOG = os.path.join(ROOT, "build_log.md")

# ---------------------------------------------------------------- stacks
# One entry per archetype, drawn from stacks/archetypes.md.
STACKS = {
    "ARCH-01": dict(rmm="NinjaOne", backup="Cove", saas_backup="Dropsuite",
                    edr="SentinelOne", mdr="SentinelOne MDR", firewall="Fortinet",
                    switching="UniFi", wifi="UniFi", identity="Entra ID", mfa_tool="Duo",
                    email_sec="Defender for Office 365", training="KnowBe4",
                    monitoring="Auvik", scanner="Nessus",
                    endpoint_mgmt="Intune with Autopilot", hypervisor="Hyper-V",
                    email_platform="Microsoft 365", directory="Hybrid AD and Entra ID"),
    "ARCH-02": dict(rmm="Datto RMM", backup="Datto BCDR", saas_backup="Keepit",
                    edr="CrowdStrike", mdr="CrowdStrike Falcon Complete", firewall="SonicWall",
                    switching="Meraki", wifi="Meraki", identity="Entra ID", mfa_tool="Duo",
                    email_sec="Mimecast", training="KnowBe4",
                    monitoring="Auvik", scanner="ConnectSecure",
                    endpoint_mgmt="Intune with Autopilot", hypervisor="VMware",
                    email_platform="Microsoft 365", directory="Hybrid AD and Entra ID"),
    "ARCH-03": dict(rmm="Syncro", backup="Axcient", saas_backup="Dropsuite",
                    edr="Huntress", mdr="Huntress", firewall="UniFi gateway",
                    switching="UniFi", wifi="UniFi", identity="JumpCloud", mfa_tool="JumpCloud",
                    email_sec="IronScales", training="KnowBe4",
                    monitoring="PRTG", scanner="",
                    endpoint_mgmt="JumpCloud", hypervisor="Proxmox",
                    email_platform="Microsoft 365", directory="JumpCloud"),
    "ARCH-04": dict(rmm="N-central", backup="Veeam", saas_backup="Keepit",
                    edr="CrowdStrike", mdr="CrowdStrike Falcon Complete", firewall="Palo Alto",
                    switching="Aruba", wifi="Aruba", identity="Okta", mfa_tool="Duo",
                    email_sec="Proofpoint Essentials", training="Hoxhunt",
                    monitoring="LogicMonitor", scanner="Qualys",
                    endpoint_mgmt="Intune with Autopilot", hypervisor="VMware",
                    email_platform="Microsoft 365", directory="Okta sourced"),
    "ARCH-05": dict(rmm="Level", backup="Acronis", saas_backup="Dropsuite",
                    edr="Sophos", mdr="Sophos MDR", firewall="Meraki",
                    switching="Meraki", wifi="Meraki", identity="JumpCloud", mfa_tool="JumpCloud",
                    email_sec="Mimecast", training="Hoxhunt",
                    monitoring="Auvik", scanner="ConnectSecure",
                    endpoint_mgmt="Jamf with Intune", hypervisor="None",
                    email_platform="Google Workspace", directory="JumpCloud"),
    "ARCH-06": dict(rmm="N-central", backup="Veeam", saas_backup="Cove",
                    edr="WatchGuard EPDR", mdr="WatchGuard MDR", firewall="WatchGuard",
                    switching="Aruba", wifi="Aruba", identity="Entra ID", mfa_tool="AuthPoint",
                    email_sec="Defender for Office 365", training="KnowBe4",
                    monitoring="PRTG", scanner="Nessus",
                    endpoint_mgmt="Intune with Autopilot", hypervisor="Hyper-V",
                    email_platform="Microsoft 365", directory="Hybrid AD and Entra ID"),
    "ARCH-07": dict(rmm="Atera", backup="Cove", saas_backup="Keepit",
                    edr="Defender for Business", mdr="Huntress", firewall="SonicWall",
                    switching="UniFi", wifi="UniFi", identity="Entra ID", mfa_tool="Entra ID",
                    email_sec="IronScales", training="Hoxhunt",
                    monitoring="ConnectSecure", scanner="",
                    endpoint_mgmt="Intune with Autopilot", hypervisor="Proxmox",
                    email_platform="Microsoft 365", directory="Entra ID only"),
    "ARCH-08": dict(rmm="ConnectWise Automate", backup="Acronis", saas_backup="",
                    edr="Sophos", mdr="Sophos MDR", firewall="SonicWall",
                    switching="Cisco", wifi="Cisco", identity="Active Directory", mfa_tool="Duo",
                    email_sec="Proofpoint Essentials", training="",
                    monitoring="PRTG", scanner="",
                    endpoint_mgmt="Group policy only", hypervisor="VMware",
                    email_platform="Microsoft 365", directory="Active Directory"),
}

FW_MODELS = {
    "Fortinet": ["FortiGate 40F", "FortiGate 60F", "FortiGate 100F", "FortiGate 200F"],
    "SonicWall": ["TZ270", "TZ370", "TZ470", "NSa 2700"],
    "UniFi gateway": ["UniFi Dream Machine Pro", "UniFi UXG Pro"],
    "Palo Alto": ["PA-440", "PA-460", "PA-850"],
    "Meraki": ["Meraki MX67", "Meraki MX85", "Meraki MX95"],
    "WatchGuard": ["Firebox T45", "Firebox T85", "Firebox M290"],
}
SWITCH_MODELS = {
    "UniFi": ["UniFi USW-24-PoE", "UniFi USW-48-PoE", "UniFi USW-Pro-24"],
    "Meraki": ["Meraki MS120-24P", "Meraki MS225-48LP"],
    "Aruba": ["Aruba CX 6000 24G PoE", "Aruba CX 6100 48G PoE"],
    "Cisco": ["Cisco Catalyst 9200L-24P", "Cisco SG350-28P"],
}
AP_MODELS = {
    "UniFi": ["UniFi U6 Pro", "UniFi U6 Enterprise"],
    "Meraki": ["Meraki MR36", "Meraki MR46"],
    "Aruba": ["Aruba AP-515", "Aruba AP-635"],
    "Cisco": ["Cisco Catalyst 9130AX", "Cisco Aironet 2802 (legacy)"],
}
SERVER_MAKES = ["Dell PowerEdge R450", "Dell PowerEdge R750", "HPE ProLiant DL360 Gen10",
                "HPE ProLiant DL380 Gen10", "Lenovo ThinkSystem SR650"]
WS_MAKES = ["Dell OptiPlex 7010", "Dell Latitude 5540", "Lenovo ThinkCentre M90t",
            "Lenovo ThinkPad T14", "HP EliteDesk 800 G9", "HP EliteBook 840 G10"]
WS_MAKES_MAC = ["Apple MacBook Pro 14", "Apple MacBook Air M3", "Apple iMac 24"]
PRINTER_MAKES = ["Brother MFC-L3770CDW", "HP Color LaserJet Pro M479", "Canon imageRUNNER ADVANCE DX",
                 "Ricoh IM C3000", "Xerox VersaLink C415", "Brother HL-L8360CDW"]
UPS_MAKES = ["APC Smart-UPS 1500", "APC Smart-UPS 2200", "Eaton 5PX 1500", "CyberPower PR1500LCD"]
SERVER_ROLES = ["Domain Controller", "File Server", "Remote Desktop Session Host",
                "Database Server", "Line of Business Application Server", "Print Server",
                "Backup Proxy", "Web Application Server"]
SERVER_OS = {"Hyper-V": "Windows Server 2022", "VMware": "Windows Server 2022",
             "Proxmox": "Windows Server 2019", "None": "Cloud VM (Linux)"}

# ---------------------------------------------------------------- name pools
FIRST_NAMES = [
    "Amara", "Liam", "Sofia", "Noah", "Priya", "Mateo", "Ingrid", "Kenji", "Fatima",
    "Oscar", "Lena", "Ravi", "Marta", "Tunde", "Elif", "Marcus", "Anya", "Diego",
    "Hana", "Victor", "Nadia", "Ellis", "Ruth", "Samir", "Grete", "Paul", "Ines",
    "Tomas", "Wren", "Yusuf", "Clara", "Devon", "Mira", "Anders", "Lucia", "Omar",
    "Petra", "Silas", "Tara", "Henrik", "Alba", "Ruben", "Selin", "Gavin", "Noor",
    "Felix", "Amelie", "Rohan", "Katya", "Emeka", "Lotte", "Hugo", "Sana", "Bruno",
    "Iris", "Kofi", "Maren", "Dario", "Leena", "Sten", "Aiko", "Ramon", "Vera",
    "Nils", "Asha", "Casper", "Dalia", "Emil", "Farah", "Gustav", "Hilde", "Ivan",
    "Jana", "Kiran", "Livia", "Moses", "Nina", "Oren", "Paloma", "Rhea", "Stefan",
    "Talia", "Umar", "Violeta", "Wendell", "Ximena", "Yara", "Zoltan", "Beatrice",
    "Callum", "Delia", "Ernesto", "Freya", "Goran", "Helena", "Idris", "Josefine",
    "Kasper", "Lorena", "Milan", "Nadia", "Osman", "Renata",
]
LAST_NAMES = [
    "Nguyen", "Patel", "Singh", "Garcia", "Kim", "Novak", "Rossi", "Ahmed",
    "Tremblay", "Kowalski", "Haddad", "Lindqvist", "Santos", "Fischer", "Roy",
    "Chen", "Murphy", "Ivanova", "Osei", "Bergstrom", "Costa", "Wiebe", "Friesen",
    "MacLeod", "Peters", "Johansson", "Ali", "Braun", "Serra", "Lindgren", "Vargas",
    "Onyema", "Kaur", "Dhillon", "Fournier", "Okafor", "Tanabe", "Sorensen",
    "Whitfield", "Bello", "Petrakis", "Marchetti", "Ramanathan", "Gill", "Becker",
    "Fernandez", "Nakamura", "Mehta", "Holloway", "Brandt", "Kessler", "Moreau",
    "Ashford", "Callahan", "Dunmore", "Ellery", "Fairbanks", "Granton", "Halloway",
    "Ingram", "Jardine", "Kestrel", "Larkspur", "Millward", "Norcross", "Ostler",
    "Pemberton", "Quill", "Ravensworth", "Selborne", "Thistledown", "Underhill",
    "Vantage", "Wexford", "Yardley", "Zephyr", "Almeida", "Barros", "Cardoso",
    "Duarte", "Esteves", "Fonseca", "Gomes", "Henriques", "Ignacio", "Jordao",
]
ROLES = ["Owner", "Managing Partner", "Office Manager", "Operations Manager",
         "IT Contact", "Finance Manager", "Facilities Lead", "Department Manager",
         "Executive Assistant", "Reception Lead", "Practice Manager", "Project Coordinator",
         "HR Manager", "Bookkeeper", "Clinical Lead", "Store Manager", "Warehouse Lead",
         "Principal", "Administrator", "General Manager"]
STREETS = ["Willow Bend Drive", "Harbourlight Avenue", "Cedar Mill Road", "Junction Street",
           "Foundry Way", "Meadowbrook Crescent", "Ironbridge Lane", "Summit Ridge Drive",
           "Orchard Gate Road", "Beacon Hill Court", "Fernhollow Boulevard", "Granite Falls Way",
           "Lakeside Terrace", "Millrace Street", "Northgate Parkway", "Quarry Line Road",
           "Rivermouth Avenue", "Stonehaven Drive", "Timberline Court", "Union Landing Road"]
REGION_CITIES = {
    "Metro Vancouver, BC": [("Burnaby", "BC", "604"), ("Vancouver", "BC", "604"),
                            ("Surrey", "BC", "778"), ("Richmond", "BC", "604"),
                            ("Langley", "BC", "778"), ("Coquitlam", "BC", "604")],
    "Fraser Valley, BC": [("Abbotsford", "BC", "604"), ("Chilliwack", "BC", "604"),
                          ("Langley", "BC", "778"), ("Mission", "BC", "604")],
    "Okanagan, BC": [("Kelowna", "BC", "778"), ("Penticton", "BC", "778"),
                     ("Vernon", "BC", "778"), ("West Kelowna", "BC", "778")],
    "Calgary, AB": [("Calgary", "AB", "403"), ("Airdrie", "AB", "403"),
                    ("Okotoks", "AB", "403")],
    "Seattle, WA": [("Seattle", "WA", "206"), ("Bellevue", "WA", "425"),
                    ("Tacoma", "WA", "253"), ("Redmond", "WA", "425")],
    "Portland, OR": [("Portland", "OR", "503"), ("Beaverton", "OR", "503"),
                     ("Lake Oswego", "OR", "503")],
}
LOCATION_TYPES = {
    "Healthcare and dental": ["Clinic", "Clinic", "Head Office"],
    "Retail and hospitality": ["Store", "Store", "Head Office", "Seasonal Store"],
    "Manufacturing and distribution": ["Plant", "Warehouse", "Head Office", "Depot"],
    "Construction and trades": ["Head Office", "Yard", "Depot", "Branch Office"],
    "Education and childcare": ["Campus", "Centre", "Head Office"],
}
DEFAULT_LOCATION_TYPES = ["Head Office", "Branch Office", "Branch Office", "Satellite Office"]
ISPS = ["NorthSpan Communications", "FraserLink Telecom", "Cascade Broadband",
        "Okanagan Fibre Co", "Harbour City Networks", "Summit Reach Internet"]
ALARM_COMPANIES = ["NorthGuard Alarm Services", "BeaconWatch Security", "Harbourline Alarms"]
REGISTRARS = ["Cloudflare Registrar", "Porkbun", "Namecheap", "Google Domains successor (Squarespace)"]
CERT_ISSUERS = ["Let's Encrypt", "DigiCert", "Sectigo", "ZeroSSL"]
LOB_APPS = {
    "Professional services": [("Project Accounting Suite", "Deltek"), ("Client Portal Pro", "Karbon")],
    "Construction and trades": [("Field Estimating Platform", "Procore"), ("Job Costing Ledger", "Jonas Construction")],
    "Healthcare and dental": [("Practice Management System", "Dentrix"), ("Imaging Suite", "Dexis")],
    "Manufacturing and distribution": [("ERP Core", "Syspro"), ("Warehouse Manager", "Fishbowl")],
    "Legal": [("Practice Management System", "Clio"), ("Document Automation", "NetDocuments")],
    "Accounting and finance": [("Tax Preparation Suite", "CCH Axcess"), ("Client Accounting Ledger", "CaseWare")],
    "Nonprofit": [("Donor Management System", "Bloomerang"), ("Program Tracking Database", "Sumac")],
    "Retail and hospitality": [("Point of Sale Platform", "Lightspeed"), ("Reservations Manager", "OpenTable")],
    "Real estate and property management": [("Property Management Suite", "Yardi"), ("Leasing CRM", "AppFolio")],
    "Engineering and architecture": [("CAD Production Suite", "Autodesk"), ("Model Review Tool", "Bluebeam")],
    "Tech and agency": [("Design Production Suite", "Adobe"), ("Project Tracker", "Monday.com")],
    "Education and childcare": [("Student Information System", "PowerSchool"), ("Parent Engagement App", "HiMama")],
}
GENERAL_APPS = ["Adobe Acrobat Pro", "Zoom", "Slack", "DocuSign", "Dropbox",
                "Canva", "LastPass Business", "1Password Business", "Webex"]
CHANGE_TYPES = ["Patch", "Configuration", "Hardware", "Software Install", "Security",
                "Backup", "Network", "User Access"]
CHANGE_ACTIONS = [
    ("Patch", "Applied monthly cumulative update to"),
    ("Patch", "Updated firmware on"),
    ("Configuration", "Adjusted policy settings on"),
    ("Configuration", "Rebuilt DHCP scope on"),
    ("Hardware", "Replaced failed drive in"),
    ("Hardware", "Installed additional memory in"),
    ("Hardware", "Swapped access point"),
    ("Software Install", "Deployed line of business update to"),
    ("Software Install", "Installed new workstation image on"),
    ("Security", "Rotated administrative credentials for"),
    ("Security", "Tightened conditional access rule covering"),
    ("Backup", "Rebuilt backup job protecting"),
    ("Backup", "Verified restore point for"),
    ("Network", "Reconfigured VLAN trunk on"),
    ("Network", "Renewed WAN circuit contract for"),
    ("User Access", "Provisioned accounts for new starters at"),
    ("User Access", "Disabled accounts for leavers at"),
]
PASSWORD_CATEGORIES = [
    ("Firewall admin", "admin"), ("Server local admin", "administrator"),
    ("Directory admin", "aldercrest-admin"), ("Backup console", "svc-backup"),
    ("Break glass account", "breakglass"), ("Wi-Fi PSK", "wireless"),
    ("Printer admin", "admin"), ("UPS network card", "admin"),
    ("Domain registrar", "it-admin"), ("DNS host", "it-admin"),
    ("Email tenant admin", "it-admin"), ("VPN gateway", "admin"),
    ("Switch admin", "admin"), ("NAS admin", "admin"),
    ("Cloud tenant admin", "it-admin"), ("EDR console", "it-admin"),
    ("RMM console", "it-admin"), ("LOB application admin", "app-admin"),
    ("Alarm panel", "facilities"), ("Door controller", "facilities"),
]
QUIRKS = [
    "The server cabinet shares a room with the mop sink; keep the door closed.",
    "The owner answers the main line personally on Saturday mornings.",
    "Parking is behind the building; the front lot is client parking only.",
    "The alarm panel is inside the supply closet, not by the door.",
    "A very friendly office dog greets visitors at reception.",
    "The landlord controls the rooftop unit; HVAC calls go through the property manager.",
    "Board meetings run on the last Thursday; the office is closed to vendors that day.",
    "The warehouse forklift charges beside the network rack; mind the cable runs.",
    "Staff kitchen doubles as the training room on Tuesdays.",
    "The front door sticks in cold weather; lift while pulling.",
    "Deliveries go to the side door; the front is clients only.",
    "The building elevator is out of service on the first Monday each month.",
]

# ---------------------------------------------------------------- helpers
def daterange(a, b):
    """Random date between two dates, inclusive."""
    return a + timedelta(days=rng.randint(0, max(0, (b - a).days)))


def days_ago(lo, hi):
    return AS_OF - timedelta(days=rng.randint(lo, hi))


def days_ahead(lo, hi):
    return AS_OF + timedelta(days=rng.randint(lo, hi))


def phone(area):
    return f"+1 {area}-555-01{rng.randint(0, 99):02d}"


def slugify(text):
    return re.sub(r"[^a-z0-9]+", "", text.lower())


def money_bool(p=0.5):
    return "Yes" if rng.random() < p else "No"


class IdGen:
    def __init__(self, prefix, width):
        self.prefix, self.width, self.n = prefix, width, 0

    def next(self):
        self.n += 1
        return f"{self.prefix}-{self.n:0{self.width}d}"


LOC_IDS = IdGen("LOC", 4)
CON_IDS = IdGen("CON", 5)
CFG_IDS = IdGen("CFG", 5)
AST_IDS = IdGen("FA", 6)
CHG_IDS = IdGen("CHG", 5)
PWD_IDS = IdGen("PWD", 5)

# ---------------------------------------------------------------- seeded plan
# Exactly 10 clients (10 percent) carry planted documentation debt, 10 issues,
# two of each type except one undocumented switch and one license shortfall
# pair counted below. The plan is computed before any records are generated.
ISSUE_TYPES = ["expiring_ssl_certificate", "expiring_ssl_certificate",
               "missed_restore_test", "missed_restore_test",
               "open_standards_exception", "open_standards_exception",
               "stale_contact", "stale_contact",
               "undocumented_switch", "license_shortfall"]


def compute_seeded_plan(clients):
    by_id = {c["client_id"]: c for c in clients}
    eligible = {
        "expiring_ssl_certificate": [c for c in clients if int(c["user_count"]) >= 5],
        "missed_restore_test": [c for c in clients if c["service_tier"] in ("Tier 2", "Tier 3", "Tier 4")],
        "open_standards_exception": list(clients),
        "stale_contact": [c for c in clients if int(c["user_count"]) >= 10],
        "undocumented_switch": [c for c in clients if int(c["user_count"]) >= 25],
        "license_shortfall": [c for c in clients if int(c["user_count"]) >= 10],
    }
    chosen, plan = set(), {}
    for itype in ISSUE_TYPES:
        pool = [c for c in eligible[itype] if c["client_id"] not in chosen]
        pick = plan_rng.choice(pool)
        chosen.add(pick["client_id"])
        plan.setdefault(pick["client_id"], []).append(itype)
    return plan


# ---------------------------------------------------------------- client context
class ClientCtx:
    """All per-client generated state, shared by the record builders."""

    def __init__(self, client, seeded_types):
        self.c = client
        self.cid = client["client_id"]
        self.num = int(self.cid.split("-")[1])
        self.users = int(client["user_count"])
        self.devices = int(client["device_count"])
        self.sites = int(client["site_count"])
        self.tier = client["service_tier"]
        self.status = client["status"]
        self.arch = client["stack_archetype"]
        self.stack = STACKS[self.arch]
        self.seeded = set(seeded_types)
        self.slug = slugify(client["display_name"])[:24] or f"client{self.num:03d}"
        self.domain = f"{self.slug}.example"
        self.contract_start = date.fromisoformat(client["contract_start_date"])
        self.used_ips = set()          # per client, full IP strings
        self.hostnames = set()
        self.locations = []            # dicts with location row + site index + users
        self.contacts = []
        self.configs = []
        self.assets = {}               # slug -> list of row dicts
        self.changes = []
        self.passwords = []
        self.primary_contact = None
        self.escalation_names = []
        self.backup_asset_names = {}   # protected system key -> asset name
        self.license_assets = {}       # product -> asset row
        self.site_users = []

    # ---- network allocation: 10.<client>.<site*16+vlan>.0/24, never reused
    def subnet(self, site_idx, vlan):
        return f"10.{self.num}.{site_idx * 16 + vlan}.0/24"

    def alloc_ip(self, site_idx, vlan, host):
        ip = f"10.{self.num}.{site_idx * 16 + vlan}.{host}"
        assert ip not in self.used_ips, f"IP collision {ip} in {self.cid}"
        self.used_ips.add(ip)
        return ip

    def hostname(self, base):
        name, i = base, 2
        while name in self.hostnames:
            name = f"{base}-{i}"
            i += 1
        self.hostnames.add(name)
        return name

    def add_asset(self, slug, name, fields):
        row = {"asset_id": AST_IDS.next(), "client_id": self.cid, "asset_name": name}
        row.update(fields)
        self.assets.setdefault(slug, []).append(row)
        return row


def build_locations(ctx):
    c = ctx.c
    types = LOCATION_TYPES.get(c["industry"], DEFAULT_LOCATION_TYPES)
    cities = REGION_CITIES[c["primary_region"]]
    # distribute users: head office takes the largest share
    weights = [rng.uniform(0.5, 0.75)] + [rng.uniform(0.4, 1.0) for _ in range(ctx.sites - 1)]
    total_w = sum(weights)
    site_users, left = [], ctx.users
    for i, w in enumerate(weights):
        if i == ctx.sites - 1:
            site_users.append(left)
        else:
            take = min(left, max(1 if ctx.users >= ctx.sites else 0, round(ctx.users * w / total_w)))
            site_users.append(take)
            left -= take
    ctx.site_users = site_users
    for i in range(ctx.sites):
        city, prov, area = cities[i % len(cities)]
        ltype = types[0] if i == 0 else types[rng.randint(1, len(types) - 1)]
        name = f"{c['display_name']} {ltype}" if ctx.sites > 1 else c["display_name"]
        if ctx.sites > 1 and i > 0:
            name = f"{c['display_name']} {ltype} ({city})"
        postal = (f"{rng.choice('VKTNAB')}{rng.randint(0,9)}{rng.choice('ABCEGHJKLMNPRSTVWXYZ')} "
                  f"{rng.randint(0,9)}{rng.choice('ABCEGHJKLMNPRSTVWXYZ')}{rng.randint(0,9)}"
                  if prov in ("BC", "AB") else f"{rng.randint(10000, 99999)}")
        row = {
            "location_id": LOC_IDS.next(), "client_id": ctx.cid,
            "location_name": name, "location_type": ltype,
            "street_address": f"{rng.randint(102, 9840)} {rng.choice(STREETS)}",
            "city": city, "province_or_state": prov, "postal_or_zip": postal,
            "country": "Canada" if prov in ("BC", "AB") else "United States",
            "phone": phone(area), "site_contact": "",
            "hours": rng.choice(["Mon to Fri, 8:00 to 17:00", "Mon to Fri, 8:30 to 17:30",
                                 "Mon to Sat, 9:00 to 18:00", "Mon to Fri, 7:00 to 18:00"]),
            "is_primary": "Yes" if i == 0 else "No",
        }
        ctx.locations.append({"row": row, "idx": i, "users": site_users[i],
                              "city": city, "area": area})


def build_contacts(ctx):
    n = ctx.users if ctx.users <= 30 else round(min(ctx.users, 150) * rng.uniform(0.8, 1.0))
    n = max(1, n)
    used_names = set()
    stale_done = False
    for i in range(n):
        for _ in range(50):
            full = f"{rng.choice(FIRST_NAMES)} {rng.choice(LAST_NAMES)}"
            if full not in used_names:
                break
        used_names.add(full)
        first, last = full.split(" ", 1)
        loc = ctx.locations[0] if i == 0 or rng.random() < 0.6 else rng.choice(ctx.locations)
        verified = days_ago(10, 340)
        if "stale_contact" in ctx.seeded and not stale_done and i == n - 1 and n >= 3:
            verified = days_ago(720, 820)
            stale_done = True
        row = {
            "contact_id": CON_IDS.next(), "client_id": ctx.cid,
            "location_id": loc["row"]["location_id"], "full_name": full,
            "role": rng.choice(ROLES), "email": f"{first.lower()}.{slugify(last)}@{ctx.domain}",
            "phone": phone(loc["area"]), "mobile": phone(loc["area"]),
            "escalation_order": "", "after_hours": "No", "is_primary": "No",
            "last_verified_date": verified.isoformat(), "status": "Active",
        }
        if i == 0:
            row["role"] = rng.choice(["Owner", "Managing Partner", "General Manager", "Practice Manager"])
            row["is_primary"] = "Yes"
            row["after_hours"] = "Yes"
            ctx.primary_contact = row
        ctx.contacts.append(row)
    # escalation chain: primary plus the next few contacts
    chain = [ctx.contacts[0]] + ctx.contacts[1:5]
    for order, row in enumerate(chain, start=1):
        row["escalation_order"] = str(order)
        if order <= 2:
            row["after_hours"] = "Yes"
    ctx.escalation_names = [r["full_name"] for r in chain]
    for loc in ctx.locations:
        loc["row"]["site_contact"] = ctx.primary_contact["full_name"]


def build_configurations(ctx):
    st = ctx.stack
    hq = ctx.locations[0]
    others = 0

    def add(loc, ctype, host, make, ip="", os_fw="", documented="Yes"):
        nonlocal others
        row = {"config_id": CFG_IDS.next(), "client_id": ctx.cid,
               "location_id": loc["row"]["location_id"], "config_type": ctype,
               "hostname": host, "make_model": make, "ip_address": ip,
               "os_or_firmware": os_fw, "status": "In service",
               "documented": documented,
               "purchase_year": str(rng.randint(2019, 2025))}
        ctx.configs.append(row)
        others += 1
        return row

    ctx.fw_rows, ctx.sw_rows, ctx.ap_rows, ctx.printer_rows = [], [], [], []
    ctx.ups_rows, ctx.host_rows, ctx.server_rows = [], [], []
    seeded_switch_done = False
    for loc in ctx.locations:
        si, su = loc["idx"], loc["users"]
        fw_ip = ctx.alloc_ip(si, 0, 1)
        fw = add(loc, "Firewall", ctx.hostname(f"{ctx.slug}-fw{si + 1:02d}"),
                 f"{st['firewall']} {rng.choice(FW_MODELS[st['firewall']])}", fw_ip,
                 f"Firmware {rng.randint(9, 18)}.{rng.randint(0, 9)}")
        ctx.fw_rows.append((loc, fw))
        if ctx.users >= 75 and si == 0:
            fw2 = add(loc, "Firewall", ctx.hostname(f"{ctx.slug}-fw{si + 1:02d}b"),
                      fw["make_model"], ctx.alloc_ip(si, 0, 2), fw["os_or_firmware"])
            ctx.fw_rows.append((loc, fw2))
        n_sw = min(6, 1 + su // 40)
        for s in range(n_sw):
            documented = "Yes"
            if "undocumented_switch" in ctx.seeded and not seeded_switch_done and s == n_sw - 1 and si == 0:
                documented = "No"
                seeded_switch_done = True
            sw = add(loc, "Switch", ctx.hostname(f"{ctx.slug}-sw{si + 1:02d}-{s + 1}"),
                     rng.choice(SWITCH_MODELS[st["switching"]]),
                     ctx.alloc_ip(si, 0, 10 + s), "Managed switch OS", documented)
            ctx.sw_rows.append((loc, sw))
        n_ap = min(12, 1 + su // 18)
        for a in range(n_ap):
            ap = add(loc, "Access Point", ctx.hostname(f"{ctx.slug}-ap{si + 1:02d}-{a + 1}"),
                     rng.choice(AP_MODELS[st["wifi"]]), ctx.alloc_ip(si, 0, 30 + a),
                     "Controller managed")
            ctx.ap_rows.append((loc, ap))
        n_pr = 1 + su // 35
        for p in range(n_pr):
            pr = add(loc, "Printer", ctx.hostname(f"{ctx.slug}-pr{si + 1:02d}-{p + 1}"),
                     rng.choice(PRINTER_MAKES), ctx.alloc_ip(si, 0, 50 + p), "Network printer")
            ctx.printer_rows.append((loc, pr))
        ups = add(loc, "UPS", ctx.hostname(f"{ctx.slug}-ups{si + 1:02d}"),
                  rng.choice(UPS_MAKES), ctx.alloc_ip(si, 0, 60), "Network managed")
        ctx.ups_rows.append((loc, ups))
    # hypervisor hosts and servers live at the head office site
    if st["hypervisor"] != "None":
        n_hosts = min(4, 1 + ctx.users // 120)
        for h in range(n_hosts):
            host = add(hq, "Hypervisor Host", ctx.hostname(f"{ctx.slug}-hv{h + 1:02d}"),
                       rng.choice(SERVER_MAKES), ctx.alloc_ip(0, 0, 20 + h),
                       f"{st['hypervisor']} hypervisor")
            ctx.host_rows.append((hq, host))
        n_srv = min(10, 2 + ctx.users // 50)
        roles = rng.sample(SERVER_ROLES, min(len(SERVER_ROLES), n_srv))
        for s in range(n_srv):
            srv = add(hq, "Server", ctx.hostname(f"{ctx.slug}-srv{s + 1:02d}"),
                      rng.choice(SERVER_MAKES), ctx.alloc_ip(0, 0, 100 + s),
                      SERVER_OS[st["hypervisor"]])
            srv["_role"] = roles[s % len(roles)]
            ctx.server_rows.append((hq, srv))
    elif ctx.users >= 10:
        for s in range(rng.randint(1, 3)):
            srv = add(hq, "Server", ctx.hostname(f"{ctx.slug}-vm{s + 1:02d}"),
                      "Cloud VM", "", "Cloud VM (Linux)")
            srv["_role"] = rng.choice(SERVER_ROLES)
            ctx.server_rows.append((hq, srv))
    # workstations fill the remainder of the master device count exactly
    n_ws = ctx.devices - others
    if n_ws < 0:  # trim access points from the tail until the count fits
        while n_ws < 0 and ctx.ap_rows:
            loc, ap = ctx.ap_rows.pop()
            ctx.configs.remove(ap)
            ctx.used_ips.discard(ap["ip_address"])
            n_ws += 1
    makes = WS_MAKES_MAC if ctx.arch == "ARCH-05" else WS_MAKES
    per_site = []
    total_su = sum(l["users"] for l in ctx.locations) or 1
    assigned = 0
    for li, loc in enumerate(ctx.locations):
        if li == len(ctx.locations) - 1:
            take = n_ws - assigned
        else:
            take = round(n_ws * loc["users"] / total_su)
            assigned += take
        per_site.append(take)
    for loc, take in zip(ctx.locations, per_site):
        for w in range(max(0, take)):
            add(loc, "Workstation", ctx.hostname(f"{ctx.slug}-ws{w + 1:03d}"),
                rng.choice(makes), "", rng.choice(["Windows 11 Pro", "Windows 11 Pro",
                                                   "macOS 15", "Windows 10 Pro"]))

# ---------------------------------------------------------------- asset builders
def build_assets_core(ctx):
    st, c = ctx.stack, ctx.c
    tier_num = int(ctx.tier[-1])
    # site summary and network plan and wireless, per location
    for loc in ctx.locations:
        si = loc["idx"]
        ctx.add_asset("site_summary", f"{loc['row']['location_name']} site summary", {
            "business_hours": loc["row"]["hours"],
            "primary_contact_name": ctx.primary_contact["full_name"],
            "site_access_notes": rng.choice([
                "Keypad entry at the main door; code held in the vault.",
                "Reception signs technicians in; bring photo ID.",
                "Side door for deliveries and technician access."]),
            "parking_and_entry": rng.choice([
                "Visitor parking at the front; entry through reception.",
                "Loading bay at the rear for equipment deliveries.",
                "Street parking only; enter by the main stairwell."]),
            "alarm_company": rng.choice(ALARM_COMPANIES),
            "landlord_or_facility_contact": rng.choice([
                "Property manager listed in the vendor records.",
                "Client owns the building; facilities lead is the contact.", ""]),
            "quirk_notes": rng.choice(QUIRKS),
        })
        vlans = [f"VLAN 1 data on {ctx.subnet(si, 0)}"]
        if ctx.users >= 10:
            vlans.append(f"VLAN 20 voice on {ctx.subnet(si, 1)}")
        if ctx.users >= 25:
            vlans.append(f"VLAN 30 guest on {ctx.subnet(si, 2)}")
        if ctx.host_rows and si == 0:
            vlans.append(f"VLAN 40 servers on {ctx.subnet(si, 3)}")
        ctx.add_asset("network_plan", f"{loc['row']['location_name']} network plan", {
            "site_name": loc["row"]["location_name"],
            "lan_subnets": "; ".join(v.split(" on ")[1] for v in vlans),
            "vlan_plan": "; ".join(vlans),
            "dhcp_scope_notes": "Scopes served by the firewall; reservations for printers and infrastructure.",
            "dns_servers": f"10.{ctx.num}.{si * 16}.1; 9.9.9.9",
            "management_network": ctx.subnet(si, 0),
            "segmentation_notes": rng.choice([
                "Guest traffic is isolated from the data VLAN at the firewall.",
                "Voice and data are separated; server VLAN is reachable only from data.",
                "Flat network at this small site; segmentation arrives with the next refresh."]),
        })
        ap_count = sum(1 for l, a in ctx.ap_rows if l is loc)
        ctx.add_asset("wireless_network", f"{loc['row']['location_name']} wireless", {
            "controller_platform": rng.choice([f"{st['wifi']} cloud controller", f"{st['wifi']} on-site controller"]),
            "ssid_list": f"{ctx.slug}-staff; {ctx.slug}-guest",
            "guest_network_policy": "Guest SSID is client-isolated and rate limited; no access to internal subnets.",
            "ap_count": ap_count,
            "coverage_notes": rng.choice([
                "Coverage surveyed at install; two dead spots noted in the warehouse aisle.",
                "Full coverage across the floor plate; roaming verified.", ""]),
            "psk_vault_ref": f"vault://client-{ctx.num:03d}/wifi-psk",
        })
        # WAN circuit per location
        ctx.add_asset("wan_circuit", f"{loc['row']['location_name']} primary circuit", {
            "provider": rng.choice(ISPS),
            "circuit_type": rng.choice(["Fibre DIA", "Business cable", "Fibre broadband"]),
            "bandwidth": rng.choice(["300 Mbps / 300 Mbps", "1 Gbps / 1 Gbps", "500 Mbps / 100 Mbps", "150 Mbps / 15 Mbps"]),
            "public_ip_block": f"198.51.100.{ctx.num * 2 % 250 + 1}/29" if si == 0 else f"203.0.113.{(ctx.num + si * 7) % 250 + 1}/32",
            "circuit_id": f"CID-{rng.randint(100000, 999999)}",
            "provider_vault_ref": f"vault://client-{ctx.num:03d}/isp-portal",
            "contract_end": days_ahead(120, 900).isoformat(),
        })
    if ctx.sites >= 3 and ctx.users >= 75:
        loc = ctx.locations[0]
        ctx.add_asset("wan_circuit", f"{loc['row']['location_name']} backup circuit", {
            "provider": rng.choice(ISPS), "circuit_type": "LTE backup",
            "bandwidth": "100 Mbps / 20 Mbps",
            "public_ip_block": f"192.0.2.{ctx.num % 250 + 1}/32",
            "circuit_id": f"CID-{rng.randint(100000, 999999)}",
            "provider_vault_ref": f"vault://client-{ctx.num:03d}/isp-portal",
            "contract_end": days_ahead(120, 900).isoformat(),
        })
    # after hours access, one per client
    ctx.add_asset("after_hours_access", f"{c['display_name']} after hours access", {
        "access_method": rng.choice(["Key held by Aldercrest", "Lockbox code in vault",
                                     "Client escort required", "Remote only"]),
        "vault_ref": f"vault://client-{ctx.num:03d}/after-hours-access",
        "alarm_instructions": "Disarm on entry with the vault code; rearm on exit and confirm the panel shows armed.",
        "escalation_contact_order": "; ".join(ctx.escalation_names),
        "building_contact_phone": phone(ctx.locations[0]["area"]),
    })
    # firewall assets mirror firewall configurations
    for loc, fw in ctx.fw_rows:
        ctx.add_asset("firewall", fw["hostname"], {
            "vendor": st["firewall"], "model": fw["make_model"].split(" ", 1)[-1] if " " in fw["make_model"] else fw["make_model"],
            "firmware_version": fw["os_or_firmware"].replace("Firmware ", ""),
            "management_method": rng.choice(["Cloud managed", "Local web UI over VPN", "Central manager"]),
            "policy_style": rng.choice(["Proxy policies", "Packet filter policies", "Mixed"]),
            "wizard_defaults_reviewed": "Yes",
            "admin_vault_ref": f"vault://client-{ctx.num:03d}/firewall-admin",
            "ha_pair": "Yes" if ctx.users >= 75 and loc["idx"] == 0 else "No",
            "last_policy_review": days_ago(20, 160).isoformat(),
        })
    # VPN assets
    if ctx.users >= 5:
        ctx.add_asset("vpn_remote_access", f"{c['display_name']} remote access VPN", {
            "vpn_type": rng.choice(["SSL VPN", "IPsec client VPN", "ZTNA agent"]),
            "gateway_address": f"vpn.{ctx.domain}",
            "auth_source": rng.choice(["Entra ID", "Active Directory", "JumpCloud", "Okta"]),
            "mfa_required": "Yes" if tier_num >= 2 else rng.choice(["Yes", "No"]),
            "split_tunnel": rng.choice(["Full tunnel", "Split tunnel"]),
            "user_instructions_doc": "Client portal, remote access guide",
        })
    for i in range(1, ctx.sites):
        ctx.add_asset("vpn_site_to_site", f"{ctx.locations[0]['row']['location_name']} to {ctx.locations[i]['row']['location_name']} tunnel", {
            "local_site": ctx.locations[0]["row"]["location_name"],
            "remote_site": ctx.locations[i]["row"]["location_name"],
            "remote_gateway_ip": f"203.0.113.{(ctx.num + i * 7) % 250 + 1}",
            "encryption_profile": "IKEv2, AES-256, DH group 20",
            "pre_shared_key_vault_ref": f"vault://client-{ctx.num:03d}/vpn-tunnel-{i}",
            "monitored": "Yes",
        })
    # directory, email, identity, endpoint security: one each
    ctx.add_asset("directory_services", f"{c['display_name']} directory services", {
        "directory_type": st["directory"], "domain_name": f"{ctx.slug}.internal.example",
        "controllers_or_tenants": rng.choice(["Two domain controllers at head office", "Cloud tenant only",
                                              "One domain controller plus cloud sync"]),
        "sync_method": rng.choice(["Cloud sync agent", "Federation", "Not applicable, cloud only"]),
        "admin_vault_ref": f"vault://client-{ctx.num:03d}/directory-admin",
        "password_policy_summary": "Minimum 14 characters, MFA enforced, legacy protocols blocked where supported.",
    })
    ctx.add_asset("email_mail_flow", f"{c['display_name']} email and mail flow", {
        "platform": st["email_platform"],
        "mx_summary": f"Mail routes through {st['email_sec']} before delivery.",
        "filtering_service": st["email_sec"],
        "spf_status": "Published and aligned",
        "dkim_status": rng.choice(["Enabled", "Enabled", "Partially enabled"]),
        "dmarc_policy": rng.choice(["reject", "quarantine", "reject", "quarantine"]),
        "shared_mailbox_notes": rng.choice(["Shared mailboxes listed in the tenant inventory.", ""]),
        "retention_summary": rng.choice(["Seven year retention on mailboxes for this client.",
                                         "Standard one year retention, litigation hold on request."]),
    })
    coverage = {1: rng.randint(60, 85), 2: rng.randint(85, 98),
                3: rng.randint(95, 100), 4: rng.randint(97, 100)}[tier_num]
    ctx.add_asset("identity_mfa", f"{c['display_name']} identity and MFA", {
        "idp": st["identity"],
        "mfa_method": rng.choice(["Authenticator app", "Push with number matching", "Authenticator app"]),
        "mfa_coverage_percent": coverage,
        "conditional_access_summary": rng.choice([
            "Baseline policies: MFA for all users, compliant device for admins.",
            "MFA for remote access and admin roles; rollout to all users in progress."]),
        "sspr_enabled": "Yes" if tier_num >= 2 else "No",
        "legacy_auth_blocked": "No" if ctx.arch == "ARCH-08" and rng.random() < 0.5 else "Yes",
        "break_glass_vault_ref": f"vault://client-{ctx.num:03d}/break-glass",
    })
    ctx.add_asset("endpoint_security", f"{c['display_name']} endpoint security", {
        "edr_product": st["edr"], "edr_coverage_percent": rng.randint(88, 100),
        "mdr_provider": st["mdr"], "email_security_product": st["email_sec"],
        "training_platform": st["training"] or "Not in contract",
        "dark_web_monitoring": "Yes" if tier_num >= 2 else "No",
        "vuln_scanner": st["scanner"] or "Not in contract",
        "last_scan_date": days_ago(3, 35).isoformat() if tier_num >= 3 else "",
    })


def build_assets_systems(ctx):
    st, c = ctx.stack, ctx.c
    tier_num = int(ctx.tier[-1])
    # server roles and hypervisor hosts mirror configurations
    for loc, srv in ctx.server_rows:
        job = f"{srv['hostname']} backup (AlderShield)"
        ctx.add_asset("server_role", srv["hostname"], {
            "hostname": srv["hostname"], "roles": srv["_role"],
            "operating_system": srv["os_or_firmware"],
            "patch_ring": rng.choice(["Ring 2, second Tuesday", "Ring 1, first Tuesday", "Ring 3, third Tuesday"]),
            "backup_job_ref": job, "decommission_target": "",
        })
        ctx.backup_asset_names[srv["hostname"]] = job
    for loc, host in ctx.host_rows:
        ctx.add_asset("hypervisor_host", host["hostname"], {
            "hostname": host["hostname"], "hypervisor": st["hypervisor"],
            "guest_count": rng.randint(2, 12),
            "cluster_notes": rng.choice(["Single host site.", "Two host cluster with shared storage.", ""]),
            "storage_notes": rng.choice(["Local SSD array, RAID 10.", "SAN backed, dual path.", "Direct attached, RAID 6."]),
            "management_vault_ref": f"vault://client-{ctx.num:03d}/host-admin",
        })
    for loc, pr in ctx.printer_rows:
        ctx.add_asset("printer", pr["hostname"], {
            "make_model": pr["make_model"], "location_in_site": rng.choice(["Reception", "Main office", "Warehouse", "Second floor"]),
            "ip_or_share": pr["ip_address"], "serving_method": rng.choice(["Direct IP print", "Print server queue"]),
            "lease_or_owned": rng.choice(["Leased", "Owned"]),
            "service_vendor": rng.choice(["NorthSpan Office Systems", "Cascade Print Services", "In-house"]),
        })
    for loc, ups in ctx.ups_rows:
        ctx.add_asset("ups", ups["hostname"], {
            "make_model": ups["make_model"], "location_in_site": "Network rack",
            "protected_load": rng.choice(["Core rack", "Server rack", "Firewall and switches"]),
            "runtime_minutes": rng.randint(15, 60),
            "battery_install_date": days_ago(200, 900).isoformat(),
            "network_managed": "Yes", "last_self_test": days_ago(5, 60).isoformat(),
        })
    # backup jobs: one per server, one SaaS, endpoints for appliance and belt stacks
    def backup_row(name, system, product, seeded_missed=False):
        last_test = days_ago(200, 280) if seeded_missed else days_ago(15, 100)
        return ctx.add_asset("backup_job", name, {
            "protected_system": system, "product": product,
            "service_name": "AlderShield",
            "schedule": rng.choice(["Daily 21:00", "Daily 22:30", "Twice daily"]),
            "retention": rng.choice(["30 days", "90 days", "1 year with monthly archives"]),
            "copies_count": rng.randint(2, 3), "media_kinds": "Local disk; cloud",
            "offsite_copy": "Yes", "immutable_copy": "Yes" if tier_num >= 3 else rng.choice(["Yes", "No"]),
            "last_success": days_ago(0, 2).isoformat(),
            "last_restore_test": last_test.isoformat(),
        })
    missed_done = False
    for loc, srv in ctx.server_rows:
        seeded = False
        if "missed_restore_test" in ctx.seeded and not missed_done:
            seeded, missed_done = True, True
        backup_row(ctx.backup_asset_names[srv["hostname"]], srv["hostname"], st["backup"], seeded)
    if st["saas_backup"]:
        backup_row(f"{st['email_platform']} SaaS backup (AlderShield)", st["email_platform"], st["saas_backup"],
                   "missed_restore_test" in ctx.seeded and not missed_done)
    if ctx.arch in ("ARCH-02", "ARCH-06"):
        backup_row("Endpoint backup set (AlderShield)", "Workstations, critical shares", "Cove")
    # DR plan and test log
    if ctx.server_rows and tier_num >= 2:
        ctx.add_asset("dr_plan", f"{c['display_name']} DR plan", {
            "priority_systems": "; ".join(s["hostname"] for _, s in ctx.server_rows[:3]),
            "rto_hours": rng.choice([4, 8, 24]), "rpo_hours": rng.choice([1, 4, 24]),
            "recovery_methods": rng.choice(["Local virtualization first, cloud failover second.",
                                            "Cloud restore to standby tenant.", "Appliance instant virtualization."]),
            "decision_maker": ctx.primary_contact["full_name"],
            "last_tabletop_date": days_ago(60, 300).isoformat(),
        })
        if tier_num >= 3:
            for _ in range(rng.randint(1, 3)):
                ctx.add_asset("dr_test_log", f"Restore test {days_ago(30, 330).isoformat()}", {
                    "test_date": days_ago(30, 330).isoformat(),
                    "test_type": rng.choice(["File restore", "Full system restore", "Local virtualization", "Tabletop"]),
                    "system_tested": rng.choice(ctx.server_rows)[1]["hostname"] if ctx.server_rows else "",
                    "result": rng.choice(["Passed", "Passed", "Passed with findings"]),
                    "duration_minutes": rng.randint(25, 240),
                    "findings": rng.choice(["No findings.", "Restore took longer than target; cache setting adjusted.", ""]),
                    "tested_by": c["technical_lead"],
                })
    # file sharing and voice
    if ctx.server_rows or st["email_platform"]:
        ctx.add_asset("file_sharing", f"{c['display_name']} file sharing", {
            "platform": rng.choice(["SharePoint and OneDrive", "Windows file shares", "Google Drive", "Synology NAS plus SharePoint"]),
            "share_summary": "Department shares with group based permissions; no direct user grants.",
            "permission_model": "Security groups only, reviewed quarterly.",
            "storage_capacity_notes": rng.choice(["At 62 percent of quota.", "Growth reviewed at each QBR.", ""]),
            "backup_job_ref": next(iter(ctx.backup_asset_names.values()), ""),
        })
    if rng.random() < 0.85:
        ctx.add_asset("voice_system", f"{c['display_name']} voice system", {
            "platform": rng.choice(["Microsoft Teams Phone", "3CX", "Zoom Phone", "NorthSpan Voice"]),
            "handset_count": max(1, round(ctx.users * rng.uniform(0.3, 0.7))),
            "main_number": ctx.locations[0]["row"]["phone"],
            "auto_attendant_notes": "Main menu routes to reception, then department rings.",
            "emergency_calling_notes": "E911 addresses verified per location at install.",
            "vendor": rng.choice(ISPS),
        })
