---
'@swissspidy/hunch': minor
---

Harden web component lifecycle, performance, rendering, and accessibility (with a breaking change to `hunch:click` attribution, per ADR 0009):

- **Breaking (`hunch:click` and `click` signals):** List components now record `click` signals and emit `hunch:click` only for clicks on a link (`a` or `[data-hunch-href]`) inside a slot whose resolved `http:`/`https:` `href` matches the slot's primary link, instead of any click inside the slot. Clicks on whitespace, metadata, secondary links (such as a byline), and anchors without a web `href` are ignored. Also prefer an explicit descendant `[data-hunch-href]` over an earlier `<a>` when choosing a slot's primary link (while keeping an `<a>` that is itself the slot).
  - _What to do:_ Expect lower `hunch:click` counts if your analytics previously captured non-link or secondary-link clicks. If a card is made clickable only via JavaScript without a link, wrap or mark the target as an `<a>` or `[data-hunch-href]` with a matching `http:`/`https:` `href` (or listen for `click` yourself and call `hunch.record('click', id)`). If a slot contains a secondary `<a>` before the item link, add `data-hunch-href` to the item link.
- Prevent `<hunch-for-you>` from fetching catalog shards for unconsented or cold-start visitors, re-check consent and re-read stored signals after ranking (without calling `hunch.explain()`) so concurrent consent withdrawals and hides are honored, and filter out items hidden since ranking read the store.
- Preserve `$` replacement patterns (`$$`, `$&`, `$'`, `` $` ``) in `<hunch-for-you>` `because` templates.
- Add `disconnectedCallback()` and `isConnected` guards to `SlotsElement` (including after manifest lookup and before `recommend()`), scope pending focus-restoration requests to the connection that created them, commit installed-slot metadata before restoring focus, recheck the render generation after `focus()` without re-queuing the consumed focus request, cancel active blur waits (disconnecting their `MutationObserver` and removing their `focusout` listener) on refresh or disconnect, track each live slot's original markup in a `WeakMap` so dynamically added or prepended slots keep their fallback in DOM order, reject synchronous manifest-URL errors from `hunchOf()`, and ignore non-finite numeric attributes.
- Add `observedAttributes` (`item`, `manifest`) and `attributeChangedCallback()` to `<hunch-page>` for SPA / View Transitions, keeping the active observation when the resolved manifest URL and item are unchanged and allowing retries after a failed setup.
- Remove stale `srcset`/`sizes` on `img[data-hunch-image]` and `srcset` on associated `<picture>` `<source>` elements when filling a slot (restored from the original slot on fallback), while leaving `hidden` untouched so the image box keeps its space (style missing images with `img[data-hunch-image]:not([src])`).
- Observe `section` on `<hunch-related>` and `context` on `<hunch-digest>`.
- Set `data-hunch-personalized` on `<hunch-digest>` and defer `summarize()` until after slot replacement.
- Clear `[data-hunch-announce]` before re-announcing consecutive hides in `<hunch-for-you>`.
