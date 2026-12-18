import assert from 'node:assert/strict';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { decodeShard } from '../../src/format/shard.ts';
import { build, computePriors } from '../../src/node/build.ts';
import { spaceKey } from '../../src/format/manifest.ts';
import { EmbeddingCache, retryTransientFs, writeAtomic } from '../../src/node/cache.ts';
import { transformersProvider } from '../../src/node/providers/transformers.ts';
import { documentInput } from '../../src/node/providers/types.ts';
import type { CatalogItem } from '../../src/node/types.ts';
import { countingProvider, tempDir } from '../helpers.ts';

const items: CatalogItem[] = [
  {
    id: 'a',
    url: '/a',
    title: 'Sourdough bread',
    text: 'Baking bread with a starter',
    section: 'Food',
  },
  {
    id: 'b',
    url: '/b',
    title: 'Rye bread',
    text: 'Baking rye with a starter',
    section: 'Food',
    date: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'c',
    url: '/c',
    title: 'Exoplanets',
    text: 'Telescopes read planet atmospheres',
    section: 'Science Fiction & Fact',
  },
  { id: 'd', url: '/d', title: 'Misc', text: 'No section at all' },
];

test('writes a manifest and one shard per section', async () => {
  const out = await tempDir();
  const provider = countingProvider();
  const result = await build({
    items,
    outDir: out,
    provider,
    dims: 64,
    cacheDir: false,
    now: new Date(0),
  });
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest, result.manifest);
  assert.equal(manifest.count, 4);
  assert.equal(manifest.dims, 64);
  assert.equal(manifest.quantization, 'int8');
  assert.deepEqual(manifest.sections, ['Food', 'Science Fiction & Fact']);
  assert.deepEqual(
    manifest.shards.map((s: { section: string | null; count: number }) => [s.section, s.count]),
    [
      ['Food', 2],
      ['Science Fiction & Fact', 1],
      [null, 1],
    ],
  );
  assert.match(manifest.shards[1]!.url, /^shards\/science-fiction-fact\.[0-9a-f]{12}\.hunch$/);
  assert.equal(manifest.generatedAt, '1970-01-01T00:00:00.000Z');

  const shard = decodeShard(
    new Uint8Array(await readFile(join(out, manifest.shards[0]!.url))).buffer,
  );
  assert.equal(shard.space, manifest.space);
  assert.deepEqual(shard.items, [
    { id: 'a', url: '/a', title: 'Sourdough bread', section: 'Food', prior: 1 },
    {
      id: 'b',
      url: '/b',
      title: 'Rye bread',
      section: 'Food',
      date: '2026-01-01T00:00:00.000Z',
      prior: 0.75,
    },
  ]);
  // Text is embedded, never published.
  assert.doesNotMatch(await readFile(join(out, manifest.shards[0]!.url), 'latin1'), /starter/);
});

test('rebuilds embed only new or changed items, and are reproducible', async () => {
  const out = await tempDir();
  const cacheDir = join(out, 'cache');
  const first = countingProvider();
  const a = await build({
    items,
    outDir: out,
    provider: first,
    dims: 64,
    cacheDir,
    now: new Date(0),
  });
  assert.equal(first.calls.length, 4);
  const manifestBytes = await readFile(join(out, 'manifest.json'));

  const second = countingProvider();
  const b = await build({
    items,
    outDir: out,
    provider: second,
    dims: 64,
    cacheDir,
    now: new Date(1e12),
  });
  assert.equal(second.calls.length, 0);
  assert.equal(b.cached, 4);
  assert.equal(b.manifest.version, a.manifest.version);
  // Unchanged: byte-identical, build time included.
  assert.deepEqual(await readFile(join(out, 'manifest.json')), manifestBytes);

  const third = countingProvider();
  const changed = items.map((i) => (i.id === 'c' ? { ...i, text: 'Telescopes and spectra' } : i));
  const c = await build({ items: changed, outDir: out, provider: third, dims: 32, cacheDir });
  assert.equal(third.calls.length, 1, 'only the changed item, even with other dims');
  assert.notEqual(c.manifest.version, a.manifest.version);
});

