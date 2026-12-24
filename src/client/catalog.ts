/**
 * The catalog as the client sees it: the manifest, and the shards loaded so far, as columns.
 *
 * Shards load lazily, by section, and are checked against the manifest's embedding space and
 * hash before their vectors are used, so vectors from two models are never compared.
 */

import {
  assertManifest,
  type Manifest,
  type ShardItem,
  type ShardRef,
} from '../format/manifest.ts';
import { decodeShard, type DecodedShard } from '../format/shard.ts';
import { recencyAt } from '../rank/rank.ts';

/** A `fetch`-compatible function, for the client's `fetch` option. */
export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class Catalog {
  readonly manifest: Manifest;
  readonly url: URL;
  readonly #fetch: Fetch;
  readonly #sources: { first: number; item: DecodedShard['item'] }[] = [];
  readonly #items: ShardItem[] = [];
  #vectors = new Int8Array(0);
  #count = 0;
  invNorm = new Float32Array(0);
  prior = new Float64Array(0);
  /** Publication time in ms (NaN: no date). */
  time = new Float64Array(0);
  /** Index into `manifest.sections` (-1: no section). */
  section = new Int32Array(0);
  readonly #ids = new Map<string, number>();
  readonly #sectionIndex: Map<string, number>;
  readonly #loading = new Map<ShardRef, Promise<void>>();
  readonly #byShard = new Map<ShardRef, Int32Array>();
  #all: Int32Array | undefined;

  private constructor(manifest: Manifest, url: URL, fetchFn: Fetch) {
    this.manifest = manifest;
    this.url = url;
    this.#fetch = fetchFn;
    this.#sectionIndex = new Map(
      (Array.isArray(manifest.sections) ? manifest.sections : []).map((s, i) => [s, i]),
    );
  }

  static async load(url: string | URL, fetchFn: Fetch): Promise<Catalog> {
    const resolved = new URL(url, globalThis.location?.href);
    const response = await fetchFn(resolved);
    if (!response.ok) throw new Error(`Hunch: manifest ${resolved} returned ${response.status}`);
    const manifest: unknown = await response.json();
    assertManifest(manifest);
    return new Catalog(manifest, resolved, fetchFn);
  }

  /** Every loaded row, in manifest order whatever order the shards arrived in. */
  loaded(): Int32Array {
    if (!this.#all) {
      const parts = this.manifest.shards.flatMap((ref) => this.#byShard.get(ref) ?? []);
      const all = new Int32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      this.#all = all;
    }
    return this.#all;
  }

  /** The row of a loaded item. */
  get(id: string): number | undefined {
    return this.#ids.get(id);
  }

  /** A row's published metadata, decoded on first use. */
  item(row: number): ShardItem {
    let item = this.#items[row];
    if (!item) {
      const sources = this.#sources;
      let lo = 0;
      let hi = sources.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (sources[mid]!.first <= row) lo = mid;
        else hi = mid - 1;
      }
      const source = sources[lo]!;
      item = this.#items[row] = source.item(row - source.first);
    }
    return item;
  }

  /** The row index of a section name (-1 when the manifest doesn't list it). */
  sectionOf(name: string): number {
    return this.#sectionIndex.get(name) ?? -1;
  }

  /** Sections known so far: the manifest's, and any its shards add. */
  get sectionCount(): number {
    return this.#sectionIndex.size;
  }

  /** Loads the shards of the given sections (all shards when `sections` is omitted). */
  async loadSections(sections?: readonly (string | null)[]): Promise<void> {
    const refs = this.manifest.shards.filter((ref) => !sections || sections.includes(ref.section));
    await Promise.all(refs.map((ref) => this.#loadShard(ref)));
  }

  /** Finds an item, loading shards until it turns up: the hinted section's first. */
  async find(id: string, sectionHint?: string): Promise<number | undefined> {
    const known = this.#ids.get(id);
    if (known !== undefined || this.#byShard.size === this.manifest.shards.length) return known;
    const refs = this.manifest.shards
      .filter((ref) => !this.#byShard.has(ref))
      .sort((a, b) => Number(b.section === sectionHint) - Number(a.section === sectionHint));
    for (const ref of refs) {
      await this.#loadShard(ref);
      const row = this.#ids.get(id);
      if (row !== undefined) return row;
    }
    return undefined;
  }

  /** The row's vector, renormalized to unit length as float32. */
  vector(row: number): Float32Array {
    const { dims } = this.manifest;
    const base = row * dims;
    const inv = this.invNorm[row]!;
    const out = new Float32Array(dims);
    for (let d = 0; d < dims; d++) out[d] = this.#vectors[base + d]! * inv;
    return out;
  }

  /** Cosine similarity between a unit query vector and one row. */
  cosine(query: Float32Array, row: number): number {
    const { dims } = this.manifest;
    const base = row * dims;
    let sum = 0;
    for (let d = 0; d < dims; d++) sum += query[d]! * this.#vectors[base + d]!;
    return sum * this.invNorm[row]!;
  }

  /** The cosine of a unit query with each of `rows`, into `out`. */
  cosines(query: Float32Array, rows: Int32Array, out: Float64Array): void {
    for (let k = 0; k < rows.length; k++) out[k] = this.cosine(query, rows[k]!);
  }

  /** recency(row) = 0.5^(age / half-life) for each of `rows`, into `out`. */
  recencies(rows: Int32Array, now: number, halfLifeDays: number, out: Float64Array): void {
    for (let k = 0; k < rows.length; k++) {
      out[k] = recencyAt(this.time[rows[k]!]!, now, halfLifeDays);
    }
  }

  #loadShard(ref: ShardRef): Promise<void> {
    let pending = this.#loading.get(ref);
    if (!pending) {
      pending = this.#fetchShard(ref);
      this.#loading.set(ref, pending);
      pending.catch(() => this.#loading.delete(ref));
    }
    return pending;
  }

  async #fetchShard(ref: ShardRef): Promise<void> {
    const url = new URL(ref.url, this.url);
    const subtle = globalThis.crypto?.subtle;
    const response = await this.#fetch(
      url,
      subtle ? undefined : { integrity: sri(ref.sha256, url) },
    );
    if (!response.ok) shardError(url, `returned ${response.status}`);
    const buffer = await response.arrayBuffer();
    if (subtle) await verify(subtle, buffer, ref, url);
    const shard = decodeShard(buffer);
    const { space, dims } = this.manifest;
    if (shard.space !== space) shardError(url, `is from space ${shard.space}, not ${space}`);
    if (shard.dims !== dims) shardError(url, `has ${shard.dims} dims, not ${dims}`);
    const { count } = shard;
    const first = this.#count;
    this.#count += count;
    this.#grow(this.#count);
    this.#vectors.set(shard.vectors, first * dims);
    this.#sources.push({ first, item: shard.item });
    this.invNorm.set(shard.invNorms, first);
    this.prior.set(shard.prior, first);
    this.time.set(shard.time, first);
    const sections = shard.sections.map((name) => this.#sectionId(name));
    const rows = new Int32Array(count);
    let kept = 0;
    for (let i = 0; i < count; i++) {
      const row = first + i;
      const s = shard.section[i]!;
      this.section[row] = s < 0 ? -1 : sections[s]!;
      const id = shard.ids[i]!;
      if (this.#ids.has(id)) continue;
      this.#ids.set(id, row);
      rows[kept++] = row;
    }
    this.#byShard.set(ref, rows.slice(0, kept));
    this.#all = undefined;
  }

  #sectionId(name: string): number {
    let index = this.#sectionIndex.get(name);
    if (index === undefined) this.#sectionIndex.set(name, (index = this.#sectionIndex.size));
    return index;
  }

  #grow(rows: number): void {
    if (rows <= this.prior.length) return;
    const size = Math.max(rows, Math.ceil(this.prior.length * 1.5));
    const resize = <T extends Int8Array | Float32Array | Float64Array | Int32Array>(
      old: T,
      Ctor: new (n: number) => T,
      n = size,
    ): T => {
      const grown = new Ctor(n);
      grown.set(old);
      return grown;
    };
    this.#vectors = resize(this.#vectors, Int8Array, size * this.manifest.dims);
    this.invNorm = resize(this.invNorm, Float32Array);
    this.prior = resize(this.prior, Float64Array);
    this.time = resize(this.time, Float64Array);
    this.section = resize(this.section, Int32Array);
  }
}

function shardError(url: URL, msg: string): never {
  throw new Error(`Hunch: shard ${url} ${msg}`);
}

async function verify(
  subtle: SubtleCrypto,
  buffer: ArrayBuffer,
  ref: ShardRef,
  url: URL,
): Promise<void> {
  let hex = '';
  for (const byte of new Uint8Array(await subtle.digest('SHA-256', buffer))) {
    hex += byte.toString(16).padStart(2, '0');
  }
  if (hex !== ref.sha256.toLowerCase()) shardError(url, "does not match the manifest's hash");
}

function sri(hex: string, url: URL): string {
  if (!/^[0-9a-f]{64}$/i.test(hex)) shardError(url, 'has no valid SHA-256');
  const bytes = hex.match(/../g)!.map((b) => parseInt(b, 16));
  return `sha256-${btoa(String.fromCharCode(...bytes))}`;
}
