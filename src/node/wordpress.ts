/**
 * Headless embedding for the WordPress plugin: `hunch embed` (JSON in, base64 float32 vectors out,
 * for piping with `wp hunch`) and `hunch wp-sync` (over the plugin's `hunch/v1` REST API).
 *
 * WordPress post meta is the cache here, so neither command touches `.hunch-cache/` (whose
 * `save()` prunes entries absent from a single run).
 */

import type { ModelInfo } from '../format/manifest.ts';
import { inputHash } from './cache.ts';
import { EMBEDDING_GEMMA, transformersProvider } from './providers/transformers.ts';
import type { EmbeddingProvider } from './providers/types.ts';

const HASH_RE = /^[0-9a-f]{64}$/;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]+$/;
const GEMMA_DTYPES = new Set(['q8', 'q4', 'fp32']);
const REQUEST_TIMEOUT_MS = 30_000;

interface ProviderOverrides {
  model?: string;
  revision?: string;
  dtype?: string;
  nativeDims?: number;
}

type ResolveProvider = (name: string, options: ProviderOverrides) => Promise<EmbeddingProvider>;

interface SiteModel {
  id: string;
  revision: string;
  dtype?: string;
  file?: string;
  nativeDims: number;
}

interface PendingPost {
  id: number;
  input: string;
  hash: string;
  indexed?: boolean;
  current?: boolean;
  model?: SiteModel;
}

interface EncodedVector {
  id: number;
  hash: string;
  vector: string;
}

interface EmbedJsonOptions {
  provider: string;
  overrides: ProviderOverrides;
  resolveProvider: ResolveProvider;
  log: (message: string) => void;
}

interface WpSyncOptions extends EmbedJsonOptions {
  site: string;
  user: string;
  password: string;
  postIds: number[];
  batchSize: number;
  regenerate: boolean;
}

/** Encodes a vector as little-endian float32 base64, matching `Hunch_Catalog::check_vector()`. */
function encodeVector(vector: Float32Array): string {
  const bytes = Buffer.allocUnsafe(vector.length * 4);
  for (let i = 0; i < vector.length; i++) bytes.writeFloatLE(vector[i]!, i * 4);
  return bytes.toString('base64');
}

/**
 * Embeds posts from JSON produced by `wp hunch pending --format=json`, `wp hunch input <id>`,
 * `GET /hunch/v1/pending`, `GET /hunch/v1/posts/<id>/input`, or a plain array of
 * `{ id, input, hash }` objects.
 */
export async function embedJson(raw: string, options: EmbedJsonOptions): Promise<EncodedVector[]> {
  if (!raw.trim()) throw new Error('No JSON input received');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid JSON input: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let siteModel: SiteModel | undefined;
  let entries: PendingPost[];
  if (Array.isArray(parsed)) {
    entries = parsed.map((item, i) => parsePost(item, `entry ${i}`));
  } else if (isRecord(parsed) && Array.isArray(parsed.posts)) {
    if (parsed.model !== undefined && parsed.model !== null) {
      siteModel = parseSiteModel(parsed.model);
    }
    entries = parsed.posts.map((item, i) => parsePost(item, `posts[${i}]`));
  } else if (isRecord(parsed) && 'id' in parsed && 'input' in parsed && 'hash' in parsed) {
    const single = parsePost(parsed, 'input');
    siteModel = single.model;
    entries = [single];
  } else {
    throw new Error(
      'Expected { posts: [...] }, a single { id, input, hash } object, or an array of them',
    );
  }

  const filtered = filterPendingPosts(
    entries,
    siteModel,
    options.log,
    (post, expected) =>
      `post ${post.id} expects ${formatModel(post.model!)}, not ${formatModel(expected)}`,
  );
  const toEmbed = filtered.posts;
  siteModel = filtered.model;

  if (toEmbed.length === 0) return [];

  const provider = await resolveForSite(
    siteModel,
    options.provider,
    options.overrides,
    options.resolveProvider,
  );
  try {
    const encoded = await embedPosts(toEmbed, provider);
    options.log(`embedded ${encoded.length} ${encoded.length === 1 ? 'post' : 'posts'}`);
    return encoded;
  } finally {
    await provider.dispose?.();
  }
}

