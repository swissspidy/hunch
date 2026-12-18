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
 * `[data-hunch-href]`) inside a slot whose `data-hunch-id` is set records a `click` signal (with
 * consent) and fires `hunch:click`, which bubbles (detail:
 * `{ id, url, position, list, personalized }`: `position` counts from 1, `list` is the element's
 * name, `personalized` is true when "for you" used a profile). Hunch sends neither event
 * anywhere: listen to them to count impressions and clicks in your own analytics, without any
 * profile.
 */

import { Hunch, type Recommendation } from '../client/index.ts';
import { manifestOf } from './config.ts';

// HTMLElement does not exist during server rendering; the classes are then never defined.
export const Base: typeof HTMLElement =
  typeof HTMLElement === 'undefined' ? (class {} as typeof HTMLElement) : HTMLElement;

const SLOT = '[data-hunch-slot]';
const LINK = '[data-hunch-href], a';

export const LIST_ATTRS = ['manifest', 'sections', 'diversity'];

export abstract class SlotsElement extends Base {
  /** The render generation: each refresh increments it, and stale work checks it. */
  protected run = 0;
  /** Copies of the server-rendered slots, taken before the first replacement. */
  private original: HTMLElement[] = [];
  /** The slot to focus after the next replacement (a button in it removed its item). */
  protected focusAfter: number | undefined;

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
  }

  /** @internal Custom element lifecycle, called by the browser. */
  attributeChangedCallback(_name: string, old: string | null, value: string | null): void {
    if (old !== value && this.isConnected) this.refresh();
  }

  /** Ranks again (after a signal changed, for example). */
  refresh(): void {
    const run = ++this.run;
    this.dataset.hunchState = 'loading';
    const go = (): void => {
      if (run === this.run && this.isConnected) void this.update(run);
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2000 });
    else setTimeout(go, 1);
  }

  /** Adjusts a slot's copy after it was filled with `rec` (undefined: the fallback item). */
  protected decorate?(slot: HTMLElement, rec: Recommendation | undefined): void;

  /** Runs once after the slots have been replaced for `run`, before `hunch:ready`. */
  protected rendered?(recommendations: Recommendation[] | null, run: number): void;

  /** A click inside a slot: a button the subclass handles, or a link (recorded as `click`). */
  protected onSlotClick?(target: Element, slot: HTMLElement, index: number): boolean;

  private async update(run: number): Promise<void> {
    const slots = [...this.querySelectorAll<HTMLElement>(SLOT)];
    const { original } = this;
    // Every refresh starts from the server's markup, not from an earlier ranking's.
    while (original.length < slots.length) {
      original.push(slots[original.length]!.cloneNode(true) as HTMLElement);
    }
    // This run's focus request: dropped if the run fails, handed on if a newer run replaces it.
    const focus = this.focusAfter;
    this.focusAfter = undefined;
    const stale = (): boolean => {
      if (run === this.run && this.isConnected) return false;
      this.focusAfter ??= focus;
      return true;
    };
    try {
      if (!slots.length) throw new Error(`<${this.localName}> has no ${SLOT}`);
      const fallback = original.map((slot) => slot.dataset.hunchId ?? '').filter(Boolean);
      const recommendations = await this.recommend(await hunchOf(this), slots.length, fallback);
      if (stale()) return;
      // Replacing the slot that holds focus would drop focus to the page: wait until it leaves,
      // unless the replacement moves focus itself.
      if (focus === undefined) await blurred(this);
      if (stale()) return;
      // The same slot's link, or the nearest shown one's.
      let focusTarget: HTMLElement | undefined;
      let bestDist = Infinity;
      slots.forEach((slot, i) => {
        const copy = original[i]!.cloneNode(true) as HTMLElement;
        const rec = recommendations?.[i];
        if (rec) fill(copy, rec);
        // Fewer results than slots: an unfilled slot would show a stale or repeated item.
        else if (recommendations) copy.hidden = true;
        this.decorate?.(copy, rec);
        slot.replaceWith(copy);
        if (focus !== undefined && !copy.hidden) {
          const dist = Math.abs(i - focus);
          if (dist < bestDist) {
            bestDist = dist;
            focusTarget = copy;
          }
        }
      });
      if (focusTarget) linkOf(focusTarget)?.focus();
      this.rendered?.(recommendations, run);
      this.dataset.hunchState = 'ready';
      emit(this, 'ready', { recommendations: recommendations ?? [] });
    } catch (error) {
      if (run !== this.run || !this.isConnected) return;
      // The server-rendered fallback stays as it is.
      this.dataset.hunchState = 'error';
      emit(this, 'error', { error });
    }
  }
}

