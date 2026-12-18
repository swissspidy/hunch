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

import apiFetch from '@wordpress/api-fetch';
import { loadEmbedModel, runEmbedModel } from './embed-model.ts';
import type {
  EmbeddablePost,
  EmbedPostResult,
  LoadedEmbedModel,
  PostInputResponse,
  ResolvedEmbedConfig,
  WorkerCommand,
  WorkerEmbedReply,
  WorkerLoadReply,
  WorkerRequest,
  WorkerResponse,
} from './types.ts';

interface PendingCall {
  resolve: (reply: WorkerLoadReply | WorkerEmbedReply) => void;
  reject: (error: Error) => void;
}

const config = window.hunchEmbedConfig;
const currentScript = document.currentScript;
const scriptBase =
  (currentScript instanceof HTMLScriptElement && currentScript.src) || window.location.href;
let mainLoaded: Promise<LoadedEmbedModel> | undefined;
let mainQueue: Promise<void> = Promise.resolve();
let workerPromise: Promise<Worker | null> | undefined;
let workerUnavailable = false;
let nextId = 1;
const pending = new Map<number, PendingCall>();

function resolvedConfig(): ResolvedEmbedConfig {
  return {
    model: config.model,
    transformersUrl: new URL(config.transformersUrl, scriptBase).href,
  };
}

function rejectAll(error: Error): void {
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

function startWorker(): Promise<Worker | null> {
  const workerUrl = config.workerUrl;
  if (workerUnavailable || !workerUrl || typeof Worker !== 'function') {
    return Promise.resolve(null);
  }
  workerPromise ??= new Promise<Worker | null>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(workerUrl, { type: 'module' });
    } catch {
      workerUnavailable = true;
      workerPromise = undefined;
      resolve(null);
      return;
    }
    let ready = false;
    worker.addEventListener('message', (event: MessageEvent<WorkerResponse | undefined>) => {
      const msg = event.data;
      if (!msg) return;
      if ('type' in msg) {
        if (!ready && msg.type === 'ready') {
          ready = true;
          resolve(worker);
        }
        return;
      }
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error !== undefined) entry.reject(new Error(msg.error));
      else entry.resolve(msg);
    });
    const fail = (event: ErrorEvent | MessageEvent): void => {
      if (!ready) {
        // Worker could not start (cross-origin, CSP, or missing): fall back to the main thread.
        worker.terminate();
        workerUnavailable = true;
        workerPromise = undefined;
        resolve(null);
        return;
      }
      const message = ('message' in event && event.message) || 'Hunch: embedding worker crashed';
      worker.terminate();
      workerPromise = undefined;
      rejectAll(new Error(message));
    };
    worker.addEventListener('error', fail);
    worker.addEventListener('messageerror', fail);
  });
  return workerPromise;
}

function callWorker(worker: Worker, message: { type: 'load' }): Promise<WorkerLoadReply>;
function callWorker(
  worker: Worker,
  message: { type: 'embed'; input: string },
): Promise<WorkerEmbedReply>;
function callWorker(
  worker: Worker,
  message: WorkerCommand,
): Promise<WorkerLoadReply | WorkerEmbedReply> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      const request: WorkerRequest = { id, config: resolvedConfig(), ...message };
      worker.postMessage(request);
    } catch (error) {
      pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function enqueueMain<T>(task: () => Promise<T>): Promise<T> {
  const next = mainQueue.then(task, task);
  mainQueue = next.then(
    () => {},
    () => {},
  );
  return next;
}

function loadMain(): Promise<LoadedEmbedModel> {
  mainLoaded ??= loadEmbedModel(resolvedConfig());
  // A failed load (offline, say) is tried again next time.
  mainLoaded.catch(() => {
    mainLoaded = undefined;
  });
  return mainLoaded;
}

async function load(): Promise<{ worker: true } | LoadedEmbedModel> {
  const worker = await startWorker();
  if (worker) {
    await callWorker(worker, { type: 'load' });
    return { worker: true };
  }
  return loadMain();
}

/** The model's sentence embedding of an already-prompted input, at its full size. */
async function embed(input: string): Promise<Float32Array> {
  const worker = await startWorker();
  if (worker) {
    const { vector } = await callWorker(worker, { type: 'embed', input });
    return vector instanceof Float32Array ? vector : new Float32Array(vector);
  }
  return enqueueMain(async () => runEmbedModel(await loadMain(), input, config.model));
}

/** Little-endian float32, base64: what the REST route expects. */
function encode(vector: Float32Array): string {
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
async function store(post: EmbeddablePost): Promise<void> {
  const vector = await embed(post.input);
  await apiFetch({
    path: `/hunch/v1/posts/${post.id}/vector`,
    method: 'PUT',
    data: { hash: post.hash, vector: encode(vector) },
  });
}

/** Embeds a published or scheduled post unless its stored vector is current. */
async function embedPost(id: number): Promise<EmbedPostResult> {
  const post = await apiFetch<PostInputResponse>({ path: `/hunch/v1/posts/${id}/input` });
  if ((!post.indexed && !post.embeddable) || post.current) {
    return { stored: false, skipped: true };
  }
  await store(post);
  return { stored: true, skipped: false };
}

window.hunchEmbed = { embed, embedPost, store, encode, load };
