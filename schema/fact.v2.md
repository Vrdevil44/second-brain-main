# Fact grammar v2 (2026-10-10)

v2 = v1 (`schema/fact.v1.md`, FROZEN) plus ONE additive, optional
attribute: `cmt:`. Every v1 line is a valid v2 line with identical
semantics; nothing in v1 is redefined. brain.mjs and the doctor accept both.
Changes to this file require a new versioned file (fact.v3.md), never an edit.

## Line shape

```
[F-NNNN] recorded:YYYY-MM-DD valid:YYYY-MM-DD..YYYY-MM-DD|none status:ENUM
  | text | src:SRC conf:CONF key:KEY ev:EV [cmt:"COMMENT"] [contests:F-MMMM] [superseded_by:F-MMMM]
```

- **Delimiters:** exactly two `|` separators. Parse from the edges: the
  FIRST `|` ends the prefix block; the LAST `|` starts the provenance
  block. Everything between is verbatim text (may contain `|`).
- **recorded:** world-time date the fact entered the brain.
- **valid:** `valid_from..valid_until`; `none` = no expiry (identity/telos).
  Inferred facts default to 90 days unless re-observed.
- **status:** pure enum — `active` | `superseded` | `contested`.
- **superseded:** keep the old line; set `status:superseded`,
  add `superseded_by:F-MMMM`. Never delete.
- **contested:** TWO separate `active` lines, each with `contests:F-MMMM`
  pointing at the other. Never two texts in one line.
- **src:** `muse` | `claude` | `owner` (who asserted it).
- **conf:** `stated` > `observed` > `inferred`. `stated` MUST quote him
  (ev carries the quote source); no quote → `inferred`.
- **key:** required slug for contradiction detection + FTS (e.g.
  `drafting-voice`, `ws-statement-close`).
- **ev:** evidence pointer (chat date, file path, capture id). `—` only
  for legacy imports.
- **cmt:** (NEW in v2, optional, never required) free-text comment
  captured at share time. Written in the provenance block after `ev`,
  double-quoted: `cmt:"sent to dad, he liked it"`. May be empty
  (`cmt:""` or bare `cmt:`). Constraints: no `"` and no `|` inside the
  comment (a `|` would move the provenance delimiter; the capture step
  must replace it), single line. Carries no truth semantics: it is not
  evidence, never upgrades `conf`, and is ignored by contradiction
  detection. At most one per line.

## Fixtures (12 from v1, unchanged, + 3 v2)

```
[F-0001] recorded:2026-10-01 valid:2026-10-01..none status:active | prefers plain-human drafting voice, no em-dash | src:owner conf:stated key:drafting-voice ev:2026-10-01-chat "no AI-polished phrasing, no em-dash"
[F-0002] recorded:2026-10-04 valid:2026-10-04..none status:active | 5'11", 70kg, rebuilding to 80kg | src:owner conf:stated key:physique-target ev:2026-09-19-chat
[F-0003] recorded:2026-10-01 valid:2026-10-01..2026-12-31 status:active | WS Visa statement closes Oct 6 | src:owner conf:stated key:ws-statement-close ev:bills-and-targets.md
[F-0004] recorded:2026-09-20 valid:2026-09-20..2026-12-19 status:active | seems to leave office ~6pm on office days | src:muse conf:inferred key:office-departure ev:2026-09-20-chat
[F-0005] recorded:2026-09-01 valid:2026-09-01..2026-09-29 status:superseded superseded_by:F-0001 | drafting notes v1 | src:claude conf:observed key:drafting-voice ev:—
[F-0006] recorded:2026-10-02 valid:2026-10-02..none status:active contests:F-0007 | MusicPad desi-tag should stay | src:owner conf:stated key:musicpad-tag ev:2026-10-03-chat
[F-0007] recorded:2026-10-03 valid:2026-10-03..none status:active contests:F-0006 | MusicPad desi-tag should go | src:muse conf:inferred key:musicpad-tag ev:2026-10-03-chat
[F-0008] recorded:2026-10-04 valid:2026-10-04..none status:active | pipe | in | text survives | src:muse conf:observed key:delimiter-test ev:fixture
[F-0009] recorded:2026-10-01 valid:2026-10-01..none status:active | legacy import: uses LinkedIn only | src:owner conf:observed key:visibility-channels ev:about-owner/topics/presence.md legacy:true
[F-0010] recorded:2026-10-04 valid:2026-10-04..2027-01-02 status:active | trial inference for expiry test | src:claude conf:inferred key:expiry-test ev:fixture
[F-0011] recorded:2026-10-04 valid:2026-10-04..none status:active | multi-word key works: ws visa utilization | src:muse conf:observed key:ws-visa-utilization ev:fixture
[F-0012] recorded:2026-10-04 valid:2026-10-04..none status:active | ev may be a path: memory/2026-10-04.md | src:muse conf:observed key:ev-path ev:memory/2026-10-04.md
[F-0013] recorded:2026-10-10 valid:2026-10-10..none status:active | shared the press kit with Muse | src:owner conf:observed key:cmt-fixture ev:capture-0013 cmt:"for the Oct 7 thread, he said fine"
[F-0014] recorded:2026-10-10 valid:2026-10-10..none status:active | empty comment is legal | src:muse conf:observed key:cmt-empty ev:fixture cmt:""
[F-0015] recorded:2026-10-10 valid:2026-10-10..none status:active | cmt coexists with ev quote | src:owner conf:stated key:cmt-with-quote ev:2026-10-10-chat "keep it" cmt:"said while walking"
```

Legacy imports: `conf:observed`, `valid:..none`, `ev:<original path>`,
tagged `legacy:true`; owner spot-checks a sample (Claude review #9).
