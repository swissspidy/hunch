import { Base, hunchOf } from './slots.ts';

/**
 * `<hunch-page>`: records that the visitor viewed an item, and how long they stayed (with
 * consent). Renders nothing.
 *
 * ```html
 * <hunch-page manifest="/hunch/manifest.json" item="post-42"></hunch-page>
 * ```
 */
export class HunchPageElement extends Base {
  private stop: (() => void) | undefined;

  /** @internal Custom element lifecycle, called by the browser. */
  static observedAttributes = ['item', 'manifest'];

  /** @internal Custom element lifecycle, called by the browser. */
  connectedCallback(): void {
    this.disconnectedCallback();
    const item = this.getAttribute('item');
    if (!item) return;
    let stopped = false;
    this.stop = () => (stopped = true);
    hunchOf(this).then(
      (hunch) => {
        if (!stopped) this.stop = hunch.observe(item);
      },
      () => {},
    );
  }

  /** @internal Custom element lifecycle, called by the browser. */
  attributeChangedCallback(_name: string, old: string | null, value: string | null): void {
    if (old !== value && this.isConnected) this.connectedCallback();
  }

  /** @internal Custom element lifecycle, called by the browser. */
  disconnectedCallback(): void {
    this.stop?.();
    this.stop = undefined;
  }
}
