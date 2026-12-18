/**
 * WordPress admin embedding (ADR 0007): `wordpress/hunch/assets/embed.js` runs Transformers.js
 * inside the dedicated Web Worker (`embed-worker.js`) so wp-admin stays responsive, and falls
 * back to the main thread if the worker cannot start.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import { chromium, firefox, webkit, type Browser } from 'playwright-core';
import { bundleWordPress } from '../../scripts/bundle.ts';
import { BROWSER, DESKTOP } from './site.ts';

const ENGINES = { chromium, firefox, webkit };
const DIMS = 8;

let server: Server;
let browser: Browser;
let origin = '';
let failModelOnce = false;

before(async () => {
  await bundleWordPress();
  const [embedJs, workerJs] = await Promise.all([
    readFile('wordpress/hunch/assets/embed.js', 'utf8'),
    readFile('wordpress/hunch/assets/embed-worker.js', 'utf8'),
  ]);
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/page' || path === '/admin/tools/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html>');
    } else if (path === '/assets/embed.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(embedJs);
    } else if (path === '/assets/embed-worker.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(workerJs);
    } else if (path === '/fake-transformers.js') {
      const fail = failModelOnce;
      failModelOnce = false;
      const body = `
        const inWorker = typeof window === 'undefined';
        export const AutoTokenizer = {
          from_pretrained: async (id, options) => {
            ${fail ? "throw new Error('offline');" : ''}
            return (texts) => ({ texts, id, options });
          },
        };
        export const AutoModel = {
          from_pretrained: async (id, options) => async (inputs) => {
            const data = new Float32Array(${DIMS});
            // Slot 0 marks whether inference ran inside a Web Worker (1) or on the main thread (0).
            data[0] = inWorker ? 1 : 0;
            data[1] = inputs.texts[0].length;
            data[2] = options.model_file_name === 'model_no_gather' ? 4 : 8;
            return { sentence_embedding: { dims: [1, ${DIMS}], data } };
          },
        };
      `;
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(body);
    } else {
      res.writeHead(404).end('Not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  browser = await ENGINES[BROWSER].launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function runEmbed(
  workerUrl: string,
  transformersUrl: string,
  file: string | null = null,
  pagePath = '/page',
) {
  const context = await browser.newContext(DESKTOP);
  const page = await context.newPage();
  await page.goto(`${origin}${pagePath}`);
  await page.evaluate(
    ({ workerUrl, transformersUrl, file, dims }) => {
      const win = window as unknown as {
        wp: { apiFetch: () => Promise<never> };
        hunchEmbedConfig: unknown;
      };
      win.wp = { apiFetch: () => Promise.reject(new Error('unused in this test')) };
      win.hunchEmbedConfig = {
        model: {
          id: 'onnx-community/embeddinggemma-300m-ONNX',
          revision: 'abc123',
          dtype: file ? 'q4' : 'q8',
          file,
          nativeDims: dims,
        },
        transformersUrl,
        workerUrl,
      };
    },
    { workerUrl, transformersUrl, file, dims: DIMS },
  );
  await page.addScriptTag({ url: `${origin}/assets/embed.js` });
  return { page, close: () => context.close() };
}

test('wp-admin embed.js runs inference inside the Web Worker', async () => {
  const { page, close } = await runEmbed(
    `${origin}/assets/embed-worker.js`,
    `${origin}/fake-transformers.js`,
    'model_no_gather',
  );
  const result = await page.evaluate(async () => {
    const embed = (
      window as unknown as {
        hunchEmbed: {
          load(): Promise<{ worker?: boolean }>;
          embed(input: string): Promise<Float32Array>;
          encode(v: Float32Array): string;
        };
      }
    ).hunchEmbed;
    const loaded = await embed.load();
    const vec = await embed.embed('hello world');
    return {
      worker: Boolean(loaded.worker),
      isFloat32: vec instanceof Float32Array,
      values: Array.from(vec),
      encodedLength: embed.encode(vec).length,
    };
  });
  assert.equal(result.worker, true);
  assert.equal(result.isFloat32, true);
  assert.equal(result.values[0], 1, 'ran inside the Web Worker, not on window');
  assert.equal(result.values[1], 'hello world'.length);
  assert.equal(result.values[2], 4, 'passed model_file_name through to the worker');
  assert.ok(result.encodedLength > 0);
  await close();
});

test('wp-admin embed.js retries cleanly after a failed worker load', async () => {
  failModelOnce = true;
  const { page, close } = await runEmbed(
    `${origin}/assets/embed-worker.js`,
    // Distinct query string so the browser does not reuse the cached module from the first load.
    `${origin}/fake-transformers.js?retry=1`,
  );
  const firstError = await page.evaluate(async () => {
    const embed = (window as unknown as { hunchEmbed: { load(): Promise<unknown> } }).hunchEmbed;
    try {
      await embed.load();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  assert.match(firstError ?? '', /offline/);
  // Swap to a clean module URL for the retry (simulating network recovery).
  const values = await page.evaluate(async (url) => {
    (
      window as unknown as { hunchEmbedConfig: { transformersUrl: string } }
    ).hunchEmbedConfig.transformersUrl = url;
    const embed = (window as unknown as { hunchEmbed: { embed(s: string): Promise<Float32Array> } })
      .hunchEmbed;
    return Array.from(await embed.embed('ok'));
  }, `${origin}/fake-transformers.js?retry=2`);
  assert.equal(values[0], 1, 'still ran inside the Web Worker on retry');
  assert.equal(values[1], 2);
  await close();
});

test('wp-admin embed.js falls back to the main thread when the worker cannot start', async () => {
  const { page, close } = await runEmbed(
    `${origin}/assets/missing-worker.js`,
    `${origin}/fake-transformers.js`,
  );
  const values = await page.evaluate(async () => {
    const embed = (window as unknown as { hunchEmbed: { embed(s: string): Promise<Float32Array> } })
      .hunchEmbed;
    return Array.from(await embed.embed('fallback'));
  });
  assert.equal(values[0], 0, 'fell back to the main thread');
  assert.equal(values[1], 'fallback'.length);
  assert.equal(values[2], 8);
  await close();
});

test('wp-admin embed.js resolves script-relative transformersUrl against embed.js', async () => {
  // Page is at /admin/tools/page (where ../fake-transformers.js would 404 at /admin/fake-transformers.js),
  // while embed.js is at /assets/embed.js (where ../fake-transformers.js resolves to /fake-transformers.js).
  const { page, close } = await runEmbed(
    `${origin}/assets/embed-worker.js`,
    '../fake-transformers.js',
    null,
    '/admin/tools/page',
  );
  const values = await page.evaluate(async () => {
    const embed = (window as unknown as { hunchEmbed: { embed(s: string): Promise<Float32Array> } })
      .hunchEmbed;
    return Array.from(await embed.embed('relative'));
  });
  assert.equal(values[0], 1, 'ran inside the Web Worker');
  assert.equal(values[1], 'relative'.length);
  await close();
});