test('keeps the previous build’s shards and removes older ones', async () => {
  const out = await tempDir();
  const provider = countingProvider();
  const v1 = await build({ items, outDir: out, provider, dims: 16, cacheDir: false });
  const v2 = await build({
    items: items.slice(0, 3),
    outDir: out,
    provider,
    dims: 16,
    cacheDir: false,
  });
  const v3 = await build({
    items: items.slice(0, 2),
    outDir: out,
    provider,
    dims: 16,
    cacheDir: false,
  });
  const files = (await readdir(join(out, 'shards'))).sort();
  const names = (m: typeof v1.manifest) => m.shards.map((s) => s.url.slice('shards/'.length));
  assert.deepEqual(files, [...new Set([...names(v2.manifest), ...names(v3.manifest)])].sort());
  assert.ok(v3.removed.includes(names(v1.manifest).find((n) => n.startsWith('all.'))!));
});

test('splits large sections and checks its input', async () => {
  const out = await tempDir();
  const many = Array.from({ length: 5 }, (_, i) => ({
    id: `i${i}`,
    url: `/${i}`,
    title: `T${i}`,
    text: 'x',
    section: 'S',
  }));
  const result = await build({
    items: many,
    outDir: out,
    provider: countingProvider(),
    cacheDir: false,
    maxShardItems: 2,
    quantization: 'float32',
  });
  // Spread over buckets of at most two items, each named by its bucket.
  assert.equal(
    result.manifest.shards.reduce((sum, s) => sum + s.count, 0),
    5,
  );
  assert.ok(result.manifest.shards.every((s) => s.count <= 2 && /^shards\/s-\d+\./.test(s.url)));
  await assert.rejects(
    build({ items, outDir: out, provider: countingProvider(), cacheDir: false, maxShardItems: 0 }),
    /maxShardItems must be a positive integer/,
  );
  await assert.rejects(
    build({ items: [], outDir: out, provider: countingProvider(), cacheDir: false }),
    /empty/,
  );
  const broken = countingProvider(8);
  broken.embed = (inputs) =>
    Promise.resolve(inputs.map(() => Float32Array.of(1, Number.NaN, 0, 0, 0, 0, 0, 0)));
  await assert.rejects(
    build({ items, outDir: out, provider: broken, cacheDir: false, dims: 4 }),
    /non-finite component/,
  );
  await assert.rejects(
    build({
      items: [items[0]!, items[0]!],
      outDir: out,
      provider: countingProvider(),
      cacheDir: false,
    }),
    /Duplicate/,
  );
  await assert.rejects(
    build({ items, outDir: out, provider: countingProvider(64), dims: 65, cacheDir: false }),
    /dims/,
  );
});

test('an edit or a new item at the top rewrites one shard, not all of them', async () => {
  const out = await tempDir();
  const posts: CatalogItem[] = Array.from({ length: 40 }, (_, i) => ({
    id: `post-${i}`,
    url: `/${i}`,
    title: `Post ${i}`,
    text: `Text ${i}`,
    section: 'News',
  }));
  const files = async () => new Set(await readdir(join(out, 'shards')));
  const options = { outDir: out, cacheDir: false as const, dims: 8, maxShardItems: 10 };
  const first = await build({ ...options, items: posts, provider: countingProvider(8) });
  assert.ok(first.manifest.shards.length >= 4, String(first.manifest.shards.length));
  const before = new Set(first.manifest.shards.map((s) => s.url));

  // One post's text changes: only its shard is new.
  const edited = posts.map((p, i) => (i === 17 ? { ...p, text: 'Rewritten' } : p));
  const second = await build({ ...options, items: edited, provider: countingProvider(8) });
  assert.equal(second.manifest.shards.filter((s) => !before.has(s.url)).length, 1);

  // A new post at the top (the catalog's newest first): no other post's prior moves, so only
  // the new post's shard is new.
  const after = new Set(second.manifest.shards.map((s) => s.url));
  const added = [{ ...posts[0]!, id: 'post-new', url: '/new', title: 'New' }, ...edited];
  const third = await build({ ...options, items: added, provider: countingProvider(8) });
  assert.equal(third.manifest.shards.filter((s) => !after.has(s.url)).length, 1);
  assert.ok((await files()).size >= third.manifest.shards.length);
});

