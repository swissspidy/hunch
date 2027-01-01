/**
 * The shared base of Hunch's list components: server-rendered slots, filled in idle time.
 *
 * The server renders a fixed number of slots (`[data-hunch-slot]`) holding a fallback. Once
 * the browser is idle, the element ranks items and replaces each slot with a copy of it whose
 * link, title, section, date and image are the ranked item's: new nodes of the same size, so no
 * existing node moves and the layout does not shift, as long as the slots' sizes do not depend
 * on their text (clamp titles to a fixed number of lines). Listeners attached to a slot do not
 * carry over to its copy: delegate them to the element.
 *
 * Focus is never moved or lost: while a slot holds focus, the element waits for it to leave
 * before replacing the slots (it stays `loading` until then). The slots' accessible names follow
 * their content; an `aria-label` that contains the fallback item's title gets the new title.
 *
 * Each refresh starts again from the server-rendered slots. When there are fewer results than
 * slots, the remaining slots are hidden rather than left showing a fallback item.
 *
 * State: `data-hunch-state` is `loading`, `ready` or `error`. Events: `hunch:ready` (detail:
 * `{ recommendations }`) and `hunch:error` (detail: `{ error }`). A click on a link (`a` or
 * `[data-hunch-href]`) inside a slot whose `data-hunch-id` is set, pointing to the same web URL as
 * the slot's primary link, records a `click` signal (with consent) and fires `hunch:click`, which
 * bubbles (detail: `{ id, url, position, list, personalized }`: `position` counts from 1, `list`
 * is the element's name, `personalized` is true when "for you" used a profile). Clicks outside a
 * link, links to a different destination (such as a byline), and links without a web `href` are
 * ignored; another link resolving to the same web URL (and content inside a matching link) still
 * counts. Hunch sends neither event anywhere: listen to them to count impressions and clicks in
 * your own analytics, without any profile.
 */

import { Hunch, type HunchOptions, type Recommendation } from '../client/index.ts';

/**
 * `window.HunchConfig`: options an inline script sets before the components load. They are
 * applied (`Hunch.configure()`) when the components are registered, and `manifest` is the
 * manifest of components that have no `manifest` attribute.
 */
export interface HunchConfig extends Omit<HunchOptions, 'manifest'> {
  /** URL of the manifest for components without a `manifest` attribute. */
  manifest?: string;
}

// HTMLElement does not exist during server rendering; the classes are then never defined.
export const Base: typeof HTMLElement = globalThis.HTMLElement ?? (class {} as typeof HTMLElement);

/** Each live slot's server-rendered copy, carried onto its replacements. */
const originals = new WeakMap<HTMLElement, HTMLElement>();

export abstract class SlotsElement extends Base {
  /** The render generation: each refresh increments it, and stale work checks it. */
  protected run = 0;
  /** The slot to focus after the next replacement (a button in it removed its item). */
  protected focusAfter: number | undefined;
  /** Incremented on every disconnect so async work can tell connections apart. */
  protected connection = 0;
  #cancelBlur: (() => void) | undefined;

  /**
   * Ranks `n` items, or returns `null` to show the server-rendered fallback (whose item ids
   * are `fallback`) as it is.
   */
  protected abstract recommend(
    hunch: Hunch,
    n: number,
    fallback: readonly string[],
  ): Promise<Recommendation[] | null>;

  /** @internal Custom element lifecycle, called by the browser. */
  connectedCallback(): void {
    this.addEventListener('click', handleClick);
    this.refresh();
  }

  /** @internal Custom element lifecycle, called by the browser. */
  disconnectedCallback(): void {
    this.run++;
    this.connection++;
    this.focusAfter = undefined;
    this.#cancelBlur?.();
  }

  /** @internal Custom element lifecycle, called by the browser. */
  attributeChangedCallback(_name: string, old: string | null, value: string | null): void {
    if (old !== value && this.isConnected) this.refresh();
  }

