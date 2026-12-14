/**
 * The WordPress plugin on the Pages site: the plugin zip, its WordPress Playground demo, and
 * (with `--nightly` on an HTTPS Pages URL) a version-bound archive plus `update.json` for
 * WordPress's native `Update URI` updater.
 *
 *   node scripts/playground.ts --url https://example.github.io/hunch/ [--out site/dist/wordpress] [--version <ver>] [--nightly]
 *
 * Writes into `--out`:
 *
 * - `hunch.zip`: the plugin, as `npm run wordpress:build` makes it (stamped with `--version` when given);
 * - `hunch-<version>.zip`, `update.json` and `archives.json` (`--nightly` on HTTPS only): the
 *   version-bound archive, the WordPress Updates API payload pointing at it, and the list of
 *   retained recent archives carried forward across deployments so cached offers stay downloadable;
 * - `demo.json`: the demo's 32 articles as posts, each with its EmbeddingGemma vector from the
 *   committed embedding cache (demo/hunch-cache), so the Playground site ranks without
 *   downloading the model;
 * - `import.php`: creates those posts and a "For you" front page, stores the vectors and writes
 *   the plugin's files (wordpress/playground/import.php);
 * - `blueprint.json`: the Playground blueprint, with absolute URLs under `--url`;
 * - `playground.html`: a page that opens Playground with that blueprint.
 */

import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, inflateRawSync } from 'node:zlib';
import { EmbeddingCache } from '../src/node/cache.ts';
import { transformersProvider } from '../src/node/providers/transformers.ts';
import { documentInput } from '../src/node/providers/types.ts';
import { loadSource } from '../src/node/sources/index.ts';
import { htmlToText } from '../src/node/text.ts';

/** How many recent versioned nightly zips to keep published alongside the current one. */
const MAX_RETAINED_ARCHIVES = 20;
const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const FETCH_ATTEMPTS = 3;
const VERSION_PATTERN = /^[0-9A-Za-z.+-]+$/;

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:4173/' },
    out: { type: 'string', default: 'site/dist/wordpress' },
    version: { type: 'string' },
    nightly: { type: 'boolean', default: false },
    'retain-from': { type: 'string' },
  },
});
const site = new URL(values.url.endsWith('/') ? values.url : `${values.url}/`);
const base = new URL('wordpress/', site);
const out = values.out;
await mkdir(out, { recursive: true });

const [pluginPhp, readmeTxt] = await Promise.all([
  readFile('wordpress/hunch/hunch.php', 'utf8'),
  readFile('wordpress/hunch/readme.txt', 'utf8'),
]);
const version = values.version ?? header(pluginPhp, 'Version');
const publishUpdates = values.nightly && site.protocol === 'https:';
const updateUri = new URL('update.json', base).href;
const versionedZip = `hunch-${version}.zip`;

// The plugin's zip: stamped with --version, and enrolled in Update URI only on production
// nightly builds (ordinary local builds and PR test builds keep `Update URI: false`).
const zipArgs = ['scripts/wordpress.ts', '--out', join(out, 'hunch.zip'), '--version', version];
if (publishUpdates) zipArgs.push('--update-uri', updateUri);
const zip = spawnSync(process.execPath, zipArgs, { stdio: 'inherit' });
if (zip.status !== 0) process.exit(zip.status ?? 1);

if (publishUpdates) {
  await copyFile(join(out, 'hunch.zip'), join(out, versionedZip));
  const retained = values['retain-from']
    ? await retainPreviousArchives(values['retain-from'], out, version, MAX_RETAINED_ARCHIVES - 1)
    : [];
  const archives = [{ version, file: versionedZip }, ...retained];
  await writeFile(join(out, 'archives.json'), `${JSON.stringify({ archives }, null, 2)}\n`);
  const updateInfo = {
    id: updateUri,
    slug: 'hunch',
    version,
    url: header(pluginPhp, 'Plugin URI'),
    package: new URL(versionedZip, base).href,
    tested: header(readmeTxt, 'Tested up to'),
    requires: header(readmeTxt, 'Requires at least'),
    requires_php: header(readmeTxt, 'Requires PHP'),
  };
  await writeFile(join(out, 'update.json'), `${JSON.stringify(updateInfo, null, 2)}\n`);
}

