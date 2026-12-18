import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { inputHash } from '../../src/node/cache.ts';
import { hashProvider } from '../../src/node/providers/hash.ts';
import { EMBEDDING_GEMMA } from '../../src/node/providers/transformers.ts';
import { embedJson } from '../../src/node/wordpress.ts';
import { tempDir } from '../helpers.ts';

const exec = promisify(execFile);
const HASH_768 = hashProvider(768);
const HASH_SITE_MODEL = {
  id: HASH_768.model.id,
  revision: HASH_768.model.revision,
  dtype: null,
  file: null,
  nativeDims: 768,
};
const GEMMA_Q8_MODEL = {
  id: EMBEDDING_GEMMA.id,
  revision: EMBEDDING_GEMMA.revision,
  dtype: 'q8',
  file: null,
  nativeDims: EMBEDDING_GEMMA.nativeDims,
};
const GEMMA_Q4_MODEL = {
  id: EMBEDDING_GEMMA.id,
  revision: EMBEDDING_GEMMA.revision,
  dtype: 'q4',
  file: 'model_no_gather',
  nativeDims: EMBEDDING_GEMMA.nativeDims,
};

function makePost(id: number, input: string, model = HASH_768.model, extra: object = {}) {
  return { id, input, hash: inputHash(model, input), ...extra };
}

function decodeVector(base64: string): Float32Array {
  const bytes = Buffer.from(base64, 'base64');
  assert.equal(bytes.length % 4, 0);
  const out = new Float32Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

function runWithStdin(
  args: string[],
  stdin: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/hunch.js', ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
    child.stdin.end(stdin);
  });
}