function handleClick(this: SlotsElement, event: Event): void {
  const target = event.target as Element | null;
  const slot = target?.closest<HTMLElement>(SLOT);
  if (!slot || !target) return;
  const index = [...this.querySelectorAll(SLOT)].indexOf(slot);
  if (this['onSlotClick']?.(target, slot, index)) {
    event.preventDefault();
    return;
  }
  const link = target.closest<HTMLAnchorElement>(LINK);
  const id = slot.dataset.hunchId;
  if (!link || !slot.contains(link) || !id) return;
  // For the site's own analytics: which list, which item, at which position. Nothing is sent.
  emit(
    this,
    'click',
    {
      id,
      url: link.href ?? link.getAttribute('href') ?? '',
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

export function isPersonalized(recommendations: Recommendation[] | null): boolean {
  return Boolean(recommendations?.some((r) => r.why.confidence > 0));
}

export function markPersonalized(el: HTMLElement, recommendations: Recommendation[] | null): void {
  el.dataset.hunchPersonalized = String(isPersonalized(recommendations));
}

export function hunchOf(el: Element): Promise<Hunch> {
  const manifest = manifestOf(el);
  if (!manifest) return Promise.reject(new Error(`<${el.localName}> needs a manifest`));
  return Hunch.shared(manifest);
}

export function listAttr(el: Element, name: string): string[] | undefined {
  const value = el.getAttribute(name);
  return value
    ? value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
}

export function numAttr(el: Element, name: string): number | undefined {
  const value = el.getAttribute(name);
  const n = value?.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export function rankOptions(
  el: Element,
  n: number,
): { n: number; sections: string[] | undefined; diversity: number | undefined } {
  return { n, sections: listAttr(el, 'sections'), diversity: numAttr(el, 'diversity') };
}

/** Resolves once no slot holds focus: at once, unless one does. */
async function blurred(el: HTMLElement): Promise<void> {
  for (;;) {
    // The focused element itself, also inside open shadow roots (activeElement is their host).
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    const slot = focused?.closest(SLOT);
    if (!slot || !el.contains(slot)) return;
    // Focus leaves (focusout), or the focused slot is removed: Firefox fires no focusout then.
    await new Promise<void>((resolve) => {
      const done = (): void => {
        observer.disconnect();
        el.removeEventListener('focusout', done);
        resolve();
      };
      const observer = new MutationObserver(done);
      el.addEventListener('focusout', done);
      observer.observe(el, { childList: true, subtree: true });
    });
    // Focus may be moving to another slot: look again once it has landed.
    await new Promise((resolve) => setTimeout(resolve));
  }
}

function linkOf(slot: HTMLElement): HTMLElement | null {
  return slot.matches('a') ? slot : slot.querySelector<HTMLElement>(LINK);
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
      const at = label?.lastIndexOf(old) ?? -1;
      if (label && at >= 0)
        el.setAttribute(
          'aria-label',
          label.slice(0, at) + rec.title + label.slice(at + old.length),
        );
    }
  }
  const link = linkOf(slot);
  if (link) setUrl(link, 'href', rec.url);
  if (title) title.textContent = rec.title;
  const section = slot.querySelector('[data-hunch-section]');
  if (section) section.textContent = rec.section ?? '';
  const date = slot.querySelector('[data-hunch-date]');
  if (date) {
    const t = rec.date ? Date.parse(rec.date) : NaN;
    date.textContent = Number.isFinite(t)
      ? new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
          dateStyle: 'medium',
        }).format(t)
      : (rec.date ?? '');
    if (date.matches('time')) date.setAttribute('datetime', rec.date ?? '');
  }
  const image = slot.querySelector<HTMLImageElement>('img[data-hunch-image]');
  if (image) {
    // Keep the element's box to avoid layout shift; CSS can style `img[data-hunch-image]:not([src])`.
    setUrl(image, 'src', rec.image);
    image.removeAttribute('srcset');
    image.removeAttribute('sizes');
    image.alt = '';
  }
}

function setUrl(el: Element, attr: string, url: string | undefined): void {
  // Only web URLs: a javascript: URL from a catalog would run script when clicked.
  let ok = false;
  try {
    ok = Boolean(url && /^https?:$/.test(new URL(url, document.baseURI).protocol));
  } catch {
    // Invalid URL.
  }
  if (ok) el.setAttribute(attr, url!);
  else el.removeAttribute(attr);
}
