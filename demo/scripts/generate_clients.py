#!/usr/bin/env python3
"""Generate clients/master/clients.csv: exactly 100 fictional client organizations.

Seeded and reproducible. Seed: 20261123. As-of date for all timelines: 2026-11-23.
Every quota dimension from the spec sums to exactly 100, enforced by construction
(constructive assignment from quota pools, never rejection sampling) and then
verified by the validation block at the end, whose output is printed on each run.

Plausibility rules enforced:
- Tier 4 (Regulated Assurance) requires 25 or more users and an industry where
  regulation is credible.
- 9 or more sites require 75 or more users; 4 to 8 sites require 25 or more users.
- ARCH-08 (legacy) and ARCH-07 (smallest stack) are never assigned to Tier 4.
- ARCH-04 (regulated stack) is assigned only to Tier 3 and Tier 4 clients.
- Onboarding clients started within 90 days before the as-of date; offboarding
  clients renew within a window around the as-of date.
"""
import csv
import os
import random
from datetime import date, timedelta

SEED = 20261123
AS_OF = date(2026, 11, 23)
rng = random.Random(SEED)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "clients", "master", "clients.csv")

# ---------------------------------------------------------------- quotas
INDUSTRY_QUOTA = {
    "Professional services": 14, "Construction and trades": 12,
    "Healthcare and dental": 10, "Manufacturing and distribution": 9,
    "Legal": 8, "Accounting and finance": 8, "Nonprofit": 8,
    "Retail and hospitality": 8, "Real estate and property management": 6,
    "Engineering and architecture": 6, "Tech and agency": 6,
    "Education and childcare": 5,
}
BANDS = ["1-9", "10-24", "25-74", "75-199", "200-500"]
BAND_RANGES = {"1-9": (1, 9), "10-24": (10, 24), "25-74": (25, 74),
               "75-199": (75, 199), "200-500": (200, 500)}
BAND_QUOTA = {"1-9": 18, "10-24": 30, "25-74": 28, "75-199": 16, "200-500": 8}
TIER_QUOTA = {"Tier 1": 20, "Tier 2": 38, "Tier 3": 30, "Tier 4": 12}
TIER_NAMES = {"Tier 1": "Foundation Care", "Tier 2": "Complete Care",
              "Tier 3": "Advanced Care", "Tier 4": "Regulated Assurance"}
STATUS_QUOTA = {"Active and steady": 70, "Onboarding": 10,
                "At-risk or remediation": 8, "Offboarding": 5,
                "Project-only": 4, "Legacy contract": 3}
SITE_BUCKET_QUOTA = {"1": 55, "2-3": 30, "4-8": 12, "9+": 3}
ARCH_QUOTA = {"ARCH-01": 22, "ARCH-02": 14, "ARCH-03": 14, "ARCH-04": 10,
              "ARCH-05": 8, "ARCH-06": 10, "ARCH-07": 7, "ARCH-08": 15}
COMPLIANCE_TARGET = 30

REGIONS = ["Metro Vancouver, BC", "Fraser Valley, BC", "Okanagan, BC",
           "Calgary, AB", "Seattle, WA", "Portland, OR"]
REGION_WEIGHTS = [0.34, 0.14, 0.10, 0.14, 0.16, 0.12]
ACCOUNT_MANAGERS = ["Harpreet Gill", "Tom Becker", "Lucia Fernandez", "Kevin Nakamura"]
TECH_LEADS = ["Rajan Mehta", "Emily Sorensen", "Marcus Whitfield",
              "Aisha Bello", "Chris Petrakis", "Yuki Tanabe"]
TIER4_INDUSTRIES = {"Healthcare and dental", "Legal", "Accounting and finance",
                    "Professional services"}

# ---------------------------------------------------------------- name pools
SURNAMES = ["Nguyen", "Patel", "Singh", "Garcia", "Kim", "Novak", "Rossi",
            "Ahmed", "Tremblay", "Kowalski", "Haddad", "Lindqvist", "Santos",
            "Fischer", "Roy", "Chen", "Murphy", "Ivanova", "Osei", "Bergstrom",
            "Costa", "Wiebe", "Friesen", "MacLeod", "Peters", "Johansson",
            "Ali", "Novak", "Braun", "Serra", "Lindgren", "Vargas", "Onyema",
            "Kaur", "Dhillon", "Fournier"]
