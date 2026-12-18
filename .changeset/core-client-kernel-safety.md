---
'@swissspidy/hunch': patch
---

Harden core client, WASM similarity kernel, and ranking safety:

- Require `dims > 0` for the WebAssembly SIMD vector store, validate `dots()` bounds, chunk spans larger than `MAX_SPAN` to prevent linear-memory overwrites, and handle non-finite query vectors safely.
- Guard `Hunch.write()` and `Hunch.setPaused()` against concurrent `Hunch.forget()` calls so deleted signal storage cannot be recreated.
- Prevent unhandled promise rejections in `IndexedDbStore.tx()` when transactions abort or error.
- Fix `Hunch.related(..., { sections: 'same' })` for unsectioned items so `section: null` shards are loaded and matched.
- Clamp non-finite `diversity` and `poolSize` in `ranking()` and return `0` for non-positive `halfLifeDays` in `recencyAt()`.
- Short-circuit `Catalog.find()` once all shards are loaded and skip already-loaded shards.
- Harden `Hunch.observe()` dwell-time tracking against backward clock skew, redundant `visibilitychange` events, and BFCache `pageshow` restores.
- Omit `exclude` from `Hunch.rank()` options to match its contract, deduplicate repeated explicit `follow`/`hide` signals per item in `aggregate()`, validate positive integer `dims` and string `shard.sha256` in `assertManifest()`, and normalize SHA-256 hex comparisons case-insensitively.
