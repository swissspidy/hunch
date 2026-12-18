---
'@swissspidy/hunch': patch
---

Improve WordPress plugin reliability, accessibility, scheduled-post pre-embedding, i18n, and PHPUnit test coverage:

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
