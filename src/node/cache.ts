/**
 * The embedding cache that makes rebuilds incremental: full-size vectors keyed by the SHA-256
 * of the model and the exact input, one file per model. Changing the dimensions or the
 * quantization re-uses it; changing the model, its revision or the prompt does not.
 *
 * File layout (little-endian): magic "HNCC", u32 version (1), u32 dims, u32 count, then
 * `count` records of [32-byte key][dims float32].
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ModelInfo } from '../format/manifest.ts';

const MAGIC = 0x43434e48; // "HNCC"
const HEADER = 16;

/** The embedding cache: full-size vectors keyed by model and input, one file per model. */
export class EmbeddingCache {
  private readonly entries = new Map<string, Float32Array>();
  private readonly used = new Set<string>();
  private readonly file: string | undefined;
  private readonly model: ModelInfo;
  private dirty = false;

  private constructor(model: ModelInfo, file: string | undefined) {
    this.model = model;
    this.file = file;
  }

  /** Opens the cache for `model` in `dir`, or an in-memory cache without a directory. */
  static async open(model: ModelInfo, dir?: string): Promise<EmbeddingCache> {
    const file = dir ? join(dir, `${slug(model.id)}@${slug(model.revision)}.vec`) : undefined;
    const cache = new EmbeddingCache(model, file);
    if (file) await cache.read(file);
    return cache;
  }

  /** The cache key of an input (already prompted): a SHA-256 of the model and the input. */
  key(input: string): string {
    return inputHash(this.model, input);
  }

  /** The cached vector for `key`, if any; marks the entry as used by this build. */
  get(key: string): Float32Array | undefined {
    const v = this.entries.get(key);
    if (v) this.used.add(key);
    return v;
  }

  /** Caches a full-size vector for `key`. */
  set(key: string, vector: Float32Array): void {
    this.entries.set(key, vector);
    this.used.add(key);
    this.dirty = true;
  }

  /** Writes the cache, keeping only the entries this build used. */
  async save(): Promise<void> {
    if (!this.file) return;
    if (!this.dirty && this.used.size === this.entries.size) return;
    const dims = this.model.nativeDims;
    const keys = [...this.used].sort();
    const out = Buffer.alloc(HEADER + keys.length * (32 + dims * 4));
    out.writeUInt32LE(MAGIC, 0);
    out.writeUInt32LE(1, 4);
    out.writeUInt32LE(dims, 8);
    out.writeUInt32LE(keys.length, 12);
    let offset = HEADER;
    for (const key of keys) {
      out.write(key, offset, 'hex');
      offset += 32;
      const v = this.entries.get(key)!;
      for (let d = 0; d < dims; d++, offset += 4) out.writeFloatLE(v[d]!, offset);
    }
    await mkdir(join(this.file, '..'), { recursive: true });
    await writeAtomic(this.file, out);
  }

  private async read(file: string): Promise<void> {
    let data: Buffer;
    try {
      data = await readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const dims = this.model.nativeDims;
    if (data.length < HEADER || data.readUInt32LE(0) !== MAGIC || data.readUInt32LE(4) !== 1) {
      throw new Error(`${file} is not an Hunch embedding cache`);
    }
    if (data.readUInt32LE(8) !== dims) return; // A different model shape: start over.
    const count = data.readUInt32LE(12);
    const expected = HEADER + count * (32 + dims * 4);
    if (data.length !== expected) {
      throw new Error(
        `${file} is truncated or corrupt (expected ${expected} bytes, got ${data.length})`,
      );
    }
    let offset = HEADER;
    for (let i = 0; i < count; i++) {
      const key = data.toString('hex', offset, offset + 32);
      offset += 32;
      const v = new Float32Array(dims);
      for (let d = 0; d < dims; d++, offset += 4) v[d] = data.readFloatLE(offset);
      this.entries.set(key, v);
    }
  }
}

/** SHA-256 of a model's identity and an already-prompted input (matches `Hunch_Format::input_hash`). */
export function inputHash(
  model: Pick<ModelInfo, 'id' | 'revision' | 'dtype' | 'file'>,
  input: string,
): string {
  return createHash('sha256')
    .update(
      `${model.id}\0${model.revision}\0${model.dtype ?? ''}${model.file ? `/${model.file}` : ''}\0${input}`,
    )
    .digest('hex');
}

function slug(text: string): string {
  return text.replace(/[^a-zA-Z0-9._-]+/g, '_');
}

const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isTransientFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code !== undefined && TRANSIENT_FS_ERRORS.has(code);
}

/**
 * Retries an async filesystem operation on transient Windows NTFS lock errors
 * (`EPERM`, `EBUSY`, `EACCES`) with bounded exponential backoff.
 */
export async function retryTransientFs<T>(
  op: () => Promise<T>,
  options?: { maxAttempts?: number; initialDelayMs?: number; maxDelayMs?: number },
): Promise<T> {
  const maxAttempts = options?.maxAttempts ?? 10;
  const initialDelayMs = options?.initialDelayMs ?? 5;
  const maxDelayMs = options?.maxDelayMs ?? 100;
  let delay = initialDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await op();
    } catch (error) {
      if (attempt >= maxAttempts || !isTransientFsError(error)) throw error;
      await sleep(delay);
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }
}

/** Writes `data` to `path` via a unique temp file and atomic rename, retrying transient lock errors. */
export async function writeAtomic(
  path: string,
  data: Uint8Array | string,
  renameFn: typeof rename = rename,
): Promise<void> {
  const tmp = join(dirname(path), `hunch.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, data);
    await retryTransientFs(() => renameFn(tmp, path));
  } catch (error) {
    await retryTransientFs(() => rm(tmp, { force: true }), { maxAttempts: 4 }).catch(() => {});
    throw error;
  }
}
