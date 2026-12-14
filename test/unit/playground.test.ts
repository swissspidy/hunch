// scripts/playground.ts: the plugin's nightly zip, update.json, and Playground demo for Pages.
import assert from 'node:assert/strict';
import { execFile as execFileCb, spawnSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { tempDir } from '../helpers.ts';

const execFile = promisify(execFileCb);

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
      '--nightly',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
  const zipBytes = await readFile(join(out, 'hunch.zip'));
  assert.ok(zipBytes.length > 10_000);
  // Stamping the zip leaves the source file in the working tree untouched.
  assert.equal(await readFile('wordpress/hunch/hunch.php', 'utf8'), originalPhp);

  // Version-bound archive matches hunch.zip byte for byte.
  const versionedName = `hunch-${nightly}.zip`;
  const versionedBytes = await readFile(join(out, versionedName));
  assert.ok(versionedBytes.equals(zipBytes));

  const zippedPhp = readZipEntry(zipBytes, 'hunch/hunch.php');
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
    package: `https://example.github.io/hunch/wordpress/${versionedName}`,
    tested: '7.1',
    requires: '6.5',
    requires_php: '7.4',
  });

  const archives = JSON.parse(await readFile(join(out, 'archives.json'), 'utf8'));
  assert.deepEqual(archives, {
    archives: [{ version: nightly, file: versionedName }],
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

test('non-nightly builds (PR artifacts and ordinary zips) stay opted out of the nightly update feed', async () => {
  const out = await tempDir();
  const prVersion = '0.1.20261214.183502-pr12345';
  const run = spawnSync(
    process.execPath,
    [
      'scripts/playground.ts',
      '--url',
      'https://example.github.io/hunch',
      '--out',
      out,
      '--version',
      prVersion,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
  const zippedPhp = readZipEntry(await readFile(join(out, 'hunch.zip')), 'hunch/hunch.php');
  assert.ok(zippedPhp.includes(`define( 'HUNCH_VERSION', '${prVersion}' );`));
  assert.ok(zippedPhp.includes('Update URI:        false'));
  assert.ok(zippedPhp.includes("define( 'HUNCH_UPDATE_URI', '' );"));
  await assert.rejects(stat(join(out, 'update.json')));
  await assert.rejects(stat(join(out, 'archives.json')));
  await assert.rejects(stat(join(out, `hunch-${prVersion}.zip`)));

  // scripts/wordpress.ts rejects docblock comment terminators and keeps $& literal.
  const bad = spawnSync(
    process.execPath,
    [
      'scripts/wordpress.ts',
      '--out',
      join(out, 'bad.zip'),
      '--update-uri',
      'https://example.test/a*/update.json',
    ],
    { encoding: 'utf8' },
  );
  assert.notEqual(bad.status, 0);

  const dollarUri = 'https://example.test/$&/update.json';
  const literal = spawnSync(
    process.execPath,
    ['scripts/wordpress.ts', '--out', join(out, 'literal.zip'), '--update-uri', dollarUri],
    { encoding: 'utf8' },
  );
  assert.equal(literal.status, 0, literal.stderr);
  const literalPhp = readZipEntry(await readFile(join(out, 'literal.zip')), 'hunch/hunch.php');
  assert.ok(literalPhp.includes(`Update URI:        ${dollarUri}`));
  assert.ok(literalPhp.includes(`define( 'HUNCH_UPDATE_URI', '${dollarUri}' );`));
});

test('nightly builds retain verified previous versioned archives across deployments', async (t) => {
  const deployA = await tempDir();
  const deployB = await tempDir();
  const deployFallback = await tempDir();
  const deployEmpty = await tempDir();
  const verA = '0.1.20261214.180000-aaaaaaa';
  const verB = '0.1.20261214.190000-bbbbbbb';
  const verBad = '0.1.20261214.170000-badbad0';
  const verMissing = '0.1.20261214.160000-4044040';

  await execFile(process.execPath, [
    'scripts/playground.ts',
    '--url',
    'https://example.github.io/hunch',
    '--out',
    deployA,
    '--version',
    verA,
    '--nightly',
  ]);
  const zipA = await readFile(join(deployA, `hunch-${verA}.zip`));
  const updateA = await readFile(join(deployA, 'update.json'));

  const routes = new Map<string, Buffer>([
    ['/wordpress/update.json', updateA],
    [
      '/wordpress/archives.json',
      Buffer.from(
        JSON.stringify({
          archives: [
            { version: verA, file: `hunch-${verA}.zip` },
            { version: verBad, file: `hunch-${verBad}.zip` },
            { version: verMissing, file: `hunch-${verMissing}.zip` },
            { version: '../escape', file: 'hunch-../escape.zip' },
          ],
        }),
      ),
    ],
    [`/wordpress/hunch-${verA}.zip`, zipA],
    // Mismatched archive: claims verBad in filename, actually contains verA's bytes.
    [`/wordpress/hunch-${verBad}.zip`, zipA],
    // Fallback path: update.json only (no archives.json yet).
    ['/legacy/update.json', updateA],
    [`/legacy/hunch-${verA}.zip`, zipA],
  ]);

  const server = createServer((req, res) => {
    const body = routes.get(req.url ?? '');
    if (!body) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200);
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;

  // Deploy B retains valid verA, skips tampered verBad and missing verMissing.
  await execFile(process.execPath, [
    'scripts/playground.ts',
    '--url',
    'https://example.github.io/hunch',
    '--out',
    deployB,
    '--version',
    verB,
    '--nightly',
    '--retain-from',
    `http://127.0.0.1:${port}/wordpress/`,
  ]);

  const retainedA = await readFile(join(deployB, `hunch-${verA}.zip`));
  assert.ok(retainedA.equals(zipA));
  await assert.rejects(stat(join(deployB, `hunch-${verBad}.zip`)));
  await assert.rejects(stat(join(deployB, `hunch-${verMissing}.zip`)));

  const updateB = JSON.parse(await readFile(join(deployB, 'update.json'), 'utf8'));
  assert.equal(updateB.version, verB);
  assert.equal(updateB.package, `https://example.github.io/hunch/wordpress/hunch-${verB}.zip`);

  const archivesB = JSON.parse(await readFile(join(deployB, 'archives.json'), 'utf8'));
  assert.deepEqual(archivesB, {
    archives: [
      { version: verB, file: `hunch-${verB}.zip` },
      { version: verA, file: `hunch-${verA}.zip` },
    ],
  });

  // Fallback case: remote serves update.json without archives.json yet.
  await execFile(process.execPath, [
    'scripts/playground.ts',
    '--url',
    'https://example.github.io/hunch',
    '--out',
    deployFallback,
    '--version',
    verB,
    '--nightly',
    '--retain-from',
    `http://127.0.0.1:${port}/legacy/`,
  ]);
  assert.ok((await readFile(join(deployFallback, `hunch-${verA}.zip`))).equals(zipA));
  assert.deepEqual(JSON.parse(await readFile(join(deployFallback, 'archives.json'), 'utf8')), {
    archives: [
      { version: verB, file: `hunch-${verB}.zip` },
      { version: verA, file: `hunch-${verA}.zip` },
    ],
  });

  // First-deploy case: remote has neither archives.json nor update.json (404), build still succeeds.
  await execFile(process.execPath, [
    'scripts/playground.ts',
    '--url',
    'https://example.github.io/hunch',
    '--out',
    deployEmpty,
    '--version',
    verB,
    '--nightly',
    '--retain-from',
    `http://127.0.0.1:${port}/empty/`,
  ]);
  assert.deepEqual(JSON.parse(await readFile(join(deployEmpty, 'archives.json'), 'utf8')), {
    archives: [{ version: verB, file: `hunch-${verB}.zip` }],
  });
});
