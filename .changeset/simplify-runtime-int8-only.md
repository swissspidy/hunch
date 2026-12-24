---
'@swissspidy/hunch': minor
---

Simplify the runtime and toolchain by dropping the WebAssembly SIMD kernel, sliced generator ranking, 100k benchmarks, and `float32` shard quantization (keeping `int8`-only format v1 shards), reducing the gzipped client bundle by ~20% (`9.13 KB → 7.30 KB`) and cleaning up duplicated code across the core client, Node CLI/build, and WordPress plugin.
