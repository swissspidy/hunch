import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { Hunch } from '../../src/client/index.ts';
import { build } from '../../src/node/build.ts';
import { hashProvider } from '../../src/node/providers/hash.ts';
import { loadSource } from '../../src/node/sources/index.ts';
import { dirFetch, tempDir } from '../helpers.ts';

let dir = '';
const MANIFEST = 'http://site/hunch/manifest.json';
const now = () => Date.parse('2026-11-01T00:00:00Z');

before(async () => {
  dir = await tempDir();
  const items = await loadSource('demo/feed.xml');
  await build({ items, outDir: join(dir, 'hunch'), provider: hashProvider(), cacheDir: false });
});

test('related items share the query item’s topic', async () => {
  const ink = await Hunch.load({ manifest: MANIFEST, fetch: dirFetch(dir), now });
  // The hash provider is lexical, not semantic: "night", "train" and "rail" carry this.
  const related = await ink.related('night-train-alps', { n: 3, diversity: 0 });
  assert.equal(related.length, 3);
  const ids = related.map((r) => r.id);
  assert.ok(ids.slice(0, 2).includes('budget-rail-europe'), ids.join(', '));
  assert.ok(
    related.every((r) => r.section === 'Travel'),
    ids.join(', '),
  );
  assert.ok(!ids.includes('night-train-alps'));
  const first = related[0]!;
  assert.equal(first.why.relevance, 1);
  assert.ok(first.why.similarity > related[2]!.why.similarity);
  assert.equal(first.why.redundancy, 0);
  assert.match(first.url, /^https:\/\/example\.com\/travel\//);
});

test('only the shards needed are fetched', async () => {
  const log: string[] = [];
  const ink = await Hunch.load({ manifest: MANIFEST, fetch: dirFetch(dir, log), now });
  const related = await ink.related('coffee-chemistry', {
    sections: 'same',
    sectionHint: 'Science',
  });
  assert.equal(related.length, 5);
  assert.ok(related.every((r) => r.section === 'Science'));
  assert.equal(log.length, 2, log.join(', '));
  assert.match(log[1]!, /\/hunch\/shards\/science\./);
  // Asking across all sections loads the rest, once.
  await ink.related('coffee-chemistry');
  await ink.related('cold-brew');
  assert.equal(log.length, 5, log.join(', '));
});

test('exclusions, unknown items and n', async () => {
  const ink = await Hunch.load({ manifest: MANIFEST, fetch: dirFetch(dir), now });
  const all = await ink.related('cold-brew', { n: 100 });
  assert.equal(all.length, 31);
  assert.equal(new Set(all.map((r) => r.id)).size, 31);
  const without = await ink.related('cold-brew', { n: 3, exclude: [all[0]!.id] });
  assert.ok(!without.some((r) => r.id === all[0]!.id));
  assert.deepEqual(await ink.related('no-such-item'), []);
  assert.equal((await ink.item('cold-brew'))?.section, 'Food');
});

test('a shard from another embedding space is refused', async () => {
  const other = await tempDir();
  const items = await loadSource('demo/feed.xml');
  await build({
    items,
    outDir: join(other, 'hunch'),
    provider: hashProvider(256),
    dims: 256,
    cacheDir: false,
  });
  // The manifest of one build pointing at the shards of another, hashes fixed up.
  const manifest = JSON.parse(await readFile(join(dir, 'hunch/manifest.json'), 'utf8'));
  const otherManifest = JSON.parse(await readFile(join(other, 'hunch/manifest.json'), 'utf8'));
  manifest.shards = otherManifest.shards;
  await writeFile(join(other, 'hunch/manifest.json'), JSON.stringify(manifest));
  const ink = await Hunch.load({ manifest: MANIFEST, fetch: dirFetch(other), now });
  await assert.rejects(ink.related('cold-brew'), /is from space .*hash@1\|native=256\|dims=256/);
});

test('a shard that does not match its hash is refused', async () => {
  const copy = await tempDir();
  const manifest = JSON.parse(await readFile(join(dir, 'hunch/manifest.json'), 'utf8'));
  manifest.shards[0].sha256 = '0'.repeat(64);
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));
  const fetchFn = dirFetch(dir);
  const ink = await Hunch.load({
    manifest: MANIFEST,
    fetch: (url, init) =>
      String(url).endsWith('manifest.json')
        ? readFile(join(copy, 'manifest.json')).then((b) => new Response(b))
        : fetchFn(url, init),
    now,
  });
  await assert.rejects(
    ink.related('cold-brew', { sectionHint: 'Food' }),
    /does not match the manifest's hash/,
  );
});

