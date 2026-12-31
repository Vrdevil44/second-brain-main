import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EventsStore } from "../backend/events-store.mjs";
import { getKbMetrics } from "../backend/kb-telemetry.mjs";
import { getKbBoard, getKbFacts, getKbLifecycle } from "../backend/kb-board.mjs";
import { buildUnifiedBrainGraph } from "../backend/graph-builder.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GRAPH = JSON.parse(fs.readFileSync(path.join(ROOT, "portal", "graph.json"), "utf8"));

test("KB counters unify: /api/v2/counts, kb/metrics, kb/board, kb/facts, kb/lifecycle, and graph/unified reconcile on one canonical counter", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sb-unified-cnt-"));
  const stateFile = path.join(tmp, "state.json");
  const changelogFile = path.join(tmp, "changelog.jsonl");
  const dumpsFile = path.join(tmp, "dumps.jsonl");
  const docStoreFile = path.join(tmp, "doc-store.json");
  const proceduresFile = path.join(tmp, "procs.json");
  const auditFile = path.join(tmp, "audit.jsonl");
  const outwardLogFile = path.join(tmp, "outward.jsonl");

  const v2 = new EventsStore();
  const v2Counts = v2.getCounts();
  assert.equal(v2Counts.things, 289);
  assert.equal(v2Counts.relations, 452);
  assert.equal(v2Counts.facts, 879);

  const metrics = getKbMetrics({ graph: GRAPH, stateFile, changelogFile, dumpsFile, docStoreFile, proceduresFile, auditFile, v2Counts });
  assert.equal(metrics.canonical.things, v2Counts.things);
  assert.equal(metrics.canonical.relations, v2Counts.relations);
  assert.equal(metrics.canonical.facts, v2Counts.facts);
  assert.equal(metrics.totals.entities, v2Counts.things);
  assert.equal(metrics.totals.things, v2Counts.things);
  assert.equal(metrics.totals.relations, v2Counts.relations);
  assert.equal(metrics.totals.facts, v2Counts.facts);

  const board = getKbBoard({ graph: GRAPH, stateFile, changelogFile, dumpsFile, docStoreFile, proceduresFile, auditFile, outwardLogFile, v2Counts });
  assert.equal(board.canonical.things, v2Counts.things);
  const tileMap = Object.fromEntries(board.tiles.map((t) => [t.id, t.value]));
  assert.equal(tileMap.entities, v2Counts.things);
  assert.equal(tileMap.graph_things, v2Counts.things);
  assert.equal(tileMap.relations, v2Counts.relations);
  assert.equal(tileMap.facts_live, v2Counts.facts);
  const graphStage = board.stages.find((s) => s.id === "graph");
  assert.equal(graphStage.count, v2Counts.things);

  const facts = getKbFacts({ graph: GRAPH, stateFile, changelogFile, docStoreFile, proceduresFile, v2Counts });
  assert.equal(facts.thingsCount, v2Counts.things);
  assert.equal(facts.relationCount, v2Counts.relations);
  assert.equal(facts.totals.total, v2Counts.facts);
  assert.equal(facts.summaryLine, `${v2Counts.facts} facts inside ${v2Counts.things} things`);

  const lifecycle = getKbLifecycle({ graph: GRAPH, stateFile, changelogFile, dumpsFile, docStoreFile, auditFile, outwardLogFile, v2Counts });
  const lcGraph = lifecycle.cards.find((c) => c.id === "graph");
  assert.equal(lcGraph.count, v2Counts.things);

  const ug = buildUnifiedBrainGraph({ graph: GRAPH, stateFile, changelogFile, docStoreFile, proceduresFile, v2Counts });
  assert.equal(ug.canonical.things, v2Counts.things);
  assert.equal(ug.counts.canonical.things, v2Counts.things);
  assert.equal(ug.counts.canonical.relations, v2Counts.relations);
  assert.equal(ug.counts.canonical.facts, v2Counts.facts);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("build-portal-dist emits canonical v2-counts.json matching EventsStore and excludes knowledge-base.json", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "sb-portal-dist-"));
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-portal-dist.mjs"), "--out", tmpOut], { cwd: ROOT, stdio: "pipe" });
  const outCountsPath = path.join(tmpOut, "v2-counts.json");
  assert.equal(fs.existsSync(outCountsPath), true);
  assert.equal(fs.existsSync(path.join(tmpOut, "knowledge-base.json")), false);
  const outCounts = JSON.parse(fs.readFileSync(outCountsPath, "utf8"));
  const v2 = new EventsStore();
  const live = v2.getCounts();
  assert.equal(outCounts.things, live.things);
  assert.equal(outCounts.relations, live.relations);
  assert.equal(outCounts.facts, live.facts);
  fs.rmSync(tmpOut, { recursive: true, force: true });
});
