# Fact grammar v3 (2026-10-16)

v3 = v2 (`schema/fact.v2.md`, FROZEN) plus ONE additive, optional
attribute: `certainty:`. Every v2 line is a valid v3 line with identical
semantics; nothing in v1/v2 is redefined. brain.mjs and the doctor accept
all three. Changes to this file require a new versioned file (fact.v4.md),
never an edit.

## Line shape

```
[F-NNNN] recorded:YYYY-MM-DD valid:YYYY-MM-DD..YYYY-MM-DD|none status:ENUM
  | text | src:SRC conf:CONF key:KEY ev:EV [certainty:high|medium|low] [cmt:"COMMENT"] [contests:F-MMMM] [superseded_by:F-MMMM]
```

## certainty: (NEW in v3, optional, never required)

- **What:** how sure the asserter is that the text is true: `high` | `medium` | `low`.
- **Orthogonal to `conf:`** — `conf` is the SOURCE TYPE (`stated` > `observed` >
  `inferred`: who asserted it and how). `certainty` is the ASSERTION STRENGTH.
  A `conf:stated` quote can still be `certainty:low` ("he said it, but he was
  guessing"); a `conf:inferred` pattern can be `certainty:high` (seen it hold
  twenty times).
- **Defaults when absent:** `stated` → high, `observed` → high, `inferred` → low.
  Absence never fails validation.
- **Validation:** if present it must be exactly `high`, `medium`, or `low`.
- **Use:** the R8 auto-gate and curators may demand `certainty:high` (or an
  explicit override) before promoting a claim about the owner to `core/`.
  Personal facts about him always come to him regardless — R8.

## The claim → fact promotion gate (lifecycle, documented)

FounderOS pattern 8: name the intermediate states. A line is born a CLAIM
and becomes a FACT only by passing the gate — never by being written down.

| Stage | Where it lives | What it is |
|---|---|---|
| **claim** | `inbox/*.md` proposal files | An unaccepted assertion. Writable by the model step (`skills/process-inbox.md`) and by him. Claims are NEVER quoted as facts. |
| **gate** | `brain.mjs merge --dry-run` + R8 auto-gate | Deterministic: schema parse (this file), duplicate/contradiction scan, secret quarantine. Skill/processing claims may auto-pass R8; personal claims route to him. |
| **confirmed** | merged into `knowledge/` pages | A FACT: accepted, with `conf:`, optional `certainty:`, and a `valid:` window. |
| **promoted** | `core/` | Identity-level memory object. Owner-validated. Slow-changing. |
| **superseded** | old line kept, `status:superseded` | Replaced by a newer version (`superseded_by:F-MMMM`, often via `→ UPDATES`). Never deleted. |

Rules:
- A claim with `certainty:low` (or absent + `conf:inferred`) about HIM needs his
  confirmation before promotion to `core/` — it may still merge as a normal fact.
- `valid:START..END` is the fact's self-expiry. `..none` = no expiry
  (identity/telos). Inferred facts default to 90 days unless re-observed.
  The curate step expires lapsed facts; expiry is mechanical, not judgment.
- Promotion never edits the original line: supersede-and-replace, history intact.

## Fixtures (v3 additions; all v1/v2 fixtures unchanged)

```
[F-9001] recorded:2026-10-16 valid:2026-10-16..none status:active | he prefers tea over coffee | src:owner conf:stated certainty:high key:tea-preference ev:2026-10-16-chat "tea, always"
[F-9002] recorded:2026-10-16 valid:2026-10-16..2027-01-14 status:active | inferred lunch pattern: eats ~12:15 | src:muse conf:inferred certainty:medium key:lunch-pattern ev:2026-10-16-chat
[F-9003] recorded:2026-10-16 valid:2026-10-16..none status:active | no certainty field at all — still valid v3 | src:muse conf:observed key:no-certainty ev:fixture
```
