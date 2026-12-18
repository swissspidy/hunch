import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Hunch, MemoryStore, type Recommendation } from '../../src/client/index.ts';
import { build } from '../../src/node/build.ts';
import { hashProvider } from '../../src/node/providers/hash.ts';
import type { CatalogItem } from '../../src/node/types.ts';
import { dirFetch, tempDir } from '../helpers.ts';

// Minimal DOM shim so the custom element classes can run directly under `node --test`.
class FakeElement {
  localName: string;
  tagName: string;
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  isConnected = false;
  hidden = false;
  textContent = '';
  focused = false;
  shadowRoot: { activeElement: FakeElement | null } | null = null;
  listeners = new Map<string, Set<EventListener>>();

  constructor(tag = 'div') {
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
  }

  get dataset(): Record<string, string | undefined> {
    const attrs = this.attributes;
    return new Proxy<Record<string, string | undefined>>(
      {},
      {
        get(_t, prop: string) {
          const key = 'data-' + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          return attrs.get(key);
        },
        set(_t, prop: string, val: string) {
          const key = 'data-' + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          attrs.set(key, String(val));
          return true;
        },
      },
    );
  }

  get href(): string | undefined {
    return this.localName === 'a' ? (this.attributes.get('href') ?? '') : undefined;
  }

  get alt(): string {
    return this.attributes.get('alt') ?? '';
  }

  set alt(value: string) {
    this.attributes.set('alt', value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  get parentElement(): FakeElement | null {
    return this.parent;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      node.setConnected(this.isConnected);
      this.children.push(node);
    }
  }

  prepend(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      node.setConnected(this.isConnected);
    }
    this.children.unshift(...nodes);
  }

  setConnected(value: boolean): void {
    this.isConnected = value;
    for (const child of this.children) child.setConnected(value);
  }

  replaceWith(node: FakeElement): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx < 0) return;
    node.parent = this.parent;
    node.setConnected(this.parent.isConnected);
    this.parent.children[idx] = node;
    this.parent = null;
    this.setConnected(false);
  }

  cloneNode(deep = false): FakeElement {
    const copy = new FakeElement(this.localName);
    for (const [k, v] of this.attributes) copy.attributes.set(k, v);
    copy.hidden = this.hidden;
    copy.textContent = this.textContent;
    if (deep) {
      for (const child of this.children) copy.append(child.cloneNode(true));
    }
    return copy;
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((part) => matchSimple(this, part));
  }

  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    return this.parent?.closest(selector) ?? null;
  }

  contains(other: FakeElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  focus(): void {
    this.focused = true;
    fakeDocument.activeElement = this;
    this.dispatchEvent({ type: 'focus', target: this, bubbles: false } as unknown as Event);
    this.dispatchEvent({ type: 'focusin', target: this, bubbles: true } as unknown as Event);
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    const set = this.listeners.get(event.type);
    if (set) for (const fn of Array.from(set)) fn.call(this, event);
    if (event.bubbles) this.parent?.dispatchEvent(event);
    return true;
  }
}

function matchSimple(el: FakeElement, selector: string): boolean {
  const m = /^([a-z0-9-]*)?(\[([^\]]+)\])?$/i.exec(selector);
  if (!m) return false;
  const [, tag, , attr] = m;
  if (tag && el.localName !== tag.toLowerCase()) return false;
  if (attr && !el.hasAttribute(attr)) return false;
  return Boolean(tag || attr);
}

const observers: { cb: () => void; disconnected: boolean }[] = [];
class FakeMutationObserver {
  private entry: { cb: () => void; disconnected: boolean };
  constructor(cb: () => void) {
    this.entry = { cb, disconnected: false };
    observers.push(this.entry);
  }
  observe(): void {}
  disconnect(): void {
    this.entry.disconnected = true;
  }
}

const fakeDocument = {
  baseURI: 'https://example.com/',
  documentElement: { lang: 'en' },
  activeElement: null as FakeElement | null,
};

const origGlobals = {
  HTMLElement: globalThis.HTMLElement,
  document: globalThis.document,
  MutationObserver: globalThis.MutationObserver,
  requestIdleCallback: globalThis.requestIdleCallback,
  Summarizer: (globalThis as { Summarizer?: unknown }).Summarizer,
};

Object.assign(globalThis, {
  HTMLElement: FakeElement,
  document: fakeDocument,
  MutationObserver: FakeMutationObserver,
  requestIdleCallback: undefined,
});

const { HunchForYouElement } = await import('../../src/elements/for-you.ts');
const { HunchRelatedElement } = await import('../../src/elements/related.ts');
const { HunchDigestElement } = await import('../../src/elements/digest.ts');
const { HunchPageElement } = await import('../../src/elements/page.ts');
const { numAttr } = await import('../../src/elements/slots.ts');

after(() => {
  Object.assign(globalThis, origGlobals);
});

