# 07: Reference

Flat reference material for the Context Mesh: the fact grammar, the
relation registry, the scoring formulas, the pipeline step lists, the
kill switches and the CLI exit codes. Sources: the fact grammar file
(`schema/fact.v3.md`), the relation registry
(`relations-registry.json`), and the pipeline and operations documents in
this set.

## Fact line grammar (v3)

A fact is one line inside a node's page:

```
[F-NNNN] recorded:YYYY-MM-DD valid:START..END|none status:ENUM
  | text → TYPE [F-MMMM] | src:SRC conf:CONF key:KEY ev:EV
  [certainty:high|medium|low] [contests:F-MMMM] [superseded_by:F-MMMM]
```

| Field | Required | Meaning |
|---|---|---|
| `[F-NNNN]` | Yes, minted at merge | The fact ID. Only the merge step creates IDs. Writers never invent one. |
| `recorded:` | Yes | The date the fact was recorded, `YYYY-MM-DD`. |
| `valid:` | Yes | The window the fact holds for, `START..END`, or `..none` for no expiry. Inferred facts default to a 90-day window. |
| `status:` | Yes | Lifecycle state: `active`, `superseded` or `contested`. |
| text | Yes | The single assertion. One assertion per fact. May end with an inline relation (below). |
| `→ TYPE [F-MMMM]` | Write gate requires at least one typed relation | Inline relation at the end of the text segment, pointing at an existing fact. |
| `src:` | Yes | The recorder segment: who or what filed the fact. Must match the proposal's recorder. |
| `conf:` | Yes | Source strength: `stated` > `observed` > `inferred`. `stated` requires an evidence pointer. |
| `key:` | Yes | A short slug for the claim. Used by contradiction detection and full-text search. |
| `ev:` | Required for `conf:stated` | Evidence pointer: where the proof lives (a chat, a ticket, a document). |
| `certainty:` | No (new in v3) | Assertion strength: `high`, `medium` or `low`. Orthogonal to `conf:`. Defaults when absent: stated and observed default to high, inferred to low. |
| `contests:` | No | Points at a fact this fact disputes. Two active lines that contest each other form a contested pair. |
| `superseded_by:` | No | Points at the successor fact when this line has been replaced. |

Lifecycle of a line: a **claim** sits in an inbox proposal; the merge
gate either confirms it into a knowledge page as a **fact**, or the line
is later **promoted** to the core tier, or **superseded** by a newer
line. The original line is never edited and never deleted.

## The 14 relation types

From the relation registry. Direction matters: the type describes what
this fact does to the target fact.

| Type | Meaning |
|---|---|
| BLOCKS | This fact prevents or impedes the target. |
| CAUSED-BY | This fact happened because of the target. |
| CAUSES | This fact brings about the target. |
| CHALLENGES | This fact casts doubt on the target without disproving it. |
| COMPONENT | This fact is a part of the target whole. |
| CONTEXT | Background without which this fact makes no sense. |
| CONTRADICTS | This fact cannot both be true with the target. |
| DERIVES | This fact is computed or concluded from the target. |
| ENABLES | This fact makes the target possible without directly causing it. |
| EXTENDS | This fact builds on the target without replacing it. |
| INSTANCE | This fact is a concrete example of the target. |
| REFINES | This fact sharpens or corrects the target (same claim, better version). |
| SUPPORTS | This fact is evidence for the target claim. |
| UPDATES | This fact is a newer version of the target (lifecycle succession). |

Registry rules: the 11 general types plus the 3 lifecycle types
(UPDATES, EXTENDS, DERIVES) make the 14. A new type may be coined only
when no existing type fits: try all existing types first, document why
none fit, propose the name with a definition and an example, and
register it as provisional. A provisional type with fewer than 3 uses
after 30 days is merged back into the closest existing type. Synonyms of
existing types are never coined.

## Confidence and gravity

| Axis | Values | Set by |
|---|---|---|
| `conf:` | `stated`, `observed`, `inferred` | The recorder, at filing time |
| `certainty:` | `high`, `medium`, `low` (optional) | The asserter, at filing time |
| Gravity | 0 to 1, computed | The system, on think beats |

Gravity formula:

```
w = min(1, 0.10 + 0.25 * echo + 0.25 * demand + 0.20 * recency + 0.20 * degree)
```

- `echo`: how often the fact is re-referred to.
- `demand`: how often open work refers to it.
- `recency`: how fresh it is.
- `degree`: how many relations it carries.
- The result is multiplied by 1.5 when the fact touches a contradiction
  or a dangling reference, so problem facts surface instead of sinking.
- At gravity 0.8 or above a fact is eligible for a direct core link.
  Promotion still requires the evidence gate: an owner token (G2), two
  or more independent sightings (G1), or corroboration by cross-check
  (G3).

## Pipeline step lists

**Nightly consolidation (11 steps, in order):**

1. collect
2. validate
3. merge
4. index
5. curate
6. report
7. commit
8. push
9. doctor
10. revert-on-failure
11. summary

**Force sync (gate order):**

0. Peek gate: skip if fresh and nothing pending.
1. Raw intake processing, structuring API asserted off.
2. Token-gated merge: only `confirmed` proposals with a valid
   verification token merge.
3. Eval gate (blocking): retrieval floor 35/38 against the frozen
   baseline; below the floor the sync aborts and the merge resets.
4. Privacy canary (blocking): seeded fake-sensitive items must be absent
   from the built artefact.
5. Rebuild: graph, index, skill registry, lobes, triggers.
6. Finalise: report, commit, push, immutable timestamped tag.

**Publish (on push to portal paths):**

1. Build the sanitised graph: only the `general` privacy class is
   eligible.
2. Copy the portal shell and the public alias subset only.
3. Encrypt graph, live state and knowledge base with AES-256-GCM.
4. Push the artefact; the browser decrypts after password and TOTP.

## Kill switches and environment flags

| Flag | Effect |
|---|---|
| `BRAIN_WRITES=0` | Consolidation runs read-only: validate and report, no merge, no writes. |
| `BRAIN_CRONS=0` | The run refuses to mutate any scheduler state. |
| Any other value for either flag | The run refuses to start at all. Fail closed. |

Other standing switches, for completeness: the structuring-API path in
raw intake ships disabled and CI asserts it is off; the demand
auto-approval gate ships off.

## CLI exit codes

From the header of the single CLI (`brain.mjs`, about 50 subcommands):

| Code | Meaning |
|---|---|
| 0 | OK. |
| 1 | Validation or problem. For merge: at least one proposal was rejected or refused; valid ones still merge. |
| 2 | Usage error: wrong or missing arguments. |
| 3 | Lock held, or merge conflict-abort. |
