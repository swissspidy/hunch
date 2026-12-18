import type { Hunch, Recommendation } from '../client/index.ts';
import { LIST_ATTRS, rankOptions, SlotsElement } from './slots.ts';

/**
 * `<hunch-related>`: related items in server-rendered slots. Uses no visitor data. When the item
 * is not in the catalog yet, or has no related items, the server-rendered fallback stays.
 *
 * ```html
 * <hunch-related manifest="/hunch/manifest.json" item="post-42" section="science">
 *   <a data-hunch-slot data-hunch-id="post-41" href="/posts/41"><span data-hunch-title>…</span></a>
 *   …
 * </hunch-related>
 * ```
 *
 * Attributes: `item` and `manifest` (or `HunchConfig.manifest`), `section` (the item's
 * section: its shard loads first), `sections` (`same`, or a comma-separated list), `diversity`.
 * The slots, states and events are the module's.
 */
export class HunchRelatedElement extends SlotsElement {
  /** @internal Custom element lifecycle, called by the browser. */
  static observedAttributes = [...LIST_ATTRS, 'item', 'section'];

  protected async recommend(hunch: Hunch, n: number): Promise<Recommendation[] | null> {
    const item = this.getAttribute('item');
    if (!item) throw new Error('<hunch-related> needs an item');
    const options = rankOptions(this, n);
    const recommendations = await hunch.related(item, {
      ...options,
      sectionHint: this.getAttribute('section') ?? undefined,
      sections: this.getAttribute('sections') === 'same' ? 'same' : options.sections,
    });
    // No results (for example, a newly published post not in the manifest yet): keep the fallback
    // instead of hiding every slot.
    return recommendations.length ? recommendations : null;
  }
}
