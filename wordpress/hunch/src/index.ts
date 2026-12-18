/**
 * Settings → Hunch: conditional setting rows and the resumable "Build index" runner.
 */

import apiFetch from '@wordpress/api-fetch';
import { __, _n, sprintf } from '@wordpress/i18n';
import type { PendingBatchResponse, RegenerateResponse, WpRestError } from './types.ts';

function isRestError(error: unknown): error is WpRestError {
  return typeof error === 'object' && error !== null;
}

/**
 * Rows that only apply to one choice of another setting (`data-hunch-show`, `setting:value`) are
 * hidden while that setting has another value. Without this script, every row shows.
 */
function initConditionalRows(): void {
  const rows = document.querySelectorAll<HTMLElement>('[data-hunch-show]');
  for (const row of rows) {
    const [key, value] = (row.dataset.hunchShow ?? '').split(':');
    if (!key) continue;
    const select = document.getElementById(`hunch-${key}`);
    if (!(select instanceof HTMLSelectElement)) continue;
    const update = (): void => {
      row.hidden = select.value !== value;
    };
    select.addEventListener('change', update);
    update();
  }
}

/**
 * "Build index": embeds every published post without a current vector, in batches, in this
 * browser, then writes the manifest and shards. Resumable: posts already embedded are skipped, so
 * a stopped or interrupted run continues where it left off.
 */
function initIndexBuilder(): void {
  const root = document.getElementById('hunch-index');
  if (!root) return;
  const build = root.querySelector<HTMLButtonElement>('[data-hunch-build]');
  const stop = root.querySelector<HTMLButtonElement>('[data-hunch-stop]');
  const progress = root.querySelector<HTMLProgressElement>('[data-hunch-progress]');
  const status = root.querySelector<HTMLOutputElement>('[data-hunch-status]');
  if (!build || !stop || !progress || !status) return;
  const total = Number(root.dataset.total) || 0;
  let stopping = false;

  const run = async (): Promise<void> => {
    stopping = false;
    build.disabled = true;
    stop.hidden = false;
    progress.hidden = false;
    progress.value = 0;
    let after = 0;
    let scanned = 0;
    let embedded = 0;
    let failed = 0;
    try {
      status.value = __(
        'Loading the model in this browser (the first time, 200 to 300 MB)…',
        'hunch',
      );
      await window.hunchEmbed.load();
      for (;;) {
        if (stopping) break;
        const batch = await apiFetch<PendingBatchResponse>({
          path: `/hunch/v1/pending?after=${after}&limit=8`,
        });
        if (!batch.done && !(Number(batch.cursor) > after)) {
          throw new Error(
            __('The server returned a stalled cursor while scanning posts.', 'hunch'),
          );
        }
        for (const post of batch.posts) {
          if (stopping) break;
          status.value = sprintf(
            /* translators: %s: post title */
            __('Embedding “%s”…', 'hunch'),
            post.title,
          );
          try {
            await window.hunchEmbed.store(post);
            embedded++;
          } catch (error) {
            // A post edited meanwhile (409) or a bad response: the next run tries again.
            console.error(error);
            failed++;
          }
          after = post.id;
        }
        scanned += batch.scanned;
        // Every pending post up to the cursor was handled (or the run stopped).
        if (!stopping) after = batch.cursor;
        progress.value = total ? Math.min(1, scanned / total) : 1;
        if (batch.done && !stopping) break;
      }
      if (embedded > 0 || !stopping) {
        status.value = __('Writing the index…', 'hunch');
        const prefix = stopping ? __('Stopped.', 'hunch') + ' ' : '';
        const summary = failed
          ? sprintf(
              /* translators: 1: embedded post count, 2: failed post count */
              _n(
                'Embedded %1$d post, %2$d failed.',
                'Embedded %1$d posts, %2$d failed.',
                embedded,
                'hunch',
              ),
              embedded,
              failed,
            )
          : sprintf(
              /* translators: %d: embedded post count */
              _n('Embedded %d post.', 'Embedded %d posts.', embedded, 'hunch'),
              embedded,
            );
        try {
          const state = await apiFetch<RegenerateResponse>({
            path: '/hunch/v1/regenerate',
            method: 'POST',
          });
          const remaining: string[] = [];
          if (state.pending) {
            remaining.push(
              sprintf(
                /* translators: %d: number of posts without a vector */
                __('%d still without a vector', 'hunch'),
                state.pending,
              ),
            );
          }
          if (state.stale) {
            remaining.push(
              sprintf(
                /* translators: %d: number of outdated posts */
                __('%d still outdated', 'hunch'),
                state.stale,
              ),
            );
          }
          const indexLine = remaining.length
            ? sprintf(
                /* translators: 1: indexed post count, 2: comma-separated remaining counts */
                _n(
                  'The index has %1$d post, %2$s.',
                  'The index has %1$d posts, %2$s.',
                  state.count,
                  'hunch',
                ),
                state.count,
                remaining.join(', '),
              )
            : sprintf(
                /* translators: %d: indexed post count */
                _n('The index has %d post.', 'The index has %d posts.', state.count, 'hunch'),
                state.count,
              );
          status.value = `${prefix}${summary} ${indexLine}`;
        } catch (error) {
          if (isRestError(error) && (error.code === 'hunch_busy' || error.data?.status === 409)) {
            status.value = `${prefix}${summary} ${__(
              'Index regeneration is already running; another run is scheduled.',
              'hunch',
            )}`;
          } else {
            throw error;
          }
        }
      } else {
        status.value = __('Stopped.', 'hunch');
      }
      progress.value = stopping ? progress.value : 1;
    } catch (error) {
      console.error(error);
      const message = isRestError(error) && typeof error.message === 'string' ? error.message : '';
      status.value = sprintf(
        /* translators: %s: error message */
        __('Hunch: %s.', 'hunch'),
        message || __('the index could not be built', 'hunch'),
      );
    } finally {
      build.disabled = false;
      stop.hidden = true;
    }
  };

  build.addEventListener('click', () => {
    void run();
  });
  stop.addEventListener('click', () => {
    stopping = true;
  });
}

initConditionalRows();
initIndexBuilder();
