/**
 * Binary vector shards (ADR 0001, ADR 0011).
 *
 * Layout, little-endian:
 *
 *   offset  size          field
 *   0       4             magic "HNCH"
 *   4       1             format version (1)
 *   5       1             quantization: 1 = int8
 *   6       2             reserved (0)
 *   8       4             dims
 *   12      4             count n
 *   16      4             header length H in bytes
 *   20      4             metadata length M in bytes
 *   24      H             UTF-8 JSON header: { "space": string, "sections": string[], "ids": string[] }
 *   ...     0-7           zero padding to a multiple of 8 bytes from the start of the file
 *   ...     8n            prior, float64
 *   ...     8n            publication time in ms since the epoch, float64 (NaN: no date)
 *   ...     4n            length of each item's metadata in bytes, uint32
 *   ...     2n            section: index into the header's `sections`, uint16 (0xffff: none)
 *   ...     0-3           zero padding to a multiple of 4
 *   ...     n * dims      vector components, row-major int8
 *   ...     M             metadata: per item, UTF-8 JSON of its other published fields
 *                         ({ url, title, tags?, date?, image?, … })
 *
 * Vectors are L2-normalized before quantization. int8 rows are `round(v / max|v| * 127)`; the
 * scale is not stored because every comparison renormalizes (cosine is scale-free).
 */

import type { Quantization, ShardItem } from './manifest.ts';

const MAGIC = 0x48434e48; // "HNCH" read as little-endian u32
/** The shard format version this release writes. */
export const SHARD_FORMAT_VERSION = 1;
const QUANT_INT8 = 1;
const NO_SECTION = 0xffff;

/** What `encodeShard` writes: the embedding space and the items, in row order. */
export interface ShardHeader {
  /** The embedding space of the vectors (the manifest's `space`). */
  space: string;
  /** The items, in row order. */
  items: ShardItem[];
}

/** A decoded shard file. */
export interface DecodedShard {
  /** The shard format version. */
  version: number;
  /** The embedding space of the vectors (the manifest's `space`). */
  space: string;
  /** Components per vector. */
  dims: number;
  /** How the components are stored. */
  quantization: Quantization;
  /** Number of items. */
  count: number;
  /** The items' ids, in row order. */
  ids: string[];
  /** Each item's prior. */
  prior: Float64Array;
  /** Each item's publication time in ms since the epoch (NaN: no date). */
  time: Float64Array;
  /** The sections the items name, each once. */
  sections: string[];
  /** Each item's index in `sections` (-1: no section). */
  section: Int32Array;
  /** Row-major int8 vector components (`count * dims`), a view on the buffer. */
  vectors: Int8Array;
  /** 1 / L2 norm of each stored row, so `dot(q, row) * invNorm[i]` is the cosine for a unit `q`. */
  invNorms: Float32Array;
  /** Item `i`'s published metadata, decoded on demand. */
  item(i: number): ShardItem;
  /** Every item's published metadata (decodes them all). */
  readonly items: ShardItem[];
}