WORDS = ["Alder", "Cedar", "Harbour", "Summit", "Riverstone", "Northgate",
         "Bluepine", "Cascade", "Maple", "Granite", "Willow", "Falcon",
         "Beacon", "Copper", "Juniper", "Lakeside", "Fairview", "Westbrook",
         "Stonebridge", "Clearwater", "Highline", "Sunridge", "Ironwood",
         "Silverline", "Fernwood", "Ashgrove", "Millcreek", "Oakmont",
         "Redwood", "Seabrook", "Timberline", "Windmere", "Foxglove",
         "Birchfield", "Emberline", "Corvid"]
INDUSTRY_WORDS = {
    "Professional services": ["Consulting", "Advisory", "Management Consulting", "Business Advisors"],
    "Construction and trades": ["Construction", "Contracting", "Builders", "Mechanical", "Electrical", "Developments", "Plumbing and Heating"],
    "Healthcare and dental": ["Dental Studio", "Dental Care", "Medical Clinic", "Physiotherapy", "Family Dental", "Orthodontics", "Wellness Clinic"],
    "Manufacturing and distribution": ["Manufacturing", "Fabrication", "Packaging", "Foods", "Plastics", "Distribution", "Machining"],
    "Legal": ["Law", "Legal Group", "Law Offices"],
    "Accounting and finance": ["CPA", "Accounting", "Tax and Advisory", "Chartered Accountants", "Financial Group"],
    "Nonprofit": ["Community Society", "Foundation", "Community Services", "Family Society", "Arts Society"],
    "Retail and hospitality": ["Market", "Foods", "Outfitters", "Hotel", "Cafe and Roastery", "Home Goods", "Brewing"],
    "Real estate and property management": ["Realty", "Property Management", "Properties", "Real Estate Group"],
    "Engineering and architecture": ["Engineering", "Architects", "Design Group", "Structural", "Geotechnical"],
    "Tech and agency": ["Studio", "Labs", "Digital", "Software", "Interactive", "Systems"],
    "Education and childcare": ["Learning Centre", "Montessori", "Childcare", "Academy", "Early Learning", "Tutoring"],
}
PARTNERSHIP_INDUSTRIES = {"Professional services", "Legal", "Accounting and finance",
                          "Engineering and architecture"}

GENERIC_NOTES = [
    "Owner prefers phone contact over email for anything urgent.",
    "Busy season runs two months a year; change freezes apply then, by client request.",
    "Recently rebranded; signage and templates still catching up.",
    "Second-generation owners took over last year and are modernizing in stages.",
    "Growth is steady; a headcount review is pencilled in for the next QBR.",
    "Client runs a paper-light office and pushes everything into the portal.",
    "Key contact works four days a week; Fridays route to the deputy.",
    "Client is opening a second location next year and wants the network design copied, not reinvented.",
    "Long-standing client; the relationship predates the current documentation platform.",
    "Client IT decisions go through a small internal committee that meets monthly.",
    "Seasonal workforce swells in summer; account counts are reviewed each spring.",
    "The office dog is named in the site summary because technicians keep asking.",
]
INDUSTRY_NOTES = {
    "Professional services": ["Partners bill by the hour, so downtime language in reports is kept plain and specific."],
    "Construction and trades": ["Site trailers connect over LTE; head office carries the servers.", "Estimating team works Saturdays during bid season."],
    "Healthcare and dental": ["Operatories run imaging all day; workstation refresh is planned room by room.", "Evening clinic hours twice a week stretch the support window."],
    "Manufacturing and distribution": ["Plant floor runs two shifts; the maintenance window sits between them.", "Warehouse scanners are the most-ticketed devices by a wide margin."],
    "Legal": ["Matter files are never to leave the document system; the client audits this annually."],
    "Accounting and finance": ["Tax season freeze runs from February to the end of April."],
    "Nonprofit": ["Board reporting needs simple language and one-page summaries.", "Funding is grant-based; purchases cluster at fiscal year end."],
    "Retail and hospitality": ["Point of sale cannot go down on weekends; all changes land midweek.", "Seasonal locations open May to September."],
    "Real estate and property management": ["Property managers are mostly field-based and phone-first."],
    "Engineering and architecture": ["Large model files make the file server the most protected system on site."],
    "Tech and agency": ["Staff bring their own laptops by policy; enrollment is the whole game."],
    "Education and childcare": ["Classroom devices are shared; user counts understate device counts."],
}
DEVICE_FACTOR = {
    "Professional services": 1.25, "Construction and trades": 1.3,
    "Healthcare and dental": 1.45, "Manufacturing and distribution": 1.55,
    "Legal": 1.3, "Accounting and finance": 1.3, "Nonprofit": 1.2,
    "Retail and hospitality": 1.5, "Real estate and property management": 1.25,
    "Engineering and architecture": 1.4, "Tech and agency": 1.35,
    "Education and childcare": 1.7,
}


