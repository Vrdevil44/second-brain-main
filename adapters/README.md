# adapters/ — how a source gets into the brain

Every capture source is an **adapter**: it turns one raw item from the outside world into an
**envelope** (`scripts/envelope.mjs`), and a shared sink (`scripts/capture.mjs append`) does the rest:
dedupe, secret pass, write. Adapters never write to the brain themselves.

```
source ──raw──▶ adapters/<name>/normalize ──input──▶ envelope.mjs ──▶ capture.mjs append ──▶ daily-dump/YYYY-MM-DD.md
                                                                          │ secret hit
                                                                          └──▶ inbox/quarantine/ (redacted copy)
```

## The contract

An adapter is a directory `adapters/<name>/` (`<name>` matches `^[a-z][a-z0-9-]*$`) with two files.

### `manifest.json`

| key | required | meaning |
| --- | --- | --- |
| `name` | yes | must equal the directory name |
| `version` | yes | integer, bump on shape change |
| `source` | yes | value written to the envelope's `source:`; `normalize` must return exactly this |
| `ext_namespace` | yes | key under `ext:` for this source's extras (use the same as `source`) |
| `normalize` | yes | module filename exporting `normalize` |
| `dedupe` | yes | always `client_uuid` |
| `trigger`, `raw_shape`, `workflow`, `media` | no | documentation for humans |

### `normalize(raw, ctx) -> input`

Pure and synchronous: no network, no clock, no filesystem. Same `raw` in, same `input` out
(this is what makes reruns dedupe). `raw` is whatever your trigger hands you; `input` is:

```json
{
  "source": "issue",
  "captured_at": "2026-10-04T18:00:00Z",
  "client_uuid": "<uuid, lowercase>",
  "text": "optional",
  "url": "optional",
  "media_pointer": "optional, a pointer, never bytes",
  "ext": { "any_key": "string | number | boolean | array | nested object" }
}
```

Rules:
- `captured_at` is **UTC ISO-8601 ending in `Z`**. If the source has no capture time, use its created-at and say so in `ext`.
- `client_uuid` is stable per captured item. If the source lacks one, derive it from the source's own id (see `adapters/issue/normalize.mjs`). Never `randomUUID()`: a rerun would double-ingest.
- At least one of `text`, `url`, `media_pointer`. Never drop an item you can't parse; capture it as text and flag it in `ext`.
- `ext` keys match `^[a-z][a-z0-9_]*$`. The envelope builder puts them under `ext.<source>`.
- Anything you validate for later use in a shell (paths, ids) must be validated **in `normalize`**, not in YAML.

### What the shared code gives you

- `id`: ULID derived from `client_uuid` + `captured_at` (sortable, deterministic).
- `src_conf`: `stated` when there is owner-typed text, else `observed`.
- Body is blockquoted, so captured text can't forge a frontmatter fence or a `client_uuid:` line.
- `ext.ocr` / `ext.ocr_error`, `media_sha256`: attached by the workflow when a media pointer resolves.
- Dedupe on `client_uuid` across `daily-dump/` and `inbox/quarantine/`.
- Secret redaction (same patterns as `brain.mjs`): hit means a redacted copy in `inbox/quarantine/`, nothing in `daily-dump/`.
- Date partition by `America/Vancouver` day of `captured_at`; timestamps inside stay UTC.

## Adding a source in 1-3 hours

1. **(10 min)** Copy `adapters/issue/` to `adapters/<name>/`. Edit `manifest.json`.
2. **(30-60 min)** Write `normalize.mjs`. Add 3-5 cases to `test/capture.test.mjs`: happy path, unparseable input, missing uuid/time, hostile text.
3. **(30-60 min)** Write the trigger: a workflow (or script) that gets `raw` into a JSON file **via env vars or files, never by interpolating untrusted text into a shell line**, then runs:
   ```
   node scripts/capture.mjs normalize --adapter <name> --raw raw.json --out input.json
   node scripts/envelope.mjs input.json > envelope.md
   node scripts/capture.mjs append --envelope envelope.md
   ```
   then commit with `concurrency: brain-write` + rebase-retry push. Copy the steps from `.github/workflows/capture.yml`.
4. **(15 min)** `node --test test/capture.test.mjs`, then `node scripts/build-index.mjs` and `node scripts/brain.mjs doctor`.

Untrusted-source rule: anything that can carry text written by someone other than the owner (email, web
clips of third-party pages) needs the Week 4 injection discipline (raw content wrapped as labeled data)
before it gets an adapter. Do not add one before that.

## Registry

| # | name | trigger | status |
| --- | --- | --- | --- |
| 1 | **shortcut-direct** | iPhone Shortcut writes straight to GitHub, no workflow | documented below, no code in this repo |
| 2 | **issue** | issue labeled `capture` | `adapters/issue/`, `.github/workflows/capture.yml` |

### #1 shortcut-direct (documented, owner-side)

The iPhone Shortcut itself, using a fine-grained PAT. It has no `normalize`: it is the *sender* for both paths.

- **Text/URL:** `POST /repos/<owner>/dream-brain/issues` with label `capture` and a JSON body
  `{"client_uuid", "captured_at", "text", "url", "media_pointer"}`. Adapter #2 does the rest.
- **Images/voice:** `PUT /repos/<owner>/dream-brain-capture/contents/<path>` (base64) with a PAT scoped to
  **that repo only**, so a leaked token can't touch the brain. Then the issue body carries
  `"media_pointer": "dream-brain-capture/<path>"`. Binaries never enter the brain repo.
- **Offline:** the Shortcut keeps an outbox (`Shortcuts/brain-queue/`) and flushes on trigger. The `client_uuid`
  is generated once when queued, so a retried flush dedupes instead of double-ingesting.
- PAT expires in 90 days (RUNBOOK rotation).

### #2 issue

- **Issue body:** JSON object above (a code fence around it is fine). A non-JSON body is captured as text with a uuid derived from the issue id.
- **`media_pointer`:** only `dream-brain-capture/<path>` (also `dream-brain-capture:<path>`); `..`, other repos, and odd characters are rejected into `ext.issue.media_pointer_invalid`.
- **OCR:** images only (png, jpg, gif, bmp, tiff, webp). Needs repo secret `CAPTURE_READ_TOKEN` (read-only fine-grained PAT on `dream-brain-capture`). Without it the capture is still ingested with `ext.ocr_error: "no-capture-token"`.
- **Outcomes:** `Ingested to daily-dump` + `processed`; duplicate uuid is a no-op that still closes the issue; secret hit gets `quarantined` + `processed`, a comment with the pattern label (never the match), and the issue body is overwritten (GitHub keeps edit history; purge is owner-ordered, SYNC.md section 6).
- **Failure:** issue stays open and labeled with a comment linking the run. Re-run the workflow; ingest is idempotent.