function makeSlot(id: string, title: string, href = `/posts/${id}`): FakeElement {
  const li = new FakeElement('li');
  li.setAttribute('data-hunch-slot', '');
  li.setAttribute('data-hunch-id', id);
  const a = new FakeElement('a');
  a.setAttribute('href', href);
  const titleEl = new FakeElement('span');
  titleEl.setAttribute('data-hunch-title', '');
  titleEl.textContent = title;
  a.append(titleEl);
  const because = new FakeElement('span');
  because.setAttribute('data-hunch-because', '');
  const btn = new FakeElement('button');
  btn.setAttribute('data-hunch-hide', '');
  btn.hidden = true;
  li.append(a, because, btn);
  return li;
}

function waitEvent<T = unknown>(el: FakeElement, type: string): Promise<CustomEvent<T>> {
  return new Promise((resolve, reject) => {
    const fn: EventListener = (ev) => {
      el.removeEventListener(type, fn);
      el.removeEventListener('hunch:error', errFn);
      resolve(ev as CustomEvent<T>);
    };
    const errFn: EventListener = (ev) => {
      el.removeEventListener(type, fn);
      el.removeEventListener('hunch:error', errFn);
      reject((ev as CustomEvent<{ error: unknown }>).detail.error);
    };
    el.addEventListener(type, fn);
    if (type !== 'hunch:error') el.addEventListener('hunch:error', errFn);
  });
}

function makeRec(overrides: Partial<Recommendation> & { id: string }): Recommendation {
  return {
    title: overrides.id,
    url: `https://example.com/${overrides.id}`,
    prior: 0.5,
    score: 0.9,
    why: {
      similarity: 0.9,
      prior: 0.5,
      recency: 0.9,
      relevance: 0.9,
      redundancy: 0,
      confidence: 0.8,
      similarityShare: 0.8,
      because: [],
    },
    ...overrides,
  };
}

let catalogDir = '';
const catalogItems: CatalogItem[] = [
  {
    id: 'food-1',
    url: 'https://example.com/food-1',
    title: 'Sourdough Starter',
    text: 'baking sourdough bread flour water fermentation',
    section: 'Food',
    date: '2026-10-05T00:00:00Z',
  },
  {
    id: 'food-2',
    url: 'https://example.com/food-2',
    title: 'Rye Loaf',
    text: 'baking rye bread sourdough crust oven',
    section: 'Food',
    date: '2026-10-04T00:00:00Z',
  },
  {
    id: 'travel-1',
    url: 'https://example.com/travel-1',
    title: 'Night Trains',
    text: 'sleeper train rail travel across europe',
    section: 'Travel',
    date: '2026-10-03T00:00:00Z',
  },
  {
    id: 'tech-1',
    url: 'https://example.com/tech-1',
    title: 'WASM SIMD',
    text: 'webassembly simd vector instructions performance',
    section: 'Tech',
    date: '2026-10-02T00:00:00Z',
  },
];

before(async () => {
  catalogDir = await tempDir();
  await build({
    items: catalogItems,
    outDir: catalogDir,
    provider: hashProvider(),
    cacheDir: false,
  });
});

function countingFetch(): { fetch: typeof fetch; shards: string[] } {
  const base = dirFetch(catalogDir);
  const shards: string[] = [];
  return {
    shards,
    fetch: async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('.hunch')) shards.push(url);
      return base(url);
    },
  };
}

// --- F11 (H6): <hunch-for-you> must not download shards for unconsented/cold-start visitors ---

test('F11: <hunch-for-you> fetches zero shards when unconsented or cold-start', async () => {
  for (const consent of [false, true]) {
    const { fetch: trackedFetch, shards } = countingFetch();
    const manifest = `http://site/manifest.json?case=f11-${consent}`;
    Hunch.configure({ fetch: trackedFetch, consent, store: new MemoryStore() });

    const el = new HunchForYouElement() as unknown as FakeElement &
      InstanceType<typeof HunchForYouElement>;
    el.localName = 'hunch-for-you';
    el.setAttribute('manifest', manifest);
    el.append(makeSlot('missing-post', 'Not in catalog'), makeSlot('food-1', 'Sourdough Starter'));
    el.setConnected(true);

    const ready = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await ready;

    assert.deepEqual(shards, [], `expected 0 shard fetches when consent=${consent}`);
    assert.equal(el.dataset.hunchPersonalized, 'false');
    assert.deepEqual(
      el.querySelectorAll('[data-hunch-slot]').map((s) => s.dataset.hunchId),
      ['missing-post', 'food-1'],
    );
  }
});

test('F11: <hunch-for-you> checks hidden fallback items from signals without fetching unrelated shards', async () => {
  const { fetch: trackedFetch, shards } = countingFetch();
  const store = new MemoryStore();
  const manifest = 'http://site/manifest.json?case=f11-hidden';
  Hunch.configure({ fetch: trackedFetch, consent: true, store });

  const hunch = await Hunch.shared(manifest);
  await hunch.record('hide', 'food-1');
  shards.length = 0;

  const el = new HunchForYouElement() as unknown as FakeElement &
    InstanceType<typeof HunchForYouElement>;
  el.localName = 'hunch-for-you';
  el.setAttribute('manifest', manifest);
  el.setAttribute('sections', 'Food');
  // Include a fallback ID not in any shard: previously hunch.explain() fetched every shard!
  el.append(makeSlot('food-1', 'Sourdough Starter'), makeSlot('deleted-post', 'Deleted'));
  el.setConnected(true);

  const ready = waitEvent(el, 'hunch:ready');
  el.connectedCallback();
  await ready;

  assert.equal(
    shards.length,
    1,
    `expected only Food shard to be fetched, got ${shards.join(', ')}`,
  );
  assert.equal(el.dataset.hunchPersonalized, 'false');
  const shown = el
    .querySelectorAll('[data-hunch-slot]')
    .filter((s) => !s.hidden)
    .map((s) => s.dataset.hunchId);
  assert.deepEqual(shown, ['food-2']);
});

