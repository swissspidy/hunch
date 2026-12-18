/**
 * Embeds posts in the editor's browser with the catalog's pinned model (EmbeddingGemma through
 * Transformers.js), as the Node build does, and stores the vectors on the site (ADR 0007).
 * Inference runs in a dedicated Web Worker (assets/embed-worker.js) so wp-admin stays
 * responsive; if a worker cannot start (for example, cross-origin plugin assets or CSP), it
 * falls back to the main thread. The post's text comes from the site and goes nowhere else;
 * the model's weights come from the Hugging Face Hub (or wherever Transformers.js is
 * configured to load them) and stay in the browser's cache.
 *
 * window.hunchEmbed.embedPost(id) → { stored, skipped }
 * window.hunchEmbed.embed(input) → Float32Array (the model's full output)
 */
(function () {
  'use strict';
  const config = window.hunchEmbedConfig;
  const scriptBase = (document.currentScript && document.currentScript.src) || window.location.href;
  let mainLoaded;
  let mainQueue = Promise.resolve();
  let workerPromise;
  let workerUnavailable = false;
  let nextId = 1;
  const pending = new Map();

  function resolvedConfig() {
    return {
      model: config.model,
      transformersUrl: new URL(config.transformersUrl, scriptBase).href,
    };
  }

  function rejectAll(error) {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }

  function startWorker() {
    if (workerUnavailable || !config.workerUrl || typeof Worker !== 'function') {
      return Promise.resolve(null);
    }
    workerPromise ??= new Promise((resolve) => {
      let worker;
      try {
        worker = new Worker(config.workerUrl, { type: 'module' });
      } catch {
        workerUnavailable = true;
        workerPromise = undefined;
        resolve(null);
        return;
      }
      let ready = false;
      worker.addEventListener('message', (event) => {
        const msg = event.data;
        if (!ready && msg && msg.type === 'ready') {
          ready = true;
          resolve(worker);
          return;
        }
        const entry = msg && pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error));
        else entry.resolve(msg);
      });
      const fail = (event) => {
        if (!ready) {
          // Worker could not start (cross-origin, CSP, or missing): fall back to the main thread.
          worker.terminate();
          workerUnavailable = true;
          workerPromise = undefined;
          resolve(null);
          return;
        }
        const message = (event && event.message) || 'Hunch: embedding worker crashed';
        worker.terminate();
        workerPromise = undefined;
        rejectAll(new Error(message));
      };
      worker.addEventListener('error', fail);
      worker.addEventListener('messageerror', fail);
    });
    return workerPromise;
  }

  function callWorker(worker, message) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, config: resolvedConfig(), ...message });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  function enqueueMain(task) {
    const next = mainQueue.then(task, task);
    mainQueue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  function loadMain() {
    mainLoaded ??= (async () => {
      const { transformersUrl, model: cfg } = resolvedConfig();
      const mod = await import(transformersUrl);
      const { id, revision, dtype, file } = cfg;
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
    mainLoaded.catch(() => {
      mainLoaded = undefined;
    });
    return mainLoaded;
  }

  async function load() {
    const worker = await startWorker();
    if (worker) {
      await callWorker(worker, { type: 'load' });
      return { worker: true };
    }
    return loadMain();
  }

  /** The model's sentence embedding of an already-prompted input, at its full size. */
  async function embed(input) {
    const worker = await startWorker();
    if (worker) {
      const { vector } = await callWorker(worker, { type: 'embed', input });
      return vector instanceof Float32Array ? vector : new Float32Array(vector);
    }
    return enqueueMain(async () => {
      const { tokenizer, model } = await loadMain();
      const result = await model(
        tokenizer([input], { padding: true, truncation: true, max_length: 2048 }),
      );
      const tensor = result.sentence_embedding;
      const dims = config.model.nativeDims;
      if (!tensor || tensor.dims[1] !== dims) {
        throw new Error(`Hunch: ${config.model.id} did not return ${dims} dims`);
      }
      return Float32Array.from(tensor.data.subarray(0, dims));
    });
  }

  /** Little-endian float32, base64: what the REST route expects. */
  function encode(vector) {
    const view = new DataView(new ArrayBuffer(vector.length * 4));
    vector.forEach((x, i) => view.setFloat32(i * 4, x, true));
    const bytes = new Uint8Array(view.buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  /** Embeds `{ id, input, hash }` and stores the vector. */
  async function store(post) {
    const vector = await embed(post.input);
    await wp.apiFetch({
      path: `/hunch/v1/posts/${post.id}/vector`,
      method: 'PUT',
      data: { hash: post.hash, vector: encode(vector) },
    });
  }

  /** Embeds a published or scheduled post unless its stored vector is current. */
  async function embedPost(id) {
    const post = await wp.apiFetch({ path: `/hunch/v1/posts/${id}/input` });
    if ((!post.indexed && !post.embeddable) || post.current) {
      return { stored: false, skipped: true };
    }
    await store(post);
    return { stored: true, skipped: false };
  }

  window.hunchEmbed = { embed, embedPost, store, encode, load };
})();
