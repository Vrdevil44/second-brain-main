#!/usr/bin/env node
// nn.mjs — the NN mimic layer (build-plan 2026-11-15 item 6): the backend law
// of 4 shared functions. Translation, not training: each function NAMES and
// BINDS a mimicry the backend already performs, over the existing
// implementation. Nothing here reimplements anything.
//
//   scan(question, facts, opts)   CNN analogue — the lexical scan: tokenise,
//     score and rank the fact pool (retrieval-core rankFacts, the ranking
//     pipeline the ask path runs). Synchronous.
//   gate(candidate, ctx)          LSTM analogue — the consolidation gate:
//     decides whether a candidate fact may enter memory (write-gate
//     checkFact; the merge path's MERGE_UNGATED refusal runs through it).
//     Synchronous.
//   propagate(graph, query, opts) GNN analogue — message passing over
//     relations: personalized PageRank spreading seed mass across graph
//     edges (ppr-retrieval ppr). ASYNC lazy binding (see load law below).
//   step()                        RNN analogue — one loop step of the core:
//     Reading–Flagging–Traversing–Updating (core-think runThinkPass).
//     ASYNC lazy binding. SIDE EFFECTS, by design: a think pass writes
//     .brain/core-state.json + .brain/core-log.md under BRAIN_ROOT and may
//     file demand proposals into inbox/. Returns the pass exit code.
//
// LOAD LAW (why propagate/step are lazy): brain.mjs deliberately never
// imports search.mjs (it spawns it as a subprocess); ppr-retrieval pulls
// search.mjs (node:sqlite top-level await) and core-think pulls its
// sidecar modules. scan/gate statically bind implementations that are
// already in the lookup/brain load graphs, so this module adds zero new
// static weight to the hot CLI path; the two heavy bindings load only
// when called. There is no in-process production caller for either
// (ppr runs via its CLI + bench; the think pass via its CLI), so the
// async shape breaks no existing signature.

import { rankFacts } from './retrieval-core.mjs';
import { checkFact } from './write-gate.mjs';

export const scan = (...args) => rankFacts(...args);
export const gate = (...args) => checkFact(...args);

let pprMod = null;
export async function propagate(...args) {
  pprMod = pprMod || (await import('./ppr-retrieval.mjs'));
  return pprMod.ppr(...args);
}

let thinkMod = null;
export async function step(...args) {
  thinkMod = thinkMod || (await import('./core-think.mjs'));
  return thinkMod.runThinkPass(...args);
}
