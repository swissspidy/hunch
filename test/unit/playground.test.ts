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

function listZipEntries(zip: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    names.push(zip.subarray(offset + 30, offset + 30 + nameLength).toString('utf8'));
    offset += 30 + nameLength + extraLength + compressedSize;
  }
  return names;
}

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
  const zipEntries = listZipEntries(zipBytes);
  for (const asset of [
    'blocks.js',
    'controls.js',
    'editor.js',
    'embed-worker.js',
    'embed.js',
    'hunch.css',
    'hunch.global.js',
    'index.js',
  ]) {
    assert.ok(zipEntries.includes(`hunch/assets/${asset}`), `missing hunch/assets/${asset}`);
  }
  for (const blockFile of [
    'blocks-manifest.php',
    'digest/block.json',
    'for-you/block.json',
    'privacy-controls/block.json',
    'related/block.json',
  ]) {
    assert.ok(
      zipEntries.includes(`hunch/blocks/${blockFile}`),
      `missing hunch/blocks/${blockFile}`,
    );
  }
  assert.ok(!zipEntries.some((name) => name.startsWith('hunch/src/')));
  assert.ok(!zipEntries.includes('hunch/tsconfig.json'));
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
    tested: '7.2',
    requires: '7.2',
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
  const deployPrev = await tempDir();
  const deployA = await tempDir();
  const deployB = await tempDir();
  const deployFallback = await tempDir();
  const deployEmpty = await tempDir();
  const deployOutage = await tempDir();
  const deployZipOutage = await tempDir();
  const verPrev = '0.1.20261214.173000-0000000';
  const verA = '0.1.20261214.180000-aaaaaaa';
  const verB = '0.1.20261214.190000-bbbbbbb';
  const verBad = '0.1.20261214.170000-badbad0';
  const verMissing = '0.1.20261214.160000-4044040';

  await execFile(process.execPath, [
    'scripts/playground.ts',
    '--url',
    'https://example.github.io/hunch',
    '--out',
    deployPrev,
    '--version',
    verPrev,
    '--nightly',
  ]);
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
  const zipPrev = await readFile(join(deployPrev, `hunch-${verPrev}.zip`));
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
            // Older valid archive listed ONLY in archives.json (not update.json).
            { version: verPrev, file: `hunch-${verPrev}.zip` },
            { version: verBad, file: `hunch-${verBad}.zip` },
            { version: verMissing, file: `hunch-${verMissing}.zip` },
            { version: '../escape', file: 'hunch-../escape.zip' },
          ],
        }),
      ),
    ],
    [`/wordpress/hunch-${verA}.zip`, zipA],
    [`/wordpress/hunch-${verPrev}.zip`, zipPrev],
    // Mismatched archive: claims verBad in filename, actually contains verA's bytes.
    [`/wordpress/hunch-${verBad}.zip`, zipA],
    // Fallback path: update.json only (archives.json is 404).
    ['/legacy/update.json', updateA],
    [`/legacy/hunch-${verA}.zip`, zipA],
    // Persistent 503 on a retained ZIP (manifest succeeds, archive fails).
    ['/zip-outage/update.json', updateA],
  ]);

  // Simulate transient 503 on the first attempt for archives.json and verPrev's zip.
  const flakyHits = new Map<string, number>();
  const flakyPaths = new Set(['/wordpress/archives.json', `/wordpress/hunch-${verPrev}.zip`]);

  const server = createServer((req, res) => {
    const path = req.url ?? '';
    if (path.startsWith('/outage/') || path === `/zip-outage/hunch-${verA}.zip`) {
      res.writeHead(503);
      res.end('service unavailable');
      return;
    }
    if (flakyPaths.has(path)) {
      const count = (flakyHits.get(path) ?? 0) + 1;
      flakyHits.set(path, count);
      if (count === 1) {
        res.writeHead(503);
        res.end('transient error');
        return;
      }
    }
    const body = routes.get(path);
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

  // Deploy B recovers from transient 503s, retains valid verA and archives.json-only verPrev,
  // and skips tampered verBad and 404 verMissing.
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

  assert.equal(flakyHits.get('/wordpress/archives.json'), 2);
  assert.equal(flakyHits.get(`/wordpress/hunch-${verPrev}.zip`), 2);

  assert.ok((await readFile(join(deployB, `hunch-${verA}.zip`))).equals(zipA));
  assert.ok((await readFile(join(deployB, `hunch-${verPrev}.zip`))).equals(zipPrev));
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
      { version: verPrev, file: `hunch-${verPrev}.zip` },
    ],
  });

  // Legacy-feed fallback: archives.json returns 404, update.json retains verA cleanly.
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

  // Persistent 503 on manifests or a retained ZIP fails the build instead of dropping archives.
  await assert.rejects(
    execFile(process.execPath, [
      'scripts/playground.ts',
      '--url',
      'https://example.github.io/hunch',
      '--out',
      deployOutage,
      '--version',
      verB,
      '--nightly',
      '--retain-from',
      `http://127.0.0.1:${port}/outage/`,
    ]),
  );
  await assert.rejects(
    execFile(process.execPath, [
      'scripts/playground.ts',
      '--url',
      'https://example.github.io/hunch',
      '--out',
      deployZipOutage,
      '--version',
      verB,
      '--nightly',
      '--retain-from',
      `http://127.0.0.1:${port}/zip-outage/`,
    ]),
  );
});