test('ids sharing a hash prefix that no number of buckets can split are an error', async () => {
  const out = await tempDir();
  // The first 32 bits of these ids' SHA-256 are the same (803ec55a).
  const pair: CatalogItem[] = ['item-11991', 'item-34378'].map((id) => ({
    id,
    url: `/${id}`,
    title: id,
    text: id,
    section: 'S',
  }));
  await assert.rejects(
    build({
      items: pair,
      outDir: out,
      provider: countingProvider(8),
      dims: 8,
      cacheDir: false,
      maxShardItems: 1,
    }),
    /maxShardItems 1 is too small: 2 ids share the same hash prefix/,
  );
  // With room for both, they share a bucket.
  const ok = await build({
    items: pair,
    outDir: out,
    provider: countingProvider(8),
    dims: 8,
    cacheDir: false,
    maxShardItems: 2,
  });
  assert.equal(ok.manifest.shards.length, 1);
});

test('priors follow popularity, then catalog order', () => {
  const base = { url: '/', title: '', text: '' };
  assert.deepEqual(
    computePriors([
      { ...base, id: 'a' },
      { ...base, id: 'b', popularity: 1 },
      { ...base, id: 'c', popularity: 9 },
      { ...base, id: 'd' },
    ]),
    [0.5, 0.75, 1, 0.25],
  );
  // Over the next power of two: three items share the scale of four, so a fourth at the top
  // leaves the first three where they were.
  const three = [
    { ...base, id: 'a' },
    { ...base, id: 'b' },
    { ...base, id: 'c' },
  ];
  assert.deepEqual(computePriors(three), [0.75, 0.5, 0.25]);
  assert.deepEqual(computePriors([{ ...base, id: 'new' }, ...three]), [1, 0.75, 0.5, 0.25]);
});

test('a corrupt cache is reported, not silently used', async () => {
  const out = await tempDir();
  const provider = countingProvider();
  await writeFile(join(out, `${provider.model.id.replace('/', '_')}@1.vec`), 'garbage');
  await assert.rejects(
    build({ items, outDir: out, provider, cacheDir: out }),
    /not an Hunch embedding cache/,
  );
});

test('EmbeddingGemma q4 uses the file browsers can run, and that file is part of the space', async () => {
  const q8 = transformersProvider().model;
  const q4 = transformersProvider({ dtype: 'q4' }).model;
  assert.equal(q8.file, undefined);
  assert.equal(q4.file, 'model_no_gather');
  assert.equal(transformersProvider({ dtype: 'q4', file: 'model' }).model.file, 'model');
  // q8 spaces and cache keys are unchanged by the new field.
  assert.equal(
    spaceKey(q8, 256),
    `onnx-community/embeddinggemma-300m-ONNX@${q8.revision}|dtype=q8|native=768|dims=256|prompt=03e0cd9b`,
  );
  assert.match(spaceKey(q4, 256), /\|dtype=q4\|file=model_no_gather\|native=768\|/);
  const key = (model: typeof q8) => EmbeddingCache.open(model).then((c) => c.key('input'));
  assert.notEqual(await key(q4), await key({ ...q4, file: undefined }));
});

test('documentInput substitutes {title} and {text} in a single pass without interpreting $ patterns', () => {
  const prompt = 'title: {title} | text: {text}';
  assert.equal(
    documentInput(prompt, 'Using {text} and $$', "Body with {title}, $$5, $&, $' and $`"),
    "title: Using {text} and $$ | text: Body with {title}, $$5, $&, $' and $`",
  );
  assert.equal(documentInput(prompt, '', 'Body $$'), 'title: none | text: Body $$');
});

