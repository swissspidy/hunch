/**
 * Ambient declarations for Hunch's own page globals and the WP Consent API (ADR 0007).
 * WordPress core packages are imported from `@wordpress/*` and externalized at build time.
 */

import type { Hunch } from '../../../src/client/index.ts';
import type { HunchConfig } from '../../../src/elements/config.ts';
import type { HunchEmbedApi, HunchEmbedConfig } from './types.ts';

declare global {
  interface Window {
    Hunch?: typeof Hunch;
    HunchConfig?: HunchConfig;
    hunchEmbed: HunchEmbedApi;
    hunchEmbedConfig: HunchEmbedConfig;
    wp_has_consent?: (category: string) => boolean;
    wp_set_consent?: (category: string, value: 'allow' | 'deny') => void;
  }

  interface DocumentEventMap {
    'hunch:forgotten': Event;
    wp_listen_for_consent_change: CustomEvent<Record<string, 'allow' | 'deny' | undefined> | null>;
  }
}