def pool_from_quota(quota):
    items = []
    for key, count in quota.items():
        items.extend([key] * count)
    rng.shuffle(items)
    return items


def add_months(d, months):
    month = d.month - 1 + months
    year = d.year + month // 12
    month = month % 12 + 1
    day = min(d.day, [31, 29 if year % 4 == 0 and (year % 100 != 0 or year % 400 == 0) else 28,
                      31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1])
    return date(year, month, day)


def make_name(industry, region, used):
    us = region.endswith(", WA") or region.endswith(", OR")
    for _ in range(200):
        word = rng.choice(INDUSTRY_WORDS[industry])
        style = rng.random()
        if industry in PARTNERSHIP_INDUSTRIES and style < 0.55:
            s1, s2 = rng.sample(SURNAMES, 2)
            base = f"{s1} & {s2} {word}" if rng.random() < 0.6 else f"{s1} {s2} {word}"
        elif style < 0.45:
            base = f"{rng.choice(WORDS)} {word}"
        elif style < 0.7:
            base = f"{rng.choice(WORDS)}{rng.choice(['point', 'line', 'field', 'works', 'mark'])} {word}"
        else:
            base = f"{rng.choice(SURNAMES)} {word}"
        if industry == "Nonprofit":
            suffix = rng.choice(["", " Society"])
            legal = base if suffix and base.endswith("Society") else base + ("" if base.endswith(("Society", "Foundation")) else "")
            legal = base
        elif industry == "Legal" and not us:
            legal = base + " LLP"
        elif us:
            legal = base + " " + rng.choice(["LLC", "Inc.", "Corp."])
        else:
            legal = base + " " + rng.choice(["Ltd.", "Inc.", "Corp."])
        if legal not in used:
            used.add(legal)
            display = legal
            for suf in [" Ltd.", " Inc.", " Corp.", " LLC", " LLP"]:
                if display.endswith(suf):
                    display = display[: -len(suf)]
            return legal, display
    raise RuntimeError("name pool exhausted")


# ---------------------------------------------------------------- build shells
clients = []
industries = pool_from_quota(INDUSTRY_QUOTA)
bands = pool_from_quota(BAND_QUOTA)
statuses = pool_from_quota(STATUS_QUOTA)
for i in range(100):
    clients.append({
        "client_id": f"CL-{i + 1:03d}",
        "industry": industries[i],
        "size_band": bands[i],
        "status": statuses[i],
    })

# tiers: Tier 4 constructively to eligible clients first
eligible_t4 = [c for c in clients
               if BANDS.index(c["size_band"]) >= 2 and c["industry"] in TIER4_INDUSTRIES]
rng.shuffle(eligible_t4)
tier_pool = pool_from_quota({k: v for k, v in TIER_QUOTA.items() if k != "Tier 4"})
tier_iter = iter(tier_pool)
for c in eligible_t4[:12]:
    c["service_tier"] = "Tier 4"
for c in clients:
    if "service_tier" not in c:
        c["service_tier"] = next(tier_iter)

# site buckets: constrained buckets first
site_pool = {k: v for k, v in SITE_BUCKET_QUOTA.items()}
big = [c for c in clients if BANDS.index(c["size_band"]) >= 3]
rng.shuffle(big)
for c in big[:3]:
    c["site_bucket"] = "9+"
    site_pool["9+"] -= 1
mid = [c for c in clients if "site_bucket" not in c and BANDS.index(c["size_band"]) >= 2]
rng.shuffle(mid)
for c in mid[:12]:
    c["site_bucket"] = "4-8"
    site_pool["4-8"] -= 1
rest = [c for c in clients if "site_bucket" not in c]
rng.shuffle(rest)
two_three = site_pool["2-3"]
for c in rest[:two_three]:
    c["site_bucket"] = "2-3"
for c in rest[two_three:]:
    c["site_bucket"] = "1"

# users, devices, exact site counts
for c in clients:
    lo, hi = BAND_RANGES[c["size_band"]]
    c["user_count"] = rng.randint(lo, hi)
    factor = DEVICE_FACTOR[c["industry"]] + rng.uniform(-0.08, 0.18)
    c["device_count"] = max(c["user_count"] + 2, round(c["user_count"] * factor))
    c["site_count"] = {"1": 1, "2-3": rng.randint(2, 3), "4-8": rng.randint(4, 8),
                       "9+": rng.randint(9, 12)}[c["site_bucket"]]
    c["primary_region"] = rng.choices(REGIONS, weights=REGION_WEIGHTS)[0]

