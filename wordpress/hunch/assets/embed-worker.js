/**
 * Web Worker for wp-admin post embedding (ADR 0007): loads Transformers.js and runs
 * EmbeddingGemma off the main thread so the block editor and Settings → Hunch stay responsive.
 */
let loaded;
let loadedKey;
let queue = Promise.resolve();

function modelKey(config) {
  const { id, revision, dtype, file } = config.model;
  return JSON.stringify([config.transformersUrl, id, revision, dtype, file ?? null]);
}

function load(config) {
  const key = modelKey(config);
  if (loaded && loadedKey === key) return loaded;
  const previous = loaded;
  loadedKey = key;
  loaded = (async () => {
    if (previous) {
      const prev = await previous.catch(() => null);
      if (prev) {
        await Promise.resolve(prev.model?.dispose?.()).catch(() => {});
        await Promise.resolve(prev.tokenizer?.dispose?.()).catch(() => {});
      }
    }
    const mod = await import(config.transformersUrl);
    const { id, revision, dtype, file } = config.model;
    const [tokResult, modResult] = await Promise.allSettled([
      mod.AutoTokenizer.from_pretrained(id, { revision }),
      mod.AutoModel.from_pretrained(id, {
        revision,
        dtype,
        ...(file && { model_file_name: file }),
      }),
    ]);
    if (tokResult.status === 'rejected' || modResult.status === 'rejected') {
      if (modResult.status === 'fulfilled') {
        await Promise.resolve(modResult.value?.dispose?.()).catch(() => {});
      }
      if (tokResult.status === 'fulfilled') {
        await Promise.resolve(tokResult.value?.dispose?.()).catch(() => {});
      }
      throw tokResult.status === 'rejected' ? tokResult.reason : modResult.reason;
    }
    return { tokenizer: tokResult.value, model: modResult.value };
  })();
  // A failed load (offline, say) is tried again next time.
  loaded.catch(() => {
    if (loadedKey === key) {
      loaded = undefined;
      loadedKey = undefined;
    }
  });
  return loaded;
}

async function embed(input, config) {
  const { tokenizer, model } = await load(config);
  const result = await model(
    tokenizer([input], { padding: true, truncation: true, max_length: 2048 }),
  );
  const tensor = result.sentence_embedding;
  const dims = config.model.nativeDims;
  if (!tensor || tensor.dims[1] !== dims) {
    throw new Error(`Hunch: ${config.model.id} did not return ${dims} dims`);
  }
  return Float32Array.from(tensor.data.subarray(0, dims));
}

self.addEventListener('message', (event) => {
  const { id, type, input, config } = event.data;
  const run = async () => {
    if (type === 'load') {
      await load(config);
      self.postMessage({ id, ok: true });
    } else if (type === 'embed') {
      const vector = await embed(input, config);
      self.postMessage({ id, vector }, [vector.buffer]);
    } else {
      throw new Error(`Hunch: unknown worker message "${type}"`);
    }
  };
  // Serialize inference calls so ONNX Runtime sessions are never invoked concurrently.
  queue = queue
    .then(() => run())
    .catch((error) => {
      self.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
});

self.postMessage({ type: 'ready' });
