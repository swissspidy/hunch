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
 * - `hunch-<version>.zip` and `update.json` (`--nightly` on HTTPS only): the version-bound archive
 *   and WordPress Updates API payload pointing at it;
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
import { EmbeddingCache } from '../src/node/cache.ts';
import { transformersProvider } from '../src/node/providers/transformers.ts';
import { documentInput } from '../src/node/providers/types.ts';
import { loadSource } from '../src/node/sources/index.ts';
import { htmlToText } from '../src/node/text.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:4173/' },
    out: { type: 'string', default: 'site/dist/wordpress' },
    version: { type: 'string' },
    nightly: { type: 'boolean', default: false },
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
