// MSP Documentation Core + Adaptive Onboarding Engine (synthetic/local working store).
// Proven IT-documentation foundation (organizations, documents + immutable revisions,
// vault-pointer passwords, configurations, 3-level templates) with Brain Graph projection
// and adaptive onboarding (cloud / hybrid / on-prem) on top.
//
// Hard rules:
// - NEVER store plaintext passwords, secrets, or API keys (vault pointers only, HTTP 422 on secrets).
// - NEVER invent fake MSP standard guide prose (templates are structural placeholders until
//   the owner's knock-knock MSP guide pack is imported).
// - Atomic writes to gitignored local store only (.brain/msp-doc-store.json).

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { scanPrivacy } from "./ask-stub.mjs";

export const DOC_SCHEMA_VERSION = "msp-doc-core.v1";
export const DOC_LEVELS = new Set(["guide", "client-profile", "user-profile"]);
export const IDENTITY_MODELS = new Set(["cloud", "hybrid", "on-prem"]);
export const DOC_DOMAINS = new Set([
  "documents",
  "passwords",
  "configurations",
  "security",
  "microsoft-365",
  "mfa",
  "operations"
]);
export const DOC_STATUSES = new Set(["draft", "reviewed", "verified", "stale"]);
export const PASSWORD_CATEGORIES = new Set(["admin", "m365", "network", "firewall", "backup", "mfa", "directory", "other"]);
export const VAULT_PROVIDERS = new Set(["1password", "bitwarden", "keeper", "azure-keyvault", "it-vault-ref"]);
export const CONFIG_TYPES = new Set([
  "firewall",
  "server",
  "domain-controller",
  "workstation",
  "switch",
  "ap",
  "tenant",
  "backup-appliance",
  "saas-app",
  "network"
]);
const FORBIDDEN_SECRET_KEYS = new Set([
  "password",
  "plaintext",
  "plaintextPassword",
  "passwordValue",
  "secret",
  "secretValue",
  "apiKey",
  "privateKey",
  "token",
  "accessToken",
  "clientSecret"
]);

const EXPECTED_CLIENT_DOMAINS = [
  { id: "documents", label: "Documents & Guides" },
  { id: "passwords", label: "Passwords (Vault Pointers)" },
  { id: "configurations", label: "Configurations & Assets" },
  { id: "security", label: "Security Posture" },
  { id: "microsoft-365", label: "Microsoft 365" },
  { id: "mfa", label: "MFA & Conditional Access" }
];