test('a truncated cache file is rejected cleanly and concurrent builds leave no stray temp files', async () => {
  const out = await tempDir();
  const provider = countingProvider(8);
  // Valid HNCC header claiming 1 entry of 8 dims (expected 16 + 32 + 32 = 80 bytes), truncated to 40 bytes.
  const truncated = Buffer.alloc(40);
  truncated.writeUInt32LE(0x43434e48, 0);
  truncated.writeUInt32LE(1, 4);
  truncated.writeUInt32LE(8, 8);
  truncated.writeUInt32LE(1, 12);
  const cachePath = join(out, `${provider.model.id.replace('/', '_')}@1.vec`);
  await writeFile(cachePath, truncated);
  await assert.rejects(
    build({ items, outDir: out, provider, cacheDir: out, dims: 8 }),
    /truncated or corrupt/,
  );

  // Two concurrent builds sharing output and cache directories complete cleanly with no .tmp leftovers.
  const shared = await tempDir();
  const cache = join(shared, 'cache');
  await Promise.all([
    build({ items, outDir: shared, provider: countingProvider(8), cacheDir: cache, dims: 8 }),
    build({ items, outDir: shared, provider: countingProvider(8), cacheDir: cache, dims: 8 }),
  ]);
  const rootFiles = await readdir(shared);
  const shardFiles = await readdir(join(shared, 'shards'));
  const cacheFiles = await readdir(cache);
  assert.deepEqual(
    [...rootFiles, ...shardFiles, ...cacheFiles].filter((f) => f.endsWith('.tmp')),
    [],
  );
});

test('transformersProvider.dispose() does not re-throw when loading failed', async () => {
  // 1. Missing/failing module import (even when @huggingface/transformers is installed).
  const importHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@huggingface/transformers') {
        throw new Error('injected import failure');
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const provider = transformersProvider();
    await assert.rejects(provider.embed(['hello']), /needs @huggingface\/transformers/);
    await assert.doesNotReject(() => provider.dispose!());
  } finally {
    importHook.deregister();
  }

  // 2. Module resolves, but loading the model rejects.
  const stub = `data:text/javascript,${encodeURIComponent(
    `export const AutoTokenizer = { from_pretrained: async () => () => ({}) };
     export const AutoModel = { from_pretrained: async () => { throw new Error('injected model load failure'); } };`,
  )}`;
  const modelHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@huggingface/transformers') {
        return { url: stub, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const provider = transformersProvider();
    await assert.rejects(provider.embed(['hello']), /injected model load failure/);
    await assert.doesNotReject(() => provider.dispose!());
  } finally {
    modelHook.deregister();
  }
});

