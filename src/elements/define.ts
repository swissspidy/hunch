import { applyPageConfig } from './config.ts';
import { HunchDigestElement } from './digest.ts';
import { HunchForYouElement } from './for-you.ts';
import { HunchPageElement } from './page.ts';
import { HunchRelatedElement } from './related.ts';

/**
 * Applies `window.HunchConfig` and registers the components (a no-op during server rendering,
 * and for names already taken).
 */
export function defineElements(): void {
  if (!globalThis.customElements) return;
  // Before registering: that upgrades the components already in the page.
  applyPageConfig();
  for (const [name, element] of [
    ['related', HunchRelatedElement],
    ['for-you', HunchForYouElement],
    ['page', HunchPageElement],
    ['digest', HunchDigestElement],
  ] as const) {
    const tag = `hunch-${name}`;
    if (!customElements.get(tag)) customElements.define(tag, element);
  }
}