/** Embeds missing or stale posts on a WordPress site via its `hunch/v1` REST API. */
export async function syncWordPress(options: WpSyncOptions): Promise<void> {
  const siteBase = parseSiteBase(options.site);
  if (!options.user) throw new Error('wp-sync needs --user or HUNCH_WP_USER');
  if (options.user.includes(':')) {
    throw new Error('WordPress username cannot contain ":" for HTTP Basic authentication');
  }
  if (!options.password) {
    throw new Error('wp-sync needs HUNCH_WP_PASSWORD (a WordPress Application Password)');
  }
  if (!Number.isInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 50) {
    throw new Error(`--batch-size must be an integer between 1 and 50, not ${options.batchSize}`);
  }

  const auth = `Basic ${Buffer.from(`${options.user}:${options.password}`, 'utf8').toString('base64')}`;
  let routeMode: RouteMode = 'pretty';
  let probed = false;
  const request = async (method: string, route: string, body?: unknown): Promise<WpResponse> => {
    const url = buildRouteUrl(siteBase, routeMode, route);
    const res = await wpFetch(url, method, auth, body);
    if (!probed) {
      probed = true;
      // Plain permalinks (and custom REST prefixes) serve the API at ?rest_route=/... instead of
      // /wp-json/. Retry once on a non-REST 404 from the initial GET, keeping the same origin and
      // redirect policy.
      if (method === 'GET' && res.status === 404 && !isRestError(res.data)) {
        const fallback = await wpFetch(buildRouteUrl(siteBase, 'query', route), method, auth, body);
        if (
          (fallback.ok && fallback.validJson && isRecord(fallback.data)) ||
          isRestError(fallback.data)
        ) {
          routeMode = 'query';
          return fallback;
        }
      }
    }
    if (res.ok && (!res.validJson || !isRecord(res.data))) {
      throw new Error(`${method} ${url.href} did not return a valid JSON object`);
    }
    return res;
  };

  let provider: EmbeddingProvider | undefined;
  const getProvider = async (siteModel: SiteModel | undefined): Promise<EmbeddingProvider> => {
    if (!provider) {
      provider = await resolveForSite(
        siteModel,
        options.provider,
        options.overrides,
        options.resolveProvider,
      );
      return provider;
    }
    if (siteModel && !sameModel(provider.model, siteModel)) {
      throw new Error(
        `Site model changed mid-sync: expected ${formatModel(provider.model)}, got ${formatModel(siteModel)}`,
      );
    }
    return provider;
  };

  let embedded = 0;
  let skipped = 0;
  let stale = 0;
  let needsRegenerate = false;

  const uploadBatch = async (
    posts: PendingPost[],
    siteModel: SiteModel | undefined,
  ): Promise<void> => {
    if (posts.length === 0) return;
    const active = await getProvider(siteModel);
    const encoded = await embedPosts(posts, active);
    for (const item of encoded) {
      const res = await request('PUT', `posts/${item.id}/vector`, {
        hash: item.hash,
        vector: item.vector,
      });
      if (res.status === 409) {
        options.log(`post ${item.id}: changed while embedding, skipped`);
        stale++;
        continue;
      }
      if (!res.ok) throw httpError('PUT', `posts/${item.id}/vector`, res);
      if (!isRecord(res.data) || res.data.stored !== true) {
        throw new Error(`PUT /hunch/v1/posts/${item.id}/vector returned an unexpected payload`);
      }
      embedded++;
    }
  };

  try {
    if (options.postIds.length > 0) {
      const ids = [...new Set(options.postIds)];
      const fetched: PendingPost[] = [];
      for (const id of ids) {
        const res = await request('GET', `posts/${id}/input`);
        if (!res.ok) throw httpError('GET', `posts/${id}/input`, res);
        fetched.push(parsePost(res.data, `posts/${id}/input`));
      }
      const filtered = filterPendingPosts(
        fetched,
        undefined,
        options.log,
        (post, expected) =>
          `Site model changed mid-sync: expected ${formatModel(expected)}, got ${formatModel(post.model!)}`,
      );
      skipped += filtered.skipped;
      for (let i = 0; i < filtered.posts.length; i += options.batchSize) {
        await uploadBatch(filtered.posts.slice(i, i + options.batchSize), filtered.model);
      }
    } else {
      const statusRes = await request('GET', 'status');
      if (!statusRes.ok) throw httpError('GET', 'status', statusRes);
      needsRegenerate = statusNeedsRegenerate(statusRes.data);
      const statusModel =
        isRecord(statusRes.data) && statusRes.data.model != null
          ? parseSiteModel(statusRes.data.model)
          : undefined;

      let after = 0;
      for (;;) {
        const route = `pending?after=${after}&limit=${options.batchSize}`;
        const res = await request('GET', route);
        if (!res.ok) throw httpError('GET', route, res);
        if (
          !isRecord(res.data) ||
          !Array.isArray(res.data.posts) ||
          typeof res.data.done !== 'boolean'
        ) {
          throw new Error(`GET ${route} returned an unexpected payload`);
        }
        const batchModel = res.data.model != null ? parseSiteModel(res.data.model) : statusModel;
        const posts = res.data.posts.map((item, i) => parsePost(item, `posts[${i}]`));
        await uploadBatch(posts, batchModel);
        if (res.data.done === true) break;
        const cursor = res.data.cursor;
        if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor <= after) {
          throw new Error(`GET ${route} did not advance cursor (got ${String(cursor)})`);
        }
        after = cursor;
      }
    }
  } finally {
    await provider?.dispose?.();
  }

  // On a --post rerun where every vector is already stored, check whether an earlier rebuild is
  // still pending or failed before skipping regeneration.
  if (embedded === 0 && options.regenerate && options.postIds.length > 0) {
    const statusRes = await request('GET', 'status');
    if (statusRes.status === 403) {
      throw new Error(
        'GET /hunch/v1/status returned HTTP 403 while checking whether the index needs regeneration; ' +
          'pass --no-regenerate if this user lacks manage_options',
      );
    }
    if (!statusRes.ok) throw httpError('GET', 'status', statusRes);
    needsRegenerate = statusNeedsRegenerate(statusRes.data);
  }

  let suffix = '';
  if ((embedded > 0 || needsRegenerate) && options.regenerate) {
    const res = await request('POST', 'regenerate');
    if (res.status === 409) {
      suffix = '; regeneration already running, another run is scheduled';
    } else if (res.status === 403) {
      const stored =
        embedded > 0
          ? `Stored ${embedded} ${embedded === 1 ? 'vector' : 'vectors'} (regeneration is scheduled via WP-Cron), but `
          : '';
      throw new Error(
        `${stored}POST regenerate returned 403; pass --no-regenerate if this user lacks manage_options`,
      );
    } else if (!res.ok) {
      throw httpError('POST', 'regenerate', res);
    } else if (isRecord(res.data) && typeof res.data.count === 'number') {
      const version = typeof res.data.version === 'string' ? `, version ${res.data.version}` : '';
      suffix = `; index has ${res.data.count} posts${version}`;
    } else {
      suffix = '; index regenerated';
    }
  } else if (embedded > 0) {
    suffix = '; regeneration scheduled via WP-Cron';
  } else if (needsRegenerate) {
    suffix = '; index still needs regeneration';
  }

  const parts = [`${embedded} embedded`];
  if (skipped > 0) parts.push(`${skipped} skipped`);
  if (stale > 0) parts.push(`${stale} stale`);
  options.log(`${siteBase.origin}: ${parts.join(', ')}${suffix}`);

  if (stale > 0) {
    throw new Error(
      `${stale} ${stale === 1 ? 'post' : 'posts'} changed while embedding; run wp-sync again to finish`,
    );
  }
}

