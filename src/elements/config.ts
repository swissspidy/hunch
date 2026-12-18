import type { HunchOptions } from '../client/index.ts';

/**
 * `window.HunchConfig`: options an inline script sets before the components load. They are
 * applied (`Hunch.configure()`) when the components are registered, and `manifest` is the
 * manifest of components that have no `manifest` attribute.
 */
export interface HunchConfig extends Omit<HunchOptions, 'manifest'> {
  /** URL of the manifest for components without a `manifest` attribute. */
  manifest?: string;
}