// --- F12 (M3): $ replacement patterns in <hunch-for-you> because template ---

test("F12: <hunch-for-you> because template preserves $$, $&, $', and $` literally", async () => {
  const tricky = "Save $$ with $& and $' and $` patterns";
  const manifest = 'http://site/f12.json';
  const origShared = Hunch.shared;
  Hunch.shared = async () =>
    ({
      consented: async () => true,
      export: async () => ({ signals: [{ itemId: 'src-1', kind: 'view', weight: 1, at: 1 }] }),
      recommend: async () => [
        makeRec({
          id: 'rec-1',
          title: 'Target Post',
          why: {
            similarity: 0.9,
            prior: 0.5,
            recency: 0.9,
            relevance: 0.9,
            redundancy: 0,
            confidence: 0.9,
            similarityShare: 0.8,
            because: [
              {
                id: 'src-1',
                title: tricky,
                url: 'https://example.com/src-1',
                similarity: 0.85,
                share: 1,
              },
            ],
          },
        }),
      ],
    }) as unknown as Hunch;

  try {
    const el = new HunchForYouElement() as unknown as FakeElement &
      InstanceType<typeof HunchForYouElement>;
    el.localName = 'hunch-for-you';
    el.setAttribute('manifest', manifest);
    el.append(makeSlot('fb-1', 'Fallback'));
    el.setConnected(true);

    const ready = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await ready;

    assert.equal(
      el.querySelector('[data-hunch-because]')?.textContent,
      `Because you read ${tricky}`,
    );
  } finally {
    Hunch.shared = origShared;
  }
});

// --- F13 (M5): disconnectedCallback, isConnected, dynamic slots, focusout leak, finite number() ---

test('F13: SlotsElement ignores in-flight results and errors after disconnect', async () => {
  const origShared = Hunch.shared;
  let release!: (recs: Recommendation[]) => void;
  let fail!: (err: Error) => void;

  try {
    Hunch.shared = async () =>
      ({
        related: () => new Promise<Recommendation[]>((resolve) => (release = resolve)),
      }) as unknown as Hunch;

    const el = new HunchRelatedElement() as unknown as FakeElement &
      InstanceType<typeof HunchRelatedElement>;
    el.localName = 'hunch-related';
    el.setAttribute('manifest', 'http://site/f13-ok.json');
    el.setAttribute('item', 'p1');
    el.append(makeSlot('fb-1', 'Fallback'));
    el.setConnected(true);

    let fired = false;
    el.addEventListener('hunch:ready', () => (fired = true));
    el.connectedCallback();
    await new Promise((r) => setTimeout(r, 15));

    el.setConnected(false);
    el.disconnectedCallback();
    release([makeRec({ id: 'new-1', title: 'New' })]);
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(fired, false);
    assert.equal(el.querySelector('[data-hunch-slot]')?.dataset.hunchId, 'fb-1');

    // Also verify rejected promise after disconnect does not fire hunch:error.
    Hunch.shared = async () =>
      ({
        related: () => new Promise<Recommendation[]>((_, reject) => (fail = reject)),
      }) as unknown as Hunch;

    const el2 = new HunchRelatedElement() as unknown as FakeElement &
      InstanceType<typeof HunchRelatedElement>;
    el2.localName = 'hunch-related';
    el2.setAttribute('manifest', 'http://site/f13-err.json');
    el2.setAttribute('item', 'p1');
    el2.append(makeSlot('fb-1', 'Fallback'));
    el2.setConnected(true);

    let errored = false;
    el2.addEventListener('hunch:error', () => (errored = true));
    el2.connectedCallback();
    await new Promise((r) => setTimeout(r, 15));

    el2.setConnected(false);
    el2.disconnectedCallback();
    fail(new Error('boom'));
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(errored, false);
    assert.equal(el2.dataset.hunchState, 'loading');
  } finally {
    Hunch.shared = origShared;
  }
});