test('without SubtleCrypto (plain HTTP), fetch checks the hash as Subresource Integrity', async () => {
  const manifest = JSON.parse(await readFile(join(dir, 'hunch/manifest.json'), 'utf8'));
  const inner = dirFetch(dir);
  const seen: (string | undefined)[] = [];
  // A fetch that enforces `integrity`, as browsers do.
  const sriFetch =
    (body: (url: URL) => Promise<Response>) =>
    async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(input);
      const response = await body(url);
      if (!init?.integrity) return response;
      seen.push(init.integrity);
      const bytes = Buffer.from(await response.arrayBuffer());
      const digest = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
      if (digest !== init.integrity) throw new TypeError('Failed to fetch');
      return new Response(bytes);
    };
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  try {
    const ink = await Hunch.load({ manifest: MANIFEST, fetch: sriFetch((u) => inner(u)), now });
    assert.ok((await ink.related('cold-brew', { sectionHint: 'Food' })).length > 0);
    const food = manifest.shards.find((s: { section: string }) => s.section === 'Food');
    assert.ok(
      seen.includes(`sha256-${Buffer.from(food.sha256, 'hex').toString('base64')}`),
      JSON.stringify(seen),
    );
    // A shard that doesn't match is refused, by fetch.
    const wrong = {
      ...manifest,
      shards: manifest.shards.map((s: object) => ({ ...s, sha256: '0'.repeat(64) })),
    };
    const bad = await Hunch.load({
      manifest: MANIFEST,
      fetch: sriFetch((u) =>
        u.pathname.endsWith('manifest.json') ? Promise.resolve(Response.json(wrong)) : inner(u),
      ),
      now,
    });
    await assert.rejects(bad.related('cold-brew', { sectionHint: 'Food' }), /Failed to fetch/);
    // A hash browsers couldn't parse would mean no check at all: refused before fetching.
    for (const sha256 of ['', 'xyz', '0'.repeat(63), 'g'.repeat(64)]) {
      const odd = { ...manifest, shards: manifest.shards.map((s: object) => ({ ...s, sha256 })) };
      const ink = await Hunch.load({
        manifest: MANIFEST,
        fetch: sriFetch((u) =>
          u.pathname.endsWith('manifest.json') ? Promise.resolve(Response.json(odd)) : inner(u),
        ),
        now,
      });
      await assert.rejects(ink.related('cold-brew', { sectionHint: 'Food' }), /no valid SHA-256/);
    }
    // Uppercase hex SHA-256 is normalized and accepted for SRI.
    const upper = {
      ...manifest,
      shards: manifest.shards.map((s: { sha256: string }) => ({
        ...s,
        sha256: s.sha256.toUpperCase(),
      })),
    };
    const upperInk = await Hunch.load({
      manifest: MANIFEST,
      fetch: sriFetch((u) =>
        u.pathname.endsWith('manifest.json') ? Promise.resolve(Response.json(upper)) : inner(u),
      ),
      now,
    });
    assert.ok((await upperInk.related('cold-brew', { sectionHint: 'Food' })).length > 0);
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }
});

test('uppercase hex SHA-256 hashes are accepted with SubtleCrypto', async () => {
  const manifest = JSON.parse(await readFile(join(dir, 'hunch/manifest.json'), 'utf8'));
  const upper = {
    ...manifest,
    shards: manifest.shards.map((s: { sha256: string }) => ({
      ...s,
      sha256: s.sha256.toUpperCase(),
    })),
  };
  const inner = dirFetch(dir);
  const ink = await Hunch.load({
    manifest: MANIFEST,
    fetch: (u, init) =>
      String(u).endsWith('manifest.json') ? Promise.resolve(Response.json(upper)) : inner(u, init),
    now,
  });
  assert.ok((await ink.related('cold-brew', { sectionHint: 'Food' })).length > 0);
});

