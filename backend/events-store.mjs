// Event-Sourced Data Layer Store & Query Engine (/api/v2/*)
// Source of truth: append-only JSONL event log, folded purely via data-layer/src/fold.mjs.
// ONE canonical counter: countsOf(state) from data-layer/src/fold.mjs.
// Synthetic data only; secrets refused HTTP 422; unknown types/verbs refused HTTP 422 with register proposal.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emptyState, apply, fold, countsOf, freshness, dayOf } from "../data-layer/src/fold.mjs";
import { scanPrivacy } from "./ask-stub.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEED_EVENTS_FILE = path.join(ROOT, "data-layer", "out", "events.jsonl");
const SEED_REGISTRY_FILE = path.join(ROOT, "data-layer", "src", "registry.v1.json");

const GROUP_COLORS = {
  System: "#8fa3b8",
  Ownership: "#9fd3ff",
  Service: "#f3ad66",
  People: "#43d5dc",
  Money: "#eea0dc",
  Compliance: "#7ad59c"
};

const VALID_EVENT_KINDS = new Set([
  "type.registered",
  "relation.registered",
  "entity.created",
  "entity.renamed",
  "field.set",
  "field.verified",
  "relation.added",
  "relation.ended",
  "entity.departed",
  "entity.merged",
  "ask.raised",
  "ask.answered",
  "heal.proposed",
  "heal.resolved",
  "sleep.consolidated"
]);

function readJsonl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  return raw.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s.@-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function buildContextMarkdown(state, entity, asOf) {
  const typeDef = state.registry.entity_types.find((t) => t.id === entity.type);
  const fresh = freshness(state, entity, asOf);
  const lines = [`# ${entity.name} (${entity.type})`, "", `- id: \`${entity.id}\``, `- born: ${entity.born}`];
  if (entity.aliases && entity.aliases.length) lines.push(`- aliases: ${entity.aliases.join(", ")}`);
  if (entity.departed) lines.push(`- departed: ${entity.departed}`);
  lines.push("", "## Fields");
  const fKeys = Object.keys(entity.fields || {});
  if (fKeys.length === 0) {
    lines.push("- (none)");
  } else {
    for (const k of fKeys) {
      const f = entity.fields[k];
      const fr = fresh[k] || { state: "static", age_days: 0 };
      lines.push(`- **${k}**: ${f.value} (${fr.state}, verified ${String(f.verified_at || "").slice(0, 10)})`);
    }
  }
  lines.push("", "## Links");
  const rels = [...state.relations.values()].filter(
    (r) => !r.ended && r.verb !== "CORE_LINK" && (r.from === entity.id || r.to === entity.id)
  );
  if (rels.length === 0) {
    lines.push("- (none)");
  } else {
    for (const r of rels) {
      const otherId = r.from === entity.id ? r.to : r.from;
      const other = state.entities.get(otherId);
      const dir = r.from === entity.id ? `-[${r.verb}]->` : `<-[${r.verb}]-`;
      lines.push(`- ${dir} ${other ? other.name : otherId} (\`${otherId}\`)`);
    }
  }
  const recent = state.log.get(entity.id) || [];
  if (recent.length > 0) {
    lines.push("", "## Recent Changes");
    for (const ev of recent.slice(-5)) {
      lines.push(`- #${ev.seq} ${String(ev.t || "").slice(0, 10)} \`${ev.kind}\``);
    }
  }
  if (typeDef && typeDef.lens) {
    lines.push("", `_Lens: ${typeDef.lens}_`);
  }
  return lines.join("\n");
}

