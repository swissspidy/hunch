/**
 * Block editor: once a published post is saved, embed it in this browser and store its vector.
 * If the editor leaves first, "Build index" under Settings → Hunch catches up.
 */
(function () {
  'use strict';
  const { select, dispatch, subscribe } = wp.data;
  const { __ } = wp.i18n;
  const NOTICE = 'hunch-embed';
  let wasSaving = false;
  let running;
  let queued;

  function notice(status, message) {
    dispatch('core/notices').createNotice(status, message, {
      id: NOTICE,
      type: 'snackbar',
      isDismissible: true,
    });
  }

  async function embedCurrent(id) {
    try {
      const slow = setTimeout(
        () => notice('info', __('Hunch: embedding this post in your browser…', 'hunch')),
        1500,
      );
      const result = await window.hunchEmbed.embedPost(id).finally(() => clearTimeout(slow));
      if (result.stored) notice('success', __('Hunch: this post is in the index.', 'hunch'));
    } catch (error) {
      console.error(error);
      notice(
        'warning',
        __(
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
  function run(id) {
    if (running) {
      queued = id;
      return;
    }
    running = embedCurrent(id).finally(() => {
      running = undefined;
      const next = queued;
      queued = undefined;
      if (next !== undefined) run(next);
    });
  }

  subscribe(() => {
    const editor = select('core/editor');
    if (!editor) return;
    const saving = editor.isSavingPost() && !editor.isAutosavingPost();
    if (wasSaving && !saving && editor.didPostSaveRequestSucceed()) {
      const id = editor.getCurrentPostId();
      const status = editor.getEditedPostAttribute('status');
      if (status === 'publish' || status === 'future') run(id);
    }
    wasSaving = saving;
  });
})();
