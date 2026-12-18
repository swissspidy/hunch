import assert from 'node:assert/strict';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { Hunch, MemoryStore, type HunchOptions } from '../../src/client/index.ts';
import { build } from '../../src/node/build.ts';
import { documentInput, type EmbeddingProvider } from '../../src/node/providers/types.ts';
import type { CatalogItem } from '../../src/node/types.ts';
import { dirFetch, tempDir } from '../helpers.ts';

const TOPICS = ['bread', 'space', 'rail'] as const;
const now = () => Date.parse('2026-11-01T00:00:00Z');

/** A provider whose vectors are a topic axis plus a little of an item axis: crisp neighbours. */
function topicProvider(id: string, dims: number): EmbeddingProvider {
  return {
    model: { id, revision: '1', nativeDims: dims, documentPrompt: '{title}' },
    embed: (inputs) =>
      Promise.resolve(
        inputs.map((input) => {
          const v = new Float32Array(dims);
          TOPICS.forEach((t, i) => {
            if (input.includes(t)) v[i] = 1;
          });
          v[3 + (Number(/\d+/.exec(input)![0]) % (dims - 3))] = 0.3;
          return v;
        }),
      ),
  };
}

// Editorial order interleaves the topics: bread 0, space 0, rail 0, bread 1, …
const items: CatalogItem[] = [0, 1, 2, 3].flatMap((k) =>
  TOPICS.map((t, i) => ({
    id: `${t}-${k}`,
    url: `/${t}/${k}`,
    title: `${t} ${k * 3 + i}`,
    text: '',
    section: t,
  })),
);

let dir = '';
before(async () => {
  dir = await tempDir();
  await build({
    items,
    outDir: join(dir, 'v1'),
    provider: topicProvider('topics', 16),
    dims: 16,
    cacheDir: false,
  });
  // The same catalog with another model (another space), minus one item.
  await build({
    items: items.filter((i) => i.id !== 'bread-0'),
    outDir: join(dir, 'v2'),
    provider: topicProvider('topics-2', 12),
    dims: 12,
    cacheDir: false,
  });
});

function load(options: Partial<HunchOptions> = {}, version = 'v1') {
  return Hunch.load({
    manifest: `http://site/${version}/manifest.json`,
    fetch: dirFetch(dir),
    now,
    consent: true,
    store: new MemoryStore(),
    ...options,
  });
}

test('without consent nothing is recorded and the site’s order stands', async () => {
  const store = new MemoryStore();
  const ink = await load({ consent: undefined, store });
  assert.equal(await ink.record('view', 'bread-0'), false);
  assert.deepEqual(await store.all(), []);
  const recs = await ink.recommend({ n: 4 });
  assert.deepEqual(
    recs.map((r) => r.id),
    ['bread-0', 'space-0', 'rail-0', 'bread-1'],
  );
  assert.ok(recs.every((r) => r.why.confidence === 0 && r.why.because.length === 0));
  assert.ok(recs.every((r) => r.why.similarityShare === 0));
  assert.deepEqual((await ink.export()).signals, []);
});

test('views shape "for you": same topic first, seen items left out, with reasons', async () => {
  const ink = await load();
  assert.equal(await ink.record('view', 'rail-0'), true);
  await ink.record('view', 'rail-1');
  await ink.record('click', 'rail-1');
  const recs = await ink.recommend({ n: 3 });
  assert.deepEqual(
    recs
      .map((r) => r.id)
      .slice(0, 2)
      .sort(),
    ['rail-2', 'rail-3'],
  );
  assert.ok(!recs.some((r) => r.id === 'rail-0' || r.id === 'rail-1'));
  assert.equal(recs[0]!.why.confidence, 4 / 7);
  assert.ok(recs[0]!.why.similarityShare > 0.5, String(recs[0]!.why.similarityShare));
  assert.deepEqual(
    recs[0]!.why.because.map((b) => b.id),
    ['rail-1', 'rail-0'],
  );
  assert.ok(Math.abs(recs[0]!.why.because.reduce((sum, b) => sum + b.share, 0) - 1) < 1e-9);
  // Each item's own similarity to the recommendation: rails are close to rails.
  for (const b of recs[0]!.why.because)
    assert.ok(b.similarity > 0.5 && b.similarity <= 1, String(b.similarity));
  const withSeen = await ink.recommend({ n: 2, includeSeen: true, diversity: 0 });
  assert.ok(withSeen.some((r) => r.id === 'rail-1'));
});

