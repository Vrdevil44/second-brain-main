// God-thread node ops: validate, stage as a governed proposal, and report a truthful state.
// Mirrors the staging discipline of stageFilingHints in local-max/ask/v1/ask.mjs: privacy scan is a
// hard refusal, the real write-gate runs as a precheck whose outcome is recorded, the proposal lands
// only in the injected proposals dir, and the merge decides.
//
// Import strategy: the ask-bundle primitives are imported by RELATIVE path (../local-max/ask/v1/).
// backend/ sits beside local-max/ both in the repo and on the box (/root/brain/backend beside
// /root/brain/local-max), so one specifier resolves in both layouts, and the deploy ships the bundle
// alongside. No injection or path rewriting is needed.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { scanPrivacy } from "../local-max/ask/v1/local-max-shared.mjs";
import { checkFact, gateToday } from "../local-max/ask/v1/write-gate.mjs";
import { ASK_TYPES } from "../local-max/ask/v1/ask.mjs";

export const OP_STATES = ["proposed", "merged", "not-applied", "unknown"];
const OP_CLASSES = ["add", "create"];
const TEXT_MAX = 2000;
const ORDER_MAX = 2000;
const TITLE_MAX = 200;
const DEFAULT_CAP = 20;
let tmpCounter = 0;

// Control chars out; text keeps \n and \t, everything else is flattened to a single line.
const stripCtl = (s, keepWs) => String(s).replace(keepWs ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, "");

