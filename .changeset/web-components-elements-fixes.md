---
'@swissspidy/hunch': patch
---

Fix web component lifecycle, performance, rendering, and accessibility bugs:

- Prevent `<hunch-for-you>` from fetching catalog shards for unconsented or cold-start visitors, and check hidden fallback items directly from stored signals without calling `hunch.explain()`.
- Preserve `$` replacement patterns (`$$`, `$&`, `$'`, `` $` ``) in `<hunch-for-you>` `because` templates.
- Add `disconnectedCallback()` and `isConnected` guards to `SlotsElement`, recheck the render generation after restoring focus without re-queuing the consumed focus request, track each live slot's original markup in a `WeakMap` so dynamically added or prepended slots keep their fallback in DOM order, remove the `focusout` listener when `MutationObserver` resolves `blurred()`, and ignore non-finite numeric attributes.
- Add `observedAttributes` (`item`, `manifest`) and `attributeChangedCallback()` to `<hunch-page>` for SPA / View Transitions.
- Only record `click` signals and fire `hunch:click` for clicks on a link (`a` or `[data-hunch-href]`) inside a slot whose resolved web `href` matches the slot's primary link, ignoring whitespace, metadata, secondary links (such as a byline), and anchors without a destination.
- Remove stale `srcset`/`sizes` on `img[data-hunch-image]` and `srcset` on associated `<picture>` `<source>` elements when filling a slot (restored from the original slot on fallback), while leaving `hidden` untouched so the image box keeps its space (style missing images with `img[data-hunch-image]:not([src])`).
- Observe `section` on `<hunch-related>` and `context` on `<hunch-digest>`.
- Set `data-hunch-personalized` on `<hunch-digest>` and defer `summarize()` until after slot replacement.
- Clear `[data-hunch-announce]` before re-announcing consecutive hides in `<hunch-for-you>`.