test('hidden items never appear, and push their topic down', async () => {
  const ink = await load();
  await ink.record('follow', 'space-0');
  await ink.record('hide', 'bread-1');
  const recs = await ink.recommend({ n: 12, diversity: 0 });
  const ids = recs.map((r) => r.id);
  assert.ok(!ids.includes('bread-1'));
  assert.equal(ids.length, 10, 'all but the hidden item and the followed (known) one');
  assert.ok(ids.indexOf('space-1') < ids.indexOf('rail-0'));
  assert.ok(ids.indexOf('rail-0') < ids.indexOf('bread-0'), ids.join());
  // Forgetting an item undoes its hide.
  await ink.forget('bread-1');
  assert.ok((await ink.recommend({ n: 12 })).some((r) => r.id === 'bread-1'));
});

test('pause, resume, forget and export', async () => {
  const store = new MemoryStore();
  const ink = await load({ store });
  await ink.record('view', 'bread-0');
  await ink.pause();
  assert.equal(await ink.paused(), true);
  assert.equal(await ink.record('view', 'bread-1'), false);
  await ink.resume();
  assert.equal(await ink.record('dwell', 'bread-1', { seconds: 30 }), true);
  assert.equal(await ink.record('dwell', 'bread-2', { seconds: 5 }), false);
  assert.equal(await ink.record('dwell', 'bread-2', { seconds: Number.NaN }), false);
  assert.equal(await ink.record('nope' as 'view', 'bread-2'), false);
  const exported = await ink.export();
  assert.equal(exported.format, 'hunch/signals');
  assert.deepEqual(
    exported.signals.map((s) => [s.itemId, s.kind, s.weight]),
    [
      ['bread-0', 'view', 1],
      ['bread-1', 'dwell', 1],
    ],
  );
  await ink.forget();
  assert.deepEqual(await store.all(), []);
  assert.equal((await ink.recommend({ n: 1 }))[0]!.why.confidence, 0);
});

test('consent is asked every time, so withdrawing it stops personalization', async () => {
  let consent = true;
  const ink = await load({ consent: () => consent });
  await ink.record('view', 'space-0');
  assert.ok((await ink.recommend())[0]!.why.confidence > 0);
  consent = false;
  assert.equal((await ink.recommend())[0]!.why.confidence, 0);
  assert.equal(await ink.record('view', 'space-1'), false);
  // A throwing hook means no.
  const broken = await load({
    consent: () => {
      throw new Error('CMP not ready');
    },
  });
  assert.equal(await broken.record('view', 'space-1'), false);
});

test('rank() reorders a server list, keeping unknown ids and moving hidden ones last', async () => {
  const ink = await load();
  const list = ['bread-0', 'space-0', 'nope', 'rail-0', 'space-1'];
  assert.deepEqual(await ink.rank(list), ['bread-0', 'space-0', 'rail-0', 'space-1', 'nope']);
  // With the catalog's prior, the editorial order (bread-0, space-0, rail-0, …, space-1) decides.
  assert.deepEqual(await ink.rank([...list].reverse(), { prior: 'catalog' }), [
    'bread-0',
    'space-0',
    'rail-0',
    'space-1',
    'nope',
  ]);
  await ink.record('follow', 'space-2');
  await ink.record('follow', 'space-3');
  await ink.record('hide', 'bread-0');
  const ranked = await ink.rank(list, { diversity: 0 });
  assert.deepEqual(ranked.slice(0, 2).sort(), ['space-0', 'space-1']);
  assert.deepEqual(ranked.slice(-2), ['nope', 'bread-0']);
});

test('explain() shows how the profile sees an item', async () => {
  const ink = await load();
  await ink.record('view', 'bread-0');
  await ink.record('view', 'space-0');
  const bread = (await ink.explain('bread-2'))!;
  assert.equal(bread.signals, 2);
  assert.equal(bread.seen, false);
  assert.equal(bread.because[0]!.id, 'bread-0');
  assert.equal(bread.because[0]!.title, 'bread 0');
  assert.ok(bread.similarity > (await ink.explain('rail-2'))!.similarity);
  assert.equal((await ink.explain('bread-0'))!.seen, true);
  assert.equal(await ink.explain('nope'), undefined);
});

test('a new model needs no migration: the same signals meet the new vectors', async () => {
  const store = new MemoryStore();
  const v1 = await load({ store });
  for (const id of ['bread-0', 'bread-1']) {
    await v1.record('view', id);
    await v1.record('click', id);
  }
  const before = (await v1.recommend({ n: 2, diversity: 0 })).map((r) => r.id).sort();
  assert.deepEqual(before, ['bread-2', 'bread-3']);

  const v2 = await load({ store }, 'v2');
  assert.notEqual(v2.manifest.space, v1.manifest.space);
  const after = await v2.recommend({ n: 2, diversity: 0 });
  assert.deepEqual(after.map((r) => r.id).sort(), before);
  const explained = (await v2.explain('bread-2'))!;
  assert.equal(explained.missing, 1, 'bread-0 is not in the new catalog');
  assert.deepEqual(
    explained.because.map((b) => b.id),
    ['bread-1'],
  );
});