function stateToGraph(state, asOf) {
  const typeMap = new Map(state.registry.entity_types.map((t) => [t.id, t]));
  const relMap = new Map(state.registry.relation_types.map((r) => [r.verb, r]));
  const degree = new Map();
  const edges = [];

  for (const r of state.relations.values()) {
    if (r.ended) continue;
    const fromEnt = state.entities.get(r.from);
    const toEnt = state.entities.get(r.to);
    if (!fromEnt?.alive || !toEnt?.alive) continue;
    const rDef = relMap.get(r.verb) || { group: "System" };
    const isCore = r.verb === "CORE_LINK" || Boolean(rDef.hidden_in_counts);
    edges.push({
      rid: r.rid,
      source: r.from,
      target: r.to,
      verb: r.verb,
      group: rDef.group || "System",
      color: GROUP_COLORS[rDef.group] || "#8fa3b8",
      core: isCore
    });
    if (!isCore) {
      degree.set(r.from, (degree.get(r.from) || 0) + 1);
      degree.set(r.to, (degree.get(r.to) || 0) + 1);
    }
  }

  const nodes = [];
  for (const e of state.entities.values()) {
    if (!e.alive) continue;
    const tDef = typeMap.get(e.type) || { lens: null, color: "#cccccc" };
    const fr = freshness(state, e, asOf);
    const hasStale = Object.values(fr).some((x) => x.state === "stale");
    const fieldCount = Object.keys(e.fields || {}).length;
    const deg = degree.get(e.id) || 0;
    const gravity = e.type === "Core" ? 10 : Math.min(9, 1 + Math.round((deg + fieldCount) / 3));
    nodes.push({
      id: e.id,
      type: e.type,
      lens: tDef.lens || null,
      name: e.name,
      color: tDef.color || "#cccccc",
      state: e.departed ? "departed" : (hasStale ? "stale" : "fresh"),
      gravity
    });
  }

  nodes.sort((a, b) => a.id.localeCompare(b.id));
  edges.sort((a, b) => `${a.source}|${a.verb}|${a.target}`.localeCompare(`${b.source}|${b.verb}|${b.target}`));

  return {
    nodes,
    edges,
    counts: countsOf(state)
  };
}

function summarizeEvent(ev) {
  switch (ev.kind) {
    case "entity.created": return `Created ${ev.type} "${ev.name}" (${ev.id})`;
    case "entity.renamed": return `Renamed ${ev.id} to "${ev.name}"`;
    case "field.set": return `Set ${ev.id}.${ev.key}`;
    case "field.verified": return `Verified ${ev.id}.${ev.key}`;
    case "relation.added": return `${ev.from} -[${ev.verb}]-> ${ev.to}`;
    case "relation.ended": return `Ended relation ${ev.rid}`;
    case "type.registered": return `Registered type ${ev.type?.id || ""}`;
    case "relation.registered": return `Registered verb ${ev.relation?.verb || ""}`;
    case "ask.raised": return `Ask raised on ${ev.id}.${ev.key}`;
    case "ask.answered": return `Ask answered (${ev.qid})`;
    case "heal.proposed": return `Heal proposed (${ev.rule})`;
    case "heal.resolved": return `Heal resolved (${ev.hid})`;
    default: return `${ev.kind} #${ev.seq}`;
  }
}

export class EventsStore {
  constructor({
    eventsFile = null,
    seedEventsFile = SEED_EVENTS_FILE,
    seedRegistryFile = SEED_REGISTRY_FILE
  } = {}) {
    this.eventsFile = eventsFile;
    this.seedEventsFile = seedEventsFile;
    this.seedRegistryFile = seedRegistryFile;
    this.baseRegistry = JSON.parse(fs.readFileSync(this.seedRegistryFile, "utf8"));
    this.events = [];
    this.state = emptyState(this.baseRegistry);
    this.snapshots = new Map(); // seq -> serialized snapshot every 500 events
    this.sseClients = new Set();
    this.reload();
  }

  reload() {
    const sourceFile = this.eventsFile && fs.existsSync(this.eventsFile)
      ? this.eventsFile
      : this.seedEventsFile;
    this.events = readJsonl(sourceFile);
    this.state = emptyState(this.baseRegistry);
    this.snapshots.clear();
    for (const ev of this.events) {
      apply(this.state, ev);
      if (ev.seq % 500 === 0) {
        this.snapshots.set(ev.seq, this.events.length);
      }
    }
  }

