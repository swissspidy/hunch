import { Base, hunchOf, manifestOf } from './slots.ts';

/**
 * `<hunch-page>`: records that the visitor viewed an item, and how long they stayed (with
 * consent). Renders nothing.
 *
 * ```html
 * <hunch-page manifest="/hunch/manifest.json" item="post-42"></hunch-page>
 * ```
 */
export class HunchPageElement extends Base {
  #stop: (() => void) | undefined;
  #key: string | undefined;
  #transition = 0;

  /** @internal Custom element lifecycle, called by the browser. */
  static observedAttributes = ['item', 'manifest'];

  /** @internal Custom element lifecycle, called by the browser. */
  connectedCallback(): void {
    const item = this.getAttribute('item');
    const manifest = manifestOf(this);
    let url = '';
    try {
      if (manifest) url = new URL(manifest, globalThis.location?.href).href;
    } catch {
      // Invalid manifest URL: stop any active observation.
    }
    // Resolved URLs cannot contain NUL (percent-encoded to %00), so this key cannot collide.
    const key = item && url ? `${url}\0${item}` : undefined;
    if (key && key === this.#key) return;
    const transition = this.#transition + 1;
    this.disconnectedCallback();
    // A synchronous consent hook during cleanup may have started a newer transition or detached us.
    if (transition !== this.#transition || !key || !this.isConnected) return;
    this.#key = key;
    void hunchOf(this)
      .then((hunch) => {
        if (transition !== this.#transition) return;
        if (!this.isConnected) {
          this.#key = undefined;
          return;
        }
        const stop = hunch.observe(item!);
        // A synchronous consent hook inside observe() may have disconnected or restarted us.
        if (transition !== this.#transition) stop();
        else this.#stop = stop;
      })
      .catch(() => {
        // Allow a later attribute change or reconnect to retry after a failed setup.
        if (transition === this.#transition) this.#key = undefined;
      });
  }

  /** @internal Custom element lifecycle, called by the browser. */
  attributeChangedCallback(_name: string, old: string | null, value: string | null): void {
    if (old !== value && this.isConnected) this.connectedCallback();
  }

  /** @internal Custom element lifecycle, called by the browser. */
  disconnectedCallback(): void {
    this.#transition++;
    const stop = this.#stop;
    this.#key = this.#stop = undefined;
    stop?.();
  }
}