test('the signal store is pruned to its cap', async () => {
  const store = new MemoryStore();
  for (let i = 0; i < 5; i++)
    await store.add({ itemId: `rail-${i % 4}`, kind: 'view', weight: 1, at: now() - i });
  const ink = await load({ store, maxSignals: 3 });
  await ink.record('view', 'space-0');
  const kept = await store.all();
  assert.equal(kept.length, 3);
  assert.ok(kept.some((s) => s.itemId === 'space-0'));
});

test('documentInput fills the prompt (topic provider sanity)', () => {
  assert.equal(documentInput('{title}', 'bread 3', ''), 'bread 3');
});

test('forget(itemId) works without consent, but creates nothing', async () => {
  const store = new MemoryStore();
  await store.add({ itemId: 'rail-0', kind: 'hide', weight: -5, at: now() });
  const ink = await load({ store, consent: false });
  await ink.forget('rail-0');
  assert.deepEqual(await store.all(), []);
  // An empty store is not touched (IndexedDB would be created by reading it).
  let reads = 0;
  const empty = new MemoryStore();
  const all = empty.all.bind(empty);
  empty.all = () => (reads++, all());
  await (await load({ store: empty, consent: false })).forget('rail-0');
  assert.equal(reads, 0);
});

test('pruning runs on every write, and options are checked', async () => {
  const store = new MemoryStore();
  const ink = await load({ store, maxSignals: 2 });
  for (let i = 0; i < 5; i++) await ink.record('view', `rail-${i % 4}`);
  assert.equal((await store.all()).length, 2);
  for (const bad of [0, -1, Number.NaN]) {
    await assert.rejects(
      load({ signalHalfLifeDays: bad }),
      /signalHalfLifeDays must be a positive number/,
    );
  }
  await assert.rejects(load({ maxSignals: 0 }), /maxSignals/);
});

test('write() and pause() overlapping with forget() do not recreate deleted data', async () => {
  const store = new MemoryStore();
  let releaseGetState: (() => void) | undefined;
  const origGetState = store.getState.bind(store);
  let addCalls = 0;
  const origAdd = store.add.bind(store);
  store.add = (s) => {
    addCalls++;
    return origAdd(s);
  };
  store.getState = async () => {
    if (!releaseGetState) {
      await new Promise<void>((resolve) => {
        releaseGetState = resolve;
      });
    }
    return origGetState();
  };

  const ink = await load({ store });
  const writePromise = ink.record('view', 'bread-0');
  // Wait until write() is suspended on store.getState().
  while (!releaseGetState) await new Promise((r) => setTimeout(r, 1));
  await ink.forget();
  releaseGetState();
  assert.equal(await writePromise, false);
  assert.equal(addCalls, 0);
  assert.deepEqual(await store.all(), []);

  // Same race for pause(): forget() during async consent prevents recreating state.
  let releaseConsent: (() => void) | undefined;
  let updateCalls = 0;
  const pauseStore = new MemoryStore();
  const origUpdate = pauseStore.updateState.bind(pauseStore);
  pauseStore.updateState = (fn) => {
    updateCalls++;
    return origUpdate(fn);
  };
  const ink2 = await load({
    store: pauseStore,
    consent: () =>
      new Promise<boolean>((resolve) => {
        releaseConsent = () => resolve(true);
      }),
  });
  const pausePromise = ink2.pause();
  while (!releaseConsent) await new Promise((r) => setTimeout(r, 1));
  await ink2.forget();
  releaseConsent();
  await pausePromise;
  assert.equal(updateCalls, 0);
  assert.equal((await pauseStore.getState()).paused, false);
});

