---
'@swissspidy/hunch': patch
---

Fix web component lifecycle, performance, rendering, and accessibility bugs:

- Prevent `<hunch-for-you>` from fetching catalog shards for unconsented or cold-start visitors, and check hidden fallback items directly from stored signals without calling `hunch.explain()`.
- Preserve `$` replacement patterns (`$$`, `$&`, `$'`, `` $` ``) in `<hunch-for-you>` `because` templates.
- Add `disconnectedCallback()` and `isConnected` guards to `SlotsElement`, grow the original slot snapshot for dynamically added slots, remove the `focusout` listener when `MutationObserver` resolves `blurred()`, and ignore non-finite numeric attributes.
- Add `observedAttributes` (`item`, `manifest`) and `attributeChangedCallback()` to `<hunch-page>` for SPA / View Transitions, and require link targets in `SlotsElement` click tracking.
- Remove `srcset`/`sizes` and toggle `hidden` when updating `img[data-hunch-image]`.
- Observe `section` on `<hunch-related>` and `context` on `<hunch-digest>`.
- Set `data-hunch-personalized` on `<hunch-digest>` and defer `summarize()` until after slot replacement.
- Clear `[data-hunch-announce]` before re-announcing consecutive hides in `<hunch-for-you>`.
