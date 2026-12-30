// self-growth-triage — S1 triage fork (design §A2, ◆1/2): the privacy heart of
// self-growth. Every queued 'self' question passes this fork before any outward
// step. Zero deps, deterministic, NO model calls, NO network. Pure over the
// passed graph — `root` is accepted for the {root} convention and unused.
//
// Rules:
//   ◆1 Scope is INHERITED, not just classified: the effective class is the
//      highest of sourceClass and the (fail-closed) classification — it can
//      only raise sensitivity, never lower it. Any class above 'general' is
//      personal scope: never researched.
//   ◆2 Graph-link rejection: an entity linked in the graph to any
//      personal-scope node is not researchable even when publicly known (a
//      query would disclose his interest). The name blocklist is derived
//      from the graph's kind:'person' nodes, with the static list as backstop
//      (mirrors window-pull.mjs NAME_BLOCKLIST).
//   Re-routes: personal scope -> 'max' (asks-him; he is the authority on his
//   own life), graph-link rejection -> 'parked' (internal hold — the question
//   is not his to answer, it is a research question that cannot safely be
//   researched). Only what survives both tests enters the research queue.
//   buildResearchQuery uses only the public entity + fact type, never
//   question context.
import { classifyQuestion } from './question-store.mjs';
import { CLASS_ORDER } from './classify.mjs';

// Static backstop for the name blocklist: names that never leave, even with no
// graph handy. Keep in sync with window-pull.mjs NAME_BLOCKLIST.
const STATIC_NAME_BLOCKLIST = ['owner-alias', 'private-contact'];

const rank = (c) => CLASS_ORDER.indexOf(c);
const highest = (a, b) => (rank(b) > rank(a) ? b : a);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
// Any class above 'general' is personal scope for routing purposes.
const isPersonalScope = (c) => c !== 'general';

// graphPeopleNames(graph) -> string[]; names from the graph's kind:'person'
// nodes, in graph order, deduplicated. The name-blocklist source.
export function graphPeopleNames(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const names = [];
  for (const n of nodes) {
    if (n?.kind !== 'person') continue;
    const name = typeof n.name === 'string' ? n.name.trim() : '';
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// buildResearchQuery({ entity, factType }) -> string; built ONLY from the public
// entity + fact type, never from question context (no names, no interests leak).
export function buildResearchQuery({ entity, factType }) {
  const e = String(entity ?? '').replace(/\s+/g, ' ').trim();
  const f = String(factType ?? '').replace(/\s+/g, ' ').trim();
  return [e, f].filter(Boolean).join(' ');
}

function findEntityNode(graph, entity) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const e = norm(entity);
  if (!e) return null;
  return nodes.find((n) => norm(n?.name) === e || String(n?.id ?? '').toLowerCase() === e) ?? null;
}

// Direct edge (either direction) from the entity node to a personal-scope node.
function graphLinkedToPersonal(graph, entityNode) {
  if (!entityNode) return null;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const byId = new Map(nodes.map((n) => [n?.id, n]));
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  for (const e of edges) {
    const otherId = e?.from === entityNode.id ? e?.to : e?.to === entityNode.id ? e?.from : null;
    if (otherId == null) continue;
    const other = byId.get(otherId);
    if (other && isPersonalScope(other.class)) return other;
  }
  return null;
}

// Whole-word name mention in text (entity or question), against a name list.
function namesPerson(text, names) {
  const t = ` ${norm(text)} `;
  for (const n of names) {
    const nn = norm(n);
    if (nn && t.includes(` ${nn} `)) return n;
  }
  return null;
}

// triageQuestion({ root, question, entity, sourceClass, graph, classifyFn })
//   -> { ok, route, class, reason }; route 'research' | 'max' | 'parked'.
// classifyFn is injectable for tests only (same shape as classifyQuestion's:
// called as classifyFn({ text }) and returning { class }); without one the
// real fail-closed classifier runs. A missing/blank question or an unknown
// sourceClass refuses; classification failure fails closed to MOST_SENSITIVE
// via classifyQuestion, never to research.
export function triageQuestion({ root, question, entity, sourceClass = 'general', graph, classifyFn }) {
  try {
    if (typeof question !== 'string' || !question.trim()) return { ok: false, code: 'INVALID', reason: 'question is required' };
    if (sourceClass !== undefined && sourceClass !== null && !CLASS_ORDER.includes(sourceClass)) {
      return { ok: false, code: 'INVALID', reason: `sourceClass must be one of ${CLASS_ORDER.join('|')}` };
    }
    // ◆1: inherited scope — classification can only raise, never lower.
    const classified = classifyFn ? classifyQuestion({ question }, classifyFn) : classifyQuestion({ question });
    const cls = highest(sourceClass ?? 'general', classified);
    const people = [...graphPeopleNames(graph), ...STATIC_NAME_BLOCKLIST];
    const node = findEntityNode(graph, entity);
    // ◆2: graph-link rejection — researched only if unlinked to personal scope.
    const linked = node ? graphLinkedToPersonal(graph, node) : null;
    if (linked) {
      return { ok: true, route: 'parked', class: cls, reason: `graph-linked to personal-scope node ${linked.id ?? linked.name ?? 'unknown'}; a query would disclose interest` };
    }
    if (node && isPersonalScope(node.class)) {
      return { ok: true, route: 'max', class: highest(cls, node.class), reason: `entity ${entity} is a personal-scope node; re-routed to asks-him` };
    }
    const named = namesPerson(question, people) ?? (entity ? namesPerson(entity, people) : null);
    if (named) {
      return { ok: true, route: 'max', class: cls, reason: `question names a person (${named}); personal scope, re-routed to asks-him` };
    }
    if (isPersonalScope(cls)) {
      return { ok: true, route: 'max', class: cls, reason: `inherited personal scope (sourceClass ${sourceClass}, classified ${classified}); never researched` };
    }
    return { ok: true, route: 'research', class: cls, reason: 'general scope, unlinked public entity' };
  } catch (e) {
    return { ok: false, code: 'TRIAGE_FAILED', reason: String(e?.message ?? e) };
  }
}
