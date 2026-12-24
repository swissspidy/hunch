# ADR 0013: Plain JavaScript ranking and int8-only shards

- Status: Accepted
- Date: 2026-12-24

## Context

Hunch's practical sweet spot is roughly 50 to 5,000 items (blogs, documentation sites, and
independent publications), where static section shards stay small over the wire and cache
immutably. Beyond ~10,000 items, network transfer dominates regardless of ranking speed
(100,000 items is ~26.5 MB gzipped), so server-side retrieval makes more sense than shipping
the whole catalog to the browser.

Several pieces of complexity had accumulated for the 100,000-item case and evaluation
ablations:

- **Sliced generator ranking** ([ADR 0008](0008-sliced-ranking.md)): generator state machines,
  `MessageChannel`/`setTimeout` slice yielding, and 100k browser benchmark scaffolding.
- **WebAssembly SIMD kernel** ([ADR 0010](0010-columnar-catalog-simd.md)): `kernel.wat`,
  base64-inlined WASM module, `wabt` build step, `VectorStore`/`WasmStore` abstraction, and a
  separate JS fallback kernel.
- **`float32` shard quantization** ([ADR 0001](0001-format-signals-ranking.md)): dual
  encode/decode paths across TypeScript, the CLI, Astro, `eval/`, and the WordPress PHP
  plugin, despite MIND ablations ([`docs/evaluation.md`](../evaluation.md)) showing `float32`
  within 0.0003 nDCG@10 of `int8` at every dimension while costing ~4× the bytes.

## Decision

1. **Keep the columnar catalog, drop the WASM SIMD kernel and sliced ranking.**
   `Catalog` keeps its flat typed-array columns (`Int8Array` vectors, `Float32Array` inverse
   norms, `Float64Array` priors and times, `Int32Array` section offsets), and `rank()` runs
   synchronously in plain JavaScript. At 50–5,000 items this takes a few milliseconds, removes
   the `kernel` option/property and `wabt` build dependency, and eliminates `wasm-unsafe-eval`
   CSP considerations.
2. **Standardize on `int8`-only shards (format v1 unchanged).**
   Shards continue to use format version 1 with header byte 5 set to `1` (`int8`) and
   `"quantization": "int8"` in `manifest.json`, preserving byte-for-byte compatibility with
   existing v1 `int8` catalogs and frozen fixtures. `float32` encoding/decoding and the
   `--quantization` / WordPress quantization options are removed.
3. **Tighten client size budgets.**
   With the WASM module, slicer, and `float32` branches removed, the gzipped client drops from
   9.13 KB to 7.30 KB (12.00 KB to 10.20 KB with web components). `npm run size` now enforces
   8 KB for core and 11 KB for core + web components.

## Consequences

- [ADR 0008](0008-sliced-ranking.md) is superseded.
- [ADR 0010](0010-columnar-catalog-simd.md) is partially superseded: the columnar catalog
  layout remains, while the WebAssembly SIMD kernel and `kernel` API option are removed.
- [ADR 0001](0001-format-signals-ranking.md) and [ADR 0011](0011-shard-columns.md) are amended
  so `int8` (`1`) is the sole supported shard quantization.
- Removing the 100k benchmarks (`npm run bench`) and kernel build (`npm run kernel`) drops ~20%
  of the gzipped client bundle and ~2,600 lines of code and test scaffolding while keeping all
  format v1 `int8` guarantees intact.
