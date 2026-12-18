---
'@swissspidy/hunch': patch
---

Improve WordPress plugin reliability, accessibility, scheduled-post pre-embedding, i18n, and PHPUnit test coverage:

- Handle HTTP 409 `hunch_busy` as an informational status and guard against stalled cursors in `assets/index.js`.
- Refresh `<hunch-for-you>` lists and prefer `Hunch.shared().forget()` on WP Consent API withdrawal.
- Extract `Hunch_Catalog::primary_category()` so category fallback lookups work with HTML entities like `&`.
- Deduplicate catalog items by `id` in `Hunch_Catalog::write()` and reject duplicate IDs in `Hunch_Writer::write()`.
- Defer `URL.revokeObjectURL()` and guard optional globals/elements in `assets/controls.js`.
- Serialize main-thread `embed()` calls and dispose models on partial load failure or model key change.
- Respect `priors => 'comments'` in the For You block fallback and hook `set_object_terms` and thumbnail/primary-category meta changes.
- Only schedule catalog regeneration in `Hunch_Catalog::store()` for indexed posts.
- Add `role="list"`, `aria-labelledby` with unique heading IDs, configurable `headingLevel` (H2–H6), improved `.hunch-slot__hide` contrast/hit target, and the `hunch_is_indexed` filter.
- Pre-embed scheduled (`future`) posts in the block editor and REST API.
- Add full JS and PHP i18n support (with lightweight inline strings on the frontend) and expand PHPUnit test coverage.
