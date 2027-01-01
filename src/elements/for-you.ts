import type { Hunch, Recommendation } from '../client/index.ts';
import { aggregate } from '../client/signals.ts';
import { emit, hunchOf, listAttr, numAttr, SlotsElement } from './slots.ts';

/**
 * `<hunch-for-you>`: the visitor's recommendations in server-rendered slots.
 *
 * The server renders the site's own order (the cold start). Without consent or signals the
 * slots stay exactly as they are; with a profile, they are replaced by its recommendations.
 * If the visitor hid an item the fallback shows, the catalog's own order without it is shown.
 * `data-hunch-personalized` says which happened.
 *
 * ```html
 * <hunch-for-you manifest="/hunch/manifest.json">
 *   <li data-hunch-slot data-hunch-id="post-1">
 *     <a href="/posts/1"><span data-hunch-title>…</span></a>
 *     <span data-hunch-because></span>
 *     <button type="button" data-hunch-hide hidden aria-label="Not interested: …">×</button>
 *   </li>
 *   …
 * </hunch-for-you>
 * ```
 *
 * Two optional parts of a slot, for the visitor:
 *
 * - `[data-hunch-because]` gets "Because you read …", when the profile placed the item (most of
 *   its score is similarity). It names the read item the recommendation leans on most among
 *   those close to it: cosine similarity at least `because-min` (default 0.35, which separates
 *   related from unrelated articles with EmbeddingGemma at 256 dimensions). Otherwise it is
 *   emptied. The `because` attribute is the text, with `{title}` for the item's title (default
 *   `Because you read {title}`). Give the element a fixed height (one line), so filling it moves
 *   nothing.
 * - A `[data-hunch-hide]` button records a `hide` signal for the slot's item: it is never
 *   recommended again, and items like it rank lower. The list then ranks again and focus moves
 *   to the link in the same slot. The button is shown (its `hidden` removed) only while the
 *   visitor consented, since the signal can't be stored otherwise; lay it out so showing it
 *   moves nothing. Don't put it inside a slot that is itself a link. A `[data-hunch-announce]`
 *   element in the list (a live region) gets its `data-message` when an item is hidden.
 *
 * Attributes: `manifest` (or `HunchConfig.manifest`), `sections` (comma-separated or JSON array),
 * `exclude` (comma-separated item ids or JSON array), `include-seen`, `diversity`, `because`,
 * `because-min`. The slots, states and events are the module's; hiding an item also fires
 * `hunch:hide` (detail: `{ id }`).
 */
export class HunchForYouElement extends SlotsElement {
  #consented = false;
  /** Items whose hide is being stored, those stored since the list was last filled, and the
   * number of hide clicks so far. */
  #hiding = new Set<string>();
  #stored = new Set<string>();
  #clicks = 0;

  /** @internal Custom element lifecycle, called by the browser. */
  static observedAttributes = [
    'manifest',
    'sections',
    'diversity',
    'exclude',
    'include-seen',
    'because',
    'because-min',
  ];

  protected async confirm(hunch: Hunch, run: number): Promise<boolean> {
    const consented = await hunch.consented();
    if (run === this.run) this.#consented = consented;
    return consented;
  }

  protected async recommend(
    hunch: Hunch,
    n: number,
    fallback: readonly string[],
  ): Promise<Recommendation[] | null> {
    const run = this.run;
    // Without consent or stored signals the fallback stays, so no shards need to be fetched.
    if (!(await this.confirm(hunch, run)) || run !== this.run) return null;
    if (!(await hunch.export()).signals.length || run !== this.run) return null;
    const recommendations = await hunch.recommend({
      n,
      sections: listAttr(this, 'sections'),
      diversity: numAttr(this, 'diversity'),
      exclude: listAttr(this, 'exclude'),
      includeSeen: this.hasAttribute('include-seen'),
    });
    if (run !== this.run) return null;
    // Re-read signals after ranking (without fetching shards) so concurrent hides, forget(), or
    // consent withdrawal are honored for both personalized and zero-confidence results.
    const { signals } = await hunch.export();
    if (!signals.length) return null;
    const agg = aggregate(signals, 0, 1);
    const visible = recommendations.filter((r) => !agg.get(r.id)?.hidden);
    return visible.some((r) => r.why.confidence > 0) || fallback.some((id) => agg.get(id)?.hidden)
      ? visible
      : null;
  }

  protected rendered(recommendations: Recommendation[] | null): void {
    // Once the list is filled again, the hidden items' buttons are gone, and after a forget()
    // an item may come back to be hidden again. Hides still being stored stay claimed.
    this.#stored.clear();
    this.dataset.hunchPersonalized = String(
      Boolean(recommendations?.some((r) => r.why.confidence > 0)),
    );
  }

  protected decorate(slot: HTMLElement, rec: Recommendation | undefined): void {
    for (const button of slot.querySelectorAll<HTMLElement>('[data-hunch-hide]'))
      button.hidden = !this.#consented || !slot.dataset.hunchId;
    const because = slot.querySelector('[data-hunch-because]');
    if (!because) return;
    // Only where the profile placed the item (most of its score is similarity), naming the item
    // it leans on most among those close to it: a distant one would be a guess.
    const why = rec?.why;
    const min = numAttr(this, 'because-min') ?? 0.35;
    const source =
      why && why.confidence > 0 && why.similarityShare >= 0.5
        ? why.because.find((b) => b.similarity >= min)
        : undefined;
    because.textContent = source
      ? (this.getAttribute('because') ?? 'Because you read {title}').replace(
          '{title}',
          () => source.title,
        )
      : '';
  }

  protected onSlotClick(target: Element, slot: HTMLElement, index: number, event: Event): boolean {
    const id = slot.dataset.hunchId;
    if (!target.closest('[data-hunch-hide]') || !id) return false;
    // A double click hides once, even when the slot swapped in place before the second click; of
    // quick clicks on several slots, the last one sets the focus.
    const detail = (event as { detail?: unknown }).detail;
    if (typeof detail === 'number' && detail > 1) return true;
    if (this.#hiding.has(id)) return true;
    if (this.#stored.has(id)) {
      // Stored, but the list still shows it (its refresh failed): rank again, store nothing.
      if (this.dataset.hunchState !== 'loading') this.refresh();
      return true;
    }
    this.#hiding.add(id);
    const click = ++this.#clicks;
    const connection = this.connection;
    void hunchOf(this)
      .then((hunch) => hunch.record('hide', id))
      .then((recorded) => {
        this.#hiding.delete(id);
        if (!recorded) return;
        // Later clicks on its button, until the list replaces it, only rank again.
        this.#stored.add(id);
        if (this.isConnected) {
          const same = connection === this.connection;
          if (same && click === this.#clicks) this.focusAfter = index;
          this.refresh();
          const announce = same ? this.querySelector<HTMLElement>('[data-hunch-announce]') : null;
          if (announce) {
            announce.textContent = '';
            setTimeout(() => {
              if (!this.isConnected || connection !== this.connection) return;
              const current = this.querySelector<HTMLElement>('[data-hunch-announce]');
              if (current) current.textContent = current.dataset.message ?? '';
            });
          }
        }
        emit(this, 'hide', { id });
      })
      .catch(() => this.#hiding.delete(id));
    return true;
  }
}