// The demo's articles, with the vectors the plugin would store for them. A post's content is its
// text in one paragraph, so the plugin's input for it (title and plain text in the document
// prompt) is the CLI's for the feed item, and the cached vector is that input's.
const model = transformersProvider({ dtype: 'q8' }).model;
const cache = await EmbeddingCache.open(model, 'demo/hunch-cache');
const items = await loadSource('demo/feed.xml');
const posts = items.map((item) => {
  const content = `<!-- wp:paragraph -->\n<p>${escape(item.text)}</p>\n<!-- /wp:paragraph -->`;
  const input = documentInput(model.documentPrompt, htmlToText(item.title), htmlToText(content));
  const vector = cache.get(cache.key(input));
  if (!vector) {
    throw new Error(`No cached vector for "${item.title}": run npm run demo with the model first`);
  }
  return {
    title: item.title,
    content,
    section: item.section,
    tags: item.tags ?? [],
    date: item.date,
    vector: Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64'),
  };
});
await writeFile(join(out, 'demo.json'), `${JSON.stringify({ posts })}\n`);
await copyFile('wordpress/playground/import.php', join(out, 'import.php'));

const blueprint = {
  $schema: 'https://playground.wordpress.net/blueprint-schema.json',
  meta: {
    title: 'Hunch',
    description: 'Related posts and "for you", ranked in the browser, on a demo site.',
    author: 'swissspidy',
  },
  landingPage: '/',
  preferredVersions: { php: 'latest', wp: 'latest' },
  steps: [
    {
      step: 'installPlugin',
      pluginData: { resource: 'url', url: new URL('hunch.zip', base).href },
    },
    {
      step: 'writeFile',
      path: '/tmp/hunch-demo.json',
      data: { resource: 'url', url: new URL('demo.json', base).href },
    },
    {
      step: 'writeFile',
      path: '/tmp/hunch-import.php',
      data: { resource: 'url', url: new URL('import.php', base).href },
    },
    {
      step: 'runPHP',
      code: "<?php require '/wordpress/wp-load.php'; require '/tmp/hunch-import.php';",
    },
    { step: 'login', username: 'admin', password: 'password' },
  ],
};
await writeFile(join(out, 'blueprint.json'), `${JSON.stringify(blueprint, null, 2)}\n`);

