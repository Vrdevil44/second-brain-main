# Build spec for Antigravity: event-sourced data layer

Owner of this spec: Intelligence seat (Claude). Backend owner: Antigravity. Portal owner: the portal thread. Synthetic data only.
Seed and reference code are in `/mnt/project-files/data-layer/` (copy the folder into the repo as `data-layer/`; it has zero dependencies, Node 22+).

## 0. What exists (done, verified 20/20)

| Path | What it is |
| --- | --- |
| `src/registry.v1.json` | Default MSP registry: 13 entity types, 18 relation verbs, 7 lenses, classification order, 6 healing rules. |
| `src/fold.mjs` | Pure `fold(events, registry, uptoSeq)` and the ONE counter `countsOf(state)`. Reference implementation of every event kind. |
| `src/generate.mjs` | Deterministic 180-day synthetic history (seed 20261230). `node src/generate.mjs [seed]`. |
| `src/build-index.mjs` | Builds the AI index from events. |
| `src/query.mjs` | Read-only query CLI: search, show, context, neighbors, path, stale, counts, asof, health. |
| `src/verify.mjs` | 20 gap tests (V01 to V20). Exit 1 on any failure. Must stay green in CI. |
| `out/events.jsonl` | 2186 events, 2026-07-03 to 2026-12-30. Source of truth. |
| `out/index/*` | Derived: `entities.jsonl` (289), `context-packs.jsonl`, `inverted.json`, `counts.json`, `stale.json`, `timeline/days.json` (181 days). |

Canonical counts on the seed: 289 things, 452 relations, 879 facts, 14 open asks. Every surface must show these exact numbers (core links excluded from relations by registry flag `hidden_in_counts`).

## 1. Rules (non negotiable)

1. The event log is the only write target. Entities, relations, counts, index and graph are derived. Never edit derived files by hand.
2. One counter: `countsOf`. No other function may count things, relations or facts. A test fails if two surfaces differ.
3. Types, verbs and lenses come from the registry. Unknown verb or type on write: reject with 422 and a `register` proposal, never accept silently.
4. Heals only propose (`heal.proposed`). A human action resolves (`heal.resolved`, `entity.merged`). Nothing merges or deletes on its own.
5. Never store raw secrets. Reject secret-looking values with 422 (vault pointers only).
6. Synthetic data only until a later phase says otherwise. All emails end in `.example`.

## 2. Event record (append only, one JSON per line)

`{seq, t, kind, actor, ...body}`. `seq` is gapless and increasing, `t` is non decreasing.
Kinds and bodies are exactly as `fold.mjs` applies them: `type.registered{type}`, `relation.registered{relation}`, `entity.created{id,type,name,aliases}`, `entity.renamed{id,name}`, `field.set{id,key,value,verified_at}`, `field.verified{id,key}`, `relation.added{rid,verb,from,to,attrs}`, `relation.ended{rid,reason}`, `entity.departed{id}`, `entity.merged{from,into}`, `ask.raised{qid,id,key,question}`, `ask.answered{qid,answer}`, `heal.proposed{hid,rule,detail,ids}`, `heal.resolved{hid,outcome}`, `sleep.consolidated{facts}`.
Every `entity.created` is followed by a `relation.added CORE_LINK core -> id` (hidden from counts). Core is linked to everything.

## 3. Backend work

