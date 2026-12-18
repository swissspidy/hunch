---
'@swissspidy/hunch': patch
---

Fix build pipeline, PHP/TS prompt format parity, source parsers, query embedder disposal, and CLI resolution edge cases:

- Use single-pass prompt substitution in `documentInput()` (TypeScript) and `Hunch_Format::document_input()` (PHP) so `{text}` in titles and `$` patterns (`$$`, `$&`, `$'`, `` $` ``) do not corrupt prompts or diverge `inputHash`.
- Match paired attribute quotes and both attribute orders for `article:tag` in `parsePage()`.
- Validate `EmbeddingCache` byte length before reading, use unique temporary filenames for atomic writes across `EmbeddingCache`, `build()`, and `Hunch_Writer`, and write shard files atomically.
- Prevent `transformersProvider().dispose()` from re-throwing load failures, clear cache and reject `QueryEmbedder.embed()` after `dispose()`, and validate vector finiteness in WordPress `embedPosts()`.
- Ignore non-image RSS `<enclosure>` tags, reject non-finite `popularity` in JSON catalogs, and skip sitemap entries missing `<loc>`.
- Detect source vs. compiled CLI in `bin/hunch.js` via `existsSync` instead of checking for `node_modules` in the path.
