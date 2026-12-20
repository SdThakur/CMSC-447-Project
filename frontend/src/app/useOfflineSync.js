import { useState, useEffect } from 'react';
import { api } from '../services/api';

/** Online/offline state and the number of changes waiting to sync. */
export function useOfflineSync({ isAuthenticated }) {
  const [syncState, setSyncState] = useState(() => (typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'synced')); // 'synced' | 'syncing' | 'offline'
  const [queuedCount, setQueuedCount] = useState(0);

  // Sync online/offline status & IndexedDB queue count
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    let active = true;

    const refreshQueue = async () => {
      const stats = await api.getOfflineCacheStats();
      if (active) setQueuedCount(stats.queuedCount || 0);
    };
    refreshQueue();

    const onOnline = async () => {
      const prefs = api.getOfflineSyncPrefs();
      if (prefs.backgroundSync) {
        setSyncState('syncing');
        await api.processSyncQueue();
      }
      await refreshQueue();
      if (active) setSyncState('synced');
    };
    const onOffline = () => {
      if (active) setSyncState('offline');
      refreshQueue();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    // Edits made offline land in the queue from many places; keep the badge's count true
    const poll = setInterval(refreshQueue, 15000);
    return () => {
      active = false;
      clearInterval(poll);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [isAuthenticated]);

  // Sync now: send queued offline changes (no-op when offline or nothing is waiting)
  const handleToggleSyncState = async () => {
    const stats = await api.getOfflineCacheStats();
    const waiting = stats.queuedCount || 0;
    setQueuedCount(waiting);
    if (!navigator.onLine) {
      setSyncState('offline');
      return;
    }
    if (waiting === 0) {
      setSyncState('synced');
      return;
    }
    setSyncState('syncing');
    try {
      await api.processSyncQueue();
    } finally {
      const after = await api.getOfflineCacheStats();
      setQueuedCount(after.queuedCount || 0);
      setSyncState(navigator.onLine ? 'synced' : 'offline');
    }
  };

  return { syncState, queuedCount, handleToggleSyncState };
}