# archetypes: most constrained first
ARCH_PREF = {
    "ARCH-04": lambda c: c["service_tier"] == "Tier 4",
    "ARCH-08": lambda c: c["status"] in ("Legacy contract", "At-risk or remediation"),
    "ARCH-05": lambda c: c["industry"] in ("Tech and agency", "Education and childcare",
                                           "Retail and hospitality", "Nonprofit",
                                           "Engineering and architecture"),
    "ARCH-07": lambda c: BANDS.index(c["size_band"]) <= 1,
}
ARCH_HARD = {
    "ARCH-04": lambda c: c["service_tier"] in ("Tier 3", "Tier 4"),
    "ARCH-08": lambda c: c["service_tier"] != "Tier 4",
    "ARCH-07": lambda c: c["service_tier"] in ("Tier 1", "Tier 2"),
}
unassigned = list(clients)
for arch in ["ARCH-04", "ARCH-08", "ARCH-05", "ARCH-07", "ARCH-01", "ARCH-02", "ARCH-03", "ARCH-06"]:
    need = ARCH_QUOTA[arch]
    hard = ARCH_HARD.get(arch, lambda c: True)
    pref = ARCH_PREF.get(arch, lambda c: False)
    pool = [c for c in unassigned if hard(c)]
    pool.sort(key=lambda c: (0 if pref(c) else 1, rng.random()))
    chosen = pool[:need]
    assert len(chosen) == need, f"{arch}: pool too small ({len(pool)} < {need})"
    for c in chosen:
        c["stack_archetype"] = arch
        unassigned.remove(c)
assert not unassigned

# compliance flags: exactly 30 clients carry at least one
flagged = []
health = [c for c in clients if c["industry"] == "Healthcare and dental"]
rng.shuffle(health)
flagged.extend(health)  # all 10 healthcare clients carry a health privacy flag
others = [c for c in clients if c not in flagged]
others.sort(key=lambda c: (0 if c["industry"] in ("Legal", "Accounting and finance",
                                                  "Retail and hospitality") else 1,
                           0 if c["service_tier"] in ("Tier 3", "Tier 4") else 1,
                           rng.random()))
flagged.extend(others[: COMPLIANCE_TARGET - len(flagged)])
for c in clients:
    flags = []
    if c in flagged:
        us = c["primary_region"].endswith(", WA") or c["primary_region"].endswith(", OR")
        if c["industry"] == "Healthcare and dental":
            flags.append("HIPAA" if us else "Provincial health privacy law")
        if c["industry"] == "Retail and hospitality" or rng.random() < 0.25:
            flags.append("PCI DSS card payments")
        if not us and rng.random() < 0.45:
            flags.append("BC PIPA privacy" if c["primary_region"].endswith(", BC") else "PIPEDA privacy")
        if rng.random() < 0.5:
            flags.append("Cyber insurance security requirements")
        if c["industry"] in ("Legal", "Accounting and finance", "Professional services") or rng.random() < 0.3:
            flags.append("Contract security clauses")
        if not flags:
            flags.append("Cyber insurance security requirements")
        flags = list(dict.fromkeys(flags))[:2]
    c["compliance_flags"] = "; ".join(flags)

