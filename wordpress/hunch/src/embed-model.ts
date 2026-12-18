/**
 * Shared Transformers.js loading and inference for `embed.ts` (main-thread fallback) and
 * `embed-worker.ts` (dedicated Web Worker).
 */

import type {
  EmbedTransformersModule,
  HunchModelInfo,
  LoadedEmbedModel,
  ResolvedEmbedConfig,
} from './types.ts';

/** Releases a loaded model and tokenizer, ignoring disposal errors. */
export async function disposeEmbedModel(loaded: Partial<LoadedEmbedModel>): Promise<void> {
  await Promise.resolve(loaded.model?.dispose?.()).catch(() => {});
  await Promise.resolve(loaded.tokenizer?.dispose?.()).catch(() => {});
}

/** Dynamically imports Transformers.js and loads the configured tokenizer and model together. */
export async function loadEmbedModel(config: ResolvedEmbedConfig): Promise<LoadedEmbedModel> {
  const mod = (await import(config.transformersUrl)) as EmbedTransformersModule;
  const { id, revision, dtype, file } = config.model;
  const [tokResult, modResult] = await Promise.allSettled([
    mod.AutoTokenizer.from_pretrained(id, { revision }),
    mod.AutoModel.from_pretrained(id, {
      revision,
      dtype,
      ...(file && { model_file_name: file }),
    }),
  ]);
  if (tokResult.status === 'rejected') {
    if (modResult.status === 'fulfilled') await disposeEmbedModel({ model: modResult.value });
    throw tokResult.reason;
  }
  if (modResult.status === 'rejected') {
    await disposeEmbedModel({ tokenizer: tokResult.value });
    throw modResult.reason;
  }
  return { tokenizer: tokResult.value, model: modResult.value };
}

/** Computes the model's full-size sentence embedding for an already-prompted input. */
export async function runEmbedModel(
  { tokenizer, model }: LoadedEmbedModel,
  input: string,
  info: HunchModelInfo,
): Promise<Float32Array> {
  const result = await model(
    tokenizer([input], { padding: true, truncation: true, max_length: 2048 }),
  );
  const tensor = result.sentence_embedding;
  const dims = info.nativeDims;
  if (!tensor || tensor.dims[1] !== dims) {
    throw new Error(`Hunch: ${info.id} did not return ${dims} dims`);
  }
  return Float32Array.from(tensor.data.subarray(0, dims));
}