  /** Ranks again (after a signal changed, for example). */
  refresh(): void {
    const run = ++this.run;
    this.#cancelBlur?.();
    this.dataset.hunchState = 'loading';
    const go = (): void => {
      if (run === this.run && this.isConnected) void this.#update(run);
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2000 });
    else setTimeout(go, 1);
  }

  /** Re-checks whether ranked results may still be installed after any focus wait. */
  protected confirm?(hunch: Hunch, run: number): Promise<boolean>;

  /** Adjusts a slot's copy after it was filled with `rec` (undefined: the fallback item). */
  protected decorate?(slot: HTMLElement, rec: Recommendation | undefined): void;

  /** Runs once after the slots have been replaced for `run`, before restoring focus and `hunch:ready`. */
  protected rendered?(recommendations: Recommendation[] | null, run: number): void;

  /** A click inside a slot: a button the subclass handles, or a link (recorded as `click`). */
  protected onSlotClick?(target: Element, slot: HTMLElement, index: number, event: Event): boolean;

  /** Resolves once no slot holds focus, or once `run` is superseded or the element disconnects. */
  async #blurred(run: number): Promise<void> {
    while (run === this.run && this.isConnected) {
      // activeElement on this element's own root (Document or ShadowRoot) is retargeted to the
      // shadow host for focus inside a nested shadow root, and stays in this tree when this
      // element itself lives inside a shadow root.
      const focused = (this.getRootNode() as Document | ShadowRoot).activeElement;
      if (!this.contains(focused?.closest('[data-hunch-slot]') ?? null)) return;
      // Focus leaves (focusout), or the focused slot is removed: Firefox fires no focusout then.
      await new Promise<void>((resolve) => {
        const done = (): void => {
          observer.disconnect();
          this.removeEventListener('focusout', done);
          if (this.#cancelBlur === done) this.#cancelBlur = undefined;
          resolve();
        };
        const observer = new MutationObserver(done);
        this.#cancelBlur = done;
        this.addEventListener('focusout', done);
        observer.observe(this, { childList: true, subtree: true });
      });
      if (run !== this.run || !this.isConnected) return;
      // Focus may be moving to another slot: look again once it has landed.
      await new Promise((resolve) => setTimeout(resolve));
    }
  }

  async #update(run: number): Promise<void> {
    const slots = [...this.querySelectorAll<HTMLElement>('[data-hunch-slot]')];
    // Every refresh starts from the server's markup, not from an earlier ranking's.
    const sources = slots.map((slot) => {
      const orig = originals.get(slot) ?? (slot.cloneNode(true) as HTMLElement);
      originals.set(slot, orig);
      return orig;
    });
    const stale = (): boolean => run !== this.run || !this.isConnected;
    try {
      if (!slots.length) throw new Error(`<${this.localName}> has no [data-hunch-slot]`);
      const fallback = sources.map((slot) => slot.dataset.hunchId!).filter(Boolean);
      const hunch = await hunchOf(this);
      if (stale()) return;
      let recommendations = await this.recommend(hunch, slots.length, fallback);
      if (stale()) return;
      // Replacing the slot that holds focus would drop focus to the page: wait until it leaves,
      // unless the replacement moves focus itself.
      if (this.focusAfter === undefined) {
        await this.#blurred(run);
        if (stale()) return;
      }
      if (this.confirm && !(await this.confirm(hunch, run))) recommendations = null;
      if (stale()) return;
      // Consume focusAfter only once this run commits (or fails/disconnects), so a superseding
      // run in the same connection inherits it and a stale run can never restore an old one.
      const focus = this.focusAfter;
      this.focusAfter = undefined;
      // The same slot's link, or the nearest shown one's.
      let focusTarget: HTMLElement | undefined;
      let bestDist = Infinity;
      slots.forEach((slot, i) => {
        const copy = sources[i]!.cloneNode(true) as HTMLElement;
        const rec = recommendations?.[i];
        if (rec) fill(copy, rec);
        // Fewer results than slots: an unfilled slot would show a stale or repeated item.
        else if (recommendations) copy.hidden = true;
        this.decorate?.(copy, rec);
        originals.set(copy, sources[i]!);
        slot.replaceWith(copy);
        if (focus !== undefined && !copy.hidden) {
          const dist = Math.abs(i - focus);
          if (dist < bestDist) {
            bestDist = dist;
            focusTarget = copy;
          }
        }
      });
      // Commit metadata describing the installed slots before focus() runs synchronous handlers
      // that may inspect it, start another refresh, or detach the list.
      this.rendered?.(recommendations, run);
      if (focusTarget) {
        const link = linkOf(focusTarget);
        // A non-anchor [data-hunch-href] without tabindex (or an <a> whose href was stripped)
        // cannot receive focus; fall back to a focusable link inside the same slot.
        (link?.matches('a[href], [tabindex]')
          ? link
          : (focusTarget.querySelector<HTMLElement>('a[href]') ?? link)
        )?.focus();
      }
      // Do not overwrite a newer run's state or emit a stale impression.
      if (stale()) return;
      this.dataset.hunchState = 'ready';
      emit(this, 'ready', { recommendations: recommendations ?? [] });
    } catch (error) {
      if (stale()) return;
      this.focusAfter = undefined;
      // The server-rendered fallback stays as it is.
      this.dataset.hunchState = 'error';
      emit(this, 'error', { error });
    }
  }
}

