/**
 * The personalization controls block, as on the demo's home page: the visitor's consent switch
 * (when the site leaves consent to the visitor, or to the WP Consent API, whose "preferences"
 * category the switch then sets), pause or resume, export and forget. Withdrawing consent deletes
 * what was stored. Forget works even without an index (no manifest): it then
 * deletes the database directly.
 */

import { __, _n, sprintf } from '@wordpress/i18n';
import type { HunchDigestElement } from '../../../src/elements/digest.ts';
import type { HunchForYouElement } from '../../../src/elements/for-you.ts';

type RefreshableList = HTMLElement &
  Partial<Pick<HunchForYouElement | HunchDigestElement, 'refresh'>>;

const CONSENT_KEY = 'hunch-consent';
const CATEGORY = 'preferences';
const DATABASE = 'hunch';
const roots = [...document.querySelectorAll<HTMLElement>('[data-hunch-controls]')];
const updaters: Array<() => Promise<void>> = [];

/** Every controls block on the page shows the same state. */
function syncAll(): void {
  for (const update of updaters) update().catch((error: unknown) => console.error(error));
}

function refreshLists(): void {
  for (const list of document.querySelectorAll<RefreshableList>('hunch-for-you, hunch-digest')) {
    list.refresh?.();
  }
}

/** Deletes everything Hunch stored in this browser, with or without the catalog. */
async function forget(manifest: string): Promise<void> {
  if (manifest && window.Hunch) {
    try {
      await (await window.Hunch.shared(manifest)).forget();
      return;
    } catch (error) {
      console.error(error); // The manifest did not load: delete the database itself.
    }
  }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Could not delete Hunch database'));
  });
}

/** With the WP Consent API, its functions are the consent manager's. */
function consentApi(root: HTMLElement): boolean {
  return (
    root.dataset.consent === 'wp-consent-api' &&
    typeof window.wp_has_consent === 'function' &&
    typeof window.wp_set_consent === 'function'
  );
}

function storedConsent(root: HTMLElement): boolean {
  // The consent hook the page runs on (Hunch_Front::consent_js()), which reads the API.
  if (root.dataset.consent === 'wp-consent-api') {
    const consent = window.HunchConfig?.consent;
    return consentApi(root) && typeof consent === 'function' && consent() === true;
  }
  try {
    return localStorage.getItem(CONSENT_KEY) === 'yes';
  } catch {
    return false;
  }
}

function formatRemembered(count: number, paused: boolean): string {
  if (paused) {
    return sprintf(
      /* translators: %d: number of items remembered in the browser */
      _n(
        '%d item remembered in this browser (paused).',
        '%d items remembered in this browser (paused).',
        count,
        'hunch',
      ),
      count,
    );
  }
  return sprintf(
    /* translators: %d: number of items remembered in the browser */
    _n(
      '%d item remembered in this browser.',
      '%d items remembered in this browser.',
      count,
      'hunch',
    ),
    count,
  );
}

function setup(root: HTMLElement): void {
  const manifest = root.dataset.manifest || '';
  const consent = root.querySelector<HTMLInputElement>('[data-hunch-consent]');
  const pause = root.querySelector<HTMLButtonElement>('[data-hunch-pause]');
  const status = root.querySelector<HTMLOutputElement>('[data-hunch-status]');
  const shared = () => {
    if (!window.Hunch) return Promise.reject(new Error('Hunch client is not loaded'));
    return window.Hunch.shared(manifest);
  };
  const on = (
    el: HTMLInputElement | HTMLButtonElement | null,
    listener: () => Promise<void>,
  ): void => {
    el?.addEventListener(el.type === 'checkbox' ? 'change' : 'click', () => {
      listener().catch((error: unknown) => {
        console.error(error);
        if (status) status.value = __('That did not work in this browser.', 'hunch');
      });
    });
  };

  async function update(): Promise<void> {
    if (consent) consent.checked = storedConsent(root);
    if (!manifest) {
      if (status) {
        status.value = __(
          'Personalization is off. Forget deletes anything stored earlier.',
          'hunch',
        );
      }
      return;
    }
    const hunch = await shared();
    if (!(await hunch.consented())) {
      if (status) {
        status.value = __(
          'Personalization is off: nothing new is recorded. Forget deletes anything stored earlier.',
          'hunch',
        );
      }
      if (pause) pause.textContent = __('Pause', 'hunch');
      return;
    }
    const { signals } = await hunch.export();
    const paused = await hunch.paused();
    if (pause) pause.textContent = paused ? __('Resume', 'hunch') : __('Pause', 'hunch');
    if (status) status.value = formatRemembered(signals.length, paused);
  }
  updaters.push(update);

  if (consent) {
    on(consent, async () => {
      if (root.dataset.consent === 'wp-consent-api' && !consentApi(root)) {
        // The API's script did not load: its choice can't be stored, and a local one is ignored.
        consent.checked = false;
        if (status) {
          status.value = __(
            'Your choice could not be saved, so personalization stays off.',
            'hunch',
          );
        }
        return;
      }
      if (consentApi(root)) {
        // The consent manager stores the choice and tells every listener, Hunch's included
        // (withdrawing deletes what was stored, see consent_cleanup()).
        window.wp_set_consent?.(CATEGORY, consent.checked ? 'allow' : 'deny');
        if (!consent.checked) await forget(manifest);
      } else if (consent.checked) {
        try {
          localStorage.setItem(CONSENT_KEY, 'yes');
        } catch {
          consent.checked = false;
          if (status) {
            status.value = __(
              'This browser did not let the site save your choice, so personalization stays off.',
              'hunch',
            );
          }
          return;
        }
      } else {
        try {
          localStorage.removeItem(CONSENT_KEY);
        } catch {
          // Nothing was stored, so there is nothing to remove.
        }
        await forget(manifest);
      }
      syncAll();
      refreshLists();
    });
  }
  on(pause, async () => {
    const hunch = await shared();
    if (await hunch.paused()) await hunch.resume();
    else await hunch.pause();
    syncAll();
  });
  on(root.querySelector<HTMLButtonElement>('[data-hunch-forget]'), async () => {
    await forget(manifest);
    syncAll();
    refreshLists();
  });
  on(root.querySelector<HTMLButtonElement>('[data-hunch-export]'), async () => {
    const data = await (await shared()).export();
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hunch-signals.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  // The controls are disabled in the markup until they work.
  for (const control of root.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
    'input, button',
  )) {
    control.disabled = false;
  }
}

roots.forEach(setup);
syncAll();

// Deleted elsewhere on the page (the WP Consent API's withdrawal, see consent_cleanup()).
document.addEventListener('hunch:forgotten', () => {
  syncAll();
  refreshLists();
});
// Consent given or withdrawn in the consent manager's banner (only the API's mode reads it).
document.addEventListener('wp_listen_for_consent_change', (event) => {
  if (event.detail?.[CATEGORY] === undefined || !roots.some(consentApi)) return;
  syncAll();
  refreshLists();
});