async function embedPosts(
  posts: PendingPost[],
  provider: EmbeddingProvider,
): Promise<EncodedVector[]> {
  // Check every hash before loading the model so a wrong model or dtype fails immediately.
  for (const post of posts) {
    const expected = inputHash(provider.model, post.input);
    if (expected !== post.hash) {
      throw new Error(
        `post ${post.id}: hash does not match ${formatModel(provider.model)} (wrong model or weights variant?)`,
      );
    }
  }
  const vectors = await provider.embed(posts.map((post) => post.input));
  if (vectors.length !== posts.length) {
    throw new Error(`Provider returned ${vectors.length} vectors for ${posts.length} posts`);
  }
  return posts.map((post, i) => {
    const vector = vectors[i]!;
    if (vector.length !== provider.model.nativeDims) {
      throw new Error(
        `Provider returned ${vector.length} dims for post ${post.id}, expected ${provider.model.nativeDims}`,
      );
    }
    if (!vector.every((x) => Number.isFinite(x))) {
      throw new Error(`Provider returned a vector with a non-finite component for post ${post.id}`);
    }
    return { id: post.id, hash: post.hash, vector: encodeVector(vector) };
  });
}

async function resolveForSite(
  siteModel: SiteModel | undefined,
  providerName: string,
  overrides: ProviderOverrides,
  resolveProvider: ResolveProvider,
): Promise<EmbeddingProvider> {
  if (providerName === 'transformers' && siteModel) {
    if (overrides.model !== undefined && overrides.model !== siteModel.id) {
      throw new Error(
        `Site uses ${formatModel(siteModel)}, which does not match --model ${overrides.model}`,
      );
    }
    if (overrides.revision !== undefined && overrides.revision !== siteModel.revision) {
      throw new Error(
        `Site uses ${formatModel(siteModel)}, which does not match --revision ${overrides.revision}`,
      );
    }
    const siteDtype = siteModel.dtype ?? 'q8';
    if (overrides.dtype !== undefined && overrides.dtype !== siteDtype) {
      throw new Error(
        `Site uses ${formatModel(siteModel)}, which does not match --dtype ${overrides.dtype}`,
      );
    }
    if (overrides.nativeDims !== undefined && overrides.nativeDims !== siteModel.nativeDims) {
      throw new Error(
        `Site uses ${formatModel(siteModel)}, which does not match --native-dims ${overrides.nativeDims}`,
      );
    }

    const isPinnedGemma =
      siteModel.id === EMBEDDING_GEMMA.id && siteModel.revision === EMBEDDING_GEMMA.revision;
    if (isPinnedGemma) {
      if (!GEMMA_DTYPES.has(siteDtype)) {
        throw new Error(`Unsupported EmbeddingGemma dtype "${siteDtype}" reported by site`);
      }
      const expectedFile = EMBEDDING_GEMMA.files[siteDtype];
      if ((siteModel.file ?? undefined) !== expectedFile) {
        throw new Error(
          `Unexpected EmbeddingGemma file "${siteModel.file ?? ''}" for dtype "${siteDtype}"`,
        );
      }
      if (siteModel.nativeDims !== EMBEDDING_GEMMA.nativeDims) {
        throw new Error(
          `Unexpected EmbeddingGemma nativeDims ${siteModel.nativeDims} (expected ${EMBEDDING_GEMMA.nativeDims})`,
        );
      }
    } else {
      // Do not download an arbitrary Hugging Face model or revision named by a remote site or
      // input file unless the caller explicitly pins both on the command line.
      if (overrides.model !== siteModel.id || overrides.revision !== siteModel.revision) {
        throw new Error(
          `Refusing to load unpinned model ${formatModel(siteModel)}; pass --model ${siteModel.id} --revision ${siteModel.revision} to allow it`,
        );
      }
      if (
        siteModel.file !== undefined &&
        (!SAFE_FILE_RE.test(siteModel.file) || siteModel.file.includes('..'))
      ) {
        throw new Error(`Invalid model file "${siteModel.file}" reported by site`);
      }
    }

    return transformersProvider({
      model: siteModel.id,
      revision: siteModel.revision,
      dtype: siteDtype,
      file: siteModel.file,
      nativeDims: siteModel.nativeDims,
    });
  }

  const provider = await resolveProvider(providerName, overrides);
  if (siteModel && !sameModel(provider.model, siteModel)) {
    await provider.dispose?.();
    throw new Error(
      `Site uses ${formatModel(siteModel)}, which does not match provider ${formatModel(provider.model)}`,
    );
  }
  return provider;
}