function handleClick(this: SlotsElement, event: Event): void {
  const target = event.target as Element | null;
  const slot = target?.closest<HTMLElement>('[data-hunch-slot]');
  if (!slot) return;
  const index = [...this.querySelectorAll('[data-hunch-slot]')].indexOf(slot);
  if (index < 0) return;
  if (this['onSlotClick']?.(target!, slot, index, event)) {
    event.preventDefault();
    return;
  }
  const link = target!.closest('[data-hunch-href], a');
  const id = slot.dataset.hunchId;
  const url = webUrl(link?.getAttribute('href'));
  // Only the slot's own destination counts: skip secondary links (e.g. a byline) and empty anchors.
  if (!id || !url || !slot.contains(link) || url !== webUrl(linkOf(slot)?.getAttribute('href')))
    return;
  // For the site's own analytics: which list, which item, at which position. Nothing is sent.
  emit(
    this,
    'click',
    {
      id,
      url,
      position: index + 1,
      list: this.localName,
      personalized: this.dataset.hunchPersonalized === 'true',
    },
    true,
  );
  // Best effort: the page may be gone before the write lands (its view is recorded next).
  void hunchOf(this).then(
    (hunch) => hunch.record('click', id),
    () => {},
  );
}

export function emit(el: Element, name: string, detail: unknown, bubbles?: boolean): void {
  el.dispatchEvent(new CustomEvent(`hunch:${name}`, { bubbles, detail }));
}

export function manifestOf(el: Element): string | undefined {
  return (
    el.getAttribute('manifest') ??
    (globalThis as { HunchConfig?: HunchConfig }).HunchConfig?.manifest
  );
}

export async function hunchOf(el: Element): Promise<Hunch> {
  const manifest = manifestOf(el);
  if (!manifest) throw new Error(`<${el.localName}> needs a manifest`);
  return Hunch.shared(manifest);
}

export function listAttr(el: Element, name: string): string[] | undefined {
  const value = el.getAttribute(name)?.trim();
  if (!value) return undefined;
  if (value.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string'))
        return parsed.filter(Boolean);
    } catch {
      // Not valid JSON: fall back to comma-separated values.
    }
  }
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function numAttr(el: Element, name: string): number | undefined {
  const value = el.getAttribute(name);
  const n = value?.trim() ? +value : NaN;
  return isFinite(n) ? n : undefined;
}

function linkOf(slot: HTMLElement): HTMLElement | null {
  return slot.matches('a')
    ? slot
    : (slot.querySelector<HTMLElement>('[data-hunch-href]') ?? slot.querySelector('a'));
}

function fill(slot: HTMLElement, rec: Recommendation): void {
  slot.dataset.hunchId = rec.id;
  // An aria-label that names the fallback item (`Read: <title>`) would give the link the wrong
  // name: it names the new item instead.
  const title = slot.querySelector('[data-hunch-title]');
  const old = title?.textContent?.trim();
  if (old) {
    for (const el of [slot, ...slot.querySelectorAll('[aria-label]')]) {
      const label = el.getAttribute('aria-label');
      // The title is the label's last occurrence of it: a prefix (`Article: Art`) may hold it too.
      const at = label ? label.lastIndexOf(old) : -1;
      if (at >= 0)
        el.setAttribute(
          'aria-label',
          label!.slice(0, at) + rec.title + label!.slice(at + old.length),
        );
    }
  }
  const link = linkOf(slot);
  if (link) {
    if (webUrl(rec.url)) link.setAttribute('href', rec.url);
    else link.removeAttribute('href');
  }
  if (title) title.textContent = rec.title;
  const section = slot.querySelector('[data-hunch-section]');
  if (section) section.textContent = rec.section ?? '';
  const date = slot.querySelector('[data-hunch-date]');
  if (date) {
    const raw = rec.date ?? '';
    const t = Date.parse(raw);
    date.textContent = isFinite(t)
      ? new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
          dateStyle: 'medium',
        }).format(t)
      : raw;
    if (date.matches('time')) date.setAttribute('datetime', raw);
  }
  const image = slot.querySelector<HTMLImageElement>('img[data-hunch-image]');
  if (image) {
    // Keep the element's box to avoid layout shift; CSS can style `img[data-hunch-image]:not([src])`.
    if (webUrl(rec.image)) image.setAttribute('src', rec.image!);
    else image.removeAttribute('src');
    image.removeAttribute('srcset');
    image.removeAttribute('sizes');
    if (image.parentElement?.matches('picture'))
      for (const source of image.parentElement.querySelectorAll('source'))
        source.removeAttribute('srcset');
    image.alt = '';
  }
}

function webUrl(url: string | null | undefined): string {
  // Only web URLs: a javascript: URL from a catalog would run script when clicked.
  try {
    if (url?.trim()) {
      const parsed = new URL(url, document.baseURI);
      if (/^https?:$/.test(parsed.protocol)) return parsed.href;
    }
  } catch {
    // Invalid URL.
  }
  return '';
}