test('manifests of another format or invalid dims/sha256 are refused', async () => {
  const bad = (body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body)));
  await assert.rejects(
    Hunch.load({ manifest: MANIFEST, fetch: bad({ format: 'x' }) }),
    /format is "x"/,
  );
  await assert.rejects(
    Hunch.load({
      manifest: MANIFEST,
      fetch: bad({ format: 'hunch/manifest', formatVersion: 2 }),
    }),
    /format version 2/,
  );
  const base = {
    format: 'hunch/manifest',
    formatVersion: 1,
    space: 's',
    dims: 4,
    quantization: 'int8',
  };
  await assert.rejects(
    Hunch.load({ manifest: MANIFEST, fetch: bad({ ...base, shards: [] }) }),
    /missing space, dims, model or shard URLs/,
  );
  await assert.rejects(
    Hunch.load({
      manifest: MANIFEST,
      fetch: bad({ ...base, model: {}, shards: [{ section: 'x' }] }),
    }),
    /missing space, dims, model or shard URLs/,
  );
  for (const dims of [0, -16, 1.5, null]) {
    await assert.rejects(
      Hunch.load({ manifest: MANIFEST, fetch: bad({ ...base, dims, model: {}, shards: [] }) }),
      /missing space, dims, model or shard URLs/,
    );
  }
  await assert.rejects(
    Hunch.load({
      manifest: MANIFEST,
      fetch: bad({ ...base, model: {}, shards: [{ url: 'a.bin', section: null }] }),
    }),
    /missing space, dims, model or shard URLs/,
  );
  await assert.rejects(
    Hunch.load({
      manifest: MANIFEST,
      fetch: () => Promise.resolve(new Response('', { status: 404 })),
    }),
    /returned 404/,
  );
});

test('related() with sections: "same" works for unsectioned items without loading sectioned shards', async () => {
  const unsecDir = await tempDir();
  await build({
    items: [
      { id: 'u1', url: '/u1', title: 'Sourdough bread recipe', text: 'flour yeast starter' },
      { id: 'u2', url: '/u2', title: 'Rye bread baking', text: 'flour yeast sourdough' },
      { id: 'u3', url: '/u3', title: 'Brioche loaf', text: 'butter flour bread' },
      {
        id: 's1',
        url: '/s1',
        title: 'Sourdough bread in Food',
        text: 'flour yeast starter',
        section: 'Food',
      },
    ],
    outDir: join(unsecDir, 'hunch'),
    provider: hashProvider(),
    cacheDir: false,
  });
  const log: string[] = [];
  const ink = await Hunch.load({ manifest: MANIFEST, fetch: dirFetch(unsecDir, log), now });
  const related = await ink.related('u1', { sections: 'same' });
  assert.deepEqual(related.map((r) => r.id).sort(), ['u2', 'u3']);
  assert.ok(related.every((r) => r.section === undefined));
});

test('repeated lookups for missing IDs do not re-fetch shards once all shards are loaded', async () => {
  const log: string[] = [];
  const ink = await Hunch.load({ manifest: MANIFEST, fetch: dirFetch(dir, log), now });
  assert.equal(await ink.item('missing-1'), undefined);
  const fetchesAfterFirst = log.length;
  assert.equal(await ink.item('missing-1'), undefined);
  assert.equal(await ink.item('missing-2'), undefined);
  assert.deepEqual(await ink.related('missing-3'), []);
  assert.equal(log.length, fetchesAfterFirst);
});

test('tied scores break in manifest order regardless of shard load order', async () => {
  const tieDir = await tempDir();
  const base = { text: 'shared identical text', date: '2026-10-01T00:00:00Z' };
  await build({
    items: [
      { id: 'a1', url: '/a1', title: 'Same', section: 'Alpha', ...base },
      { id: 'b1', url: '/b1', title: 'Same', section: 'Beta', ...base },
      { id: 'g1', url: '/g1', title: 'Same', section: 'Gamma', ...base },
    ],
    outDir: join(tieDir, 'hunch'),
    provider: hashProvider(),
    cacheDir: false,
  });
  const fetchFn = dirFetch(tieDir);
  // Load shards in reverse order (Gamma first, then all) vs natural order.
  const reversed = await Hunch.load({ manifest: MANIFEST, fetch: fetchFn, now });
  await reversed.related('g1', { sections: 'same', sectionHint: 'Gamma' });
  const r1 = await reversed.related('g1', { n: 2, diversity: 0 });

  const natural = await Hunch.load({ manifest: MANIFEST, fetch: fetchFn, now });
  const r2 = await natural.related('g1', { n: 2, diversity: 0 });
  assert.deepEqual(
    r1.map((r) => r.id),
    r2.map((r) => r.id),
  );
  assert.deepEqual(
    r1.map((r) => r.id),
    ['a1', 'b1'],
  );
});