test('F13: SlotsElement handles dynamically added slots before refresh()', async () => {
  const origShared = Hunch.shared;
  Hunch.shared = async () =>
    ({
      related: async (_id: string, opts: { n: number }) =>
        Array.from({ length: opts.n }, (_, i) => makeRec({ id: `rec-${i}`, title: `Rec ${i}` })),
    }) as unknown as Hunch;

  try {
    const el = new HunchRelatedElement() as unknown as FakeElement &
      InstanceType<typeof HunchRelatedElement>;
    el.localName = 'hunch-related';
    el.setAttribute('manifest', 'http://site/f13-dyn.json');
    el.setAttribute('item', 'p1');
    el.append(makeSlot('fb-0', 'Fallback 0'));
    el.setConnected(true);

    const first = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await first;

    // Dynamically append a second slot and refresh.
    el.append(makeSlot('fb-1', 'Fallback 1'));
    const second = waitEvent(el, 'hunch:ready');
    el.refresh();
    await second;

    assert.deepEqual(
      el.querySelectorAll('[data-hunch-slot]').map((s) => s.dataset.hunchId),
      ['rec-0', 'rec-1'],
    );
  } finally {
    Hunch.shared = origShared;
  }
});

test('F13: SlotsElement preserves fallback order when a slot is prepended', async () => {
  const origShared = Hunch.shared;
  let consented = false;
  let recs: Recommendation[] = [];
  Hunch.shared = async () =>
    ({
      consented: async () => consented,
      export: async () => ({
        signals: consented ? [{ itemId: 'seed', kind: 'view', weight: 1, at: 1 }] : [],
      }),
      recommend: async () => recs,
    }) as unknown as Hunch;

  try {
    // Unconsented: start with A, render, prepend B, refresh -> B, A (not A, A).
    const el = new HunchForYouElement() as unknown as FakeElement &
      InstanceType<typeof HunchForYouElement>;
    el.localName = 'hunch-for-you';
    el.setAttribute('manifest', 'http://site/f13-prepend.json');
    el.append(makeSlot('a', 'Fallback A'));
    el.setConnected(true);

    const first = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await first;

    el.prepend(makeSlot('b', 'Fallback B'));
    const second = waitEvent(el, 'hunch:ready');
    el.refresh();
    await second;

    assert.deepEqual(
      el
        .querySelectorAll('[data-hunch-slot]')
        .map((s) => [s.dataset.hunchId, s.querySelector('[data-hunch-title]')?.textContent]),
      [
        ['b', 'Fallback B'],
        ['a', 'Fallback A'],
      ],
    );

    // After a personalized render, prepending C must not snapshot a ranked item as fallback.
    consented = true;
    recs = [makeRec({ id: 'rec-1', title: 'Rec 1' }), makeRec({ id: 'rec-2', title: 'Rec 2' })];
    const personalized = waitEvent(el, 'hunch:ready');
    el.refresh();
    await personalized;
    assert.deepEqual(
      el.querySelectorAll('[data-hunch-slot]').map((s) => s.dataset.hunchId),
      ['rec-1', 'rec-2'],
    );

    el.prepend(makeSlot('c', 'Fallback C'));
    consented = false;
    recs = [];
    const reverted = waitEvent(el, 'hunch:ready');
    el.refresh();
    await reverted;

    assert.deepEqual(
      el
        .querySelectorAll('[data-hunch-slot]')
        .map((s) => [s.dataset.hunchId, s.querySelector('[data-hunch-title]')?.textContent]),
      [
        ['c', 'Fallback C'],
        ['b', 'Fallback B'],
        ['a', 'Fallback A'],
      ],
    );
  } finally {
    Hunch.shared = origShared;
  }
});

