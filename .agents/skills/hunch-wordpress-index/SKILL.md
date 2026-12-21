---
name: hunch-wordpress-index
description: Update a WordPress site's Hunch recommendation index after creating, editing, importing, or deleting posts via WP-CLI or the REST API. Use when publishing or changing WordPress content outside the block editor, checking for missing or stale Hunch vectors, or regenerating Hunch's manifest and shards without opening wp-admin.
license: Apache-2.0
---

# Updating a WordPress site's Hunch index

The Hunch WordPress plugin does not run EmbeddingGemma in PHP. Automatic embedding only happens in
the browser when a published or scheduled post is saved in the block editor. Whenever you create,
edit, or import posts via WP-CLI, the REST API, or another non-editor path, embed the affected
posts with Node.js (on your own machine or in CI — **not** on the WordPress server) and rebuild the
index.

## When embedding is needed

- **New published post** (or import, or a scheduled post that went live without a current
  pre-embedded vector): has no vector yet and is omitted from `manifest.json` until embedded.
  Scheduled posts saved in the block editor are pre-embedded provisionally, and that vector is
  discarded if the post changes before publication without being re-embedded. Visitors still see the
  server-rendered fallback list in the meantime.
- **Edited published post**: metadata (title, URL, category, tags, date, image) updates on the next
  regeneration, while the old vector stays in use and is marked stale (`_hunch_stale`) until
  re-embedded.
- **Unpublished, trashed, or force-deleted post**: no embedding needed. Hunch schedules
  `hunch_regenerate` via WP-Cron 30 seconds later; run `wp hunch regenerate` or
  `POST /wp-json/hunch/v1/regenerate` only if you need the removal published immediately (or if
  WP-Cron does not run automatically, such as in WordPress Playground).
- **Polylang**: vectors are stored per post and the model is multilingual. Regenerating writes one
  catalog per language (`uploads/hunch/<lang>/`) automatically; no extra step is needed.

## Prerequisites

- **Node.js 24+** on the machine running `hunch` (the WordPress host stays PHP-only).
- `@swissspidy/hunch` and its optional peer dependency `@huggingface/transformers` (from a project
  that has both installed, or from a checkout of `swissspidy/hunch` using `node bin/hunch.js`
  after `npm install --no-save @huggingface/transformers`).
- The first run downloads the pinned EmbeddingGemma weights (~300 MB for `q8`, ~195 MB for `q4`)
  and caches them locally. When nothing is pending, the model is not loaded or downloaded.
- **Never** mix models or weight variants (`q8` vs `q4`). Both `hunch wp-sync` and `hunch embed`
  read the site's `model` metadata automatically and verify each post's `hash` before embedding.
- **Never** pass passwords on the command line or print them to logs or chat; use
  `HUNCH_WP_PASSWORD`.

## Option A: REST API (`hunch wp-sync`)

Use this when you have a WordPress Application Password (and no SSH/WP-CLI access). Requires
HTTPS (or `http://localhost` / `http://127.0.0.1` for local sites).

```sh
export HUNCH_WP_USER="your-username"
export HUNCH_WP_PASSWORD="your-application-password"

# Sync one or more specific posts (needs edit_post; add --no-regenerate without manage_options):
npx hunch wp-sync --site https://example.com --post 42

# Or sync every published post with a missing or stale vector (needs manage_options):
npx hunch wp-sync --site https://example.com
```

`wp-sync` checks the site's active model, skips posts that are already current or not indexed,
embeds in batches (`--batch-size`, 1–50, default 8), uploads each vector via
`PUT /wp-json/hunch/v1/posts/<id>/vector`, and calls `POST /wp-json/hunch/v1/regenerate` when at
least one vector was stored or when `GET /hunch/v1/status` reports a pending or failed rebuild
(`needsRegenerate: true`, unless `--no-regenerate` is passed). On sites with plain permalinks (or a
custom REST prefix), it automatically falls back from `/wp-json/hunch/v1/...` to
`/?rest_route=/hunch/v1/...` when the initial `GET` returns a non-REST `404`.

## Option B: WP-CLI (`wp hunch` + `hunch embed`)

Use this when you have WP-CLI access (local, Docker/`wp-env`, or SSH) and no Application Password.
Keep `set -o pipefail` enabled so a failed stage stops the pipeline.

```sh
# Check counts (total, embedded, missing, stale), active model, and last build:
wp hunch status
wp hunch status --format=json

# Embed a single post and rebuild immediately:
set -o pipefail
wp hunch input 42 | npx hunch embed | wp hunch import - --regenerate

# Embed every missing or stale post and rebuild immediately:
set -o pipefail
wp hunch pending --all --format=json | npx hunch embed | wp hunch import - --regenerate

# Over SSH (WordPress has no Node; embedding runs locally):
set -o pipefail
ssh user@host 'wp --path=/srv/www hunch pending --all --format=json' \
  | npx hunch embed \
  | ssh user@host 'wp --path=/srv/www hunch import - --regenerate'

# Rebuild manifest and shards without embedding (e.g. after deleting a post or disabling WP-Cron):
wp hunch regenerate
```

