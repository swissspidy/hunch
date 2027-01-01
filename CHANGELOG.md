# @swissspidy/hunch

## 0.4.0

### Minor Changes

- [#65](https://github.com/swissspidy/hunch/pull/65) [`18b6204`](https://github.com/swissspidy/hunch/commit/18b620493ccd33803e1e36c18b265dcdd00b954a) Thanks [@swissspidy](https://github.com/swissspidy)! - Add `showBecause` and `showHide` inspector toggles to the WordPress `hunch/for-you` block so sites can optionally omit the “Because you read” explanation line and the hide (`×`) button.

### Patch Changes

- [#63](https://github.com/swissspidy/hunch/pull/63) [`1b9dbd4`](https://github.com/swissspidy/hunch/commit/1b9dbd4b9da3abdba84eef58a663dd89f9d734db) Thanks [@swissspidy](https://github.com/swissspidy)! - Support the `exclude` attribute on `<hunch-digest>` and exclude the current singular post from both the server-rendered fallback and client-side recommendations in the WordPress `hunch/for-you` and `hunch/digest` blocks.

## 0.3.0

### Minor Changes

- [#57](https://github.com/swissspidy/hunch/pull/57) [`1df40bf`](https://github.com/swissspidy/hunch/commit/1df40bfd06ba388bb94f7880461d7717303a705f) Thanks [@swissspidy](https://github.com/swissspidy)! - Simplify the runtime and toolchain by dropping the WebAssembly SIMD kernel, sliced generator ranking, 100k benchmarks, and `float32` shard quantization (keeping `int8`-only format v1 shards), reducing the gzipped client bundle by ~20% (`9.13 KB → 7.30 KB`) and cleaning up duplicated code across the core client, Node CLI/build, and WordPress plugin.

## 0.2.0

### Minor Changes

- [#46](https://github.com/swissspidy/hunch/pull/46) [`dfa0e33`](https://github.com/swissspidy/hunch/commit/dfa0e3302d0d24d9fd092a019b46f069daa4af09) Thanks [@swissspidy](https://github.com/swissspidy)! - Harden web component lifecycle, performance, rendering, and accessibility (with a breaking change to `hunch:click` attribution, per ADR 0009):
  
  - **Breaking (`hunch:click` and `click` signals):** List components now record `click` signals and emit `hunch:click` only for clicks on a link (`a` or `[data-hunch-href]`) inside a slot whose resolved `http:`/`https:` `href` matches the slot's primary link, instead of any click inside the slot. Clicks outside a link (such as whitespace or unlinked metadata), links to a different destination (such as a byline), and links without a web `href` are ignored; another link resolving to the same web URL and metadata inside a matching link still count. Also prefer an explicit descendant `[data-hunch-href]` over an earlier `<a>` when choosing a slot's primary link (while keeping an `<a>` that is itself the slot), and ignore clicks whose nearest slot belongs to an outer list.
    - _What to do:_ Expect lower `hunch:click` counts if your analytics previously captured clicks outside links or on links to different destinations. If a card is made clickable only via JavaScript without a link, wrap or mark the target as an `<a>` or `[data-hunch-href]` with a matching `http:`/`https:` `href` (or listen for `click` yourself and call `hunch.record('click', id)`). If a slot contains a link to another destination before the item link, add `data-hunch-href` to the item link.
  - Prevent `<hunch-for-you>` from fetching catalog shards for unconsented or cold-start visitors, re-read stored signals after ranking (without calling `hunch.explain()`) to filter out newly hidden items from both personalized and zero-confidence results, and re-check consent after any focus wait before installing cards (falling back with hide buttons hidden if consent was withdrawn).
  - Preserve `$` replacement patterns (`$$`, `$&`, `$'`, `` $` ``) in `<hunch-for-you>` `because` templates.
  - Add `disconnectedCallback()` and `isConnected` guards to `SlotsElement` (including after manifest lookup and before `recommend()`), consume pending focus-restoration requests only on commit/failure/disconnect (and bind hide-driven focus and announcements to their originating connection), fall back to `a[href]` when restoring focus to a non-focusable `[data-hunch-href]` marker, commit installed-slot metadata before restoring focus, recheck the render generation after `focus()`, detect focus inside nested shadow roots via `getRootNode().activeElement`, cancel active blur waits on refresh or disconnect, track each live slot's original markup in a `WeakMap` so dynamically added or prepended slots keep their fallback in DOM order, reject synchronous manifest-URL errors from `hunchOf()`, and ignore non-finite numeric attributes.
  - Add `observedAttributes` (`item`, `manifest`) and `attributeChangedCallback()` to `<hunch-page>` for SPA / View Transitions, keeping the active observation when the resolved manifest URL and item are unchanged, allowing retries after a failed setup, and ignoring superseded outer transitions when cleanup synchronously triggers a nested change.
  - Remove stale `srcset`/`sizes` on `img[data-hunch-image]` and `srcset` on associated `<picture>` `<source>` elements when filling a slot (restored from the original slot on fallback), while leaving `hidden` untouched so the image box keeps its space (style missing images with `img[data-hunch-image]:not([src])`).
  - Observe `section` on `<hunch-related>` and `context` on `<hunch-digest>`.
  - Set `data-hunch-personalized` on `<hunch-digest>` and defer `summarize()` until after slot replacement.
  - Clear `[data-hunch-announce]` before re-announcing consecutive hides in `<hunch-for-you>`.

- [#49](https://github.com/swissspidy/hunch/pull/49) [`932d679`](https://github.com/swissspidy/hunch/commit/932d67996c6d0783beae3b0cad5aea257f16e0cb) Thanks [@swissspidy](https://github.com/swissspidy)! - Add the WordPress `hunch/digest` ("Since your last visit") block, `showImage` featured image toggle with CLS-safe styles across `hunch/related`, `hunch/for-you`, and `hunch/digest` blocks, and WordPress Site Health status test and debug information integration (`Hunch_Health`).

### Patch Changes

- [#47](https://github.com/swissspidy/hunch/pull/47) [`c5a0509`](https://github.com/swissspidy/hunch/commit/c5a05097e28f66d89328ebe4db7060bf6a961f15) Thanks [@swissspidy](https://github.com/swissspidy)! - Fix build pipeline, PHP/TS prompt format parity, source parsers, query embedder disposal, and CLI resolution edge cases:
  
  - Use single-pass prompt substitution in `documentInput()` (TypeScript) and `Hunch_Format::document_input()` (PHP) so `{text}` in titles and `$` patterns (`$$`, `$&`, `$'`, `` $` ``) do not corrupt prompts or diverge `inputHash`.
  - Match paired attribute quotes and both attribute orders for `article:tag` in `parsePage()`.
  - Validate `EmbeddingCache` byte length before reading, use unique temporary filenames for atomic writes across `EmbeddingCache`, `build()`, and `Hunch_Writer`, and write shard files atomically.
  - Prevent `transformersProvider().dispose()` from re-throwing load failures, clear cache and reject `QueryEmbedder.embed()` after `dispose()`, and validate vector finiteness in WordPress `embedPosts()`.
  - Ignore non-image RSS `<enclosure>` tags, reject non-finite `popularity` in JSON catalogs, and skip sitemap entries missing `<loc>`.
  - Detect source vs. compiled CLI in `bin/hunch.js` via `existsSync` instead of checking for `node_modules` in the path.

- [#45](https://github.com/swissspidy/hunch/pull/45) [`c3f3c62`](https://github.com/swissspidy/hunch/commit/c3f3c62607bc5faa9e3b4f3b8d4227bb0e9a0c2a) Thanks [@swissspidy](https://github.com/swissspidy)! - Harden core client, WASM similarity kernel, and ranking safety:
  
  - Require `dims > 0` for the WebAssembly SIMD vector store, validate `dots()` bounds, chunk spans larger than `MAX_SPAN` to prevent linear-memory overwrites, and handle non-finite query vectors safely.
  - Guard `Hunch.write()` and `Hunch.setPaused()` against concurrent `Hunch.forget()` calls so deleted signal storage cannot be recreated.
  - Prevent unhandled promise rejections in `IndexedDbStore.tx()` when transactions abort or error.
  - Fix `Hunch.related(..., { sections: 'same' })` for unsectioned items so `section: null` shards are loaded and matched.
  - Clamp non-finite `diversity` and `poolSize` in `ranking()` and return `0` for non-positive `halfLifeDays` in `recencyAt()`.
  - Short-circuit `Catalog.find()` once all shards are loaded and skip already-loaded shards.
  - Harden `Hunch.observe()` dwell-time tracking against backward clock skew, redundant `visibilitychange` events, and BFCache `pageshow` restores.
  - Omit `exclude` from `Hunch.rank()` options to match its contract, deduplicate repeated explicit `follow`/`hide` signals per item in `aggregate()`, validate positive integer `dims` and string `shard.sha256` in `assertManifest()`, and normalize SHA-256 hex comparisons case-insensitively.

- [#48](https://github.com/swissspidy/hunch/pull/48) [`1165070`](https://github.com/swissspidy/hunch/commit/1165070b90fc63f5964c919d406300c843bddc83) Thanks [@swissspidy](https://github.com/swissspidy)! - Improve WordPress plugin reliability, accessibility, scheduled-post pre-embedding, i18n, and PHPUnit test coverage:
  
  - Handle HTTP 409 `hunch_busy` as an informational status and guard against stalled cursors in `assets/index.js`.
  - Refresh `<hunch-for-you>` lists, delete IndexedDB immediately, invalidate `Hunch.shared()` via `forget()`, and dispatch `hunch:forgotten` only on confirmed deletion on WP Consent API withdrawal.
  - Extract `Hunch_Catalog::primary_category()` so category fallback lookups work with HTML entities like `&`.
  - Deduplicate catalog items by `id` per output catalog in `Hunch_Catalog::write()` and reject duplicate IDs in `Hunch_Writer::write()`.
  - Defer `URL.revokeObjectURL()` and guard optional globals/elements in `assets/controls.js`.
  - Serialize main-thread `embed()` calls and dispose models on partial load failure or model key change.
  - Respect `priors => 'comments'` in the For You block fallback and hook `set_object_terms` and thumbnail/primary-category meta changes for published candidate posts.
  - Only schedule catalog regeneration in `Hunch_Catalog::store()` for indexed posts.
  - Add `role="list"`, `aria-labelledby` with unique heading IDs, configurable `headingLevel` (H2–H6), improved `.hunch-slot__hide` contrast/hit target, and the `hunch_is_indexed` filter (honored in `write()`, `counts()`, `pending()`, and `needs_regeneration()`).
  - Pre-embed scheduled (`future`) posts in the block editor and REST API as provisional vectors that are discarded if the post changes before publication.
  - Add full JS (`wp-i18n` + `wp_set_script_translations()`, including `controls.js` plural forms) and PHP i18n support, and expand PHPUnit test coverage.

## 0.1.0

### Minor Changes

- [#5](https://github.com/swissspidy/hunch/pull/5) [`9bbda40`](https://github.com/swissspidy/hunch/commit/9bbda40a94e8a71747cb96e55e959663d99c1707) Thanks [@swissspidy](https://github.com/swissspidy)! - Astro integration: `@swissspidy/hunch/astro` builds the catalog from the pages `astro build` emitted (selected with `include`, `exclude` and `page`, or replaced with `items`), writes `manifest.json` and the shards into the build output with an incremental embedding cache in `node_modules/.cache/hunch`, and loads the web components on every page with the manifest preset. The components now take their manifest from `window.HunchConfig.manifest` when they have no `manifest` attribute, and the ES module build of the components applies `window.HunchConfig` too.

- [#22](https://github.com/swissspidy/hunch/pull/22) [`b6ea393`](https://github.com/swissspidy/hunch/commit/b6ea393bf9595c0cd8622c5a90f4b3270c8a4043) Thanks [@swissspidy](https://github.com/swissspidy)! - List components fire `hunch:click`, which bubbles, when a slot is clicked: `detail` is `{ id, url, position, list, personalized }`. With `hunch:ready` (an impression), a site can count recommendation clicks in its own analytics. Hunch sends neither event anywhere.

- [#21](https://github.com/swissspidy/hunch/pull/21) [`e4f2aa8`](https://github.com/swissspidy/hunch/commit/e4f2aa899eafd60a4cca72018699fdca38ec17b4) Thanks [@swissspidy](https://github.com/swissspidy)! - `<hunch-for-you>` slots can say why an item is there and let the visitor hide it. A `[data-hunch-because]` element gets "Because you read …" (the `because` attribute sets the text) when the profile placed the item and the item it names is close to it (`because-min`, default 0.35). A `[data-hunch-hide]` button, shown only with consent, records a `hide` signal; the list then ranks again, focus moves to the same slot's link, and a `[data-hunch-announce]` live region gets its `data-message`. Each `why.because` entry now has `similarity`, its cosine similarity to the recommended item.

- [#1](https://github.com/swissspidy/hunch/pull/1) [`5ea1be8`](https://github.com/swissspidy/hunch/commit/5ea1be831de9f06bfba776e9db93a14451d87f70) Thanks [@swissspidy](https://github.com/swissspidy)! - First release (milestone 1): `hunch build` embeds a catalog from JSON, RSS/Atom, a sitemap or a loader module with EmbeddingGemma (or a pluggable provider) into `manifest.json` and int8 vector shards, incrementally. The dependency-free client ranks related items in the browser with `const hunch = await Hunch.load({ manifest })` and `await hunch.related(id)`, and `<hunch-related>` fills server-rendered slots with them without layout shift.

- [#1](https://github.com/swissspidy/hunch/pull/1) [`5ea1be8`](https://github.com/swissspidy/hunch/commit/5ea1be831de9f06bfba776e9db93a14451d87f70) Thanks [@swissspidy](https://github.com/swissspidy)! - Personalization (milestone 2): with the site's consent hook (`consent`, `Hunch.configure()` or `window.HunchConfig`), the client records view, click, dwell, follow and hide signals in IndexedDB, derives a profile from them on every page, and ranks "for you" with `recommend()` and `rank()`. `explain()` and every result's `why.because` say which of the visitor's items a recommendation leans on. `pause()`, `resume()`, `export()` and `forget()` are the visitor's controls. New components: `<hunch-for-you>` and `<hunch-page>`.

- [#12](https://github.com/swissspidy/hunch/pull/12) [`49514d5`](https://github.com/swissspidy/hunch/commit/49514d5f572f01d2fe7c38d6280da31229a56bf9) Thanks [@swissspidy](https://github.com/swissspidy)! - EmbeddingGemma's q4 weights now load `model_no_gather_q4`, the q4 file browsers can run. `model_q4` needs an ONNX Runtime operator (`GatherBlockQuantized`) that browsers lack, so `createQueryEmbedder(manifest, { dtype: 'q4' })` failed in browsers. The manifest names the file in an optional `model.file` field, and it is part of the space and the embedding-cache key, so a catalog built with `--dtype q4` before this release is re-embedded (q8 catalogs are unchanged).

- [#4](https://github.com/swissspidy/hunch/pull/4) [`c2fe6e5`](https://github.com/swissspidy/hunch/commit/c2fe6e5ce6373c46ee7d8ab6f8dee2fbdeef8e82) Thanks [@swissspidy](https://github.com/swissspidy)! - Free-text search on the device: the build publishes the model's query prompt (`model.queryPrompt`), `hunch.search(vector, options)` ranks the catalog against a query vector (optionally blended with the profile), and `@swissspidy/hunch/query` embeds the query in the browser with the catalog's own pinned model through Transformers.js (or in plain JavaScript for `hash` catalogs). The query text never leaves the device.

- [#17](https://github.com/swissspidy/hunch/pull/17) [`c4cedb5`](https://github.com/swissspidy/hunch/commit/c4cedb5492d4acc5e1406ace0e1536e827b839bc) Thanks [@swissspidy](https://github.com/swissspidy)! - Shards keep each item's prior, publication time and section in binary columns, list the item ids in a small JSON header, and keep the rest of each item's metadata (title, URL, tags, date, image) as separate JSON that the client decodes only for the items a call returns ([ADR 0011](https://github.com/swissspidy/hunch/blob/main/docs/adr/0011-shard-columns.md)). Loading 100,000 items in Chromium takes about a third less main-thread time than with one JSON header per shard, the JS heap after loading is 85% smaller (33 MB → 5 MB), and recency no longer depends on how the visitor's browser parses dates. On plain-HTTP pages, where `crypto.subtle` is missing, `fetch()` checks each shard's hash as Subresource Integrity, so a custom `fetch` must honour `init.integrity`. `decodeShard()` from `@swissspidy/hunch/format` returns the columns (`ids`, `prior`, `time`, `sections`, `section`), `count`, `version` and `item(i)`, alongside `items`.

- [#13](https://github.com/swissspidy/hunch/pull/13) [`fcdb4e5`](https://github.com/swissspidy/hunch/commit/fcdb4e54d93a3b271dfbee445512c50441da5b66) Thanks [@swissspidy](https://github.com/swissspidy)! - Ranking is about 11× faster in Node and 5× faster in a throttled browser on a 100,000-item catalog (ADR 0010). The client keeps the loaded catalog as columns (one contiguous block of vectors, and typed arrays for norms, priors, dates and sections) and computes similarities with a 332-byte WebAssembly SIMD kernel that splits the query into two int16 vectors and sums exactly in integers. Results match the previous release to within 1e-8. Where WebAssembly SIMD is unavailable (older browsers, a Content Security Policy without `'wasm-unsafe-eval'`) or the catalog is float32, a JavaScript kernel gives the same results. New: `Hunch.load({ kernel: 'js' })` forces it, and `hunch.kernel` says which one runs.

- [#3](https://github.com/swissspidy/hunch/pull/3) [`1b9b703`](https://github.com/swissspidy/hunch/commit/1b9b7034d3d141472b1b87a0fab57395f0c92b4c) Thanks [@swissspidy](https://github.com/swissspidy)! - "Since your last visit": the client records visits with consent (`visit()`; a visit ends after `visitGapMinutes` without activity), and `sinceLastVisit()` ranks the items published since the previous one. `recommend()` accepts `after`. The new `<hunch-digest>` component fills server-rendered slots with them, and adds a one-line summary from the browser's built-in Summarizer where its on-device model is available. The Summarizer helpers are in `@swissspidy/hunch/digest`.

- [#23](https://github.com/swissspidy/hunch/pull/23) [`a458c98`](https://github.com/swissspidy/hunch/commit/a458c9858cfa05f6207dd3407616dd181793afb8) Thanks [@swissspidy](https://github.com/swissspidy)! - Shards stay the same when the catalog changes, so returning readers download only what changed. Priors are counted from the end of the site's order over a power of two, so a new post at the top changes no other item's prior. A section's items are spread over buckets by a hash of their id (sections of more than half of `maxShardItems` get several shards), so an edit or a new post rewrites one shard. The format is unchanged.

- [#42](https://github.com/swissspidy/hunch/pull/42) [`ca119d1`](https://github.com/swissspidy/hunch/commit/ca119d1e9750a1b8d579a87852af94998782437e) Thanks [@swissspidy](https://github.com/swissspidy)! - Two new CLI commands for updating a WordPress site's Hunch index without opening wp-admin: `hunch wp-sync` embeds pending or named posts over the plugin's `hunch/v1` REST API (using a WordPress Application Password in `HUNCH_WP_PASSWORD`), and `hunch embed` turns JSON post inputs from stdin or `--input` into base64 little-endian float32 vectors for piping between `wp hunch pending` / `wp hunch input` and `wp hunch import`. Both match the site's reported model and verify each input hash before loading the model.

### Patch Changes

- [#7](https://github.com/swissspidy/hunch/pull/7) [`2b082bb`](https://github.com/swissspidy/hunch/commit/2b082bb5769d44b19aa667b1a3ce03b0e813763a) Thanks [@swissspidy](https://github.com/swissspidy)! - Every public export has a doc comment, and the API reference is generated from them and published with the demo at https://swissspidy.github.io/hunch/api/. The types that public signatures already used are now exported too: `RankingOptions` (from `@swissspidy/hunch`), `SitemapOptions` (from `/build`) and `TransformersModel`, `TransformersTokenizer` and `TransformersTensor` (from `/query`).

- [#42](https://github.com/swissspidy/hunch/pull/42) [`ca119d1`](https://github.com/swissspidy/hunch/commit/ca119d1e9750a1b8d579a87852af94998782437e) Thanks [@swissspidy](https://github.com/swissspidy)! - `<hunch-related>` keeps its server-rendered fallback slots when `related()` returns no items (for example, a newly published post that is not in the catalog yet), instead of hiding every slot.

- [#6](https://github.com/swissspidy/hunch/pull/6) [`e8d6684`](https://github.com/swissspidy/hunch/commit/e8d6684582ab18383ec3c82b7ccf5ac5c0821b73) Thanks [@swissspidy](https://github.com/swissspidy)! - Large catalogs no longer block input while they load and rank: the client scores candidates in short slices and yields to the page between them (with `scheduler.yield()` where the browser has it, otherwise a new task), and decodes each shard in a task of its own. Results are unchanged, except that items with exactly equal scores now always come in manifest order instead of the order their shards arrived in. Ranking is also faster, because only the best candidates are kept in order instead of sorting all of them. No API or option changes (ADR 0008).

- [#7](https://github.com/swissspidy/hunch/pull/7) [`2b082bb`](https://github.com/swissspidy/hunch/commit/2b082bb5769d44b19aa667b1a3ce03b0e813763a) Thanks [@swissspidy](https://github.com/swissspidy)! - The list components no longer drop keyboard focus: while a slot holds focus, `<hunch-related>`, `<hunch-for-you>` and `<hunch-digest>` wait for it to leave before replacing the slots. An `aria-label` on a slot or its link that contains the fallback item's title now gets the new item's title, so the link's accessible name matches what it shows.

- [#7](https://github.com/swissspidy/hunch/pull/7) [`2b082bb`](https://github.com/swissspidy/hunch/commit/2b082bb5769d44b19aa667b1a3ce03b0e813763a) Thanks [@swissspidy](https://github.com/swissspidy)! - Signals of a kind the client doesn't know (written by a newer release) are no longer counted as views or pruned by age: they are kept as they are and ignored (ADR 0009).