function runCli(args: string[], env: Record<string, string | undefined> = {}) {
  const merged: NodeJS.ProcessEnv = { ...process.env };
  delete merged.HUNCH_WP_USER;
  delete merged.HUNCH_WP_PASSWORD;
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) merged[key] = value;
  }
  return exec(process.execPath, ['bin/hunch.js', ...args], { env: merged });
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  fn: (origin: string) => Promise<void>,
) {
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error: unknown) => {
      sendJson(res, 500, { message: String(error) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

test('hunch embed reads { model, posts } from stdin and writes little-endian float32 base64', async () => {
  const p1 = makePost(10, 'title: Sourdough | text: Flour, water, salt.');
  const p2 = makePost(11, 'title: Rye | text: Dense loaf.');
  const skippedCurrent = makePost(12, 'title: Current | text: Already done.', HASH_768.model, {
    current: true,
  });
  const skippedDraft = makePost(13, 'title: Draft | text: Not published.', HASH_768.model, {
    indexed: false,
  });
  const payload = JSON.stringify({
    model: HASH_SITE_MODEL,
    posts: [p1, skippedCurrent, skippedDraft, p2],
    cursor: 13,
    done: true,
  });

  const res = await runWithStdin(['embed', '--provider', 'hash', '--native-dims', '768'], payload);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stderr, /post 12: vector is already current, skipped/);
  assert.match(res.stderr, /post 13: not indexed, skipped/);
  assert.match(res.stderr, /embedded 2 posts/);

  const encoded = JSON.parse(res.stdout) as { id: number; hash: string; vector: string }[];
  assert.deepEqual(
    encoded.map((e) => [e.id, e.hash]),
    [
      [10, p1.hash],
      [11, p2.hash],
    ],
  );
  const expected = await HASH_768.embed([p1.input, p2.input]);
  assert.deepEqual(decodeVector(encoded[0]!.vector), expected[0]);
  assert.deepEqual(decodeVector(encoded[1]!.vector), expected[1]);
});

test('hunch embed accepts --input file, single object, and plain array', async () => {
  const dir = await tempDir();
  const post = makePost(42, 'title: Cold brew | text: Steep overnight.');
  const singleFile = join(dir, 'single.json');
  await writeFile(
    singleFile,
    JSON.stringify({ ...post, indexed: true, current: false, model: HASH_SITE_MODEL }),
  );
  const single = await runCli([
    'embed',
    '--input',
    singleFile,
    '--provider',
    'hash',
    '--native-dims',
    '768',
    '--quiet',
  ]);
  assert.equal(single.stderr, '');
  const singleOut = JSON.parse(single.stdout) as { id: number; hash: string; vector: string }[];
  assert.equal(singleOut.length, 1);
  assert.equal(singleOut[0]!.id, 42);
  assert.equal(singleOut[0]!.hash, post.hash);

  const arrayRes = await runWithStdin(
    ['embed', '--input', '-', '--provider', 'hash', '--native-dims', '768'],
    JSON.stringify([post]),
  );
  assert.equal(arrayRes.code, 0, arrayRes.stderr);
  assert.deepEqual(JSON.parse(arrayRes.stdout), singleOut);
});

test('hunch embed skips loading the default transformers provider when nothing needs embedding', async () => {
  const empty = await runWithStdin(
    ['embed'],
    JSON.stringify({ model: GEMMA_Q8_MODEL, posts: [], cursor: 0, done: true }),
  );
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout.trim(), '[]');

  const current = await runWithStdin(
    ['embed'],
    JSON.stringify({
      id: 7,
      input: 'title: Done | text: Body',
      hash: 'a'.repeat(64),
      indexed: true,
      current: true,
      model: GEMMA_Q8_MODEL,
    }),
  );
  assert.equal(current.code, 0, current.stderr);
  assert.equal(current.stdout.trim(), '[]');
});

test('hunch embed rejects empty input, hash mismatches, and unsafe or mismatched models', async () => {
  const empty = await runWithStdin(['embed'], '   ');
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /No JSON input received/);

  // Hash mismatch fails before calling provider.embed() (so no @huggingface/transformers needed).
  const badHash = await runWithStdin(
    ['embed'],
    JSON.stringify({
      model: GEMMA_Q8_MODEL,
      posts: [{ id: 1, input: 'title: A | text: B', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(badHash.code, 1);
  assert.match(badHash.stderr, /post 1: hash does not match/);

  // Unpinned model id/revision refused unless explicitly passed via --model and --revision.
  const otherModel = {
    id: 'someone/other-model',
    revision: 'deadbeef',
    dtype: 'q8',
    file: null,
    nativeDims: 384,
  };
  const unpinned = await runWithStdin(
    ['embed'],
    JSON.stringify({
      model: otherModel,
      posts: [{ id: 1, input: 'hi', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(unpinned.code, 1);
  assert.match(unpinned.stderr, /Refusing to load unpinned model/);

  // Passing matching --model and --revision clears the pin gate (and then reaches the hash check).
  const pinned = await runWithStdin(
    ['embed', '--model', otherModel.id, '--revision', otherModel.revision],
    JSON.stringify({
      model: otherModel,
      posts: [{ id: 1, input: 'hi', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(pinned.code, 1);
  assert.match(pinned.stderr, /post 1: hash does not match/);

  // Path traversal in model file is rejected even when pinned.
  const badFile = await runWithStdin(
    ['embed', '--model', otherModel.id, '--revision', otherModel.revision],
    JSON.stringify({
      model: { ...otherModel, file: '../evil' },
      posts: [{ id: 1, input: 'hi', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(badFile.code, 1);
  assert.match(badFile.stderr, /Invalid model file/);

  // --dtype mismatch and unexpected EmbeddingGemma file are refused.
  const dtypeMismatch = await runWithStdin(
    ['embed', '--dtype', 'q8'],
    JSON.stringify({
      model: GEMMA_Q4_MODEL,
      posts: [{ id: 1, input: 'hi', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(dtypeMismatch.code, 1);
  assert.match(dtypeMismatch.stderr, /does not match --dtype q8/);

  const wrongGemmaFile = await runWithStdin(
    ['embed'],
    JSON.stringify({
      model: { ...GEMMA_Q4_MODEL, file: 'other_file' },
      posts: [{ id: 1, input: 'hi', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(wrongGemmaFile.code, 1);
  assert.match(wrongGemmaFile.stderr, /Unexpected EmbeddingGemma file/);

  const wrongGemmaDims = await runWithStdin(
    ['embed'],
    JSON.stringify({
      model: { ...GEMMA_Q8_MODEL, nativeDims: 512 },
      posts: [{ id: 1, input: 'hi', hash: '0'.repeat(64) }],
    }),
  );
  assert.equal(wrongGemmaDims.code, 1);
  assert.match(wrongGemmaDims.stderr, /Unexpected EmbeddingGemma nativeDims/);
});

test('hunch wp-sync paginates pending posts across empty scan windows, uploads, and regenerates once', async () => {
  const p1 = makePost(1, 'title: One | text: First post');
  const p2 = makePost(250, 'title: Two | text: Second post');
  const expectedAuth = `Basic ${Buffer.from('alice:app pass 1234', 'utf8').toString('base64')}`;
  const calls: string[] = [];
  const uploaded = new Map<number, { hash: string; vector: string }>();

  await withServer(
    async (req, res) => {
      assert.equal(req.headers.authorization, expectedAuth);
      const url = new URL(req.url!, 'http://127.0.0.1');
      calls.push(`${req.method} ${url.pathname}${url.search}`);

      if (req.method === 'GET' && url.pathname === '/wp-json/hunch/v1/status') {
        return sendJson(res, 200, {
          total: 250,
          embedded: 248,
          missing: 2,
          stale: 0,
          model: HASH_SITE_MODEL,
          state: {},
        });
      }
      if (req.method === 'GET' && url.pathname === '/wp-json/hunch/v1/pending') {
        const after = Number(url.searchParams.get('after'));
        if (after === 0) {
          return sendJson(res, 200, {
            model: HASH_SITE_MODEL,
            posts: [p1],
            cursor: 1,
            done: false,
            scanned: 1,
          });
        }
        if (after === 1) {
          // Empty scan window of 200 already-current posts.
          return sendJson(res, 200, {
            model: HASH_SITE_MODEL,
            posts: [],
            cursor: 201,
            done: false,
            scanned: 200,
          });
        }
        return sendJson(res, 200, {
          model: HASH_SITE_MODEL,
          posts: [p2],
          cursor: 250,
          done: true,
          scanned: 49,
        });
      }
      const match = /^\/wp-json\/hunch\/v1\/posts\/(\d+)\/vector$/.exec(url.pathname);
      if (req.method === 'PUT' && match) {
        const id = Number(match[1]);
        uploaded.set(id, (await readBody(req)) as { hash: string; vector: string });
        return sendJson(res, 200, { id, stored: true });
      }
      if (req.method === 'POST' && url.pathname === '/wp-json/hunch/v1/regenerate') {
        return sendJson(res, 200, { version: 'abc123', count: 250, pending: 0, stale: 0 });
      }
      return sendJson(res, 404, { message: 'not found' });
    },
    async (origin) => {
      const res = await runCli(
        [
          'wp-sync',
          '--site',
          origin,
          '--batch-size',
          '1',
          '--provider',
          'hash',
          '--native-dims',
          '768',
        ],
        { HUNCH_WP_USER: 'alice', HUNCH_WP_PASSWORD: 'app pass 1234' },
      );
      assert.match(res.stderr, /2 embedded; index has 250 posts, version abc123/);
    },
  );

  assert.deepEqual(calls, [
    'GET /wp-json/hunch/v1/status',
    'GET /wp-json/hunch/v1/pending?after=0&limit=1',
    'PUT /wp-json/hunch/v1/posts/1/vector',
    'GET /wp-json/hunch/v1/pending?after=1&limit=1',
    'GET /wp-json/hunch/v1/pending?after=201&limit=1',
    'PUT /wp-json/hunch/v1/posts/250/vector',
    'POST /wp-json/hunch/v1/regenerate',
  ]);
  const [v1, v2] = await HASH_768.embed([p1.input, p2.input]);
  assert.deepEqual(decodeVector(uploaded.get(1)!.vector), v1);
  assert.deepEqual(decodeVector(uploaded.get(250)!.vector), v2);
});

test('hunch wp-sync with nothing pending skips embedding and regeneration', async () => {
  const calls: string[] = [];
  await withServer(
    (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');
      calls.push(`${req.method} ${url.pathname}`);
      if (url.pathname === '/wp-json/hunch/v1/status') {
        return sendJson(res, 200, {
          total: 5,
          embedded: 5,
          missing: 0,
          stale: 0,
          staleReconciled: true,
          needsRegenerate: false,
          model: GEMMA_Q8_MODEL,
          state: { version: 'v1', count: 5 },
        });
      }
      if (url.pathname === '/wp-json/hunch/v1/pending') {
        return sendJson(res, 200, {
          model: GEMMA_Q8_MODEL,
          posts: [],
          cursor: 5,
          done: true,
          scanned: 5,
        });
      }
      return sendJson(res, 500, { message: 'unexpected call' });
    },
    async (origin) => {
      // Uses default transformers provider: succeeds without @huggingface/transformers.
      const res = await runCli(['wp-sync', '--site', origin, '--user', 'alice'], {
        HUNCH_WP_PASSWORD: 'secret',
      });
      assert.match(res.stderr, /0 embedded$/m);
    },
  );
  assert.deepEqual(calls, ['GET /wp-json/hunch/v1/status', 'GET /wp-json/hunch/v1/pending']);
});

test('hunch wp-sync --post deduplicates IDs, skips current/unindexed, and respects --no-regenerate', async () => {
  const p5 = makePost(5, 'title: Five | text: Embed me');
  const calls: string[] = [];
  await withServer(
    async (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');
      calls.push(`${req.method} ${url.pathname}`);
      if (url.pathname === '/blog/wp-json/hunch/v1/posts/5/input') {
        return sendJson(res, 200, {
          ...p5,
          indexed: true,
          current: false,
          model: HASH_SITE_MODEL,
        });
      }
      if (url.pathname === '/blog/wp-json/hunch/v1/posts/6/input') {
        return sendJson(res, 200, {
          ...makePost(6, 'title: Six | text: Done'),
          indexed: true,
          current: true,
          model: HASH_SITE_MODEL,
        });
      }
      if (url.pathname === '/blog/wp-json/hunch/v1/posts/7/input') {
        return sendJson(res, 200, {
          ...makePost(7, 'title: Seven | text: Draft'),
          indexed: false,
          current: false,
          model: HASH_SITE_MODEL,
        });
      }
      if (req.method === 'PUT' && url.pathname === '/blog/wp-json/hunch/v1/posts/5/vector') {
        await readBody(req);
        return sendJson(res, 200, { id: 5, stored: true });
      }
      return sendJson(res, 500, { message: `unexpected ${req.method} ${url.pathname}` });
    },
    async (origin) => {
      const res = await runCli(
        [
          'wp-sync',
          '--site',
          `${origin}/blog`,
          '--post',
          '5',
          '--post',
          '6',
          '--post',
          '5',
          '--post',
          '7',
          '--no-regenerate',
          '--provider',
          'hash',
          '--native-dims',
          '768',
        ],
        { HUNCH_WP_USER: 'editor', HUNCH_WP_PASSWORD: 'secret' },
      );
      assert.match(res.stderr, /1 embedded, 2 skipped; regeneration scheduled via WP-Cron/);
    },
  );
  assert.deepEqual(calls, [
    'GET /blog/wp-json/hunch/v1/posts/5/input',
    'GET /blog/wp-json/hunch/v1/posts/6/input',
    'GET /blog/wp-json/hunch/v1/posts/7/input',
    'PUT /blog/wp-json/hunch/v1/posts/5/vector',
  ]);
});

test('hunch wp-sync handles 409 stale post, 403 regenerate, and 409 busy regenerate', async () => {
  const p1 = makePost(1, 'title: One | text: Stale');
  const p2 = makePost(2, 'title: Two | text: Fresh');
  let regenStatus = 200;
  let regenerated = 0;

  await withServer(
    async (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');
      if (url.pathname === '/wp-json/hunch/v1/posts/1/input') {
        return sendJson(res, 200, { ...p1, indexed: true, current: false, model: HASH_SITE_MODEL });
      }
      if (url.pathname === '/wp-json/hunch/v1/posts/2/input') {
        return sendJson(res, 200, { ...p2, indexed: true, current: false, model: HASH_SITE_MODEL });
      }
      if (url.pathname === '/wp-json/hunch/v1/posts/1/vector') {
        await readBody(req);
        return sendJson(res, 409, { code: 'hunch_stale_input', message: 'Changed.' });
      }
      if (url.pathname === '/wp-json/hunch/v1/posts/2/vector') {
        await readBody(req);
        return sendJson(res, 200, { id: 2, stored: true });
      }
      if (url.pathname === '/wp-json/hunch/v1/regenerate') {
        regenerated++;
        if (regenStatus === 403) return sendJson(res, 403, { message: 'Forbidden' });
        if (regenStatus === 409) return sendJson(res, 409, { code: 'hunch_busy' });
        return sendJson(res, 200, { count: 1, version: 'v1' });
      }
      return sendJson(res, 404, {});
    },
    async (origin) => {
      const env = { HUNCH_WP_USER: 'alice', HUNCH_WP_PASSWORD: 'secret' };
      const base = ['wp-sync', '--site', origin, '--provider', 'hash', '--native-dims', '768'];

      // 409 stale on post 1 still stores post 2, regenerates, and exits non-zero.
      await assert.rejects(
        runCli([...base, '--post', '1', '--post', '2'], env),
        (e: { code: number; stderr: string }) => {
          assert.equal(e.code, 1);
          assert.match(e.stderr, /1 embedded, 1 stale; index has 1 posts, version v1/);
          assert.match(e.stderr, /1 post changed while embedding/);
          return true;
        },
      );
      assert.equal(regenerated, 1);

      // 403 on regenerate advises --no-regenerate.
      regenStatus = 403;
      await assert.rejects(
        runCli([...base, '--post', '2'], env),
        (e: { code: number; stderr: string }) => {
          assert.equal(e.code, 1);
          assert.match(e.stderr, /--no-regenerate/);
          return true;
        },
      );

      // 409 busy on regenerate succeeds and notes the scheduled follow-up.
      regenStatus = 409;
      const busy = await runCli([...base, '--post', '2'], env);
      assert.match(busy.stderr, /regeneration already running, another run is scheduled/);
    },
  );
});

test('hunch wp-sync validates --site, credentials, redirects, cursor, and model', async () => {
  const env = { HUNCH_WP_USER: 'alice', HUNCH_WP_PASSWORD: 'secret' };

  await assert.rejects(
    runCli(['wp-sync', '--site', 'http://example.com'], env),
    /non-HTTPS --site/,
  );
  await assert.rejects(
    runCli(['wp-sync', '--site', 'https://alice:secret@example.com'], env),
    /Do not put credentials in --site/,
  );
  await assert.rejects(
    runCli(['wp-sync', '--site', 'https://example.com?a=1'], env),
    /without a query string/,
  );
  await assert.rejects(
    runCli(['wp-sync', '--site', 'https://example.com/blog?'], env),
    /without a query string/,
  );
  await assert.rejects(
    runCli(['wp-sync', '--site', 'https://example.com/blog#'], env),
    /without a query string/,
  );
  await assert.rejects(
    runCli(['wp-sync', '--site', 'https://example.com'], { HUNCH_WP_USER: 'alice' }),
    /HUNCH_WP_PASSWORD/,
  );
  await assert.rejects(
    runCli(['wp-sync', '--site', 'https://example.com', '--user', 'a:b'], env),
    /cannot contain ":"/,
  );

  let mode:
    | 'redirect'
    | 'empty-200'
    | 'stuck-cursor'
    | 'missing-done'
    | 'model-mismatch'
    | 'unpinned' = 'redirect';
  await withServer(
    (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');
      if (mode === 'redirect') {
        res.writeHead(301, { Location: 'https://other.example/wp-json/hunch/v1/status' });
        res.end();
        return;
      }
      if (mode === 'empty-200') {
        res.writeHead(200);
        res.end();
        return;
      }
      if (url.pathname === '/wp-json/hunch/v1/status') {
        const model =
          mode === 'unpinned'
            ? { id: 'evil/model', revision: 'main', dtype: 'q8', file: null, nativeDims: 768 }
            : mode === 'model-mismatch'
              ? GEMMA_Q8_MODEL
              : HASH_SITE_MODEL;
        return sendJson(res, 200, { model });
      }
      if (mode === 'stuck-cursor') {
        return sendJson(res, 200, { posts: [], cursor: 0, done: false });
      }
      if (mode === 'missing-done') {
        return sendJson(res, 200, { posts: [], cursor: 1 });
      }
      return sendJson(res, 200, {
        posts: [makePost(1, 'title: One | text: Body')],
        cursor: 1,
        done: true,
      });
    },
    async (origin) => {
      await assert.rejects(runCli(['wp-sync', '--site', origin], env), /Refusing redirect/);

      mode = 'empty-200';
      await assert.rejects(
        runCli(['wp-sync', '--site', origin], env),
        /did not return a valid JSON object/,
      );

      mode = 'stuck-cursor';
      await assert.rejects(runCli(['wp-sync', '--site', origin], env), /did not advance cursor/);

      mode = 'missing-done';
      await assert.rejects(runCli(['wp-sync', '--site', origin], env), /unexpected payload/);

      mode = 'model-mismatch';
      await assert.rejects(
        runCli(['wp-sync', '--site', origin, '--provider', 'hash', '--native-dims', '768'], env),
        /does not match provider/,
      );

      mode = 'unpinned';
      await assert.rejects(
        runCli(['wp-sync', '--site', origin], env),
        /Refusing to load unpinned model/,
      );
    },
  );
});

test('hunch wp-sync retries publication when nothing is pending but regeneration is needed', async () => {
  const env = { HUNCH_WP_USER: 'alice', HUNCH_WP_PASSWORD: 'secret' };
  let statusPayload: Record<string, unknown> = {
    total: 2,
    embedded: 2,
    missing: 0,
    stale: 0,
    staleReconciled: true,
    needsRegenerate: true,
    model: GEMMA_Q8_MODEL,
    state: { version: 'v1', count: 2, error: 'disk full' },
  };
  let statusCode = 200;
  const calls: string[] = [];

  await withServer(
    (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');
      calls.push(`${req.method} ${url.pathname}`);
      if (url.pathname === '/wp-json/hunch/v1/status') {
        if (statusCode === 403) {
          return sendJson(res, 403, { code: 'rest_forbidden', message: 'Forbidden' });
        }
        return sendJson(res, 200, statusPayload);
      }
      if (url.pathname === '/wp-json/hunch/v1/pending') {
        return sendJson(res, 200, {
          model: GEMMA_Q8_MODEL,
          posts: [],
          cursor: 2,
          done: true,
          scanned: 2,
        });
      }
      if (url.pathname === '/wp-json/hunch/v1/posts/2/input') {
        return sendJson(res, 200, {
          ...makePost(2, 'title: Two | text: Stored'),
          indexed: true,
          current: true,
          model: GEMMA_Q8_MODEL,
        });
      }
      if (req.method === 'POST' && url.pathname === '/wp-json/hunch/v1/regenerate') {
        return sendJson(res, 200, { version: 'v2', count: 2, pending: 0, stale: 0 });
      }
      return sendJson(res, 500, { message: `unexpected ${req.method} ${url.pathname}` });
    },
    async (origin) => {
      // Full sync retries failed rebuild without loading the model.
      const full = await runCli(['wp-sync', '--site', origin], env);
      assert.match(full.stderr, /0 embedded; index has 2 posts, version v2/);
      assert.deepEqual(calls, [
        'GET /wp-json/hunch/v1/status',
        'GET /wp-json/hunch/v1/pending',
        'POST /wp-json/hunch/v1/regenerate',
      ]);

      // Older status payload without needsRegenerate still retries on state.error or missing version.
      calls.length = 0;
      statusPayload = {
        total: 2,
        embedded: 2,
        model: GEMMA_Q8_MODEL,
        state: {},
      };
      const legacy = await runCli(['wp-sync', '--site', origin], env);
      assert.match(legacy.stderr, /0 embedded; index has 2 posts, version v2/);
      assert.ok(calls.includes('POST /wp-json/hunch/v1/regenerate'));

      // --post rerun where the vector is already current checks status and retries publication.
      calls.length = 0;
      statusPayload = {
        total: 2,
        embedded: 2,
        needsRegenerate: true,
        model: GEMMA_Q8_MODEL,
        state: { version: 'v1', count: 2, error: 'disk full' },
      };
      const single = await runCli(['wp-sync', '--site', origin, '--post', '2'], env);
      assert.match(single.stderr, /0 embedded, 1 skipped; index has 2 posts, version v2/);
      assert.deepEqual(calls, [
        'GET /wp-json/hunch/v1/posts/2/input',
        'GET /wp-json/hunch/v1/status',
        'POST /wp-json/hunch/v1/regenerate',
      ]);

      // --post rerun on a cleanly published index skips POST regenerate.
      calls.length = 0;
      statusPayload = {
        total: 2,
        embedded: 2,
        needsRegenerate: false,
        model: GEMMA_Q8_MODEL,
        state: { version: 'v2', count: 2 },
      };
      const clean = await runCli(['wp-sync', '--site', origin, '--post', '2'], env);
      assert.match(clean.stderr, /0 embedded, 1 skipped$/m);
      assert.deepEqual(calls, [
        'GET /wp-json/hunch/v1/posts/2/input',
        'GET /wp-json/hunch/v1/status',
      ]);

      // --post rerun without manage_options tells the caller to pass --no-regenerate.
      statusCode = 403;
      await assert.rejects(
        runCli(['wp-sync', '--site', origin, '--post', '2'], env),
        /--no-regenerate/,
      );

      // --no-regenerate never calls status or regenerate on --post.
      calls.length = 0;
      await runCli(['wp-sync', '--site', origin, '--post', '2', '--no-regenerate'], env);
      assert.deepEqual(calls, ['GET /wp-json/hunch/v1/posts/2/input']);
    },
  );
});

test('hunch wp-sync falls back to ?rest_route= on plain-permalink sites', async () => {
  const env = { HUNCH_WP_USER: 'alice', HUNCH_WP_PASSWORD: 'secret' };
  const p1 = makePost(1, 'title: Plain | text: Permalinks');
  let mode: 'plain' | 'rest-404' | 'non-wp' | 'redirect-fallback' = 'plain';
  const calls: string[] = [];

  await withServer(
    async (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');
      calls.push(`${req.method} ${url.pathname}${url.search}`);

      if (url.pathname.startsWith('/blog/wp-json/')) {
        if (mode === 'rest-404') {
          return sendJson(res, 404, { code: 'rest_no_route', message: 'No route was found.' });
        }
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<h1>Not Found</h1>');
        return;
      }

      if (mode === 'non-wp') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Home</body></html>');
        return;
      }
      if (mode === 'redirect-fallback') {
        res.writeHead(302, { Location: 'https://other.example/' });
        res.end();
        return;
      }

      const route = url.searchParams.get('rest_route');
      if (req.method === 'GET' && route === '/hunch/v1/status') {
        return sendJson(res, 200, {
          total: 1,
          embedded: 0,
          missing: 1,
          stale: 0,
          needsRegenerate: false,
          model: HASH_SITE_MODEL,
          state: {},
        });
      }
      if (req.method === 'GET' && route === '/hunch/v1/pending') {
        assert.equal(url.searchParams.get('after'), '0');
        assert.equal(url.searchParams.get('limit'), '8');
        return sendJson(res, 200, {
          model: HASH_SITE_MODEL,
          posts: [p1],
          cursor: 1,
          done: true,
          scanned: 1,
        });
      }
      if (req.method === 'PUT' && route === '/hunch/v1/posts/1/vector') {
        await readBody(req);
        return sendJson(res, 200, { id: 1, stored: true });
      }
      if (req.method === 'POST' && route === '/hunch/v1/regenerate') {
        return sendJson(res, 200, { version: 'plain1', count: 1, pending: 0, stale: 0 });
      }
      return sendJson(res, 404, { message: 'not found' });
    },
    async (origin) => {
      const site = `${origin}/blog`;
      const res = await runCli(
        ['wp-sync', '--site', site, '--provider', 'hash', '--native-dims', '768'],
        env,
      );
      assert.match(res.stderr, /1 embedded; index has 1 posts, version plain1/);
      assert.deepEqual(calls, [
        'GET /blog/wp-json/hunch/v1/status',
        'GET /blog/?rest_route=/hunch/v1/status',
        'GET /blog/?rest_route=/hunch/v1/pending&after=0&limit=8',
        'PUT /blog/?rest_route=/hunch/v1/posts/1/vector',
        'POST /blog/?rest_route=/hunch/v1/regenerate',
      ]);

      // A real WP REST 404 (e.g. plugin inactive) does not retry with ?rest_route=.
      calls.length = 0;
      mode = 'rest-404';
      await assert.rejects(runCli(['wp-sync', '--site', site], env), /No route was found/);
      assert.deepEqual(calls, ['GET /blog/wp-json/hunch/v1/status']);

      // A non-WordPress HTML 200 on ?rest_route= is ignored and the original 404 is reported.
      calls.length = 0;
      mode = 'non-wp';
      await assert.rejects(runCli(['wp-sync', '--site', site], env), /returned HTTP 404/);

      // Redirects on the fallback URL are still refused.
      mode = 'redirect-fallback';
      await assert.rejects(runCli(['wp-sync', '--site', site], env), /Refusing redirect/);
    },
  );
});

test('embedJson rejects vectors with non-finite components (NaN or Infinity)', async () => {
  const post = makePost(42, 'title: Test | text: Body');
  const raw = JSON.stringify([post]);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      embedJson(raw, {
        provider: 'hash',
        overrides: {},
        log: () => {},
        resolveProvider: () =>
          Promise.resolve({
            model: HASH_768.model,
            embed: () => {
              const v = new Float32Array(HASH_768.model.nativeDims);
              v[0] = bad;
              return Promise.resolve([v]);
            },
          }),
      }),
      /non-finite component for post 42/,
    );
  }
});
