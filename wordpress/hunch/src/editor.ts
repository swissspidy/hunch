/**
 * Block editor: once a published or scheduled post is saved, embed it in this browser and store
 * its vector. If the editor leaves first, "Build index" under Settings → Hunch catches up once the
 * post is published.
 */

import { dispatch, select, subscribe } from '@wordpress/data';
import { store as editorStore } from '@wordpress/editor';
import { __ } from '@wordpress/i18n';
import { store as noticesStore } from '@wordpress/notices';

type EmbeddableStatus = 'publish' | 'future';
type NoticeStatus = 'info' | 'success' | 'warning' | 'error';

interface QueuedEmbed {
  id: number;
  postStatus: EmbeddableStatus;
}

const NOTICE = 'hunch-embed';
let wasSaving = false;
let running: Promise<void> | undefined;
let queued: QueuedEmbed | undefined;

function notice(status: NoticeStatus, message: string): void {
  void dispatch(noticesStore).createNotice(status, message, {
    id: NOTICE,
    type: 'snackbar',
    isDismissible: true,
  });
}

async function embedCurrent(id: number, postStatus: EmbeddableStatus): Promise<void> {
  const scheduled = postStatus === 'future';
  try {
    const slow = setTimeout(
      () => notice('info', __('Hunch: embedding this post in your browser…', 'hunch')),
      1500,
    );
    const result = await window.hunchEmbed.embedPost(id).finally(() => clearTimeout(slow));
    if (result.stored) {
      notice(
        'success',
        scheduled
          ? __('Hunch: vector saved. This post will be added to the index when published.', 'hunch')
          : __('Hunch: vector saved. The index will update shortly.', 'hunch'),
      );
    }
  } catch (error) {
    console.error(error);
    notice(
      'warning',
      scheduled
        ? __(
            'Hunch could not embed this scheduled post here. Save it again to retry, or run "Build index" under Settings → Hunch after it is published.',
            'hunch',
          )
        : __(
            'Hunch could not embed this post here. "Build index" under Settings → Hunch will retry.',
            'hunch',
          ),
    );
  }
}

/**
 * One embed at a time. A save that finishes during a run is queued and embedded after it
 * (embedPost() skips the post if its vector is already current).
 */
function run(id: number, postStatus: EmbeddableStatus): void {
  if (running) {
    queued = { id, postStatus };
    return;
  }
  running = embedCurrent(id, postStatus).finally(() => {
    running = undefined;
    const next = queued;
    queued = undefined;
    if (next !== undefined) run(next.id, next.postStatus);
  });
}

subscribe(() => {
  const editor = select(editorStore);
  if (!editor) return;
  const saving = editor.isSavingPost() && !editor.isAutosavingPost();
  if (wasSaving && !saving && editor.didPostSaveRequestSucceed()) {
    const id = editor.getCurrentPostId();
    const status = editor.getEditedPostAttribute('status');
    if (typeof id === 'number' && (status === 'publish' || status === 'future')) {
      run(id, status);
    }
  }
  wasSaving = saving;
});