test('F13: SlotsElement rechecks render generation after restoring focus', async () => {
  const origShared = Hunch.shared;
  const hidden = new Set<string>();
  Hunch.shared = async () =>
    ({
      consented: async () => true,
      export: async () => ({ signals: [{ itemId: 'seed', kind: 'view', weight: 1, at: 1 }] }),
      recommend: async (opts: { sections?: string[] }) => {
        if (opts.sections?.[0] === 'Tech') return [makeRec({ id: 'tech-1', title: 'Tech 1' })];
        return ['a', 'b', 'c']
          .filter((id) => !hidden.has(id))
          .map((id) => makeRec({ id, title: id }));
      },
      record: async (_kind: string, id: string) => {
        hidden.add(id);
        return true;
      },
    }) as unknown as Hunch;

  try {
    // 1. A focusin handler that detaches the list suppresses rendered() and hunch:ready.
    const el = new HunchForYouElement() as unknown as FakeElement &
      InstanceType<typeof HunchForYouElement>;
    el.localName = 'hunch-for-you';
    el.setAttribute('manifest', 'http://site/f13-focus-detach.json');
    el.append(makeSlot('fb-1', 'FB 1'), makeSlot('fb-2', 'FB 2'));
    el.setConnected(true);

    const init = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await init;

    let readyAfterDetach = 0;
    el.addEventListener('hunch:ready', () => readyAfterDetach++);
    const detached = new Promise<void>((resolve) => {
      el.addEventListener('focusin', () => {
        el.setConnected(false);
        el.disconnectedCallback();
        resolve();
      });
    });
    el.dataset.hunchPersonalized = 'sentinel';

    const hide = waitEvent(el, 'hunch:hide');
    el.dispatchEvent({
      type: 'click',
      target: el.querySelector('[data-hunch-hide]')!,
      preventDefault() {},
    } as unknown as Event);
    await hide;
    await detached;
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(el.isConnected, false);
    assert.equal(readyAfterDetach, 0);
    assert.equal(el.dataset.hunchState, 'loading');
    assert.equal(el.dataset.hunchPersonalized, 'sentinel');

    // 2. A focusin handler that starts a new refresh cancels the old commit and does not
    //    inherit the already-consumed focus request (so the new run waits for focus to leave).
    hidden.clear();
    fakeDocument.activeElement = null;
    const el2 = new HunchForYouElement() as unknown as FakeElement &
      InstanceType<typeof HunchForYouElement>;
    el2.localName = 'hunch-for-you';
    el2.setAttribute('manifest', 'http://site/f13-focus-refresh.json');
    el2.append(makeSlot('fb-1', 'FB 1'), makeSlot('fb-2', 'FB 2'));
    el2.setConnected(true);

    const init2 = waitEvent(el2, 'hunch:ready');
    el2.connectedCallback();
    await init2;

    const readyIds: string[][] = [];
    el2.addEventListener('hunch:ready', (ev) => {
      const recs = (ev as CustomEvent<{ recommendations: Recommendation[] }>).detail
        .recommendations;
      readyIds.push(recs.map((r) => r.id));
    });
    let triggered = false;
    const refreshed = new Promise<void>((resolve) => {
      el2.addEventListener('focusin', () => {
        if (triggered) return;
        triggered = true;
        el2.setAttribute('sections', 'Tech');
        el2.attributeChangedCallback('sections', null, 'Tech');
        resolve();
      });
    });

    const hide2 = waitEvent(el2, 'hunch:hide');
    el2.dispatchEvent({
      type: 'click',
      target: el2.querySelector('[data-hunch-hide]')!,
      preventDefault() {},
    } as unknown as Event);
    await hide2;
    await refreshed;
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(triggered, true);
    // Old run did not commit, and new run is waiting for focus to leave (focusAfter was consumed).
    assert.deepEqual(readyIds, []);
    assert.equal(el2.dataset.hunchState, 'loading');

    const nextReady = waitEvent(el2, 'hunch:ready');
    fakeDocument.activeElement = null;
    el2.dispatchEvent({ type: 'focusout' } as Event);
    await nextReady;

    assert.deepEqual(readyIds, [['tech-1']]);
    assert.equal(el2.dataset.hunchState, 'ready');
    assert.equal(fakeDocument.activeElement, null, 'consumed focus request must not re-focus');
  } finally {
    fakeDocument.activeElement = null;
    Hunch.shared = origShared;
  }
});

test('F13: blurred() removes focusout listener when MutationObserver resolves first', async () => {
  const origShared = Hunch.shared;
  Hunch.shared = async () =>
    ({
      related: async () => [makeRec({ id: 'rec-1', title: 'Rec 1' })],
    }) as unknown as Hunch;

  try {
    const el = new HunchRelatedElement() as unknown as FakeElement &
      InstanceType<typeof HunchRelatedElement>;
    el.localName = 'hunch-related';
    el.setAttribute('manifest', 'http://site/f13-blur.json');
    el.setAttribute('item', 'p1');
    const slot = makeSlot('fb-1', 'Fallback 1');
    el.append(slot);
    el.setConnected(true);

    // Focus the link inside the slot so blurred() waits.
    slot.querySelector('a')!.focus();
    observers.length = 0;

    const ready = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(el.listeners.get('focusout')?.size, 1);
    assert.equal(observers.length, 1);

    // Simulate MutationObserver firing (e.g. focused node removed in Firefox without focusout).
    fakeDocument.activeElement = null;
    observers[0]!.cb();
    await ready;

    assert.equal(el.listeners.get('focusout')?.size ?? 0, 0, 'focusout listener must be removed');
    assert.equal(observers[0]!.disconnected, true);
  } finally {
    fakeDocument.activeElement = null;
    Hunch.shared = origShared;
  }
});

test('F13: numAttr returns undefined for non-finite or blank attributes', () => {
  const el = new FakeElement('div') as unknown as Element;
  assert.equal(numAttr(el, 'diversity'), undefined);
  el.setAttribute('diversity', '');
  assert.equal(numAttr(el, 'diversity'), undefined);
  el.setAttribute('diversity', '   ');
  assert.equal(numAttr(el, 'diversity'), undefined);
  el.setAttribute('diversity', 'abc');
  assert.equal(numAttr(el, 'diversity'), undefined);
  el.setAttribute('diversity', 'Infinity');
  assert.equal(numAttr(el, 'diversity'), undefined);
  el.setAttribute('diversity', '0');
  assert.equal(numAttr(el, 'diversity'), 0);
  el.setAttribute('diversity', '0.35');
  assert.equal(numAttr(el, 'diversity'), 0.35);
});

// --- F14 (L6 + S3): HunchPageElement observedAttributes & SlotsElement.onClick link guard ---

