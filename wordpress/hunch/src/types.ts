/**
 * Shared types for the WordPress plugin's browser scripts, matching `Hunch_Catalog`,
 * `Hunch_Rest` and `Hunch_Admin` (ADR 0007).
 */

import type {
  TransformersModel,
  TransformersModule,
  TransformersTokenizer,
} from '../../../src/query/index.ts';

/** Active embedding model, as returned by `Hunch_Catalog::model_info()`. */
export interface HunchModelInfo {
  id: string;
  revision: string;
  dtype: string;
  file: string | null;
  nativeDims: number;
}

/** `window.hunchEmbedConfig`, injected before `assets/embed.js` by `Hunch_Admin::register_scripts()`. */
export interface HunchEmbedConfig {
  model: HunchModelInfo;
  transformersUrl: string;
  workerUrl?: string;
}

/** Config sent to the embedding worker with `transformersUrl` resolved to an absolute URL. */
export interface ResolvedEmbedConfig {
  model: HunchModelInfo;
  transformersUrl: string;
}

/** A post payload accepted by `window.hunchEmbed.store()`. */
export interface EmbeddablePost {
  id: number;
  input: string;
  hash: string;
}

/** Response from `GET /hunch/v1/posts/<id>/input`. */
export interface PostInputResponse extends EmbeddablePost {
  indexed: boolean;
  embeddable: boolean;
  current: boolean;
  model: HunchModelInfo;
}

/** One entry in `GET /hunch/v1/pending`'s `posts` array. */
interface PendingPost extends EmbeddablePost {
  title: string;
}

/** Response from `GET /hunch/v1/pending`. */
export interface PendingBatchResponse {
  model: HunchModelInfo;
  posts: PendingPost[];
  cursor: number;
  done: boolean;
  scanned: number;
}

/** Response from `POST /hunch/v1/regenerate` (`Hunch_Catalog::write()`). */
export interface RegenerateResponse {
  version: string | null;
  count: number;
  pending: number;
  stale: number;
  reconciledModel: string;
  generatedAt: string;
  catalogs: Record<string, unknown>;
  languages: string[];
}

/** Error shape rejected by `@wordpress/api-fetch` for a `WP_Error` REST response. */
export interface WpRestError {
  code?: string;
  message?: string;
  data?: { status?: number };
}

type DisposableTokenizer = TransformersTokenizer & {
  dispose?(): unknown;
};

/** Subset of `@huggingface/transformers` used by wp-admin embedding. */
export type EmbedTransformersModule = Omit<TransformersModule, 'AutoTokenizer'> & {
  AutoTokenizer: {
    from_pretrained(id: string, options: object): Promise<DisposableTokenizer>;
  };
};

/** Loaded tokenizer and model pair. */
export interface LoadedEmbedModel {
  tokenizer: DisposableTokenizer;
  model: TransformersModel;
}

/** Outcome of `window.hunchEmbed.embedPost()`. */
export interface EmbedPostResult {
  stored: boolean;
  skipped: boolean;
}

/** Public API exposed on `window.hunchEmbed` by `assets/embed.js`. */
export interface HunchEmbedApi {
  load(): Promise<{ worker: true } | LoadedEmbedModel>;
  embed(input: string): Promise<Float32Array>;
  encode(vector: Float32Array): string;
  store(post: EmbeddablePost): Promise<void>;
  embedPost(id: number): Promise<EmbedPostResult>;
}

/** Commands sent from `embed.ts` to `embed-worker.ts`. */
export type WorkerCommand = { type: 'load' } | { type: 'embed'; input: string };

/** Full message payload sent from `embed.ts` to `embed-worker.ts`. */
export type WorkerRequest = WorkerCommand & {
  id: number;
  config: ResolvedEmbedConfig;
};

/** Successful reply to a `load` command. */
export interface WorkerLoadReply {
  id: number;
  ok: true;
  error?: undefined;
}

/** Successful reply to an `embed` command. */
export interface WorkerEmbedReply {
  id: number;
  vector: Float32Array;
  error?: undefined;
}

/** Failed reply to any worker command. */
interface WorkerErrorReply {
  id: number;
  error: string;
}

/** Messages posted back from `embed-worker.ts` to `embed.ts`. */
export type WorkerResponse =
  | { type: 'ready' }
  | WorkerLoadReply
  | WorkerEmbedReply
  | WorkerErrorReply;