1. **Store** `backend/events-store.mjs`: append (fsync, then in-memory `apply`), `readFrom(seq)`, `stateAt(seq|t)`. File `data/events.jsonl`. Keep the folded state in memory, rebuild on boot, snapshot every 500 events.
2. **Routes** (all GET unless noted, all return `{ok,as_of,last_seq,...}`):
   - `/api/v2/counts` returns `countsOf` plus `last_seq`.
   - `/api/v2/graph?asOf=<seq|ISO>` returns `{nodes:[{id,type,lens,name,state,gravity}],edges:[{source,target,verb,group,color}],counts}`. Edges use field `verb`, never `type`/`relation`. Include CORE_LINK edges flagged `core:true`.
   - `/api/v2/registry` returns the live registry (base plus registered types and verbs).
   - `/api/v2/timeline` returns `index/timeline/days.json` shape (day, counts, events, headline). `/api/v2/events?from=<seq>&limit=` pages the raw log for Replay.
   - `/api/v2/entity/:id` returns the entity record plus `context` markdown (same as context pack).
   - `/api/v2/search?q=` and `/api/v2/path?from=&to=` same semantics as `query.mjs`.
   - `POST /api/v2/events` (write token) validates and appends one event or a batch. Returns the new counts and the diff `{born,updated,linked}` so a dump shows what changed.
   - `POST /api/v2/classify` body `{text}` returns a proposal using registry `classification_rules` in order. Writes nothing.
   - `GET /api/v2/health` returns open asks, open heals, stale field count, count-drift check.
   - SSE `/api/v2/stream` emits `event` frames with `{seq,kind,summary}` after each append so the portal moves in real time.
3. **Dump endpoint** `POST /api/msp/dump`: run classify, then return the proposed events. Apply only on explicit confirm. Response must say exactly what changed (this fixes the silent 201 where a vendor sentence just got appended to a client note).
4. **Detectors** (run after every append, emit `heal.proposed`): `duplicate-entity`, `synonym-type`, `unowned-client`, `stale-field` (raise `ask.raised`), `unregistered-relation`, `count-drift`. Definitions are in the registry `healing_rules`.
5. **Retire** the second graph: remove `graph-builder.mjs` unified path and `portal/graph.json` as sources. The only graph is `/api/v2/graph`. Migrate the 8 old kind slots by the map in section 5.
6. **Index rebuild** `build-index.mjs` runs incrementally after append (or at most every 5 seconds) so the AI always reads current context packs.

## 4. AI context contract (what the on-box model reads)

The model never reads raw events. It gets: `context-packs.jsonl` (one markdown page per entity with headings, fields plus freshness, links with roles, recent changes), `search` (inverted index), `neighbors`, `path`, `asof`, `stale`, `health`. Any answer must cite entity ids and say "Unrecorded" when the index has nothing. Click in the portal calls `/api/v2/entity/:id` so the visual and the AI see the same page.

## 5. Migration map (old to new)

| Old (portal kind slots / backend hierarchy) | New |
| --- | --- |
| `projects` domain holding `client-cl-*` | type Client, lens Clients |
| `systems` `msp-aldercrest` and `company` `company-msp` | single Company node `company-aldercrest`, alias kept |
| `people` | type Person, roles on `EMPLOYS` relations |
| `topics` industries | field `industry` on Client; compliance topics become Standard |
| `patterns` | type Decision |
| `library`, taxonomy, sidebar layout | registry (not graph nodes) |
| `clients` hub, `automation` hub | lenses, not nodes |
| edge `type` / `relation` | edge `verb` |

## 6. Acceptance (all must pass before the portal switches over)

1. `node data-layer/src/verify.mjs` prints 20/20 pass and runs in CI.
2. Same counts in: `/api/v2/counts`, `/api/v2/graph` counts, last `timeline` day, portal header, KB board. A single test compares all five.
3. Slider day N renders `asOf` graph whose counts equal `days[N]`. Replay plays `/api/v2/events` in order, never the current graph.
4. Posting the Northwind sentence from the review through `dump` plus confirm creates a Vendor, a Contract and relations, and the response lists them.
5. Adding a type and a verb through the registry endpoints shows both in the portal drawer with no code change.
6. Negative test: removing `type.registered` from the log makes verify fail V02, V12 and V20 (already proven locally).

## 7. Regenerating the seed

`cd data-layer && node src/generate.mjs && node src/build-index.mjs && node src/verify.mjs`. Same seed gives byte identical output.