type RouteMode = 'pretty' | 'query';

function parseSiteBase(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid --site URL "${raw}"`);
  }
  if (url.username || url.password) {
    throw new Error('Do not put credentials in --site; use --user and HUNCH_WP_PASSWORD');
  }
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) {
    throw new Error('--site must be a site URL without a query string or fragment');
  }
  const isLoopback =
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');
  if (url.protocol !== 'https:' && !isLoopback) {
    throw new Error(`Refusing to send credentials over non-HTTPS --site "${raw}"`);
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function buildRouteUrl(siteBase: URL, mode: RouteMode, route: string): URL {
  if (mode === 'pretty') return new URL(`wp-json/hunch/v1/${route}`, siteBase);
  const [path, query] = route.split('?', 2);
  const url = new URL(siteBase.href);
  url.search = `?rest_route=/hunch/v1/${path}${query ? `&${query}` : ''}`;
  return url;
}

function statusNeedsRegenerate(data: unknown): boolean {
  if (!isRecord(data)) return false;
  if (typeof data.needsRegenerate === 'boolean') return data.needsRegenerate;
  const state = isRecord(data.state) ? data.state : undefined;
  if (state && typeof state.error === 'string' && state.error.length > 0) return true;
  if (typeof data.embedded === 'number') {
    const hasVersion = Boolean(state && typeof state.version === 'string' && state.version);
    if (data.embedded > 0 && !hasVersion) return true;
    if (data.embedded === 0 && hasVersion) return true;
    if (state && typeof state.count === 'number' && state.count !== data.embedded) return true;
  }
  return false;
}

function isRestError(data: unknown): boolean {
  return isRecord(data) && typeof data.code === 'string' && data.code.length > 0;
}

interface WpResponse {
  ok: boolean;
  status: number;
  data: unknown;
  validJson: boolean;
}

async function wpFetch(
  url: URL,
  method: string,
  auth: string,
  body?: unknown,
): Promise<WpResponse> {
  const headers: Record<string, string> = {
    Authorization: auth,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    ...(body !== undefined && { body: JSON.stringify(body) }),
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(
      `Refusing redirect (HTTP ${res.status}) from ${url.href}; pass the canonical --site URL`,
    );
  }
  const text = await res.text();
  let data: unknown;
  let validJson = false;
  if (text) {
    try {
      data = JSON.parse(text);
      validJson = true;
    } catch {
      // Callers decide whether a non-JSON 2xx is an error (e.g. during plain-permalink probing).
    }
  }
  return { ok: res.ok, status: res.status, data, validJson };
}

function httpError(method: string, route: string, res: WpResponse): Error {
  const detail =
    isRecord(res.data) && typeof res.data.message === 'string' && res.data.message
      ? `: ${res.data.message}`
      : '';
  return new Error(`${method} /hunch/v1/${route} returned HTTP ${res.status}${detail}`);
}

function parseSiteModel(raw: unknown): SiteModel {
  if (!isRecord(raw)) throw new Error('Invalid model metadata: expected an object');
  const { id, revision, dtype, file, nativeDims } = raw;
  if (typeof id !== 'string' || !id) throw new Error('Invalid model metadata: missing id');
  if (typeof revision !== 'string' || !revision) {
    throw new Error('Invalid model metadata: missing revision');
  }
  if (typeof nativeDims !== 'number' || !Number.isInteger(nativeDims) || nativeDims < 1) {
    throw new Error('Invalid model metadata: nativeDims must be a positive integer');
  }
  if (dtype !== undefined && dtype !== null && (typeof dtype !== 'string' || !dtype)) {
    throw new Error('Invalid model metadata: dtype must be a non-empty string');
  }
  if (file !== undefined && file !== null && (typeof file !== 'string' || !file)) {
    throw new Error('Invalid model metadata: file must be a non-empty string');
  }
  return {
    id,
    revision,
    ...(typeof dtype === 'string' && { dtype }),
    ...(typeof file === 'string' && { file }),
    nativeDims,
  };
}

function parsePost(raw: unknown, label: string): PendingPost {
  if (!isRecord(raw)) throw new Error(`${label}: expected an object`);
  const { id, input, hash, indexed, current, model } = raw;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new Error(`${label}: id must be a positive integer`);
  }
  if (typeof input !== 'string') throw new Error(`${label}: input must be a string`);
  if (typeof hash !== 'string' || !HASH_RE.test(hash)) {
    throw new Error(`${label}: hash must be 64 lowercase hex characters`);
  }
  if (indexed !== undefined && typeof indexed !== 'boolean') {
    throw new Error(`${label}: indexed must be a boolean`);
  }
  if (current !== undefined && typeof current !== 'boolean') {
    throw new Error(`${label}: current must be a boolean`);
  }
  return {
    id,
    input,
    hash,
    ...(indexed !== undefined && { indexed }),
    ...(current !== undefined && { current }),
    ...(model !== undefined && model !== null && { model: parseSiteModel(model) }),
  };
}

function sameModel(
  a: Pick<ModelInfo, 'id' | 'revision' | 'dtype' | 'file' | 'nativeDims'>,
  b: SiteModel,
): boolean {
  return (
    a.id === b.id &&
    a.revision === b.revision &&
    (a.dtype ?? '') === (b.dtype ?? '') &&
    (a.file ?? '') === (b.file ?? '') &&
    a.nativeDims === b.nativeDims
  );
}

function formatModel(
  m: Pick<ModelInfo, 'id' | 'revision' | 'dtype' | 'file' | 'nativeDims'>,
): string {
  const variant = m.dtype ? `${m.dtype}${m.file ? `/${m.file}` : ''}, ` : '';
  return `${m.id}@${m.revision} (${variant}${m.nativeDims} dims)`;
}

function filterPendingPosts(
  entries: readonly PendingPost[],
  initialModel: SiteModel | undefined,
  log: (message: string) => void,
  mismatchMessage: (post: PendingPost, expected: SiteModel) => string,
): { posts: PendingPost[]; model: SiteModel | undefined; skipped: number } {
  const posts: PendingPost[] = [];
  let model = initialModel;
  let skipped = 0;
  for (const post of entries) {
    if (post.indexed === false) {
      log(`post ${post.id}: not indexed, skipped`);
      skipped++;
      continue;
    }
    if (post.current === true) {
      log(`post ${post.id}: vector is already current, skipped`);
      skipped++;
      continue;
    }
    if (post.model) {
      if (model && !sameModel(model, post.model)) throw new Error(mismatchMessage(post, model));
      model = post.model;
    }
    posts.push(post);
  }
  return { posts, model, skipped };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
