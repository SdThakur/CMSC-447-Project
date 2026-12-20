import { lazy } from 'react';
import { isChunkLoadError } from '../ui/PageBoundary';

const RELOADED_KEY = 'punchlist-reloaded-for-new-version';

/**
 * React.lazy for a page file. After a new deploy the old file names stop
 * existing; the first time that happens in a tab, reload once to get the new
 * version. If it still fails, the error goes to the PageBoundary.
 */
export function lazyWithRetry(load) {
  return lazy(async () => {
    try {
      const module = await load();
      try { sessionStorage.removeItem(RELOADED_KEY); } catch { /* ignore */ }
      return module;
    } catch (error) {
      let reloaded = true;
      try { reloaded = sessionStorage.getItem(RELOADED_KEY) === '1'; } catch { /* ignore */ }
      if (isChunkLoadError(error) && !reloaded) {
        try { sessionStorage.setItem(RELOADED_KEY, '1'); } catch { /* ignore */ }
        window.location.reload();
        return new Promise(() => {}); // the reload replaces the page
      }
      throw error;
    }
  });
}
