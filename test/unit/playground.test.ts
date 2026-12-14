// scripts/playground.ts: the plugin's nightly zip, update.json, and Playground demo for Pages.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { tempDir } from '../helpers.ts';

function readZipEntry(zip: Buffer, target: string): string {
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const dataStart = offset + 30 + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (name === target) return inflateRawSync(zip.subarray(dataStart, dataEnd)).toString('utf8');
    offset = dataEnd;
  }
  throw new Error(`Missing zip entry ${target}`);
}

test('the Playground demo: 32 posts, nightly zip, update.json, and blueprint for the site URL', async () => {
  const out = await tempDir();
  const originalPhp = await readFile('wordpress/hunch/hunch.php', 'utf8');
  const nightly = '0.1.20261214.183502-abc1234';
  const run = spawnSync(
    process.execPath,
    [
      'scripts/playground.ts',
      '--url',
      'https://example.github.io/hunch',
      '--out',
      out,
      '--version',
      nightly,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.ok((await stat(join(out, 'hunch.zip'))).size > 10_000);
  // Stamping the zip leaves the source file in the working tree untouched.
  assert.equal(await readFile('wordpress/hunch/hunch.php', 'utf8'), originalPhp);

  const zippedPhp = readZipEntry(await readFile(join(out, 'hunch.zip')), 'hunch/hunch.php');
  assert.match(zippedPhp, new RegExp(`\\* Version:\\s+${nightly.replace(/[.+]/g, '\\$&')}$`, 'm'));
  assert.ok(zippedPhp.includes(`define( 'HUNCH_VERSION', '${nightly}' );`));
  assert.ok(
    zippedPhp.includes('Update URI:        https://example.github.io/hunch/wordpress/update.json'),
  );
  assert.ok(
    zippedPhp.includes(
      "define( 'HUNCH_UPDATE_URI', 'https://example.github.io/hunch/wordpress/update.json' );",
    ),
  );

  const update = JSON.parse(await readFile(join(out, 'update.json'), 'utf8'));
  assert.deepEqual(update, {
    id: 'https://example.github.io/hunch/wordpress/update.json',
    slug: 'hunch',
    version: nightly,
    url: 'https://github.com/swissspidy/hunch',
    package: 'https://example.github.io/hunch/wordpress/hunch.zip',
    tested: '7.1',
    requires: '6.5',
    requires_php: '7.4',
    autoupdate: true,
  });

  assert.equal(
    await readFile(join(out, 'import.php'), 'utf8'),
    await readFile('wordpress/playground/import.php', 'utf8'),
  );

  const { posts } = JSON.parse(await readFile(join(out, 'demo.json'), 'utf8'));
  assert.equal(posts.length, 32);
  for (const post of posts) {
    // EmbeddingGemma's 768 float32 components, as the plugin stores them.
    assert.equal(Buffer.from(post.vector, 'base64').length, 768 * 4, post.title);
    assert.match(post.content, /^<!-- wp:paragraph -->\n<p>[^<]+<\/p>\n<!-- \/wp:paragraph -->$/);
    assert.ok(post.section && post.date, post.title);
  }

  const blueprint = JSON.parse(await readFile(join(out, 'blueprint.json'), 'utf8'));
  const urls = blueprint.steps.flatMap(
    (step: { pluginData?: { url?: string }; data?: { url?: string } }) =>
      [step.pluginData?.url, step.data?.url].filter(Boolean),
  );
  assert.deepEqual(urls, [
    'https://example.github.io/hunch/wordpress/hunch.zip',
    'https://example.github.io/hunch/wordpress/demo.json',
    'https://example.github.io/hunch/wordpress/import.php',
  ]);
  const page = await readFile(join(out, 'playground.html'), 'utf8');
  assert.ok(
    page.includes(
      `https://playground.wordpress.net/?blueprint-url=${encodeURIComponent('https://example.github.io/hunch/wordpress/blueprint.json')}`,
    ),
  );
});
