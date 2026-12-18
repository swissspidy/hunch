/**
 * Web Worker for wp-admin post embedding (ADR 0007): loads Transformers.js and runs
 * EmbeddingGemma off the main thread so the block editor and Settings → Hunch stay responsive.
 */

import { disposeEmbedModel, loadEmbedModel, runEmbedModel } from './embed-model.ts';
import type {
  LoadedEmbedModel,
  ResolvedEmbedConfig,
  WorkerRequest,
  WorkerResponse,
} from './types.ts';

/** Dedicated-worker messaging subset, avoiding a `WebWorker`/`DOM` lib conflict in tsconfig. */
interface WorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<WorkerRequest>) => void): void;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const worker = self as unknown as WorkerScope;

let loaded: Promise<LoadedEmbedModel> | undefined;
let loadedKey: string | undefined;
let queue: Promise<void> = Promise.resolve();

function modelKey(config: ResolvedEmbedConfig): string {
  const { id, revision, dtype, file } = config.model;
  return JSON.stringify([config.transformersUrl, id, revision, dtype, file ?? null]);
}

function load(config: ResolvedEmbedConfig): Promise<LoadedEmbedModel> {
  const key = modelKey(config);
  if (loaded && loadedKey === key) return loaded;
  const previous = loaded;
  loadedKey = key;
  loaded = (async () => {
    if (previous) {
      const prev = await previous.catch(() => null);
      if (prev) await disposeEmbedModel(prev);
    }
    return loadEmbedModel(config);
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

async function embed(input: string, config: ResolvedEmbedConfig): Promise<Float32Array> {
  return runEmbedModel(await load(config), input, config.model);
}

worker.addEventListener('message', (event) => {
  const msg = event.data;
  const { id } = msg;
  const run = async (): Promise<void> => {
    if (msg.type === 'load') {
      await load(msg.config);
      worker.postMessage({ id, ok: true });
    } else if (msg.type === 'embed') {
      const vector = await embed(msg.input, msg.config);
      worker.postMessage({ id, vector }, [vector.buffer]);
    } else {
      const unknown: { type?: unknown } = msg;
      throw new Error(`Hunch: unknown worker message "${String(unknown.type)}"`);
    }
  };
  // Serialize inference calls so ONNX Runtime sessions are never invoked concurrently.
  queue = queue
    .then(() => run())
    .catch((error: unknown) => {
      worker.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
});

worker.postMessage({ type: 'ready' });