test('F14: HunchPageElement observes item/manifest changes and stops old observation', async () => {
  assert.deepEqual(HunchPageElement.observedAttributes, ['item', 'manifest']);

  const origShared = Hunch.shared;
  const observed: string[] = [];
  const stopped: string[] = [];
  Hunch.shared = async (manifest: string) =>
    ({
      observe: (item: string) => {
        const key = `${manifest}:${item}`;
        observed.push(key);
        return () => stopped.push(key);
      },
    }) as unknown as Hunch;

  try {
    const el = new HunchPageElement() as unknown as FakeElement &
      InstanceType<typeof HunchPageElement>;
    el.localName = 'hunch-page';
    el.setAttribute('manifest', '/m1.json');
    el.setAttribute('item', 'post-1');
    el.setConnected(true);

    el.connectedCallback();
    await Promise.resolve();
    assert.deepEqual(observed, ['/m1.json:post-1']);
    assert.deepEqual(stopped, []);

    // SPA navigation changes `item` while connected.
    el.setAttribute('item', 'post-2');
    el.attributeChangedCallback('item', 'post-1', 'post-2');
    await Promise.resolve();
    assert.deepEqual(stopped, ['/m1.json:post-1']);
    assert.deepEqual(observed, ['/m1.json:post-1', '/m1.json:post-2']);

    // Disconnecting stops the active observation.
    el.setConnected(false);
    el.disconnectedCallback();
    assert.deepEqual(stopped, ['/m1.json:post-1', '/m1.json:post-2']);

    // Changing attribute while disconnected does not observe.
    el.setAttribute('item', 'post-3');
    el.attributeChangedCallback('item', 'post-2', 'post-3');
    await Promise.resolve();
    assert.deepEqual(observed, ['/m1.json:post-1', '/m1.json:post-2']);
  } finally {
    Hunch.shared = origShared;
  }
});

test('F14: SlotsElement.onClick attributes only links to the recommendation destination', async () => {
  const origShared = Hunch.shared;
  const recorded: [string, string][] = [];
  Hunch.shared = async () =>
    ({
      related: async () => [
        makeRec({ id: 'rec-1', title: 'Rec 1', url: 'https://example.com/1' }),
        makeRec({ id: 'rec-2', title: 'Rec 2', url: 'javascript:alert(1)' }),
      ],
      record: async (kind: string, id: string) => {
        recorded.push([kind, id]);
        return true;
      },
    }) as unknown as Hunch;

  try {
    const el = new HunchRelatedElement() as unknown as FakeElement &
      InstanceType<typeof HunchRelatedElement>;
    el.localName = 'hunch-related';
    el.setAttribute('manifest', 'http://site/f14-click.json');
    el.setAttribute('item', 'p0');

    const card1 = makeSlot('fb-1', 'Fallback 1');
    const byline1 = new FakeElement('a');
    byline1.setAttribute('href', '/authors/ada');
    byline1.setAttribute('data-byline', '');
    byline1.textContent = 'Ada';
    const emptyAnchor = new FakeElement('a');
    emptyAnchor.setAttribute('data-empty', '');
    const readMore = new FakeElement('a');
    readMore.setAttribute('href', '/1');
    readMore.setAttribute('data-more', '');
    card1.append(byline1, emptyAnchor, readMore);

    const card2 = makeSlot('fb-2', 'Fallback 2');
    const byline2 = new FakeElement('a');
    byline2.setAttribute('href', '/authors/grace');
    byline2.setAttribute('data-byline', '');
    card2.append(byline2);

    el.append(card1, card2);
    el.setConnected(true);

    const ready = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await ready;

    const clicks: unknown[] = [];
    el.addEventListener('hunch:click', (ev) => clicks.push((ev as CustomEvent).detail));

    const click = (target: FakeElement): void => {
      el.dispatchEvent({ type: 'click', target, preventDefault() {} } as unknown as Event);
    };

    const [slot1, slot2] = el.querySelectorAll('[data-hunch-slot]');
    assert.equal(slot2!.querySelector('a')!.hasAttribute('href'), false);

    // Non-link clicks, secondary byline links, and anchors without an href are all ignored.
    click(slot1!.querySelector('[data-hunch-because]')!);
    click(slot1!);
    click(slot1!.querySelector('[data-byline]')!);
    click(slot1!.querySelector('[data-empty]')!);
    click(slot2!.querySelector('[data-hunch-title]')!);
    click(slot2!.querySelector('[data-byline]')!);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(clicks, []);
    assert.deepEqual(recorded, []);

    // Clicking the primary link or an equivalent relative link to the same destination records it.
    click(slot1!.querySelector('[data-hunch-title]')!);
    click(slot1!.querySelector('[data-more]')!);
    await new Promise((r) => setTimeout(r, 5));
    const expected = {
      id: 'rec-1',
      url: 'https://example.com/1',
      position: 1,
      list: 'hunch-related',
      personalized: false,
    };
    assert.deepEqual(clicks, [expected, expected]);
    assert.deepEqual(recorded, [
      ['click', 'rec-1'],
      ['click', 'rec-1'],
    ]);
  } finally {
    Hunch.shared = origShared;
  }
});

// --- F15 (S3): img[data-hunch-image] removes srcset/sizes and picture source srcset ---