# dates, people, maturity, names, notes
used_names = set()
for c in clients:
    status = c["status"]
    if status == "Onboarding":
        start = AS_OF - timedelta(days=rng.randint(5, 85))
        renewal = add_months(start, 12)
    elif status == "Offboarding":
        start = AS_OF - timedelta(days=rng.randint(400, 1400))
        renewal = AS_OF + timedelta(days=rng.randint(-30, 21))
    elif status == "Project-only":
        start = AS_OF - timedelta(days=rng.randint(20, 330))
        renewal = add_months(start, 12)
    else:
        if c["stack_archetype"] == "ARCH-08" or status == "Legacy contract":
            start = date(2018, 6, 1) + timedelta(days=rng.randint(0, 1300))
        else:
            start = date(2019, 1, 1) + timedelta(days=rng.randint(0, 2450))
        term = rng.choices([12, 24, 36], weights=[0.5, 0.3, 0.2])[0]
        renewal = add_months(start, term)
        while renewal <= AS_OF:
            renewal = add_months(renewal, term)
    c["contract_start_date"] = start.isoformat()
    c["renewal_date"] = renewal.isoformat()
    c["account_manager"] = rng.choice(ACCOUNT_MANAGERS)
    c["technical_lead"] = rng.choice(TECH_LEADS)
    base = {"Tier 1": (1, 3), "Tier 2": (2, 4), "Tier 3": (3, 5), "Tier 4": (3, 5)}[c["service_tier"]]
    maturity = rng.randint(*base)
    if status in ("At-risk or remediation", "Legacy contract"):
        maturity -= 1
    if status == "Onboarding":
        maturity = min(maturity, 3)
    c["maturity_score"] = max(1, min(5, maturity))
    legal, display = make_name(c["industry"], c["primary_region"], used_names)
    c["legal_name"], c["display_name"] = legal, display
    notes = []
    if rng.random() < 0.62:
        notes.append(rng.choice(GENERIC_NOTES))
    if rng.random() < 0.55 and INDUSTRY_NOTES.get(c["industry"]):
        notes.append(rng.choice(INDUSTRY_NOTES[c["industry"]]))
    if c["stack_archetype"] == "ARCH-08":
        target = rng.choice(["ARCH-01", "ARCH-01", "ARCH-04"])
        notes.append(f"On the legacy archetype; migration to {target} is on the roadmap.")
    c["notes"] = " ".join(notes)

# ---------------------------------------------------------------- write CSV
FIELDS = ["client_id", "legal_name", "display_name", "industry", "size_band",
          "user_count", "device_count", "service_tier", "tier_name", "status",
          "contract_start_date", "renewal_date", "primary_region", "site_count",
          "stack_archetype", "compliance_flags", "account_manager",
          "technical_lead", "maturity_score", "notes"]
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", newline="", encoding="utf-8") as fh:
    writer = csv.DictWriter(fh, fieldnames=FIELDS)
    writer.writeheader()
    for c in clients:
        row = {k: c[k] for k in FIELDS if k != "tier_name"}
        row["tier_name"] = TIER_NAMES[c["service_tier"]]
        writer.writerow(row)

# ---------------------------------------------------------------- validation
def counts(key, transform=None):
    out = {}
    for c in clients:
        v = transform(c) if transform else c[key]
        out[v] = out.get(v, 0) + 1
    return out

def check(label, actual, expected):
    ok = actual == expected
    print(f"{'PASS' if ok else 'FAIL'}  {label}: {actual}" + ("" if ok else f"  expected {expected}"))
    return ok

results = []
results.append(check("row count", len(clients), 100))
results.append(check("industry", counts("industry"), INDUSTRY_QUOTA))
results.append(check("size band", counts("size_band"), BAND_QUOTA))
results.append(check("service tier", counts("service_tier"), TIER_QUOTA))
results.append(check("lifecycle status", counts("status"), STATUS_QUOTA))
results.append(check("site buckets", counts("site_count", lambda c: "1" if c["site_count"] == 1 else
                                            "2-3" if c["site_count"] <= 3 else
                                            "4-8" if c["site_count"] <= 8 else "9+"),
                     SITE_BUCKET_QUOTA))
results.append(check("archetypes", counts("stack_archetype"), ARCH_QUOTA))
results.append(check("clients with compliance flags",
                     sum(1 for c in clients if c["compliance_flags"]), COMPLIANCE_TARGET))
results.append(check("unique legal names", len({c["legal_name"] for c in clients}), 100))
results.append(check("unique display names", len({c["display_name"] for c in clients}), 100))
viol = [c["client_id"] for c in clients if c["service_tier"] == "Tier 4"
        and not (c["user_count"] >= 25 and c["industry"] in TIER4_INDUSTRIES)]
results.append(check("tier 4 plausibility violations", len(viol), 0))
viol = [c["client_id"] for c in clients
        if (c["site_count"] >= 9 and c["user_count"] < 75)
        or (4 <= c["site_count"] <= 8 and c["user_count"] < 25)]
results.append(check("site plausibility violations", len(viol), 0))
viol = [c["client_id"] for c in clients if c["service_tier"] == "Tier 4"
        and c["stack_archetype"] in ("ARCH-07", "ARCH-08")]
results.append(check("tier 4 on legacy or value stack violations", len(viol), 0))
viol = [c["client_id"] for c in clients
        if not (BAND_RANGES[c["size_band"]][0] <= c["user_count"] <= BAND_RANGES[c["size_band"]][1])]
results.append(check("user count outside band violations", len(viol), 0))
print("ALL VALIDATION PASSED" if all(results) else "VALIDATION FAILURES PRESENT")