test('concurrent builds pruning stale shards complete cleanly without ENOENT', async () => {
  const out = await tempDir();
  const provider = countingProvider(8);
  // Build 1 creates three shards (s1, s2, s3).
  const first = await build({
    items: [
      { id: 'a1', url: '/a1', title: 'A1', text: 'A1', section: 's1' },
      { id: 'a2', url: '/a2', title: 'A2', text: 'A2', section: 's2' },
      { id: 'a3', url: '/a3', title: 'A3', text: 'A3', section: 's3' },
    ],
    outDir: out,
    cacheDir: false,
    provider,
    dims: 8,
  });
  const staleFiles = new Set(first.manifest.shards.map((s) => s.url.replace(/^shards\//, '')));
  // Build 2 replaces the manifest with sb so s1/s2/s3 become stale on the next build.
  await build({
    items: [{ id: 'b', url: '/b', title: 'B', text: 'B', section: 'sb' }],
    outDir: out,
    cacheDir: false,
    provider,
    dims: 8,
  });
  // Ten concurrent builds all attempt to prune s1/s2/s3 simultaneously.
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      build({
        items: [{ id: 'c', url: '/c', title: 'C', text: 'C', section: 'sc' }],
        outDir: out,
        cacheDir: false,
        provider,
        dims: 8,
      }),
    ),
  );
  assert.equal(results.length, 10);
  const uniqueRemoved = new Set(results.flatMap((r) => r.removed));
  // Concurrent lock-free unlink() across libuv threads cannot guarantee at-most-once
  // reporting on all filesystems (e.g. Windows NTFS delete-disposition and macOS APFS
  // VFS removal can return success to racing callers). Verify the cross-platform
  // invariants instead: no crashes, every stale shard pruned and reported, active
  // shard preserved, and zero .tmp leftovers.
  const rootFiles = await readdir(out);
  const remaining = await readdir(join(out, 'shards'));
  const activeShard = results[0]!.manifest.shards[0]!.url.replace(/^shards\//, '');
  assert.ok(
    remaining.includes(activeShard),
    `active shard ${activeShard} was unexpectedly removed`,
  );
  for (const stale of staleFiles) {
    assert.ok(uniqueRemoved.has(stale), `stale shard ${stale} was not reported in removed`);
    assert.ok(!remaining.includes(stale), `stale shard ${stale} was not pruned`);
  }
  assert.deepEqual(
    [...rootFiles, ...remaining].filter((f) => f.endsWith('.tmp')),
    [],
  );
});

test('writeAtomic retries transient EPERM/EBUSY/EACCES rename errors and cleans up temp files on failure', async () => {
  const dir = await tempDir();
  const target = join(dir, 'atomic.txt');
  const transientCodes = ['EPERM', 'EBUSY', 'EACCES'] as const;
  let attempts = 0;

  await writeAtomic(target, 'ok', async (src, dest) => {
    const code = transientCodes[attempts++];
    if (code) {
      const err = new Error(`simulated ${code}`) as NodeJS.ErrnoException;
      err.code = code;
      throw err;
    }
    await rename(src, dest);
  });

  assert.equal(attempts, 4);
  assert.equal(await readFile(target, 'utf8'), 'ok');
  assert.deepEqual(
    (await readdir(dir)).filter((f) => f.endsWith('.tmp')),
    [],
  );

  // Non-transient errors (like EISDIR) fail immediately without retrying and remove the temp file.
  let nonTransientAttempts = 0;
  await assert.rejects(
    writeAtomic(join(dir, 'fail.txt'), 'nope', async () => {
      nonTransientAttempts++;
      const err = new Error('simulated EISDIR') as NodeJS.ErrnoException;
      err.code = 'EISDIR';
      throw err;
    }),
    { code: 'EISDIR' },
  );
  assert.equal(nonTransientAttempts, 1);
  assert.deepEqual(
    (await readdir(dir)).filter((f) => f.endsWith('.tmp')),
    [],
  );

  // Persistent transient errors stop after maxAttempts and propagate the error.
  let exhaustedAttempts = 0;
  await assert.rejects(
    retryTransientFs(
      async () => {
        exhaustedAttempts++;
        const err = new Error('persistent EBUSY') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      },
      { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 2 },
    ),
    { code: 'EBUSY' },
  );
  assert.equal(exhaustedAttempts, 3);

  // Temp files stay in the destination directory with a bounded basename, even for long targets.
  const seenTmp: string[] = [];
  await writeAtomic(join(dir, 'x'.repeat(120)), 'ok', async (src, dest) => {
    seenTmp.push(String(src));
    await rename(src, dest);
  });
  assert.equal(seenTmp.length, 1);
  assert.equal(dirname(seenTmp[0]!), dir);
  assert.ok(basename(seenTmp[0]!).length < 64, seenTmp[0]);

  if (process.platform !== 'win32') {
    const longOut = await tempDir();
    const result = await build({
      items: [{ id: 'long', url: '/long', title: 'Long', text: 'Long', section: 's'.repeat(230) }],
      outDir: longOut,
      cacheDir: false,
      provider: countingProvider(8),
      dims: 8,
    });
    assert.equal(result.manifest.shards.length, 1);
    const shardFiles = await readdir(join(longOut, 'shards'));
    assert.equal(shardFiles.filter((f) => f.endsWith('.tmp')).length, 0);
  }
});