Other `wp hunch pending` options: `--after=<id>`, `--limit=<n>` (default 50), `--format=table|json|ids|count`.
`wp hunch import` reads a file path or `-` (stdin) and accepts either a single
`{ id, hash, vector }` object or a JSON array of them. An empty array `[]` exits 0 without
rebuilding unless `--regenerate` is passed and a previous build is still pending or failed
(`needsRegenerate: true`), in which case it rebuilds the index; empty stdin exits non-zero.

## Option C: Direct REST API (`hunch/v1`)

Use this when calling HTTP directly (for example, from an existing script or when `hunch wp-sync`
cannot reach the site directly, such as through a custom proxy). Authenticate with a WordPress
Application Password (HTTP Basic Auth) or a logged-in cookie plus `X-WP-Nonce`. On sites with plain
permalinks, replace `/wp-json/hunch/v1/<route>` with `/?rest_route=/hunch/v1/<route>` (using `&`
for extra query parameters).

| Method & route                                  | Capability       | Purpose                                                                                                           |
| ----------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET /wp-json/hunch/v1/status`                  | `manage_options` | Returns `{ total, embedded, missing, stale, staleReconciled, needsRegenerate, model, state }`                     |
| `GET /wp-json/hunch/v1/pending?after=0&limit=8` | `manage_options` | Returns `{ model, posts, cursor, done, scanned }` (`limit` 1–50); loop with `after=cursor` until `done` is `true` |
| `GET /wp-json/hunch/v1/posts/<id>/input`        | `edit_post`      | Returns `{ id, input, hash, indexed, current, model }`                                                            |
| `PUT /wp-json/hunch/v1/posts/<id>/vector`       | `edit_post`      | Body `{ hash, vector }`; stores the vector and schedules regeneration in 30s (`POST` and `PATCH` also accepted)   |
| `POST /wp-json/hunch/v1/regenerate`             | `manage_options` | Replaces any queued run and writes `manifest.json` and shards immediately (schedules a retry on write failure)    |

Workflow:

1. Fetch `GET /hunch/v1/posts/<id>/input` (or page through `GET /hunch/v1/pending`). Skip entries
   where `indexed` is `false` or `current` is `true`.
2. Embed the already-prompted `input` string using the exact `model` returned by the site (`id`,
   `revision`, `dtype`, `file` when non-null, `nativeDims`). Do not re-wrap `input` in a prompt
   template. The easiest way is to pipe the response JSON into `npx hunch embed`, which outputs
   `[{ "id", "hash", "vector" }, ...]`.
   - If encoding manually: `vector` is base64 of `nativeDims` (768) **little-endian** `float32`
     values from `sentence_embedding`, all finite and not all zero.
   - Do not substitute a different model or reuse a `hash` generated for another `dtype`; `hash` is
     `sha256("${id}\0${revision}\0${dtype}${file ? '/' + file : ''}\0${input}")`.
3. Send `PUT /wp-json/hunch/v1/posts/<id>/vector` with `{ "hash": "...", "vector": "..." }`.
4. Call `POST /wp-json/hunch/v1/regenerate` once after the batch to publish immediately (or wait
   for the 30-second WP-Cron event if the user lacks `manage_options`).

## Verify and troubleshoot

With `wp hunch status --format=json` or `GET /wp-json/hunch/v1/status`, confirm:

- `missing` is `0` and `stale` is `0`,
- `staleReconciled` is `true` (meaning `_hunch_stale` flags have been checked against stored
  hashes for the active model during a regeneration),
- `needsRegenerate` is `false` and `state.error` is absent.

Because `stale` counts `_hunch_stale` flags (updated on `wp_after_insert_post`, re-checked on
`store()`, and reconciled during regeneration), verify freshness directly by hash whenever
`staleReconciled` is `false` or after direct database edits or `hunch_post_text` filter changes:
run `wp hunch pending --all --format=count` (expect `0`) or page through `GET /wp-json/hunch/v1/pending`
until `done` is `true` (expect no posts). If `needsRegenerate` is `true` or `state.error` is set,
run `wp hunch regenerate` or `POST /wp-json/hunch/v1/regenerate` (and re-run the embed step if
reconciliation surfaces newly flagged stale posts).

- **`409 hunch_stale_input` (or "skipped stale")**: the post changed after its input was fetched,
  or it was embedded with a different model/weights variant. Re-fetch and re-run.
- **`409 hunch_busy` on regenerate**: another rebuild is running; Hunch automatically schedules a
  follow-up run.
- **`500 hunch_store_failed`**: WordPress did not persist the vector, hash, or model post meta;
  the post stays pending/stale and should be retried after checking the database.
- **`403` on `POST /regenerate` or `GET /status` during `wp-sync --post`**: any uploaded vector was
  already stored and WP-Cron will rebuild in ~30s. Pass `--no-regenerate` when authenticating as a
  user without `manage_options`.
- **Redirect refused by `wp-sync`**: pass the canonical `--site` URL (for example `https://` with
  or without `www.`) so credentials are not sent across redirects.
- **Missing `@huggingface/transformers`**: install the optional peer dependency on the machine
  running `hunch` (not on the WordPress server).
