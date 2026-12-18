import type { Hunch, Recommendation } from '../client/index.ts';
import { summarize } from '../digest/summarize.ts';
import { emit, LIST_ATTRS, markPersonalized, rankOptions, SlotsElement } from './slots.ts';

/**
 * `<hunch-digest>`: what is new since the visitor's last visit, in server-rendered slots,
 * with an optional one-line summary by the browser's built-in Summarizer.
 *
 * The server renders a fallback (for example the latest items) and, optionally, an element with
 * `data-hunch-summary` holding placeholder text. On a returning visit (with consent), the
 * slots get the items published since the previous visit, ranked by the visitor's profile, and
 * the summary element gets the Summarizer's text where the browser has an on-device model.
 * Otherwise both stay as they are. Give the summary a fixed height, like the slots.
 *
 * ```html
 * <hunch-digest manifest="/hunch/manifest.json">
 *   <p data-hunch-summary>The latest articles.</p>
 *   <ol><li data-hunch-slot data-hunch-id="post-9">…</li></ol>
 * </hunch-digest>
 * ```
 *
 * Attributes: `manifest` (or `HunchConfig.manifest`), `sections`, `diversity`, `context`
 * (describes the site for the Summarizer). `data-hunch-new` is the number of new items shown, and
 * `data-hunch-summarized` whether a summary was written. Also fires `hunch:summary` (detail:
 * `{ summary }`).
 */
export class HunchDigestElement extends SlotsElement {
  /** The summary element's server-rendered text, put back on every refresh. */
  private placeholder: string | undefined;

  /** @internal Custom element lifecycle, called by the browser. */
  static observedAttributes = [...LIST_ATTRS, 'context'];

  protected async recommend(hunch: Hunch, n: number): Promise<Recommendation[] | null> {
    const recommendations = await hunch.sinceLastVisit(rankOptions(this, n));
    return recommendations.length ? recommendations : null;
  }

  protected rendered(recommendations: Recommendation[] | null, run: number): void {
    const items = recommendations ?? [];
    this.dataset.hunchNew = String(items.length);
    this.dataset.hunchSummarized = 'false';
    markPersonalized(this, recommendations);
    const target = this.querySelector<HTMLElement>('[data-hunch-summary]');
    if (!target) return;
    // An earlier summary describes earlier items: start from the server's text again.
    target.textContent = this.placeholder ??= target.textContent;
    if (!items.length) return;
    void summarize(items, { sharedContext: this.getAttribute('context') ?? undefined }).then(
      (summary) => {
        // Only the current refresh's summary: an older one would describe other items.
        if (run !== this.run || !summary || !this.isConnected) return;
        target.textContent = summary;
        this.dataset.hunchSummarized = 'true';
        emit(this, 'summary', { summary });
      },
    );
  }
}
