/**
 * The ranking function (ADR 0001, "Ranking").
 *
 *   rel(c)   = (sim(c) - min sim) / (max sim - min sim)      over the candidates, in [0, 1]
 *   rec(c)   = 0.5 ^ (age(c) / recencyHalfLife)              (0 without a date)
 *   base(c)  = wSim * conf * rel(c) + wPrior * (1 - conf) * prior(c) + wRec * rec(c)
 *   red(c)   = max_{s in picked} rescaled cos(c, s)            (same rescaling as rel)
 *   pick     = argmax_c  (1 - diversity) * base(c) - diversity * red(c)
 *
 * Ties go to the higher prior, then the lower candidate index, so the result is deterministic.
 */

/** The weights of the ranking function's terms (ADR 0001). Not stable: they may change in any release. */
export interface ScoreWeights {
  /** Weight of the (rescaled) similarity, scaled by the confidence in the query. */
  similarity: number;
  /** Weight of the site's cold-start prior, scaled by the lack of confidence. */
  prior: number;
  /** Weight of the recency boost. */
  recency: number;
}

export interface RankOptions {
  /** How many results to return. */
  n: number;
  /** Trust in the query, in [0, 1]. */
  confidence: number;
  weights: ScoreWeights;
  /** MMR trade-off in [0, 1]: 0 is pure relevance, 1 is pure novelty. */
  diversity: number;
  /** Candidates considered by MMR, best `base` first (at least `n`). */
  poolSize: number;
}

export interface Ranked {
  /** Candidate's position in the input columns. */
  index: number;
  /** The MMR objective when the candidate was picked. */
  score: number;
  /** base(c), before the diversity penalty. */
  base: number;
  /** Raw cosine similarity to the query. */
  similarity: number;
  /** Similarity rescaled over the candidates, in [0, 1]. */
  relevance: number;
  prior: number;
  recency: number;
  /** Highest rescaled similarity to an already picked result (0 for the first). */
  redundancy: number;
}

export const DEFAULT_WEIGHTS: Readonly<ScoreWeights> = Object.freeze({
  similarity: 1,
  prior: 0.5,
  recency: 0.1,
});

/** The ranking's inputs, one entry per candidate. */
export interface RankColumns {
  /** Cosine similarity of each candidate to the query, in [-1, 1]. */
  similarity: ArrayLike<number>;
  /** Site-provided cold-start prior of each candidate, in [0, 1]. */
  prior: ArrayLike<number>;
  /** Recency of each candidate, in [0, 1]. */
  recency: ArrayLike<number>;
  /** Cosine similarity between candidates `i` and `j` (`j` already picked), for diversity. */
  pairwise(i: number, j: number): number;
}

/** Ranks candidates from their columns and returns the best `options.n`, most relevant first. */
export function rank(columns: RankColumns, options: RankOptions): Ranked[] {
  const { n, confidence, weights } = options;
  const diversity = Math.min(1, Math.max(0, options.diversity || 0));
  const { similarity: sims, prior: priors, recency: recencies } = columns;
  const count = sims.length;
  if (!(n > 0) || count === 0) return [];
  let min = Infinity;
  let max = -Infinity;
  for (let k = 0; k < count; k++) {
    const sim = sims[k]!;
    if (sim < min) min = sim;
    if (sim > max) max = sim;
  }
  const spread = max - min;
  const rescale = (sim: number): number =>
    spread > 1e-9 ? Math.min(1, Math.max(0, (sim - min) / spread)) : 0;
  const wSim = weights.similarity * confidence;
  const wPrior = weights.prior * (1 - confidence);
  const wRec = weights.recency;
  const base = new Float64Array(count);
  const indices = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    base[k] = wSim * rescale(sims[k]!) + wPrior * priors[k]! + wRec * recencies[k]!;
    indices[k] = k;
  }
  const size = Math.min(count, Math.max(n, options.poolSize || 0));
  indices.sort((a, b) => base[b]! - base[a]! || priors[b]! - priors[a]! || a - b);
  const pool: Ranked[] = Array.from(indices.subarray(0, size), (k) => {
    const similarity = sims[k]!;
    const score = base[k]!;
    return {
      index: k,
      base: score,
      similarity,
      relevance: rescale(similarity),
      prior: priors[k]!,
      recency: recencies[k]!,
      score,
      redundancy: 0,
    };
  });
  if (diversity <= 0) return pool.slice(0, n);

  const picked: Ranked[] = [];
  const redundancy = new Float64Array(pool.length);
  const taken = new Uint8Array(pool.length);
  while (picked.length < n && picked.length < pool.length) {
    let best = -1;
    let bestScore = -Infinity;
    for (let k = 0; k < pool.length; k++) {
      if (taken[k]) continue;
      const score = (1 - diversity) * pool[k]!.base - diversity * redundancy[k]!;
      if (score > bestScore) {
        best = k;
        bestScore = score;
      }
    }
    if (best === -1) break;
    const chosen = pool[best]!;
    taken[best] = 1;
    picked.push({ ...chosen, score: bestScore, redundancy: redundancy[best]! });
    for (let k = 0; k < pool.length; k++) {
      if (taken[k]) continue;
      const sim = rescale(columns.pairwise(pool[k]!.index, chosen.index));
      if (sim > redundancy[k]!) redundancy[k] = sim;
    }
  }
  return picked;
}

/** 0.5 ^ (age / halfLife) for a time in milliseconds (NaN: no date); 1 for future dates. */
export function recencyAt(time: number, now: number, halfLifeDays: number): number {
  if (Number.isNaN(time)) return 0;
  const ageDays = Math.max(0, now - time) / 86_400_000;
  if (ageDays === 0) return 1;
  return halfLifeDays > 0 ? 0.5 ** (ageDays / halfLifeDays) : 0;
}