export function validateOpInput(body, { graphIds } = {}) {
  const bad = (code, error) => ({ ok: false, code, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("bad-body", "body must be a JSON object");
  if (!OP_CLASSES.includes(body.op)) return bad("bad-op", "op must be 'add' or 'create'");
  if (typeof body.text !== "string") return bad("bad-text", "text is required");
  const text = stripCtl(body.text, true).trim();
  if (text.length < 1 || text.length > TEXT_MAX) return bad("bad-text", `text must be 1..${TEXT_MAX} characters`);
  if (typeof body.order !== "string") return bad("bad-order", "order is required");
  const order = stripCtl(body.order, false).trim();
  if (order.length < 1 || order.length > ORDER_MAX) return bad("bad-order", `order must be 1..${ORDER_MAX} characters`);
  let node = null;
  let title = null;
  if (body.op === "create") {
    if (typeof body.title !== "string") return bad("bad-title", "title is required for create");
    title = stripCtl(body.title, false).trim();
    if (title.length < 1 || title.length > TITLE_MAX) return bad("bad-title", `title must be 1..${TITLE_MAX} characters`);
  } else {
    const ids = graphIds instanceof Set ? graphIds : new Set(graphIds || []);
    if (typeof body.node !== "string" || !ids.has(body.node)) return bad("node-not-found", "node is not in the graph");
    node = body.node;
  }
  return { ok: true, value: { op: body.op, node, title, text, order } };
}

export function readOpLedger(ledgerFile) {
  try {
    const p = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
    return Array.isArray(p) ? p : [];
  } catch (e) {
    return [];
  }
}

function writeOpLedger(ledgerFile, entries) {
  fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
  const tmp = ledgerFile + ".tmp-" + process.pid + "-" + (++tmpCounter);
  fs.writeFileSync(tmp, JSON.stringify(entries), { mode: 0o600 });
  fs.renameSync(tmp, ledgerFile);
}

// Graph nodes carry facts as {fid|id, text|label}.
const factId = (f) => (f && (f.fid || f.id)) || null;
const factText = (f) => (f && (typeof f.text === "string" ? f.text : typeof f.label === "string" ? f.label : "")) || "";
const graphNodes = (graph) => (graph && Array.isArray(graph.nodes) ? graph.nodes : []);

export function stageOp(value, { proposalsDir, ledgerFile, graph, today, cap = DEFAULT_CAP } = {}) {
  if (typeof proposalsDir !== "string" || !proposalsDir) throw new Error("proposalsDir is required (no default)");
  if (typeof ledgerFile !== "string" || !ledgerFile) throw new Error("ledgerFile is required");
  const { op, node, title, text, order } = value;

  // scanPrivacy's phone pattern matches a bare ISO date (2026-11-15), and facts are dated by nature.
  // Mask strict yyyy-mm-dd dates only; everything else goes to the real scanner unchanged.
  const privacy = scanPrivacy(`${text}\n${title || ""}\n${order}`.replace(/\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g, "DATE"));
  if (privacy.length) throw new Error(`privacy-refused:${privacy.join(",")}`);

  const iso = new Date().toISOString();
  const date = typeof today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : iso.slice(0, 10);
  const day = date.replace(/-/g, "");
  fs.mkdirSync(proposalsDir, { recursive: true });
  const staged = fs.readdirSync(proposalsDir).filter((f) => f.startsWith(`god-thread-op-${day}`)).length;
  if (staged >= cap) throw new Error(`daily proposal cap reached (${cap} per day)`);

  const factsIndex = new Set();
  const pageIds = new Set();
  for (const n of graphNodes(graph)) {
    if (n && typeof n.id === "string") pageIds.add(n.id);
    for (const f of Array.isArray(n && n.facts) ? n.facts : []) { const id = factId(f); if (id) factsIndex.add(id); }
  }
  const registry = { types: Object.fromEntries(ASK_TYPES.map((t) => [t, {}])) };
  const res = checkFact({
    text,
    valid_from: date,
    source: "owner-god-thread",
    relations: op === "add" ? [{ type: "CONTEXT", target: node }] : [],
  }, { today: gateToday(), registry, factsIndex, pageIds });
  const codes = [...new Set(res.failures.map((f) => f.code))];
  const gate = { pass: res.pass === true, codes, specificity: res.scores.specificity };

  const opId = `op-${day}-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
  const q = (v) => JSON.stringify(v);
  const fm = [
    "---",
    `title: ${q(`God-thread op proposal: ${op} ${node || title}`)}`,
    "kind: note",
    "body: box-local",
    "origin: god-thread-op",
    `staged_at: ${iso}`,
    `op_id: ${q(opId)}`,
    `op: ${q(op)}`,
    `target: ${q(node)}`,
    `op_title: ${q(title)}`,
    `order: ${q(order)}`,
    `gate_specificity: ${gate.specificity}`,
    `gate_precheck_pass: ${gate.pass}`,
    `gate_failure_codes: ${q(codes)}`,
    'note: "direction only; the write-gate and the merge decide"',
    "---",
    "",
  ].join("\n");
  const body = `Staged by the god thread on the owner's order, as direction only.\nValidation still decides.\n\n${text}\n`;
  const file = path.join(proposalsDir, `god-thread-op-${day}T${Date.now()}-${opId.slice(-8)}.md`);
  if (path.relative(path.resolve(proposalsDir), path.resolve(file)).startsWith("..")) throw new Error("path escapes proposals dir");
  fs.writeFileSync(file, fm + body);

  const ledger = readOpLedger(ledgerFile);
  ledger.push({ opId, ts: iso, op, node, title, text, order, file, gate });
  writeOpLedger(ledgerFile, ledger);
  return { opId, file, gate };
}

const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

export function deriveOpState(opId, { proposalsDir, ledgerFile, graph } = {}) {
  const entry = readOpLedger(ledgerFile).find((e) => e && e.opId === opId);
  if (!entry) return { state: "unknown", detail: "no record of this op" };
  const gate = entry.gate;
  const present = typeof proposalsDir === "string" && proposalsDir && typeof entry.file === "string"
    && fs.existsSync(path.join(proposalsDir, path.basename(entry.file)));
  if (present) return { state: "proposed", detail: `staged ${entry.ts}; awaiting the merge`, gate };
  const want = norm(entry.text || "");
  if (want) {
    for (const n of graphNodes(graph)) {
      for (const f of Array.isArray(n && n.facts) ? n.facts : []) {
        if (norm(factText(f)).includes(want)) {
          return { state: "merged", detail: `fact ${factId(f) || "(no id)"} on node ${n.id} holds this text`, gate };
        }
      }
    }
  }
  return {
    state: "not-applied",
    detail: "the proposal was consumed without a verified match in the graph; it may have been rejected or merged in altered form",
    gate,
  };
}
