/**
 * Milestone 4 on the synthetic dataset: Hunch beats the popularity baseline on nDCG@10.
 * The same run is a small ablation (two sizes) from one embedding pass.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { pairedDifference } from '../../eval/metrics.ts';
import { tempDir } from '../helpers.ts';

interface Result {
  rows: { ranker: string; metrics: { ndcg10: number; auc: number } }[];
  impressions: number;
  items: number;
  catalogs: {
    label: string;
    dims: number;
    embedded: number;
    cached: number;
    bytesPerItem: number;
  }[];
  comparisons: { a: string; b: string; mean: number; stderr: number; ci95: [number, number] }[];
}

test('synthetic evaluation: beats popularity across models, one embedding pass per model', async () => {
  const out = await tempDir();
  // One process keeps CI time flat: model A at 64 and 128 dims (two catalogs), model B at its
  // own 96 dims, and only the default weights.
  await promisify(execFile)(process.execPath, [
    'eval/run.ts',
    '--dataset',
    'synthetic',
    '--models',
    'a,b@96',
    '--dims',
    '64,128',
    '--variants',
    'default',
    '--name',
    'ablation',
    '--out',
    out,
    '--cache',
    join(out, 'cache'),
  ]);
  const result = JSON.parse(await readFile(join(out, 'ablation.json'), 'utf8')) as Result;
  const row = (prefix: string) => result.rows.find((r) => r.ranker.startsWith(prefix))!.metrics;
  const popularity = row('popularity');
  const modelA = row('Hunch, model A (128 dims): profile + popularity (default');
  const modelB = row('Hunch, model B (96 dims): profile + popularity (default');
  assert.ok(modelA.ndcg10 > popularity.ndcg10 + 0.2, `${modelA.ndcg10} vs ${popularity.ndcg10}`);
  assert.ok(modelB.ndcg10 > popularity.ndcg10 + 0.2);
  assert.ok(row('random').auc > 0.45 && row('random').auc < 0.55);
  assert.ok(result.impressions > 1000);

  // Ablation: the two catalogs of model A share one embedding pass (the first build embeds,
  // the second only truncates and quantizes).
  assert.deepEqual(
    result.catalogs.map((c) => c.label),
    ['model A (64 dims)', 'model A (128 dims)', 'model B (96 dims)'],
  );
  for (const c of result.catalogs) assert.equal(c.embedded + c.cached, result.items);
  // From an empty cache: the first catalog of model A embeds everything, the second nothing.
  assert.equal(result.catalogs[0]!.embedded, result.items);
  assert.equal(result.catalogs[1]!.embedded, 0, result.catalogs[1]!.label);
  const perItem = (label: string) => result.catalogs.find((c) => c.label === label)!.bytesPerItem;
  assert.ok(perItem('model A (128 dims)') > perItem('model A (64 dims)'));
  assert.deepEqual(
    result.comparisons.map((c) => `${c.a} → ${c.b}`),
    ['model A (64 dims) → model A (128 dims)'],
  );
  const more = result.comparisons[0]!;
  assert.ok(more.mean > 0 && more.ci95[0] > 0, 'twice the dimensions ranks better here');
});

test('pairedDifference: mean, standard error and a bootstrap interval of b − a', () => {
  const a = [0.1, 0.5, 0.3, 0.9, 0.2, 0.4];
  const same = pairedDifference(a, a);
  assert.deepEqual(same, { mean: 0, stderr: 0, ci95: [0, 0] });

  const shifted = pairedDifference(
    a.map((x) => x + 0.25),
    a,
  );
  assert.ok(Math.abs(shifted.mean - 0.25) < 1e-12);
  assert.ok(shifted.stderr < 1e-12);

  // Differences of +1 and −1 in equal numbers: mean 0, standard error 1 / sqrt(n − 1).
  const n = 400;
  const b = Array.from({ length: n }, (_, i) => (i % 2 ? 1 : -1));
  const zero = new Array<number>(n).fill(0);
  const noisy = pairedDifference(b, zero);
  assert.equal(noisy.mean, 0);
  assert.ok(Math.abs(noisy.stderr - 1 / Math.sqrt(n - 1)) < 1e-12);
  // The 95% interval is about ±1.96 standard errors around the mean, and deterministic.
  assert.ok(noisy.ci95[0] < -1.5 * noisy.stderr && noisy.ci95[0] > -2.5 * noisy.stderr);
  assert.ok(noisy.ci95[1] > 1.5 * noisy.stderr && noisy.ci95[1] < 2.5 * noisy.stderr);
  assert.deepEqual(pairedDifference(b, zero), noisy);

  assert.throws(() => pairedDifference([1, 2], [1]), RangeError);
  for (const resamples of [0, -1, 2.5, Number.NaN]) {
    assert.throws(() => pairedDifference(b, zero, resamples), RangeError, String(resamples));
  }
});

test('eval run: rejects an empty --variants list and writes results for a single impression', async () => {
  const out = await tempDir();
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [
      'eval/run.ts',
      '--dataset',
      'synthetic',
      '--models',
      'a',
      '--dims',
      '64,128',
      '--out',
      out,
      '--cache',
      join(out, 'cache'),
      ...args,
    ]);
  await assert.rejects(run('--variants', ','), /--variants/);
  await run('--variants', 'default', '--impressions', '1', '--name', 'one');
  const result = JSON.parse(await readFile(join(out, 'one.json'), 'utf8')) as Result;
  assert.equal(result.impressions, 1);
  assert.deepEqual(result.comparisons, []);
});
