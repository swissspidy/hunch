import { Hunch } from '../client/index.ts';
import type { HunchConfig } from './config.ts';
import { HunchDigestElement } from './digest.ts';
import { HunchForYouElement } from './for-you.ts';
import { HunchPageElement } from './page.ts';
import { HunchRelatedElement } from './related.ts';

/**
 * Applies `window.HunchConfig` and registers the components (a no-op during server rendering,
 * and for names already taken).
 */
export function defineElements(): void {
  const registry = globalThis.customElements;
  if (!registry) return;
  // Before registering: that upgrades the components already in the page.
  const config = (globalThis as { HunchConfig?: HunchConfig }).HunchConfig;
  if (config) {
    const { manifest: _, ...options } = config;
    Hunch.configure(options);
  }
  for (const [name, element] of [
    ['hunch-related', HunchRelatedElement],
    ['hunch-for-you', HunchForYouElement],
    ['hunch-page', HunchPageElement],
    ['hunch-digest', HunchDigestElement],
  ] as const) {
    if (!registry.get(name)) registry.define(name, element);
  }
}