// Structural blueprints only — explicitly awaiting owner's knock-knock MSP standard guide content.
const SEED_TEMPLATES = [
  {
    templateId: "tpl-guide-user-creation",
    title: "User Creation & Onboarding Guide",
    level: "guide",
    domain: "operations",
    conditions: ["cloud", "hybrid", "on-prem"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["Prerequisites", "Identity Provisioning (Cloud / Hybrid / On-Prem)", "Licensing & Groups", "MFA Enrollment", "Verification & Handoff"],
    bodyTemplate: "Structural placeholder awaiting standard MSP guide content. Conditions: {{identityModel}}."
  },
  {
    templateId: "tpl-guide-user-offboarding",
    title: "User Offboarding & Access Revocation Guide",
    level: "guide",
    domain: "security",
    conditions: ["cloud", "hybrid", "on-prem"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["Immediate Session Revoke", "Mailbox & Data Retention", "Device Recovery", "License Reclamation"],
    bodyTemplate: "Structural placeholder awaiting standard MSP guide content. Conditions: {{identityModel}}."
  },
  {
    templateId: "tpl-client-overview",
    title: "Client Environment Overview",
    level: "client-profile",
    domain: "documents",
    conditions: ["cloud", "hybrid", "on-prem"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["Organization Profile", "Sites & Locations", "Identity Model", "Key Contacts & Escalation"],
    bodyTemplate: "Client profile for {{orgName}} (Identity: {{identityModel}}, Users: {{userCount}}, Sites: {{sites}}). Review and complete all sections."
  },
  {
    templateId: "tpl-client-m365",
    title: "Microsoft 365 Tenant Configuration",
    level: "client-profile",
    domain: "microsoft-365",
    conditions: ["cloud", "hybrid"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["Tenant ID & Verified Domains", "Licensing Baseline", "Exchange & SharePoint Policies", "Admin Roles & Break-Glass"],
    bodyTemplate: "Microsoft 365 profile for {{orgName}} ({{identityModel}}). Confirm tenant domains, licensing, and break-glass vault pointer."
  },
  {
    templateId: "tpl-client-mfa",
    title: "MFA & Conditional Access Baseline",
    level: "client-profile",
    domain: "mfa",
    conditions: ["cloud", "hybrid", "on-prem"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["MFA Provider", "Enforced Scope", "Break-Glass Exclusions", "Recovery Process"],
    bodyTemplate: "MFA policy for {{orgName}} (Provider: {{mfaProvider}}). Confirm enforcement scope and break-glass exclusions."
  },
  {
    templateId: "tpl-client-security",
    title: "Security & Backup Posture",
    level: "client-profile",
    domain: "security",
    conditions: ["cloud", "hybrid", "on-prem"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["EDR / AV Coverage", "Firewall & Network Segmentation", "Backup Platform & Restore Cadence", "Compliance Obligations"],
    bodyTemplate: "Security & backup posture for {{orgName}} (Backup: {{backupPlatform}}). Verify last restore test and compliance scope."
  },
  {
    templateId: "tpl-client-hybrid-sync",
    title: "Hybrid Identity & AD Connect Sync Runbook",
    level: "client-profile",
    domain: "microsoft-365",
    conditions: ["hybrid"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["AD Connect Host", "Sync Schedule & OUs", "Password Hash Sync / Seamless SSO", "Troubleshooting"],
    bodyTemplate: "Hybrid identity sync profile for {{orgName}}. Confirm AD Connect host, synced OUs, and sync health."
  },
  {
    templateId: "tpl-user-profile-standard",
    title: "Standard User Profile & Role Matrix",
    level: "user-profile",
    domain: "documents",
    conditions: ["cloud", "hybrid", "on-prem"],
    contentSource: "structural-placeholder-awaiting-standard",
    sections: ["Standard Role Groups", "Required Applications", "Shared Mailboxes / Drives", "Device & Access Baseline"],
    bodyTemplate: "User-profile baseline for {{orgName}} ({{identityModel}}). Define standard role groups, apps, and access matrix."
  }
];

export const ONBOARDING_QUESTIONS = [
  { id: "name", question: "What is the client / organization name?", required: true, type: "string" },
  { id: "identityModel", question: "Is their identity setup cloud-only, hybrid, or on-prem?", required: true, options: ["cloud", "hybrid", "on-prem"] },
  { id: "m365Enabled", question: "Do they use Microsoft 365?", required: false, type: "boolean", default: true },
  { id: "mfaProvider", question: "Which MFA provider do they use (e.g. Entra MFA, Duo, Okta)?", required: false, type: "string", default: "Entra MFA" },
  { id: "backupPlatform", question: "What backup platform protects their data (e.g. Veeam, Datto, Acronis, M365 Backup)?", required: false, type: "string", default: "TBD" },
  { id: "userCount", question: "Roughly how many users?", required: false, type: "number", default: 25 },
  { id: "sites", question: "What site(s) or locations do they operate from?", required: false, type: "string[]", default: ["HQ"] }
];

function todayUtcDate() {
  return new Date().toISOString().slice(0, 10);
}

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "item";
}

function uniqueId(prefix, baseSlug, existingSet) {
  let candidate = `${prefix}-${baseSlug}`;
  let n = 2;
  while (existingSet.has(candidate)) {
    candidate = `${prefix}-${baseSlug}-${n}`;
    n++;
  }
  return candidate;
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function checkNoForbiddenKeys(obj) {
  const bad = Object.keys(obj || {}).filter((k) => FORBIDDEN_SECRET_KEYS.has(k));
  if (bad.length > 0) {
    return { ok: false, status: 422, error: "plaintext_secret_forbidden", fields: bad, note: "Store vault pointers (vaultRef) only — never plaintext passwords or secrets." };
  }
  return { ok: true };
}

function scanFieldsPrivacy(obj, fields) {
  for (const f of fields) {
    if (typeof obj[f] === "string" && obj[f]) {
      const p = scanPrivacy(obj[f]);
      if (!p.clean) {
        return { ok: false, status: 422, error: "privacy_refused", field: f, patterns: p.patterns };
      }
    }
  }
  return { ok: true };
}

function defaultEmptyStore() {
  return {
    schemaVersion: DOC_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    templates: SEED_TEMPLATES.map((t) => ({ ...t })),
    organizations: [],
    documents: [],
    revisions: [],
    passwords: [],
    configurations: []
  };
}

export function loadDocStore(storeFile) {
  if (!storeFile || !fs.existsSync(storeFile)) {
    return defaultEmptyStore();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    if (parsed && Array.isArray(parsed.organizations)) {
      if (!Array.isArray(parsed.templates) || parsed.templates.length === 0) {
        parsed.templates = SEED_TEMPLATES.map((t) => ({ ...t }));
      }
      if (!Array.isArray(parsed.documents)) parsed.documents = [];
      if (!Array.isArray(parsed.revisions)) parsed.revisions = [];
      if (!Array.isArray(parsed.passwords)) parsed.passwords = [];
      if (!Array.isArray(parsed.configurations)) parsed.configurations = [];
      return parsed;
    }
  } catch (err) {
    console.warn(`[msp-doc-core] corrupt store file, falling back to empty seed: ${err.message}`);
  }
  return defaultEmptyStore();
}

function saveDocStore(storeFile, store) {
  store.updatedAt = new Date().toISOString();
  if (storeFile) writeJsonAtomic(storeFile, store);
}

function summarizeOrg(store, org) {
  const docs = store.documents.filter((d) => d.orgId === org.orgId);
  const pws = store.passwords.filter((p) => p.orgId === org.orgId);
  const cfgs = store.configurations.filter((c) => c.orgId === org.orgId);
  const revs = store.revisions.filter((r) => r.orgId === org.orgId);
  const openQuestions = [];
  for (const d of docs) {
    if (d.status === "draft" || d.status === "stale") {
      openQuestions.push({
        id: `Q-${d.docId}`,
        targetType: "document",
        targetId: d.docId,
        domain: d.domain,
        level: d.level,
        question: `Review and verify "${d.title}" (${d.level}, status: ${d.status}).`
      });
    }
  }
  for (const p of pws) {
    if (!p.vaultRef || p.vaultRef.includes("TBD")) {
      openQuestions.push({
        id: `Q-${p.pwId}`,
        targetType: "password",
        targetId: p.pwId,
        domain: "passwords",
        question: `Link vault pointer for "${p.name}" (${p.category}). Never paste the raw password.`
      });
    }
  }
  for (const c of cfgs) {
    if (c.status === "draft" || c.status === "needs-review") {
      openQuestions.push({
        id: `Q-${c.cfgId}`,
        targetType: "configuration",
        targetId: c.cfgId,
        domain: "configurations",
        question: `Confirm model/serial/status for ${c.type} "${c.name}".`
      });
    }
  }
  return {
    documentsCount: docs.length,
    revisionsCount: revs.length,
    passwordsCount: pws.length,
    configurationsCount: cfgs.length,
    verifiedDocs: docs.filter((d) => d.status === "verified").length,
    draftDocs: docs.filter((d) => d.status === "draft").length,
    openQuestionsCount: openQuestions.length,
    openQuestions
  };
}

// ---------- Templates ----------
export function listTemplates({ storeFile, level, condition } = {}) {
  const store = loadDocStore(storeFile);
  let items = store.templates.slice();
  if (level) {
    const l = String(level).trim().toLowerCase();
    if (!DOC_LEVELS.has(l)) return { ok: false, status: 400, error: "invalid_level", allowed: Array.from(DOC_LEVELS) };
    items = items.filter((t) => t.level === l);
  }
  if (condition) {
    const c = String(condition).trim().toLowerCase();
    if (!IDENTITY_MODELS.has(c)) return { ok: false, status: 400, error: "invalid_condition", allowed: Array.from(IDENTITY_MODELS) };
    items = items.filter((t) => Array.isArray(t.conditions) && t.conditions.includes(c));
  }
  return {
    ok: true,
    status: 200,
    source: "msp-doc-core",
    standardContentStatus: "awaiting-knock-knock-msp-guides",
    count: items.length,
    templates: items
  };
}

export function createTemplate({ storeFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "template body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["title", "bodyTemplate"]);
  if (!priv.ok) return priv;

  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 140) return { ok: false, status: 400, error: "title required (1..140 chars)" };
  const level = String(body.level || "guide").trim().toLowerCase();
  if (!DOC_LEVELS.has(level)) return { ok: false, status: 400, error: "invalid_level", allowed: Array.from(DOC_LEVELS) };
  const domain = String(body.domain || "documents").trim().toLowerCase();
  if (!DOC_DOMAINS.has(domain)) return { ok: false, status: 400, error: "invalid_domain", allowed: Array.from(DOC_DOMAINS) };
  const conditions = Array.isArray(body.conditions) && body.conditions.length
    ? body.conditions.map((c) => String(c).trim().toLowerCase())
    : ["cloud", "hybrid", "on-prem"];
  if (conditions.some((c) => !IDENTITY_MODELS.has(c))) {
    return { ok: false, status: 400, error: "invalid_conditions", allowed: Array.from(IDENTITY_MODELS) };
  }

  const store = loadDocStore(storeFile);
  const existing = new Set(store.templates.map((t) => t.templateId));
  const templateId = uniqueId("tpl", slugify(title), existing);
  const tpl = {
    templateId,
    title,
    level,
    domain,
    conditions,
    contentSource: body.contentSource === "standard-imported" ? "standard-imported" : "custom",
    sections: Array.isArray(body.sections) ? body.sections.map((s) => String(s).trim()).filter(Boolean).slice(0, 20) : [],
    bodyTemplate: typeof body.bodyTemplate === "string" ? body.bodyTemplate.trim().slice(0, 8000) : ""
  };
  store.templates.push(tpl);
  saveDocStore(storeFile, store);
  return { ok: true, status: 201, source: "msp-doc-core", template: tpl };
}

// ---------- Organizations ----------
export function listOrganizations({ storeFile } = {}) {
  const store = loadDocStore(storeFile);
  const organizations = store.organizations.map((org) => {
    const s = summarizeOrg(store, org);
    return {
      ...org,
      counts: {
        documents: s.documentsCount,
        revisions: s.revisionsCount,
        passwords: s.passwordsCount,
        configurations: s.configurationsCount,
        verifiedDocs: s.verifiedDocs,
        draftDocs: s.draftDocs,
        openQuestions: s.openQuestionsCount
      }
    };
  });
  return { ok: true, status: 200, source: "msp-doc-core", count: organizations.length, organizations };
}

export function createOrganization({ storeFile, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "organization body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["name", "industry", "mfaProvider", "backupPlatform"]);
  if (!priv.ok) return priv;

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) return { ok: false, status: 400, error: "name required (1..120 chars)" };

  const identityModel = String(body.identityModel || "hybrid").trim().toLowerCase();
  if (!IDENTITY_MODELS.has(identityModel)) {
    return { ok: false, status: 400, error: "invalid_identity_model", allowed: Array.from(IDENTITY_MODELS) };
  }

  const store = loadDocStore(storeFile);
  if (store.organizations.some((o) => o.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, status: 409, error: "duplicate_organization_name", name };
  }

  const existing = new Set(store.organizations.map((o) => o.orgId));
  const orgId = uniqueId("org", slugify(name), existing);
  const now = new Date().toISOString();
  const m365Enabled = body.m365Enabled !== undefined ? Boolean(body.m365Enabled) : identityModel !== "on-prem";
  const sites = Array.isArray(body.sites) && body.sites.length
    ? body.sites.map((s) => String(s).trim()).filter(Boolean).slice(0, 20)
    : ["HQ"];

  const org = {
    orgId,
    name,
    identityModel,
    m365Enabled,
    mfaProvider: typeof body.mfaProvider === "string" && body.mfaProvider.trim() ? body.mfaProvider.trim().slice(0, 80) : (m365Enabled ? "Entra MFA" : "TBD"),
    backupPlatform: typeof body.backupPlatform === "string" && body.backupPlatform.trim() ? body.backupPlatform.trim().slice(0, 80) : "TBD",
    industry: typeof body.industry === "string" && body.industry.trim() ? body.industry.trim().slice(0, 80) : "General",
    tier: typeof body.tier === "string" && body.tier.trim() ? body.tier.trim().slice(0, 40) : "standard",
    userCount: Number.isInteger(Number(body.userCount)) && Number(body.userCount) >= 0 ? Number(body.userCount) : 25,
    sites,
    domains: EXPECTED_CLIENT_DOMAINS.filter((d) => m365Enabled || d.id !== "microsoft-365").map((d) => d.id),
    createdAt: now,
    updatedAt: now
  };
  store.organizations.push(org);
  saveDocStore(storeFile, store);
  return { ok: true, status: 201, source: "msp-doc-core", orgId, organization: org };
}

export function getOrganization({ storeFile, orgId } = {}) {
  const store = loadDocStore(storeFile);
  const org = store.organizations.find((o) => o.orgId === orgId);
  if (!org) return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  const s = summarizeOrg(store, org);
  const documents = store.documents.filter((d) => d.orgId === orgId);
  const passwords = store.passwords.filter((p) => p.orgId === orgId);
  const configurations = store.configurations.filter((c) => c.orgId === orgId);
  return {
    ok: true,
    status: 200,
    source: "msp-doc-core",
    organization: org,
    counts: {
      documents: s.documentsCount,
      revisions: s.revisionsCount,
      passwords: s.passwordsCount,
      configurations: s.configurationsCount,
      verifiedDocs: s.verifiedDocs,
      draftDocs: s.draftDocs,
      openQuestions: s.openQuestionsCount
    },
    domains: org.domains.map((domId) => ({
      domain: domId,
      documents: documents.filter((d) => d.domain === domId),
      passwords: domId === "passwords" ? passwords : [],
      configurations: domId === "configurations" ? configurations : []
    })),
    documents,
    passwords,
    configurations,
    openQuestions: s.openQuestions
  };
}

export function patchOrganization({ storeFile, orgId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "patch body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["name", "industry", "mfaProvider", "backupPlatform"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  const org = store.organizations.find((o) => o.orgId === orgId);
  if (!org) return { ok: false, status: 404, error: `organization not found: ${orgId}` };

  const allowed = new Set(["name", "identityModel", "m365Enabled", "mfaProvider", "backupPlatform", "industry", "tier", "userCount", "sites"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length > 0) return { ok: false, status: 400, error: "unknown_field", fields: unknown };

  if (body.name !== undefined) {
    const nm = String(body.name).trim();
    if (!nm || nm.length > 120) return { ok: false, status: 400, error: "name must be 1..120 chars" };
    if (store.organizations.some((o) => o.orgId !== orgId && o.name.toLowerCase() === nm.toLowerCase())) {
      return { ok: false, status: 409, error: "duplicate_organization_name", name: nm };
    }
    org.name = nm;
  }
  if (body.identityModel !== undefined) {
    const im = String(body.identityModel).trim().toLowerCase();
    if (!IDENTITY_MODELS.has(im)) return { ok: false, status: 400, error: "invalid_identity_model", allowed: Array.from(IDENTITY_MODELS) };
    org.identityModel = im;
  }
  if (body.m365Enabled !== undefined) org.m365Enabled = Boolean(body.m365Enabled);
  if (body.mfaProvider !== undefined) org.mfaProvider = String(body.mfaProvider).trim().slice(0, 80);
  if (body.backupPlatform !== undefined) org.backupPlatform = String(body.backupPlatform).trim().slice(0, 80);
  if (body.industry !== undefined) org.industry = String(body.industry).trim().slice(0, 80);
  if (body.tier !== undefined) org.tier = String(body.tier).trim().slice(0, 40);
  if (body.userCount !== undefined) {
    const n = Number(body.userCount);
    if (!Number.isInteger(n) || n < 0) return { ok: false, status: 400, error: "userCount must be a non-negative integer" };
    org.userCount = n;
  }
  if (body.sites !== undefined) {
    if (!Array.isArray(body.sites)) return { ok: false, status: 400, error: "sites must be an array of strings" };
    org.sites = body.sites.map((s) => String(s).trim()).filter(Boolean).slice(0, 20);
  }
  org.updatedAt = new Date().toISOString();
  saveDocStore(storeFile, store);
  return { ok: true, status: 200, source: "msp-doc-core", organization: org };
}

// ---------- Documents & Immutable Revisions ----------
function appendRevision(store, doc, { reason = "initial", before = null } = {}) {
  const revId = `rev-${doc.docId}-v${doc.version}`;
  const rev = {
    revId,
    docId: doc.docId,
    orgId: doc.orgId,
    version: doc.version,
    at: new Date().toISOString(),
    reason,
    title: doc.title,
    level: doc.level,
    domain: doc.domain,
    status: doc.status,
    bodySha256: createHash("sha256").update(doc.body || "").digest("hex").slice(0, 16),
    ...(before ? { before } : {}),
    snapshot: { title: doc.title, body: doc.body, status: doc.status, conditions: doc.conditions }
  };
  store.revisions.push(rev);
  return rev;
}

export function listDocuments({ storeFile, orgId, level, domain, status } = {}) {
  const store = loadDocStore(storeFile);
  if (orgId && !store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  let items = orgId ? store.documents.filter((d) => d.orgId === orgId) : store.documents.slice();
  if (level) {
    const l = String(level).trim().toLowerCase();
    if (!DOC_LEVELS.has(l)) return { ok: false, status: 400, error: "invalid_level", allowed: Array.from(DOC_LEVELS) };
    items = items.filter((d) => d.level === l);
  }
  if (domain) {
    const dom = String(domain).trim().toLowerCase();
    if (!DOC_DOMAINS.has(dom)) return { ok: false, status: 400, error: "invalid_domain", allowed: Array.from(DOC_DOMAINS) };
    items = items.filter((d) => d.domain === dom);
  }
  if (status) {
    const st = String(status).trim().toLowerCase();
    if (!DOC_STATUSES.has(st)) return { ok: false, status: 400, error: "invalid_status", allowed: Array.from(DOC_STATUSES) };
    items = items.filter((d) => d.status === st);
  }
  return { ok: true, status: 200, source: "msp-doc-core", count: items.length, documents: items };
}

export function createDocument({ storeFile, orgId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "document body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["title", "body", "reason"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  if (!store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 160) return { ok: false, status: 400, error: "title required (1..160 chars)" };
  const level = String(body.level || "client-profile").trim().toLowerCase();
  if (!DOC_LEVELS.has(level)) return { ok: false, status: 400, error: "invalid_level", allowed: Array.from(DOC_LEVELS) };
  const domain = String(body.domain || "documents").trim().toLowerCase();
  if (!DOC_DOMAINS.has(domain)) return { ok: false, status: 400, error: "invalid_domain", allowed: Array.from(DOC_DOMAINS) };
  const status = String(body.status || "draft").trim().toLowerCase();
  if (!DOC_STATUSES.has(status)) return { ok: false, status: 400, error: "invalid_status", allowed: Array.from(DOC_STATUSES) };
  const conditions = Array.isArray(body.conditions) && body.conditions.length
    ? body.conditions.map((c) => String(c).trim().toLowerCase())
    : ["cloud", "hybrid", "on-prem"];
  if (conditions.some((c) => !IDENTITY_MODELS.has(c))) {
    return { ok: false, status: 400, error: "invalid_conditions", allowed: Array.from(IDENTITY_MODELS) };
  }

  const existing = new Set(store.documents.map((d) => d.docId));
  const docId = uniqueId("doc", `${orgId.replace(/^org-/, "")}-${slugify(title)}`, existing);
  const now = new Date().toISOString();
  const doc = {
    docId,
    orgId,
    title,
    level,
    domain,
    conditions,
    status,
    templateId: typeof body.templateId === "string" ? body.templateId : null,
    contentSource: body.contentSource || "manual",
    body: typeof body.body === "string" ? body.body.trim().slice(0, 12000) : "",
    version: 1,
    lastVerified: status === "verified" ? todayUtcDate() : null,
    createdAt: now,
    updatedAt: now
  };
  store.documents.push(doc);
  const revision = appendRevision(store, doc, { reason: typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "created" });
  saveDocStore(storeFile, store);
  return { ok: true, status: 201, source: "msp-doc-core", docId, document: doc, revision };
}

export function getDocument({ storeFile, docId } = {}) {
  const store = loadDocStore(storeFile);
  const doc = store.documents.find((d) => d.docId === docId);
  if (!doc) return { ok: false, status: 404, error: `document not found: ${docId}` };
  const revisions = store.revisions.filter((r) => r.docId === docId).reverse();
  return { ok: true, status: 200, source: "msp-doc-core", document: doc, revisionCount: revisions.length, latestRevision: revisions[0] || null };
}

export function patchDocument({ storeFile, docId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "patch body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["title", "body", "reason"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  const doc = store.documents.find((d) => d.docId === docId);
  if (!doc) return { ok: false, status: 404, error: `document not found: ${docId}` };

  const allowed = new Set(["title", "body", "level", "domain", "conditions", "status", "lastVerified", "reason"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length > 0) return { ok: false, status: 400, error: "unknown_field", fields: unknown };

  const before = { title: doc.title, status: doc.status, version: doc.version, domain: doc.domain };

  if (body.title !== undefined) {
    const t = String(body.title).trim();
    if (!t || t.length > 160) return { ok: false, status: 400, error: "title must be 1..160 chars" };
    doc.title = t;
  }
  if (body.body !== undefined) {
    if (typeof body.body !== "string") return { ok: false, status: 400, error: "body must be a string" };
    doc.body = body.body.trim().slice(0, 12000);
  }
  if (body.level !== undefined) {
    const l = String(body.level).trim().toLowerCase();
    if (!DOC_LEVELS.has(l)) return { ok: false, status: 400, error: "invalid_level", allowed: Array.from(DOC_LEVELS) };
    doc.level = l;
  }
  if (body.domain !== undefined) {
    const dom = String(body.domain).trim().toLowerCase();
    if (!DOC_DOMAINS.has(dom)) return { ok: false, status: 400, error: "invalid_domain", allowed: Array.from(DOC_DOMAINS) };
    doc.domain = dom;
  }
  if (body.conditions !== undefined) {
    if (!Array.isArray(body.conditions) || body.conditions.some((c) => !IDENTITY_MODELS.has(String(c).trim().toLowerCase()))) {
      return { ok: false, status: 400, error: "invalid_conditions", allowed: Array.from(IDENTITY_MODELS) };
    }
    doc.conditions = body.conditions.map((c) => String(c).trim().toLowerCase());
  }
  if (body.status !== undefined) {
    const st = String(body.status).trim().toLowerCase();
    if (!DOC_STATUSES.has(st)) return { ok: false, status: 400, error: "invalid_status", allowed: Array.from(DOC_STATUSES) };
    doc.status = st;
    if (st === "verified" && !body.lastVerified) doc.lastVerified = todayUtcDate();
  }
  if (body.lastVerified !== undefined) {
    const lv = String(body.lastVerified).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lv)) return { ok: false, status: 400, error: "lastVerified must be YYYY-MM-DD" };
    doc.lastVerified = lv;
  }

  doc.version += 1;
  doc.updatedAt = new Date().toISOString();
  const revision = appendRevision(store, doc, {
    reason: typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "manual_edit",
    before
  });
  saveDocStore(storeFile, store);
  return { ok: true, status: 200, source: "msp-doc-core", document: doc, revision };
}

export function listDocumentRevisions({ storeFile, docId } = {}) {
  const store = loadDocStore(storeFile);
  if (!store.documents.some((d) => d.docId === docId)) {
    return { ok: false, status: 404, error: `document not found: ${docId}` };
  }
  const revisions = store.revisions.filter((r) => r.docId === docId).reverse();
  return { ok: true, status: 200, source: "msp-doc-core", docId, count: revisions.length, revisions };
}

// ---------- Passwords (Vault-Pointer Secret Handling ONLY) ----------
export function listPasswords({ storeFile, orgId } = {}) {
  const store = loadDocStore(storeFile);
  if (!store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  const passwords = store.passwords.filter((p) => p.orgId === orgId);
  return { ok: true, status: 200, source: "msp-doc-core", count: passwords.length, passwords };
}

export function createPasswordPointer({ storeFile, orgId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "password pointer body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["name", "username", "vaultRef", "notes"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  if (!store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) return { ok: false, status: 400, error: "name required (1..120 chars)" };
  const category = String(body.category || "admin").trim().toLowerCase();
  if (!PASSWORD_CATEGORIES.has(category)) return { ok: false, status: 400, error: "invalid_category", allowed: Array.from(PASSWORD_CATEGORIES) };
  const vaultProvider = String(body.vaultProvider || "it-vault-ref").trim().toLowerCase();
  if (!VAULT_PROVIDERS.has(vaultProvider)) return { ok: false, status: 400, error: "invalid_vault_provider", allowed: Array.from(VAULT_PROVIDERS) };
  const vaultRef = typeof body.vaultRef === "string" ? body.vaultRef.trim() : "";
  if (!vaultRef || !/^(vault:\/\/|https:\/\/|op:\/\/|bw:\/\/)/i.test(vaultRef)) {
    return { ok: false, status: 400, error: "vaultRef must be a valid vault pointer URI (vault://, op://, bw://, or https://)" };
  }

  const existing = new Set(store.passwords.map((p) => p.pwId));
  const pwId = uniqueId("pw", `${orgId.replace(/^org-/, "")}-${slugify(name)}`, existing);
  const now = new Date().toISOString();
  const entry = {
    pwId,
    orgId,
    name,
    category,
    username: typeof body.username === "string" ? body.username.trim().slice(0, 120) : "",
    vaultProvider,
    vaultRef: vaultRef.slice(0, 240),
    mfaRequired: body.mfaRequired !== undefined ? Boolean(body.mfaRequired) : true,
    rotationDays: Number.isInteger(Number(body.rotationDays)) && Number(body.rotationDays) > 0 ? Number(body.rotationDays) : 90,
    lastRotated: typeof body.lastRotated === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.lastRotated) ? body.lastRotated : null,
    notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 500) : "",
    createdAt: now,
    updatedAt: now
  };
  store.passwords.push(entry);
  saveDocStore(storeFile, store);
  return { ok: true, status: 201, source: "msp-doc-core", pwId, password: entry };
}

export function patchPasswordPointer({ storeFile, pwId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "patch body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["name", "username", "vaultRef", "notes"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  const entry = store.passwords.find((p) => p.pwId === pwId);
  if (!entry) return { ok: false, status: 404, error: `password pointer not found: ${pwId}` };

  const allowed = new Set(["name", "category", "username", "vaultProvider", "vaultRef", "mfaRequired", "rotationDays", "lastRotated", "notes"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length > 0) return { ok: false, status: 400, error: "unknown_field", fields: unknown };

  if (body.name !== undefined) entry.name = String(body.name).trim().slice(0, 120);
  if (body.category !== undefined) {
    const c = String(body.category).trim().toLowerCase();
    if (!PASSWORD_CATEGORIES.has(c)) return { ok: false, status: 400, error: "invalid_category", allowed: Array.from(PASSWORD_CATEGORIES) };
    entry.category = c;
  }
  if (body.username !== undefined) entry.username = String(body.username).trim().slice(0, 120);
  if (body.vaultProvider !== undefined) {
    const vp = String(body.vaultProvider).trim().toLowerCase();
    if (!VAULT_PROVIDERS.has(vp)) return { ok: false, status: 400, error: "invalid_vault_provider", allowed: Array.from(VAULT_PROVIDERS) };
    entry.vaultProvider = vp;
  }
  if (body.vaultRef !== undefined) {
    const vr = String(body.vaultRef).trim();
    if (!/^(vault:\/\/|https:\/\/|op:\/\/|bw:\/\/)/i.test(vr)) {
      return { ok: false, status: 400, error: "vaultRef must be a valid vault pointer URI" };
    }
    entry.vaultRef = vr.slice(0, 240);
  }
  if (body.mfaRequired !== undefined) entry.mfaRequired = Boolean(body.mfaRequired);
  if (body.rotationDays !== undefined) {
    const n = Number(body.rotationDays);
    if (!Number.isInteger(n) || n < 1) return { ok: false, status: 400, error: "rotationDays must be a positive integer" };
    entry.rotationDays = n;
  }
  if (body.lastRotated !== undefined) {
    const lr = String(body.lastRotated).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lr)) return { ok: false, status: 400, error: "lastRotated must be YYYY-MM-DD" };
    entry.lastRotated = lr;
  }
  if (body.notes !== undefined) entry.notes = String(body.notes).trim().slice(0, 500);

  entry.updatedAt = new Date().toISOString();
  saveDocStore(storeFile, store);
  return { ok: true, status: 200, source: "msp-doc-core", password: entry };
}

// ---------- Configurations (Assets / CIs) ----------
export function listConfigurations({ storeFile, orgId } = {}) {
  const store = loadDocStore(storeFile);
  if (!store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  const configurations = store.configurations.filter((c) => c.orgId === orgId);
  return { ok: true, status: 200, source: "msp-doc-core", count: configurations.length, configurations };
}

export function createConfiguration({ storeFile, orgId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "configuration body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["name", "vendor", "model", "serial", "os", "notes"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  if (!store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) return { ok: false, status: 400, error: "name required (1..120 chars)" };
  const type = String(body.type || "server").trim().toLowerCase();
  if (!CONFIG_TYPES.has(type)) return { ok: false, status: 400, error: "invalid_type", allowed: Array.from(CONFIG_TYPES) };
  const environment = String(body.environment || "hybrid").trim().toLowerCase();
  if (!IDENTITY_MODELS.has(environment)) return { ok: false, status: 400, error: "invalid_environment", allowed: Array.from(IDENTITY_MODELS) };

  const existing = new Set(store.configurations.map((c) => c.cfgId));
  const cfgId = uniqueId("cfg", `${orgId.replace(/^org-/, "")}-${slugify(name)}`, existing);
  const now = new Date().toISOString();
  const cfg = {
    cfgId,
    orgId,
    name,
    type,
    vendor: typeof body.vendor === "string" ? body.vendor.trim().slice(0, 80) : "",
    model: typeof body.model === "string" ? body.model.trim().slice(0, 80) : "",
    serial: typeof body.serial === "string" ? body.serial.trim().slice(0, 80) : "",
    os: typeof body.os === "string" ? body.os.trim().slice(0, 80) : "",
    environment,
    status: typeof body.status === "string" && body.status.trim() ? body.status.trim().toLowerCase() : "active",
    lastVerified: typeof body.lastVerified === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.lastVerified) ? body.lastVerified : null,
    notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) : "",
    createdAt: now,
    updatedAt: now
  };
  store.configurations.push(cfg);
  saveDocStore(storeFile, store);
  return { ok: true, status: 201, source: "msp-doc-core", cfgId, configuration: cfg };
}

export function patchConfiguration({ storeFile, cfgId, body } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "patch body must be a JSON object" };
  }
  const secretCheck = checkNoForbiddenKeys(body);
  if (!secretCheck.ok) return secretCheck;
  const priv = scanFieldsPrivacy(body, ["name", "vendor", "model", "serial", "os", "notes"]);
  if (!priv.ok) return priv;

  const store = loadDocStore(storeFile);
  const cfg = store.configurations.find((c) => c.cfgId === cfgId);
  if (!cfg) return { ok: false, status: 404, error: `configuration not found: ${cfgId}` };

  const allowed = new Set(["name", "type", "vendor", "model", "serial", "os", "environment", "status", "lastVerified", "notes"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length > 0) return { ok: false, status: 400, error: "unknown_field", fields: unknown };

  if (body.name !== undefined) cfg.name = String(body.name).trim().slice(0, 120);
  if (body.type !== undefined) {
    const t = String(body.type).trim().toLowerCase();
    if (!CONFIG_TYPES.has(t)) return { ok: false, status: 400, error: "invalid_type", allowed: Array.from(CONFIG_TYPES) };
    cfg.type = t;
  }
  if (body.vendor !== undefined) cfg.vendor = String(body.vendor).trim().slice(0, 80);
  if (body.model !== undefined) cfg.model = String(body.model).trim().slice(0, 80);
  if (body.serial !== undefined) cfg.serial = String(body.serial).trim().slice(0, 80);
  if (body.os !== undefined) cfg.os = String(body.os).trim().slice(0, 80);
  if (body.environment !== undefined) {
    const env = String(body.environment).trim().toLowerCase();
    if (!IDENTITY_MODELS.has(env)) return { ok: false, status: 400, error: "invalid_environment", allowed: Array.from(IDENTITY_MODELS) };
    cfg.environment = env;
  }
  if (body.status !== undefined) cfg.status = String(body.status).trim().toLowerCase().slice(0, 40);
  if (body.lastVerified !== undefined) {
    const lv = String(body.lastVerified).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lv)) return { ok: false, status: 400, error: "lastVerified must be YYYY-MM-DD" };
    cfg.lastVerified = lv;
  }
  if (body.notes !== undefined) cfg.notes = String(body.notes).trim().slice(0, 1000);

  cfg.updatedAt = new Date().toISOString();
  saveDocStore(storeFile, store);
  return { ok: true, status: 200, source: "msp-doc-core", configuration: cfg };
}

// ---------- Adaptive Onboarding Engine ----------
function fillTemplate(str, vars) {
  return String(str || "").replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
}

export function onboardClient({ storeFile, body } = {}) {
  const createdOrg = createOrganization({ storeFile, body });
  if (!createdOrg.ok) return createdOrg;

  const org = createdOrg.organization;
  const orgId = org.orgId;
  const slug = orgId.replace(/^org-/, "");
  const store = loadDocStore(storeFile);
  const vars = {
    orgName: org.name,
    identityModel: org.identityModel,
    mfaProvider: org.mfaProvider,
    backupPlatform: org.backupPlatform,
    userCount: org.userCount,
    sites: org.sites.join(", ")
  };

  // 1) Instantiate conditional documents from templates matching identityModel & m365Enabled
  const createdDocs = [];
  const createdRevisions = [];
  const docIds = new Set(store.documents.map((d) => d.docId));
  for (const tpl of store.templates) {
    if (!Array.isArray(tpl.conditions) || !tpl.conditions.includes(org.identityModel)) continue;
    if (!org.m365Enabled && tpl.domain === "microsoft-365") continue;

    const docId = uniqueId("doc", `${slug}-${slugify(tpl.title)}`, docIds);
    docIds.add(docId);
    const now = new Date().toISOString();
    const doc = {
      docId,
      orgId,
      title: tpl.title,
      level: tpl.level,
      domain: tpl.domain,
      conditions: [org.identityModel],
      status: "draft",
      templateId: tpl.templateId,
      contentSource: tpl.contentSource,
      body: fillTemplate(tpl.bodyTemplate, vars),
      version: 1,
      lastVerified: null,
      createdAt: now,
      updatedAt: now
    };
    store.documents.push(doc);
    createdDocs.push(doc);
    createdRevisions.push(appendRevision(store, doc, { reason: `adaptive_onboard:${org.identityModel}` }));
  }

  // 2) Instantiate expected vault-pointer password slots (never plaintext!)
  const pwSpecs = [
    { name: "Primary Firewall Admin", category: "firewall", username: "fw-admin", slug: "firewall-admin" },
    { name: "Backup Console Admin", category: "backup", username: "backup-admin", slug: "backup-admin" }
  ];
  if (org.m365Enabled) {
    pwSpecs.push({ name: "M365 Global Admin Break-Glass", category: "m365", username: "breakglass@client.example", slug: "m365-breakglass" });
  }
  if (org.identityModel === "hybrid" || org.identityModel === "on-prem") {
    pwSpecs.push({ name: "Active Directory Domain Admin", category: "directory", username: "ad-admin", slug: "ad-domain-admin" });
  }
  const createdPasswords = [];
  const pwIds = new Set(store.passwords.map((p) => p.pwId));
  for (const spec of pwSpecs) {
    const pwId = uniqueId("pw", `${slug}-${spec.slug}`, pwIds);
    pwIds.add(pwId);
    const now = new Date().toISOString();
    const pw = {
      pwId,
      orgId,
      name: spec.name,
      category: spec.category,
      username: spec.username,
      vaultProvider: "it-vault-ref",
      vaultRef: `vault://${slug}/${spec.slug}-TBD`,
      mfaRequired: true,
      rotationDays: 90,
      lastRotated: null,
      notes: "Adaptive onboarding placeholder — link real vault item URI before go-live.",
      createdAt: now,
      updatedAt: now
    };
    store.passwords.push(pw);
    createdPasswords.push(pw);
  }

  // 3) Instantiate conditional configurations (assets / CIs)
  const cfgSpecs = [
    { name: `${org.sites[0] || "HQ"} Primary Firewall`, type: "firewall", environment: org.identityModel },
    { name: `${org.backupPlatform} Backup Target`, type: "backup-appliance", environment: org.identityModel }
  ];
  if (org.m365Enabled) {
    cfgSpecs.push({ name: `${org.name} M365 Tenant`, type: "tenant", environment: org.identityModel === "on-prem" ? "cloud" : org.identityModel });
  }
  if (org.identityModel === "hybrid" || org.identityModel === "on-prem") {
    cfgSpecs.push({ name: `${slug}-dc-01`, type: "domain-controller", environment: org.identityModel });
  }
  const createdConfigs = [];
  const cfgIds = new Set(store.configurations.map((c) => c.cfgId));
  for (const spec of cfgSpecs) {
    const cfgId = uniqueId("cfg", `${slug}-${slugify(spec.name)}`, cfgIds);
    cfgIds.add(cfgId);
    const now = new Date().toISOString();
    const cfg = {
      cfgId,
      orgId,
      name: spec.name,
      type: spec.type,
      vendor: "",
      model: "",
      serial: "",
      os: "",
      environment: spec.environment,
      status: "needs-review",
      lastVerified: null,
      notes: "Adaptive onboarding skeleton — confirm vendor/model/serial.",
      createdAt: now,
      updatedAt: now
    };
    store.configurations.push(cfg);
    createdConfigs.push(cfg);
  }

  saveDocStore(storeFile, store);
  const summary = summarizeOrg(store, org);
  const graph = buildDocBrainGraph({ storeFile, orgId, includeRevisions: true });

  return {
    ok: true,
    status: 201,
    source: "msp-doc-core",
    orgId,
    organization: org,
    created: {
      domains: org.domains,
      documents: createdDocs.length,
      revisions: createdRevisions.length,
      passwords: createdPasswords.length,
      configurations: createdConfigs.length
    },
    openQuestions: summary.openQuestions,
    graphSummary: { nodeCount: graph.nodeCount, edgeCount: graph.edgeCount }
  };
}

// ---------- Brain Graph Projection (Clients -> Domains -> End Nodes + Revisions) ----------
export function buildDocBrainGraph({ storeFile, orgId = null, includeRevisions = false } = {}) {
  const store = loadDocStore(storeFile);
  if (orgId && !store.organizations.some((o) => o.orgId === orgId)) {
    return { ok: false, status: 404, error: `organization not found: ${orgId}` };
  }
  const orgs = orgId ? store.organizations.filter((o) => o.orgId === orgId) : store.organizations;
  const nodes = [];
  const edges = [];

  for (const org of orgs) {
    nodes.push({
      id: org.orgId,
      name: org.name,
      label: org.name,
      domain: "clients",
      kind: "organization",
      identityModel: org.identityModel,
      status: "active"
    });

    for (const domId of org.domains) {
      const domNodeId = `dom-${org.orgId}-${domId}`;
      const domMeta = EXPECTED_CLIENT_DOMAINS.find((d) => d.id === domId);
      nodes.push({
        id: domNodeId,
        name: domMeta ? domMeta.label : domId,
        label: domMeta ? domMeta.label : domId,
        domain: domId,
        kind: "domain-hub",
        orgId: org.orgId,
        status: "active"
      });
      edges.push({ source: org.orgId, target: domNodeId, relation: "HAS_DOMAIN" });
    }

    for (const d of store.documents.filter((x) => x.orgId === org.orgId)) {
      nodes.push({
        id: d.docId,
        name: d.title,
        label: d.title,
        domain: d.domain,
        level: d.level,
        kind: "document",
        orgId: org.orgId,
        status: d.status,
        version: d.version
      });
      const parentDom = `dom-${org.orgId}-${org.domains.includes(d.domain) ? d.domain : "documents"}`;
      edges.push({ source: parentDom, target: d.docId, relation: "CONTAINS_DOC" });

      if (includeRevisions) {
        const docRevs = store.revisions.filter((r) => r.docId === d.docId);
        for (const r of docRevs) {
          nodes.push({
            id: r.revId,
            name: `${d.title} (v${r.version})`,
            label: `v${r.version} · ${r.reason}`,
            domain: d.domain,
            kind: "revision",
            orgId: org.orgId,
            docId: d.docId,
            version: r.version,
            status: r.status
          });
          edges.push({ source: d.docId, target: r.revId, relation: "HAS_REVISION" });
        }
      }
    }

    for (const p of store.passwords.filter((x) => x.orgId === org.orgId)) {
      nodes.push({
        id: p.pwId,
        name: p.name,
        label: p.name,
        domain: "passwords",
        kind: "password-pointer",
        orgId: org.orgId,
        status: p.vaultRef.includes("TBD") ? "needs-review" : "verified"
      });
      edges.push({ source: `dom-${org.orgId}-passwords`, target: p.pwId, relation: "HAS_VAULT_POINTER" });
    }

    for (const c of store.configurations.filter((x) => x.orgId === org.orgId)) {
      nodes.push({
        id: c.cfgId,
        name: c.name,
        label: c.name,
        domain: "configurations",
        kind: "configuration",
        assetType: c.type,
        orgId: org.orgId,
        status: c.status
      });
      edges.push({ source: `dom-${org.orgId}-configurations`, target: c.cfgId, relation: "HAS_CONFIGURATION" });
    }
  }

  nodes.sort((a, b) => a.id.localeCompare(b.id));
  edges.sort((a, b) => `${a.source}|${a.target}|${a.relation}`.localeCompare(`${b.source}|${b.target}|${b.relation}`));

  return {
    ok: true,
    status: 200,
    source: "msp-doc-core",
    includeRevisions: Boolean(includeRevisions),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    counts: {
      organizations: orgs.length,
      documents: orgs.reduce((acc, o) => acc + store.documents.filter((d) => d.orgId === o.orgId).length, 0),
      revisions: orgs.reduce((acc, o) => acc + store.revisions.filter((r) => r.orgId === o.orgId).length, 0),
      passwords: orgs.reduce((acc, o) => acc + store.passwords.filter((p) => p.orgId === o.orgId).length, 0),
      configurations: orgs.reduce((acc, o) => acc + store.configurations.filter((c) => c.orgId === o.orgId).length, 0)
    },
    nodes,
    edges
  };
}