test('F15: fill() clears srcset/sizes and picture sources, and restores them on fallback', async () => {
  const origShared = Hunch.shared;
  let results: Recommendation[] = [
    makeRec({ id: 'with-img', title: 'With Image', image: 'https://example.com/new.jpg' }),
    makeRec({ id: 'no-img', title: 'No Image' }),
    makeRec({ id: 'bad-img', title: 'Bad Image', image: 'javascript:alert(1)' }),
  ];
  Hunch.shared = async () =>
    ({
      related: async () => results,
    }) as unknown as Hunch;

  try {
    const el = new HunchRelatedElement() as unknown as FakeElement &
      InstanceType<typeof HunchRelatedElement>;
    el.localName = 'hunch-related';
    el.setAttribute('manifest', 'http://site/f15.json');
    el.setAttribute('item', 'p0');

    for (let i = 0; i < 3; i++) {
      const slot = makeSlot(`fb-${i}`, `Fallback ${i}`);
      const picture = new FakeElement('picture');
      const avif = new FakeElement('source');
      avif.setAttribute('type', 'image/avif');
      avif.setAttribute('srcset', `https://example.com/old-${i}.avif`);
      const wide = new FakeElement('source');
      wide.setAttribute('media', '(min-width: 800px)');
      wide.setAttribute('srcset', `https://example.com/old-${i}-wide.jpg`);
      const img = new FakeElement('img');
      img.setAttribute('data-hunch-image', '');
      img.setAttribute('src', 'https://example.com/old.jpg');
      img.setAttribute('srcset', 'https://example.com/old-2x.jpg 2x');
      img.setAttribute('sizes', '100vw');
      picture.append(avif, wide, img);

      // Unrelated picture (e.g. an author avatar) must keep its sources.
      const avatar = new FakeElement('picture');
      avatar.setAttribute('data-avatar', '');
      const avatarSource = new FakeElement('source');
      avatarSource.setAttribute('srcset', 'https://example.com/ada.webp');
      avatar.append(avatarSource, new FakeElement('img'));

      slot.append(picture, avatar);
      el.append(slot);
    }
    el.setConnected(true);

    const ready = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await ready;

    const imgs = el.querySelectorAll('img[data-hunch-image]');
    assert.equal(imgs.length, 3);

    // Valid image: src updated, srcset/sizes removed, hidden=false.
    assert.equal(imgs[0]!.getAttribute('src'), 'https://example.com/new.jpg');
    assert.equal(imgs[0]!.hasAttribute('srcset'), false);
    assert.equal(imgs[0]!.hasAttribute('sizes'), false);
    assert.equal(imgs[0]!.hidden, false);
    assert.equal(imgs[0]!.alt, '');

    // Missing image: src/srcset/sizes removed, hidden left false to avoid layout shift.
    assert.equal(imgs[1]!.hasAttribute('src'), false);
    assert.equal(imgs[1]!.hasAttribute('srcset'), false);
    assert.equal(imgs[1]!.hasAttribute('sizes'), false);
    assert.equal(imgs[1]!.hidden, false);

    // Non-web URL image: src/srcset/sizes removed, hidden left false to avoid layout shift.
    assert.equal(imgs[2]!.hasAttribute('src'), false);
    assert.equal(imgs[2]!.hasAttribute('srcset'), false);
    assert.equal(imgs[2]!.hasAttribute('sizes'), false);
    assert.equal(imgs[2]!.hidden, false);

    // Associated <picture> <source> srcset values are cleared on every filled slot.
    for (const img of imgs) {
      const sources = img.parentElement!.querySelectorAll('source');
      assert.equal(sources.length, 2);
      for (const source of sources) assert.equal(source.hasAttribute('srcset'), false);
    }
    // Unrelated <picture> sources stay intact.
    for (const avatar of el.querySelectorAll('[data-avatar]')) {
      assert.equal(
        avatar.querySelector('source')?.getAttribute('srcset'),
        'https://example.com/ada.webp',
      );
    }

    // Returning to the fallback restores the original <picture> sources and <img> attributes.
    results = [];
    const fallbackReady = waitEvent(el, 'hunch:ready');
    el.refresh();
    await fallbackReady;

    const restored = el.querySelectorAll('img[data-hunch-image]');
    restored.forEach((img, i) => {
      assert.equal(img.getAttribute('src'), 'https://example.com/old.jpg');
      assert.equal(img.getAttribute('srcset'), 'https://example.com/old-2x.jpg 2x');
      assert.equal(img.getAttribute('sizes'), '100vw');
      assert.deepEqual(
        img.parentElement!.querySelectorAll('source').map((s) => s.getAttribute('srcset')),
        [`https://example.com/old-${i}.avif`, `https://example.com/old-${i}-wide.jpg`],
      );
    });
  } finally {
    Hunch.shared = origShared;
  }
});

// --- F16 (S3): observedAttributes on <hunch-related> and <hunch-digest> ---

test('F16: <hunch-related> observes section and <hunch-digest> observes context', () => {
  assert.ok(HunchRelatedElement.observedAttributes.includes('section'));
  assert.ok(HunchDigestElement.observedAttributes.includes('context'));
});

// --- F17 (S3): <hunch-digest> sets data-hunch-personalized and defers summarize() after slot swap ---