const playground = `https://playground.wordpress.net/?blueprint-url=${encodeURIComponent(new URL('blueprint.json', base).href)}`;
await writeFile(
  join(out, 'playground.html'),
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hunch in WordPress Playground</title>
<meta http-equiv="refresh" content="0; url=${playground}">
<p>Opening <a href="${playground}">Hunch in WordPress Playground</a>…</p>
`,
);
console.error(`${out}: the plugin, a demo of ${posts.length} posts and its Playground blueprint`);

function header(text: string, name: string): string {
  const match = new RegExp(`^(?:\\s*\\*\\s*)?${name}:\\s*(.+)$`, 'm').exec(text);
  if (!match?.[1]) throw new Error(`Missing "${name}:" header`);
  return match[1].trim();
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

interface ArchiveEntry {
  version: string;
  file: string;
}

/**
 * Carries forward previously published version-bound archives (`hunch-<version>.zip`) from the
 * currently live Pages directory so sites holding a cached `update.json` offer do not hit 404
 * after a newer deploy replaces the Pages artifact.
 */
async function retainPreviousArchives(
  retainFrom: string,
  outDir: string,
  currentVersion: string,
  maxPrevious: number,
): Promise<ArchiveEntry[]> {
  const retainBase = new URL(retainFrom.endsWith('/') ? retainFrom : `${retainFrom}/`);
  const isLoopback =
    retainBase.protocol === 'http:' &&
    (retainBase.hostname === '127.0.0.1' ||
      retainBase.hostname === 'localhost' ||
      retainBase.hostname === '[::1]');
  if (retainBase.protocol !== 'https:' && !isLoopback) {
    throw new Error(`Refusing non-HTTPS --retain-from URL "${retainFrom}"`);
  }

  const [archivesJson, updateJson] = await Promise.all([
    fetchJson(new URL('archives.json', retainBase), retainBase.origin),
    fetchJson(new URL('update.json', retainBase), retainBase.origin),
  ]);

  const rawCandidates: ArchiveEntry[] = [];
  if (
    updateJson &&
    typeof updateJson === 'object' &&
    typeof (updateJson as Record<string, unknown>).version === 'string' &&
    typeof (updateJson as Record<string, unknown>).package === 'string'
  ) {
    const liveVersion = ((updateJson as Record<string, unknown>).version as string).trim();
    const livePackage = (updateJson as Record<string, unknown>).package as string;
    try {
      const pkgUrl = new URL(livePackage);
      const file = pkgUrl.pathname.split('/').pop() ?? '';
      if (file === `hunch-${liveVersion}.zip`) {
        rawCandidates.push({ version: liveVersion, file });
      }
    } catch {
      // Ignore malformed live package URL.
    }
  }
  if (
    archivesJson &&
    typeof archivesJson === 'object' &&
    Array.isArray((archivesJson as Record<string, unknown>).archives)
  ) {
    for (const entry of (archivesJson as Record<string, unknown>).archives as unknown[]) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).version === 'string' &&
        typeof (entry as Record<string, unknown>).file === 'string'
      ) {
        rawCandidates.push({
          version: ((entry as Record<string, unknown>).version as string).trim(),
          file: (entry as Record<string, unknown>).file as string,
        });
      }
    }
  }

  const seen = new Set<string>([currentVersion]);
  const kept: ArchiveEntry[] = [];
  for (const candidate of rawCandidates) {
    if (kept.length >= maxPrevious) break;
    if (
      !VERSION_PATTERN.test(candidate.version) ||
      candidate.file !== `hunch-${candidate.version}.zip` ||
      seen.has(candidate.version)
    ) {
      continue;
    }
    seen.add(candidate.version);

    const bytes = await fetchBytesWithRetry(
      new URL(candidate.file, retainBase),
      retainBase.origin,
      15_000,
    );
    if (!bytes) {
      console.error(`warning: skipping retained archive ${candidate.file} (HTTP 404)`);
      continue;
    }
    if (bytes.length === 0 || bytes.length > MAX_ARCHIVE_BYTES) {
      console.error(
        `warning: skipping retained archive ${candidate.file} (unexpected size ${bytes.length})`,
      );
      continue;
    }
    if (!verifyArchiveVersion(bytes, candidate.version)) {
      console.error(
        `warning: skipping retained archive ${candidate.file} (version or integrity check failed)`,
      );
      continue;
    }
    await writeFile(join(outDir, candidate.file), bytes);
    kept.push(candidate);
  }
  return kept;
}

async function fetchBytesWithRetry(
  url: URL,
  expectedOrigin: string,
  timeoutMs: number,
): Promise<Buffer | null> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    let retryable = true;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (new URL(res.url).origin !== expectedOrigin) {
        retryable = false;
        throw new Error(`Unexpected cross-origin redirect for ${url.href}`);
      }
      if (res.status === 404) return null;
      if (!res.ok) {
        retryable = res.status === 408 || res.status === 429 || res.status >= 500;
        throw new Error(`HTTP ${res.status} fetching ${url.href}`);
      }
      const contentLength = Number(res.headers.get('content-length') ?? 0);
      if (contentLength > MAX_ARCHIVE_BYTES) {
        retryable = false;
        throw new Error(`Response too large (${contentLength} bytes) for ${url.href}`);
      }
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastError = err;
      if (!retryable) throw err;
    }
    if (attempt < FETCH_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 250));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function fetchJson(url: URL, expectedOrigin: string): Promise<unknown> {
  const bytes = await fetchBytesWithRetry(url, expectedOrigin, 10_000);
  if (!bytes) return null;
  return JSON.parse(bytes.toString('utf8')) as unknown;
}

function verifyArchiveVersion(zip: Buffer, expectedVersion: string): boolean {
  try {
    const php = readZipEntry(zip, 'hunch/hunch.php');
    if (php === null) return false;
    return (
      header(php, 'Version') === expectedVersion &&
      php.includes(`define( 'HUNCH_VERSION', '${expectedVersion}' );`)
    );
  } catch {
    return false;
  }
}

function readZipEntry(zip: Buffer, target: string): string | null {
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const flags = zip.readUInt16LE(offset + 6);
    if ((flags & 0x08) !== 0) return null; // data descriptors not used by scripts/wordpress.ts
    const method = zip.readUInt16LE(offset + 8);
    const expectedCrc = zip.readUInt32LE(offset + 14);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const uncompressedSize = zip.readUInt32LE(offset + 22);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zip.length) return null;
    const name = zip.subarray(nameStart, nameStart + nameLength).toString('utf8');
    if (name === target) {
      if (uncompressedSize > MAX_ARCHIVE_BYTES) return null;
      const raw = zip.subarray(dataStart, dataEnd);
      const data =
        method === 0
          ? raw
          : method === 8
            ? inflateRawSync(raw, { maxOutputLength: MAX_ARCHIVE_BYTES })
            : null;
      if (!data || data.length !== uncompressedSize || crc32(data) !== expectedCrc) return null;
      return data.toString('utf8');
    }
    offset = dataEnd;
  }
  return null;
}