test('observe() handles backward clock skew, redundant visibilitychange, and BFCache pageshow', async () => {
  let current = Date.parse('2026-11-01T00:00:00Z');
  const store = new MemoryStore();
  const ink = await load({ store, now: () => current });

  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  let visibilityState: 'visible' | 'hidden' = 'visible';
  const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origAdd = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const origRemove = Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener');

  const addTo = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    let set = map.get(type);
    if (!set) map.set(type, (set = new Set()));
    set.add(fn);
  };
  const fire = (map: Map<string, Set<(e?: unknown) => void>>, type: string, event?: unknown) => {
    for (const fn of map.get(type) ?? []) fn(event);
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (t: string, fn: () => void) => addTo(docListeners, t, fn),
      removeEventListener: (t: string, fn: () => void) => docListeners.get(t)?.delete(fn),
    },
  });
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    value: (t: string, fn: () => void) => addTo(winListeners, t, fn),
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    configurable: true,
    value: (t: string, fn: () => void) => winListeners.get(t)?.delete(fn),
  });

  try {
    const stop = ink.observe('bread-0');
    // Redundant visibilitychange while still visible must not reset visibleSince.
    current += 20_000;
    fire(docListeners, 'visibilitychange');
    // Clock steps backwards before pagehide: elapsed must clamp at >= 0, not go negative.
    current -= 30_000;
    fire(winListeners, 'pagehide');
    // BFCache restore via pageshow resumes tracking, then 30s later pagehide flushes dwell.
    fire(winListeners, 'pageshow');
    current += 30_000;
    fire(winListeners, 'pagehide');
    stop();

    // Wait for async writes to settle.
    await new Promise((r) => setTimeout(r, 10));
    const signals = await store.all();
    const dwells = signals.filter((s) => s.kind === 'dwell');
    assert.equal(dwells.length, 1);
    assert.ok(Math.abs(dwells[0]!.weight - 1) < 1e-6, String(dwells[0]!.weight));
    // All listeners removed on stop().
    assert.equal(docListeners.get('visibilitychange')?.size ?? 0, 0);
    assert.equal(winListeners.get('pagehide')?.size ?? 0, 0);
    assert.equal(winListeners.get('pageshow')?.size ?? 0, 0);

    // Pre-forget dwell is discarded across both forget() and a persisted BFCache restore.
    await ink.forget();
    const stop2 = ink.observe('bread-0');
    current += 6_000;
    fire(winListeners, 'pagehide');
    await ink.forget();
    fire(winListeners, 'pageshow', { persisted: false });
    current += 6_000;
    fire(winListeners, 'pagehide');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(
      (await store.all()).filter((s) => s.kind === 'dwell'),
      [],
    );

    // A forget() while visible discards the in-progress segment too.
    fire(winListeners, 'pageshow', { persisted: false });
    current += 20_000;
    await ink.forget();
    current += 2_000;
    fire(winListeners, 'pagehide');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(
      (await store.all()).filter((s) => s.kind === 'dwell'),
      [],
    );

    // A persisted BFCache restore discards subthreshold dwell from before caching (e.g. if
    // another page sharing the store called forget()).
    fire(winListeners, 'pageshow', { persisted: true });
    current += 6_000;
    fire(winListeners, 'pagehide');
    await store.destroy();
    fire(winListeners, 'pageshow', { persisted: true });
    current += 6_000;
    fire(winListeners, 'pagehide');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(
      (await store.all()).filter((s) => s.kind === 'dwell'),
      [],
    );

    // Fresh post-reset visible time of 15s still records normally.
    fire(winListeners, 'pageshow', { persisted: true });
    current += 15_000;
    stop2();
    await new Promise((r) => setTimeout(r, 10));
    const fresh = (await store.all()).filter((s) => s.kind === 'dwell');
    assert.equal(fresh.length, 1);
    assert.ok(Math.abs(fresh[0]!.weight - 0.5) < 1e-6, String(fresh[0]!.weight));
  } finally {
    if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
    else delete (globalThis as { document?: unknown }).document;
    if (origAdd) Object.defineProperty(globalThis, 'addEventListener', origAdd);
    else delete (globalThis as { addEventListener?: unknown }).addEventListener;
    if (origRemove) Object.defineProperty(globalThis, 'removeEventListener', origRemove);
    else delete (globalThis as { removeEventListener?: unknown }).removeEventListener;
  }
});

test('export() includes only the documented v1 signal fields', async () => {
  const store = new MemoryStore();
  const origAll = store.all.bind(store);
  store.all = async () => (await origAll()).map((s) => ({ ...s, internal: 'secret' }) as typeof s);
  const ink = await load({ store });
  await ink.record('view', 'bread-0');
  const exported = await ink.export();
  assert.equal(exported.signals.length, 1);
  assert.deepEqual(Object.keys(exported.signals[0]!).sort(), ['at', 'itemId', 'kind', 'weight']);
});

test('rank() options type rejects exclude', async () => {
  const ink = await load();
  // Compile-time check: rank() keeps every item and omits `exclude` from its options.
  const check = () =>
    // @ts-expect-error exclude is omitted from Hunch.rank() options
    ink.rank(['bread-0'], { exclude: ['bread-0'] });
  assert.equal(typeof check, 'function');
});