test('F17: <hunch-digest> sets data-hunch-personalized and triggers summarize() after slot swap', async () => {
  const origShared = Hunch.shared;
  let summarizeStarted = false;
  let slotIdAtSummarize: string | undefined;

  (globalThis as { Summarizer?: unknown }).Summarizer = {
    availability: async () => 'available',
    create: async () => ({
      summarize: async () => {
        summarizeStarted = true;
        slotIdAtSummarize = el.querySelector('[data-hunch-slot]')?.dataset.hunchId;
        return 'One new post.';
      },
      destroy() {},
    }),
  };

  Hunch.shared = async () =>
    ({
      sinceLastVisit: async () => [makeRec({ id: 'new-1', title: 'New Post' })],
      record: async () => true,
    }) as unknown as Hunch;

  const el = new HunchDigestElement() as unknown as FakeElement &
    InstanceType<typeof HunchDigestElement>;
  try {
    el.localName = 'hunch-digest';
    el.setAttribute('manifest', 'http://site/f17.json');
    const summaryEl = new FakeElement('p');
    summaryEl.setAttribute('data-hunch-summary', '');
    summaryEl.textContent = 'Latest posts.';
    const slot = makeSlot('fb-1', 'Fallback');
    el.append(summaryEl, slot);
    el.setConnected(true);

    // Hold focus in the slot to block blurred().
    slot.querySelector('a')!.focus();
    const ready = waitEvent(el, 'hunch:ready');
    const summarized = waitEvent(el, 'hunch:summary');
    el.connectedCallback();
    await new Promise((r) => setTimeout(r, 15));

    // summarize() must NOT have started while blurred() is still blocking slot swap.
    assert.equal(summarizeStarted, false);

    // Release focus so slots swap and summarize() runs afterwards.
    fakeDocument.activeElement = null;
    el.dispatchEvent({ type: 'focusout' } as Event);
    await ready;
    await summarized;

    assert.equal(summarizeStarted, true);
    assert.equal(slotIdAtSummarize, 'new-1');
    assert.equal(el.dataset.hunchPersonalized, 'true');
    assert.equal(el.dataset.hunchNew, '1');
    assert.equal(el.dataset.hunchSummarized, 'true');

    // Click analytics on <hunch-digest> report personalized: true.
    let clickDetail: { personalized?: boolean } | undefined;
    el.addEventListener('hunch:click', (ev) => (clickDetail = (ev as CustomEvent).detail));
    const titleSpan = el.querySelector('[data-hunch-title]')!;
    el.dispatchEvent({ type: 'click', target: titleSpan, preventDefault() {} } as unknown as Event);
    assert.equal(clickDetail?.personalized, true);
  } finally {
    fakeDocument.activeElement = null;
    Hunch.shared = origShared;
    (globalThis as { Summarizer?: unknown }).Summarizer = origGlobals.Summarizer;
  }
});

// --- F18 (S3): <hunch-for-you> clears aria-live before re-announcing consecutive hides ---

test('F18: <hunch-for-you> clears [data-hunch-announce] before re-announcing consecutive hides', async () => {
  const origShared = Hunch.shared;
  const hidden = new Set<string>();
  Hunch.shared = async () =>
    ({
      consented: async () => true,
      export: async () => ({ signals: [{ itemId: 'seed', kind: 'view', weight: 1, at: 1 }] }),
      recommend: async () =>
        ['a', 'b', 'c'].filter((id) => !hidden.has(id)).map((id) => makeRec({ id, title: id })),
      record: async (_kind: string, id: string) => {
        hidden.add(id);
        return true;
      },
    }) as unknown as Hunch;

  try {
    const el = new HunchForYouElement() as unknown as FakeElement &
      InstanceType<typeof HunchForYouElement>;
    el.localName = 'hunch-for-you';
    el.setAttribute('manifest', 'http://site/f18.json');
    const announce = new FakeElement('p');
    announce.setAttribute('data-hunch-announce', '');
    announce.setAttribute('data-message', 'Hidden.');
    el.append(announce, makeSlot('fb-1', 'FB 1'), makeSlot('fb-2', 'FB 2'));
    el.setConnected(true);

    const initReady = waitEvent(el, 'hunch:ready');
    el.connectedCallback();
    await initReady;

    // First hide.
    const hide1 = waitEvent(el, 'hunch:hide');
    const ready1 = waitEvent(el, 'hunch:ready');
    el.dispatchEvent({
      type: 'click',
      target: el.querySelector('[data-hunch-hide]')!,
      preventDefault() {},
    } as unknown as Event);
    await hide1;
    // Immediately cleared synchronously on hide before timer sets it.
    assert.equal(announce.textContent, '');
    await ready1;
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(announce.textContent, 'Hidden.');

    // Consecutive second hide: must clear back to '' before re-setting 'Hidden.'.
    const hide2 = waitEvent(el, 'hunch:hide');
    el.dispatchEvent({
      type: 'click',
      target: el.querySelector('[data-hunch-hide]')!,
      preventDefault() {},
    } as unknown as Event);
    await hide2;
    assert.equal(announce.textContent, '');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(announce.textContent, 'Hidden.');
  } finally {
    Hunch.shared = origShared;
  }
});