/** Encodes unit vectors (one per item, `dims` long) into an int8 shard file. */
export function encodeShard(
  header: ShardHeader,
  vectors: readonly Float32Array[],
  dims: number,
): Uint8Array<ArrayBuffer> {
  const { items } = header;
  const n = items.length;
  if (vectors.length !== n) {
    throw new RangeError(`encodeShard: ${n} items but ${vectors.length} vectors`);
  }
  const encoder = new TextEncoder();
  const sections: string[] = [];
  const sectionIndex = new Map<string, number>();
  const metadata: Uint8Array[] = [];
  for (const { id: _id, section, prior: _prior, ...rest } of items) {
    if (section !== undefined && !sectionIndex.has(section)) {
      sectionIndex.set(section, sections.length);
      sections.push(section);
    }
    metadata.push(encoder.encode(JSON.stringify(rest)));
  }
  if (sections.length > NO_SECTION) throw new RangeError('encodeShard: too many sections');
  const json = encoder.encode(
    JSON.stringify({ space: header.space, sections, ids: items.map((item) => item.id) }),
  );
  const metaLength = metadata.reduce((sum, m) => sum + m.length, 0);
  const layout = layoutOf(json.length, n, dims);
  const out = new Uint8Array(layout.metadata + metaLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint8(4, SHARD_FORMAT_VERSION);
  view.setUint8(5, QUANT_INT8);
  view.setUint32(8, dims, true);
  view.setUint32(12, n, true);
  view.setUint32(16, json.length, true);
  view.setUint32(20, metaLength, true);
  out.set(json, 24);

  let offset = 0;
  items.forEach((item, i) => {
    view.setFloat64(layout.prior + 8 * i, item.prior, true);
    view.setFloat64(layout.time + 8 * i, item.date ? Date.parse(item.date) : NaN, true);
    view.setUint32(layout.lengths + 4 * i, metadata[i]!.length, true);
    view.setUint16(
      layout.section + 2 * i,
      item.section === undefined ? NO_SECTION : sectionIndex.get(item.section)!,
      true,
    );
    out.set(metadata[i]!, layout.metadata + offset);
    offset += metadata[i]!.length;
  });

  const rows = new Int8Array(out.buffer, layout.vectors, n * dims);
  vectors.forEach((v, i) => {
    if (v.length !== dims) throw new RangeError(`encodeShard: vector ${i} has ${v.length} dims`);
    quantizeInt8(v, dims, rows, i * dims);
  });
  return out;
}

/**
 * Decodes a shard file. The vectors are views on `buffer` (no copy); the
 * columns and metadata are copied, so `buffer` needn't outlive the vectors' use.
 */
export function decodeShard(buffer: ArrayBuffer): DecodedShard {
  const fail = (why: string): never => {
    throw new TypeError(`Hunch shard: ${why}`);
  };
  const truncated = (end: number) => {
    if (buffer.byteLength < end) fail('truncated');
  };
  truncated(24);
  const view = new DataView(buffer);
  const u32 = (at: number) => view.getUint32(at, true);
  if (u32(0) !== MAGIC) fail('bad magic');
  const version = view.getUint8(4);
  if (version !== SHARD_FORMAT_VERSION) {
    fail(`format version ${version} is not supported`);
  }
  const code = view.getUint8(5);
  if (code !== QUANT_INT8) fail(`unknown quantization ${code}`);
  const dims = u32(8);
  const count = u32(12);
  const headerLength = u32(16);
  truncated(24 + headerLength);
  const header = (JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 24, headerLength))) ??
    {}) as { space?: unknown; sections?: string[]; ids?: string[] };
  const { space, sections, ids } = header;
  if (typeof space !== 'string' || !Array.isArray(ids) || !Array.isArray(sections)) {
    fail('the header needs a space, sections and ids');
  }
  if (ids!.length !== count) fail(`header lists ${ids!.length} items, not ${count}`);
  const layout = layoutOf(headerLength, count, dims);
  const metaLength = u32(20);
  truncated(layout.metadata + metaLength);
  const vectors = new Int8Array(buffer, layout.vectors, count * dims);
  const column = <T>(make: new (b: ArrayBuffer) => T, at: number, bytes: number) =>
    new make(buffer.slice(at, at + bytes));
  const prior = column(Float64Array, layout.prior, 8 * count);
  const lengths = column(Uint32Array, layout.lengths, 4 * count);
  const offsets = new Uint32Array(count + 1);
  let end = 0;
  lengths.forEach((length, i) => (offsets[i + 1] = end += length));
  const metadata = column(Uint8Array, layout.metadata, metaLength);
  const section = Int32Array.from(column(Uint16Array, layout.section, 2 * count), (s) =>
    s === NO_SECTION ? -1 : s < sections!.length ? s : fail('a section index is out of range'),
  );
  if (end !== metaLength) fail('bad metadata lengths');
  const item = metadataReader(ids!, sections!, section, prior, offsets, metadata);
  return {
    version,
    space: space as string,
    dims,
    quantization: 'int8',
    count,
    vectors,
    invNorms: norms(vectors, count, dims),
    ids: ids!,
    prior,
    time: column(Float64Array, layout.time, 8 * count),
    sections: sections!,
    section,
    item,
    get items() {
      return ids!.map((_, i) => item(i));
    },
  };
}

function metadataReader(
  ids: string[],
  sections: string[],
  section: Int32Array,
  prior: Float64Array,
  offsets: Uint32Array,
  metadata: Uint8Array,
): (i: number) => ShardItem {
  const decoder = new TextDecoder();
  return (i) => {
    const s = section[i]!;
    return {
      id: ids[i]!,
      ...(JSON.parse(decoder.decode(metadata.subarray(offsets[i], offsets[i + 1]))) as object),
      ...(s < 0 ? {} : { section: sections[s] }),
      prior: prior[i]!,
    } as ShardItem;
  };
}

function layoutOf(headerLength: number, n: number, dims: number) {
  const prior = align(24 + headerLength, 8);
  const time = prior + 8 * n;
  const lengths = time + 8 * n;
  const section = lengths + 4 * n;
  const vectors = align(section + 2 * n, 4);
  const metadata = vectors + n * dims;
  return { prior, time, lengths, section, vectors, metadata };
}

function norms(vectors: Int8Array, count: number, dims: number): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    const base = i * dims;
    for (let d = 0; d < dims; d++) {
      const x = vectors[base + d]!;
      sum += x * x;
    }
    out[i] = sum > 0 ? 1 / Math.sqrt(sum) : 0;
  }
  return out;
}

function quantizeInt8(v: Float32Array, dims: number, out: Int8Array, offset: number): void {
  let max = 0;
  for (let d = 0; d < dims; d++) max = Math.max(max, Math.abs(v[d]!));
  const scale = max > 0 ? 127 / max : 0;
  for (let d = 0; d < dims; d++) out[offset + d] = Math.round(v[d]! * scale);
}

function align(n: number, to: number): number {
  return Math.ceil(n / to) * to;
}
