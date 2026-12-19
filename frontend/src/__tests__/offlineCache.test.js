import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../services/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  isSupabaseConfigured: false,
}));

const { api, localDb, offlineDbName } = await import('../services/api');

const signIn = (id) => localStorage.setItem('punchlist_user', JSON.stringify({ id, name: `User ${id}` }));
const respondWith = (body) => vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => body });

describe('offline cache', () => {
  beforeEach(() => {
    signIn('u1');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const name of await Dexie.getDatabaseNames()) await Dexie.delete(name);
  });

  it('keeps a separate database for each user and API server', () => {
    expect(offlineDbName('u1')).not.toBe(offlineDbName('u2'));
    expect(offlineDbName('u1')).toMatch(/^PunchListOfflineDB:u1@/);
    expect(offlineDbName(null)).toMatch(/:signed-out@/);
  });

  it('does not show one user\u2019s cached sheets to another', async () => {
    await localDb.sheets.put({ id: 's1', project_id: 'p1', sheet_number: 'A-101' });
    expect(await api.getCachedSheets('p1')).toHaveLength(1);

    signIn('u2');
    expect(await api.getCachedSheets('p1')).toEqual([]);

    signIn('u1');
    expect(await api.getCachedSheets('p1')).toHaveLength(1);
  });

  it('replaces cached sheets with the server\u2019s list instead of merging', async () => {
    await localDb.sheets.bulkPut([
      { id: 'gone', project_id: 'p1', sheet_number: 'A-100' },
      { id: 'other-project', project_id: 'p2', sheet_number: 'B-1' },
    ]);
    respondWith([{ id: 's2', project_id: 'p1', sheet_number: 'A-102' }]);

    await api.getSheets('p1');

    const ids = (await localDb.sheets.toArray()).map((s) => s.id).sort();
    expect(ids).toEqual(['other-project', 's2']);
  });

  it('keeps pins made offline that have not synced yet', async () => {
    await localDb.pins.bulkPut([
      { id: 'deleted-on-server', project_id: 'p1', status: 'open', item_number: 1 },
      { id: 'offline-pin-1', project_id: 'p1', status: 'open', item_number: 950, is_offline_pending: true },
    ]);
    respondWith([{ id: 'pin-2', project_id: 'p1', status: 'open', item_number: 2 }]);

    await api.getAllProjectPins('p1');

    const ids = (await localDb.pins.toArray()).map((p) => p.id).sort();
    expect(ids).toEqual(['offline-pin-1', 'pin-2']);
  });

  it('drops an offline pin from the cache once it has synced', async () => {
    const offlinePin = { id: 'offline-pin-7', project_id: 'p1', item_number: 907, is_offline_pending: true };
    await localDb.pins.put(offlinePin);
    await localDb.syncQueue.add({ entity: 'pin', type: 'create', data: offlinePin, timestamp: 1 });
    respondWith({ syncedCount: 1 });

    await api.processSyncQueue();

    expect(await localDb.pins.get('offline-pin-7')).toBeUndefined();
    expect(await localDb.syncQueue.count()).toBe(0);
  });

  it('clears cached project data on sign-out but keeps changes waiting to sync', async () => {
    await localDb.sheets.put({ id: 's1', project_id: 'p1', sheet_number: 'A-101' });
    await localDb.pins.put({ id: 'pin-1', project_id: 'p1', item_number: 1 });
    await localDb.syncQueue.add({ entity: 'pin', type: 'update', data: { id: 'pin-1' }, timestamp: 1 });

    await api.logout();

    expect(await localDb.sheets.count()).toBe(0);
    expect(await localDb.pins.count()).toBe(0);
    expect(await localDb.syncQueue.count()).toBe(1);
  });

  it('moves changes from the old shared database to the signed-in user, then deletes it', async () => {
    // This test needs a fresh module so the one-time check runs again
    vi.resetModules();
    const legacy = new Dexie('PunchListOfflineDB');
    legacy.version(2).stores({ syncQueue: '++id, entity, type, data, timestamp', sheets: 'id, project_id' });
    await legacy.syncQueue.add({ entity: 'pin', type: 'update', data: { id: 'pin-9' }, timestamp: 5 });
    await legacy.sheets.put({ id: 'foreign', project_id: 'p1' });
    legacy.close();

    const fresh = await import('../services/api');
    await fresh.localDb.sheets.count(); // opens the user's database and starts the check
    await vi.waitFor(async () => expect(await Dexie.exists('PunchListOfflineDB')).toBe(false));

    const queued = await fresh.localDb.syncQueue.toArray();
    expect(queued.map((q) => q.data.id)).toEqual(['pin-9']);
    expect(await fresh.api.getCachedSheets('p1')).toEqual([]);
  });
});

describe('shared reads', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks the server once when several screens load documents together', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => [{ id: 'd1' }] });
    const [a, b, c] = await Promise.all([
      api.getDocuments({ project_id: 'shared-p' }),
      api.getDocuments({ project_id: 'shared-p' }),
      api.getDocuments({ project_id: 'shared-p' }),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a).toEqual([{ id: 'd1' }]);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('asks again after a document is uploaded', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => [] });
    await api.getDocuments({ project_id: 'upload-p' });
    await api.uploadDocument(new FormData()).catch(() => {});
    await api.getDocuments({ project_id: 'upload-p' });
    const listCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes('/documents?'));
    expect(listCalls).toHaveLength(2);
  });

  it('does not keep a failed read', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ permissions: [] }) });
    await expect(api.getRolePermissions()).rejects.toThrow();
    await expect(api.getRolePermissions()).resolves.toEqual({ permissions: [] });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