  asOfIso() {
    return this.state.lastT || new Date().toISOString();
  }

  stateAt(asOfParam) {
    if (asOfParam === undefined || asOfParam === null || asOfParam === "") {
      return { state: this.state, asOf: this.asOfIso() };
    }
    const raw = String(asOfParam).trim();
    if (/^\d+$/.test(raw)) {
      const seq = Number(raw);
      const st = fold(this.events, this.baseRegistry, seq, null);
      return { state: st, asOf: st.lastT || this.asOfIso() };
    }
    const uptoT = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw;
    if (Number.isNaN(Date.parse(uptoT))) {
      return { error: "invalid asOf parameter (expected seq integer, YYYY-MM-DD, or ISO timestamp)" };
    }
    const st = fold(this.events, this.baseRegistry, Infinity, uptoT);
    return { state: st, asOf: st.lastT || uptoT };
  }

  getCounts() {
    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      ...countsOf(this.state)
    };
  }

  getGraph(asOfParam) {
    const resolved = this.stateAt(asOfParam);
    if (resolved.error) return { ok: false, status: 400, error: resolved.error };
    const g = stateToGraph(resolved.state, resolved.asOf);
    return {
      ok: true,
      status: 200,
      as_of: resolved.asOf,
      last_seq: resolved.state.lastSeq,
      ...g
    };
  }

  getRegistry() {
    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      registry: this.state.registry
    };
  }

  getTimeline() {
    if (this.events.length === 0) {
      return { ok: true, status: 200, as_of: this.asOfIso(), last_seq: 0, count: 0, days: [] };
    }
    const byDay = new Map();
    const st = emptyState(this.baseRegistry);
    for (const ev of this.events) {
      apply(st, ev);
      const d = dayOf(ev.t);
      if (!byDay.has(d)) byDay.set(d, { date: d, events: 0, headline: "" });
      const row = byDay.get(d);
      row.events += 1;
      if (!row.headline && ev.kind !== "relation.added" && ev.kind !== "field.set") {
        row.headline = summarizeEvent(ev);
      }
      row.counts = countsOf(st);
    }
    const firstDate = dayOf(this.events[0].t);
    const lastDate = dayOf(this.events[this.events.length - 1].t);
    const days = [];
    let curMs = Date.parse(`${firstDate}T00:00:00.000Z`);
    const endMs = Date.parse(`${lastDate}T00:00:00.000Z`);
    let lastCounts = null;
    while (curMs <= endMs) {
      const d = new Date(curMs).toISOString().slice(0, 10);
      const hit = byDay.get(d);
      if (hit) {
        lastCounts = hit.counts;
        days.push({
          date: d,
          counts: hit.counts,
          events: hit.events,
          headline: hit.headline || `${hit.events} event(s)`
        });
      } else if (lastCounts) {
        days.push({
          date: d,
          counts: lastCounts,
          events: 0,
          headline: ""
        });
      }
      curMs += 86400000;
    }
    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      count: days.length,
      days
    };
  }

  readFrom({ from = 1, limit = 100 } = {}) {
    const start = Math.max(1, Number(from) || 1);
    const cap = Math.min(500, Math.max(1, Number(limit) || 100));
    const slice = this.events.filter((e) => e.seq >= start).slice(0, cap);
    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      from: start,
      limit: cap,
      total: this.events.length,
      count: slice.length,
      events: slice
    };
  }

  getEntity(id) {
    const entity = this.state.entities.get(id);
    if (!entity || !entity.alive) {
      return { ok: false, status: 404, error: `Unrecorded: entity not found (${id})` };
    }
    const asOf = this.asOfIso();
    const typeDef = this.state.registry.entity_types.find((t) => t.id === entity.type);
    const links = [...this.state.relations.values()]
      .filter((r) => !r.ended && r.verb !== "CORE_LINK" && (r.from === id || r.to === id))
      .map((r) => {
        const otherId = r.from === id ? r.to : r.from;
        const other = this.state.entities.get(otherId);
        return {
          rid: r.rid,
          verb: r.verb,
          direction: r.from === id ? "out" : "in",
          id: otherId,
          name: other ? other.name : otherId,
          type: other ? other.type : null,
          attrs: r.attrs || {}
        };
      });
    return {
      ok: true,
      status: 200,
      as_of: asOf,
      last_seq: this.state.lastSeq,
      entity: {
        ...entity,
        lens: typeDef ? typeDef.lens : null,
        color: typeDef ? typeDef.color : "#cccccc"
      },
      freshness: freshness(this.state, entity, asOf),
      links,
      context: buildContextMarkdown(this.state, entity, asOf)
    };
  }

  search({ q, limit = 12 } = {}) {
    const query = typeof q === "string" ? q.trim() : "";
    if (!query || query.length > 200) {
      return { ok: false, status: 400, error: "q required (1..200 chars)" };
    }
    const cap = Math.min(50, Math.max(1, Number(limit) || 12));
    const tokens = tokenize(query);
    if (tokens.length === 0) return { ok: false, status: 400, error: "q must contain searchable tokens" };
    const typeMap = new Map(this.state.registry.entity_types.map((t) => [t.id, t]));
    const scored = [];
    for (const e of this.state.entities.values()) {
      if (!e.alive) continue;
      const fieldsText = Object.entries(e.fields || {}).map(([k, v]) => `${k} ${v.value}`).join(" ");
      const hay = `${e.id} ${e.type} ${e.name} ${(e.aliases || []).join(" ")} ${fieldsText}`.toLowerCase();
      const nameLower = e.name.toLowerCase();
      let score = 0;
      for (const t of tokens) {
        if (hay.includes(t)) {
          score += 1 + (nameLower.includes(t) ? 2 : 0);
        }
      }
      if (score > 0) {
        const tDef = typeMap.get(e.type);
        scored.push({ id: e.id, type: e.type, name: e.name, score, lens: tDef ? tDef.lens : null });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const results = scored.slice(0, cap);
    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      q: query,
      count: results.length,
      results
    };
  }

  findPath({ from, to } = {}) {
    const s = String(from || "").trim();
    const t = String(to || "").trim();
    if (!s || !t) return { ok: false, status: 400, error: "from and to entity ids are required" };
    if (!this.state.entities.get(s)?.alive || !this.state.entities.get(t)?.alive) {
      return { ok: true, status: 200, as_of: this.asOfIso(), last_seq: this.state.lastSeq, from: s, to: t, found: false, hops: [], pathText: "Unrecorded: entity not found" };
    }
    const adj = new Map();
    for (const r of this.state.relations.values()) {
      if (r.ended || r.verb === "CORE_LINK") continue;
      if (!adj.has(r.from)) adj.set(r.from, []);
      if (!adj.has(r.to)) adj.set(r.to, []);
      adj.get(r.from).push({ id: r.to, verb: r.verb });
      adj.get(r.to).push({ id: r.from, verb: r.verb });
    }
    const prev = new Map([[s, null]]);
    const queue = [s];
    while (queue.length) {
      const cur = queue.shift();
      if (cur === t) break;
      for (const nxt of adj.get(cur) || []) {
        if (!prev.has(nxt.id)) {
          prev.set(nxt.id, { from: cur, verb: nxt.verb });
          queue.push(nxt.id);
        }
      }
    }
    if (!prev.has(t)) {
      return { ok: true, status: 200, as_of: this.asOfIso(), last_seq: this.state.lastSeq, from: s, to: t, found: false, hops: [], pathText: "Unrecorded: no path" };
    }
    const hops = [];
    for (let cur = t; prev.get(cur); cur = prev.get(cur).from) {
      const step = prev.get(cur);
      const fromEnt = this.state.entities.get(step.from);
      const toEnt = this.state.entities.get(cur);
      hops.unshift({
        from: step.from,
        fromName: fromEnt ? fromEnt.name : step.from,
        verb: step.verb,
        to: cur,
        toName: toEnt ? toEnt.name : cur
      });
    }
    const pathText = hops.map((h) => `${h.fromName} -[${h.verb}]-> ${h.toName}`).join("\n");
    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      from: s,
      to: t,
      found: true,
      hops,
      pathText
    };
  }

  getHealth() {
    const asOf = this.asOfIso();
    const c = countsOf(this.state);
    let staleFields = 0;
    for (const e of this.state.entities.values()) {
      if (!e.alive) continue;
      const fr = freshness(this.state, e, asOf);
      for (const f of Object.values(fr)) {
        if (f.state === "stale") staleFields += 1;
      }
    }
    const freshFold = countsOf(fold(this.events, this.baseRegistry));
    const countDrift = freshFold.things !== c.things || freshFold.relations !== c.relations || freshFold.facts !== c.facts;
    return {
      ok: true,
      status: 200,
      as_of: asOf,
      last_seq: this.state.lastSeq,
      open_asks: c.openAsks,
      open_heals: c.openHeals,
      stale_fields: staleFields,
      count_drift: countDrift,
      counts: c
    };
  }

  classify({ text, explicitType = null } = {}) {
    const raw = typeof text === "string" ? text.trim() : "";
    if (!raw || raw.length > 2000) {
      return { ok: false, status: 400, error: "text required (1..2000 chars)" };
    }
    const priv = scanPrivacy(raw);
    if (!priv.clean) {
      return { ok: false, status: 422, error: "privacy_refused", patterns: priv.patterns };
    }

    const rules = this.state.registry.classification_rules || [];
    const proposedEvents = [];
    const reasons = [];

    // Rule 1: Explicit mapping
    if (explicitType) {
      const exists = this.state.registry.entity_types.some((t) => t.id === explicitType);
      if (!exists) {
        return {
          ok: false,
          status: 422,
          error: "unregistered_type",
          type: explicitType,
          proposal: { kind: "type.registered", type: { id: explicitType, label: explicitType, color: "#bdb0ff", lens: "Clients", fields: [] } }
        };
      }
      reasons.push({ order: 1, rule: "explicit-mapping", matchedType: explicitType });
    }

    // Rule 2: Pattern matching (Contract, Incident, Asset)
    const patternRule = rules.find((r) => r.name === "pattern");
    const patterns = (patternRule && patternRule.patterns) || {};
    const contractMatch = patterns.Contract ? raw.match(new RegExp(patterns.Contract)) : null;
    const incidentMatch = patterns.Incident ? raw.match(new RegExp(patterns.Incident)) : null;
    const assetMatch = patterns.Asset ? raw.match(new RegExp(patterns.Asset)) : null;

    // Rule 3: Relation-signature (Vendor + Contract + Client + renewal)
    const hasVendorWord = /\b(vendor|supplier|supplies|provider|backup|telco|isp)\b/i.test(raw);
    const hasRenewalOrContract = /\b(contract|renewal|renews|sla|agreement)\b/i.test(raw) || Boolean(contractMatch);
    const matchedClients = [];
    const rawLower = raw.toLowerCase();
    for (const e of this.state.entities.values()) {
      if (!e.alive || e.type !== "Client") continue;
      if (rawLower.includes(e.name.toLowerCase()) || (e.aliases || []).some((a) => a.length >= 4 && rawLower.includes(a.toLowerCase()))) {
        matchedClients.push(e);
      }
    }

    const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "item";
    if (hasVendorWord && hasRenewalOrContract) {
      const vendorNameMatch = raw.match(/\b([A-Z][A-Za-z0-9&]+(?:\s+[A-Z][A-Za-z0-9&]+){0,2})\b/);
      const vendorName = vendorNameMatch ? vendorNameMatch[1] : "New Vendor";
      const vendorId = `vendor-${slug(vendorName)}`;
      const contractCode = contractMatch ? contractMatch[0] : `CTR-${Math.floor(1000 + (raw.length * 17) % 8999)}`;
      const contractId = `contract-${slug(contractCode)}`;
      if (!this.state.entities.has(vendorId)) {
        proposedEvents.push({ kind: "entity.created", id: vendorId, type: "Vendor", name: vendorName, aliases: [] });
        proposedEvents.push({ kind: "relation.added", rid: `r-core-${vendorId}`, verb: "CORE_LINK", from: "core", to: vendorId, attrs: {} });
      }
      proposedEvents.push({ kind: "entity.created", id: contractId, type: "Contract", name: `${vendorName} ${contractCode}`, aliases: [] });
      proposedEvents.push({ kind: "relation.added", rid: `r-core-${contractId}`, verb: "CORE_LINK", from: "core", to: contractId, attrs: {} });
      proposedEvents.push({ kind: "field.set", id: contractId, key: "number", value: contractCode });
      proposedEvents.push({ kind: "relation.added", rid: `r-sup-${vendorId}-${contractId}`, verb: "SUPPLIES", from: vendorId, to: contractId, attrs: {} });
      for (const cl of matchedClients) {
        proposedEvents.push({ kind: "relation.added", rid: `r-uc-${contractId}-${cl.id}`, verb: "UNDER_CONTRACT", from: contractId, to: cl.id, attrs: {} });
      }
      reasons.push({ order: 3, rule: "relation-signature", matchedType: "Vendor+Contract", linkedClients: matchedClients.map((c) => c.id) });
    } else if (incidentMatch) {
      const incId = `inc-${slug(incidentMatch[0])}`;
      proposedEvents.push({ kind: "entity.created", id: incId, type: "Incident", name: incidentMatch[0], aliases: [] });
      proposedEvents.push({ kind: "relation.added", rid: `r-core-${incId}`, verb: "CORE_LINK", from: "core", to: incId, attrs: {} });
      reasons.push({ order: 2, rule: "pattern", matchedType: "Incident", token: incidentMatch[0] });
    } else if (assetMatch) {
      const astId = `asset-${slug(assetMatch[0])}`;
      proposedEvents.push({ kind: "entity.created", id: astId, type: "Asset", name: assetMatch[0], aliases: [] });
      proposedEvents.push({ kind: "relation.added", rid: `r-core-${astId}`, verb: "CORE_LINK", from: "core", to: astId, attrs: {} });
      reasons.push({ order: 2, rule: "pattern", matchedType: "Asset", token: assetMatch[0] });
    } else {
      // Rule 4: Similarity check against existing entities
      const sim = this.search({ q: raw, limit: 3 });
      if (sim.ok && sim.results.length > 0 && sim.results[0].score >= 3) {
        const hit = sim.results[0];
        proposedEvents.push({ kind: "field.set", id: hit.id, key: "note", value: raw.slice(0, 400) });
        reasons.push({ order: 4, rule: "similarity", matchedEntity: hit.id, matchedType: hit.type });
      } else {
        // Rule 5: Ask human, write nothing
        reasons.push({ order: 5, rule: "ask-human", note: "No confident classification match; ask human before writing." });
      }
    }

    return {
      ok: true,
      status: 200,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      writesApplied: false,
      reasons,
      proposedEvents
    };
  }

  appendEvents(inputEvents, { actor = "api" } = {}) {
    const batch = Array.isArray(inputEvents) ? inputEvents : [inputEvents];
    if (batch.length === 0 || batch.length > 100) {
      return { ok: false, status: 400, error: "provide 1..100 events to append" };
    }

    // Validate full batch against a cloned state before writing anything (atomic!)
    const knownTypes = new Set(this.state.registry.entity_types.map((t) => t.id));
    const knownVerbs = new Set(this.state.registry.relation_types.map((r) => r.verb));
    const lastTimeMs = this.state.lastT ? Date.parse(this.state.lastT) : 0;
    const nowIso = new Date(Math.max(Date.now(), lastTimeMs + 1)).toISOString();

    const prepared = [];
    let nextSeq = this.state.lastSeq;

    for (let i = 0; i < batch.length; i++) {
      const ev = batch[i];
      if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
        return { ok: false, status: 400, error: `invalid event at index ${i}` };
      }
      if (!VALID_EVENT_KINDS.has(ev.kind)) {
        return { ok: false, status: 400, error: `unknown event kind: ${ev.kind}`, index: i };
      }
      // Privacy / secret check on all string values
      const priv = scanPrivacy(JSON.stringify(ev));
      if (!priv.clean) {
        return { ok: false, status: 422, error: "privacy_refused", index: i, patterns: priv.patterns };
      }

      if (ev.kind === "type.registered") {
        if (!ev.type || !ev.type.id) return { ok: false, status: 400, error: "type.registered requires type.id" };
        knownTypes.add(ev.type.id);
      } else if (ev.kind === "relation.registered") {
        if (!ev.relation || !ev.relation.verb) return { ok: false, status: 400, error: "relation.registered requires relation.verb" };
        knownVerbs.add(ev.relation.verb);
      } else if (ev.kind === "entity.created") {
        if (!ev.id || !ev.type || !ev.name) return { ok: false, status: 400, error: "entity.created requires id, type, name" };
        if (!knownTypes.has(ev.type)) {
          return {
            ok: false,
            status: 422,
            error: "unregistered_type",
            type: ev.type,
            proposal: { kind: "type.registered", type: { id: ev.type, label: ev.type, color: "#bdb0ff", lens: "Clients", fields: [] } }
          };
        }
      } else if (ev.kind === "relation.added") {
        if (!ev.rid || !ev.verb || !ev.from || !ev.to) return { ok: false, status: 400, error: "relation.added requires rid, verb, from, to" };
        if (!knownVerbs.has(ev.verb)) {
          return {
            ok: false,
            status: 422,
            error: "unregistered_verb",
            verb: ev.verb,
            proposal: { kind: "relation.registered", relation: { verb: ev.verb, inverse: `INV_${ev.verb}`, group: "Service", from: ["*"], to: ["*"], fields: [] } }
          };
        }
      }

      nextSeq += 1;
      const stamped = {
        ...ev,
        seq: nextSeq,
        t: typeof ev.t === "string" && Date.parse(ev.t) >= lastTimeMs ? ev.t : nowIso,
        actor: ev.actor || actor
      };
      prepared.push(stamped);

      // Automatically link every created entity to core if caller didn't include CORE_LINK
      if (ev.kind === "entity.created" && ev.id !== "core") {
        const nextEv = batch[i + 1];
        const hasCoreLink = nextEv && nextEv.kind === "relation.added" && nextEv.verb === "CORE_LINK" && nextEv.to === ev.id;
        if (!hasCoreLink) {
          nextSeq += 1;
          prepared.push({
            seq: nextSeq,
            t: stamped.t,
            kind: "relation.added",
            actor: stamped.actor,
            rid: `r-core-${ev.id}-${nextSeq}`,
            verb: "CORE_LINK",
            from: "core",
            to: ev.id,
            attrs: {}
          });
        }
      }
    }

    // Persist atomically with fsync if working eventsFile is configured
    if (this.eventsFile) {
      fs.mkdirSync(path.dirname(this.eventsFile), { recursive: true });
      if (!fs.existsSync(this.eventsFile) && fs.existsSync(this.seedEventsFile)) {
        fs.copyFileSync(this.seedEventsFile, this.eventsFile);
      }
      const fd = fs.openSync(this.eventsFile, "a");
      try {
        const chunk = prepared.map((e) => JSON.stringify(e)).join("\n") + "\n";
        fs.writeSync(fd, chunk, null, "utf8");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }

    const diff = { born: [], updated: [], linked: [] };
    for (const ev of prepared) {
      apply(this.state, ev);
      this.events.push(ev);
      if (ev.seq % 500 === 0) this.snapshots.set(ev.seq, this.events.length);
      if (ev.kind === "entity.created") diff.born.push({ id: ev.id, type: ev.type, name: ev.name });
      else if (ev.kind === "field.set" || ev.kind === "entity.renamed" || ev.kind === "field.verified") diff.updated.push({ id: ev.id, key: ev.key || "name" });
      else if (ev.kind === "relation.added" && ev.verb !== "CORE_LINK") diff.linked.push({ rid: ev.rid, from: ev.from, verb: ev.verb, to: ev.to });
    }

    // Post-append healing detectors (propose only, never auto-merge or auto-delete)
    const proposals = [];
    for (const created of diff.born) {
      const normName = String(created.name || "").trim().toLowerCase();
      for (const other of this.state.entities.values()) {
        if (!other.alive || other.id === created.id || other.type !== created.type) continue;
        const otherNames = [other.name, ...(other.aliases || [])].map((n) => String(n || "").trim().toLowerCase());
        if (normName && otherNames.includes(normName)) {
          proposals.push({
            kind: "heal.proposed",
            hid: `heal-dup-${created.id}-${other.id}`,
            rule: "duplicate-entity",
            detail: `Normalized name "${created.name}" matches existing ${other.type} (${other.id}). Propose human merge review.`,
            ids: [created.id, other.id]
          });
          break;
        }
      }
      if (created.type === "Client") {
        const hasOwner = [...this.state.relations.values()].some((r) => !r.ended && r.verb === "MANAGED_BY" && r.from === created.id);
        if (!hasOwner) {
          proposals.push({
            kind: "heal.proposed",
            hid: `heal-unowned-${created.id}`,
            rule: "unowned-client",
            detail: `Client "${created.name}" (${created.id}) has no active MANAGED_BY person. Propose reassignment.`,
            ids: [created.id]
          });
        }
      }
    }
    if (proposals.length > 0) {
      const healStamped = [];
      for (const p of proposals) {
        if (this.state.heals.has(p.hid)) continue;
        nextSeq += 1;
        const hEv = { ...p, seq: nextSeq, t: nowIso, actor: "detector" };
        apply(this.state, hEv);
        this.events.push(hEv);
        healStamped.push(hEv);
      }
      if (healStamped.length > 0 && this.eventsFile) {
        const fd = fs.openSync(this.eventsFile, "a");
        try {
          fs.writeSync(fd, healStamped.map((e) => JSON.stringify(e)).join("\n") + "\n", null, "utf8");
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      }
      prepared.push(...healStamped);
    }

    const counts = countsOf(this.state);
    for (const ev of prepared) {
      this.broadcastSse({ seq: ev.seq, kind: ev.kind, summary: summarizeEvent(ev), as_of: ev.t, counts });
    }

    return {
      ok: true,
      status: 201,
      as_of: this.asOfIso(),
      last_seq: this.state.lastSeq,
      appended: prepared.length,
      counts,
      diff,
      healProposals: proposals.length
    };
  }

  subscribeSse(res) {
    this.sseClients.add(res);
    try {
      res.write(`event: ready\ndata: ${JSON.stringify({ last_seq: this.state.lastSeq, as_of: this.asOfIso(), counts: countsOf(this.state) })}\n\n`);
    } catch {}
    return () => { this.sseClients.delete(res); };
  }

  broadcastSse(payload) {
    if (this.sseClients.size === 0) return;
    const frame = `event: event\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...this.sseClients]) {
      try { res.write(frame); } catch { this.sseClients.delete(res); }
    }
  }
}
