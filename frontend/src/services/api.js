import { io } from 'socket.io-client';
import Dexie from 'dexie';
import { supabase, signInWithPassword, signOut as supabaseSignOut, isSupabaseConfigured } from './supabase';
import { buildCompressedPhotoFormData } from '../utils/imageCompressor';

// -------------------------------------------------------------
// IndexedDB for Offline-First Field Work (Lazily initialized)
// -------------------------------------------------------------
// One database per signed-in user and API server, so one person's cached
// sheets and pins never show up for another account or another environment.
const LEGACY_OFFLINE_DB = 'PunchListOfflineDB';
let _localDbInstance = null;
let _localDbName = null;
let _legacyChecked = false;

function offlineUserId() {
  try {
    const user = JSON.parse(localStorage.getItem('punchlist_user') || 'null');
    if (user && user.id && !user.isDemo) return String(user.id);
  } catch { /* fall through */ }
  return null;
}

export function offlineDbName(userId = offlineUserId()) {
  const origin = (import.meta.env.VITE_API_URL || (typeof window !== 'undefined' ? window.location.origin : '') || 'local')
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '');
  return `${LEGACY_OFFLINE_DB}:${userId || 'signed-out'}@${origin}`;
}

// The old shared database held whoever's data was cached last. Move any
// changes still waiting to sync to the signed-in user, then delete it.
async function retireLegacyOfflineDb(db, userId) {
  try {
    if (!userId || !(await Dexie.exists(LEGACY_OFFLINE_DB))) return;
    const legacy = new Dexie(LEGACY_OFFLINE_DB);
    await legacy.open();
    const queued = legacy.tables.some((t) => t.name === 'syncQueue') ? await legacy.table('syncQueue').toArray() : [];
    legacy.close();
    if (queued.length > 0) {
      await db.syncQueue.bulkAdd(queued.map(({ id: _id, ...item }) => item));
    }
    await Dexie.delete(LEGACY_OFFLINE_DB);
  } catch (err) {
    console.warn('Could not retire the old offline cache:', err);
  }
}

function getLocalDb() {
  const name = offlineDbName();
  if (_localDbInstance && _localDbName !== name) {
    _localDbInstance.close();
    _localDbInstance = null;
  }
  if (!_localDbInstance) {
    _localDbName = name;
    _localDbInstance = new Dexie(name);
    _localDbInstance.version(1).stores({
      projects: 'id, name, status',
      sheets: 'id, project_id, sheet_number',
      pins: 'id, sheet_id, project_id, status, item_number',
      markups: 'id, sheet_id',
      syncQueue: '++id, entity, type, data, timestamp'
    });
    _localDbInstance.version(2).stores({
      projects: 'id, name, status',
      sheets: 'id, project_id, sheet_number',
      pins: 'id, sheet_id, project_id, status, item_number',
      markups: 'id, sheet_id',
      photos: 'id, project_id, pin_id, created_at',
      syncQueue: '++id, entity, type, data, timestamp'
    });
    if (!_legacyChecked) {
      _legacyChecked = true;
      retireLegacyOfflineDb(_localDbInstance, offlineUserId());
    }
  }
  return _localDbInstance;
}

// Replace what is cached for a project with what the server just returned, so
// rows deleted on the server don't linger. Pins made offline that haven't
// synced yet are kept.
async function replaceCachedRows(table, projectId, rows) {
  const db = getLocalDb();
  await db.transaction('rw', db.table(table), async () => {
    const t = db.table(table);
    if (projectId == null) {
      await t.clear();
    } else {
      await t.where('project_id').equals(projectId).filter((row) => !row.is_offline_pending).delete();
    }
    await t.bulkPut(rows);
  });
}

export const localDb = new Proxy({}, {
  get(_, prop) {
    return getLocalDb()[prop];
  }
});

// Socket.io singleton
const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

const SHORT_CACHE_TTL_MS = 30000;
let _teamCache = null;
let _teamCacheAt = 0;
let _teamInflight = null;
let _companiesCache = null;
let _companiesCacheAt = 0;
let _companiesInflight = null;
const _photosCacheByProject = new Map();
const _photosInflightByProject = new Map();
let _projectsInflight = null;
const _sheetsInflightByProject = new Map();
const _pinsInflightByKey = new Map();

// Reads several screens ask for at once (documents, the audit log, the
// permission matrix). One request serves every caller for a short while;
// a change through this client clears the copy straight away.
const _sharedReads = new Map();
function sharedRead(key, ttlMs, load) {
  const hit = _sharedReads.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = load().catch((err) => {
    if (_sharedReads.get(key)?.promise === promise) _sharedReads.delete(key);
    throw err;
  });
  _sharedReads.set(key, { promise, at: Date.now() });
  return promise;
}
export function forgetSharedReads(prefix = '') {
  for (const key of [..._sharedReads.keys()]) {
    if (key.startsWith(prefix)) _sharedReads.delete(key);
  }
}

function invalidateDirectoryCaches() {
  _teamCache = null;
  _teamCacheAt = 0;
  _companiesCache = null;
  _companiesCacheAt = 0;
}

function invalidateProjectPhotosClientCache(projectId = null) {
  if (projectId) {
    _photosCacheByProject.delete(projectId);
  } else {
    _photosCacheByProject.clear();
  }
}
const SOCKET_ORIGIN = (import.meta.env.VITE_SOCKET_URL || API_ORIGIN || '').replace(/\/$/, '');

let socket = null;

export function getSocket() {
  const isVercelServerless =
    typeof window !== 'undefined' &&
    window.location.hostname.endsWith('.vercel.app') &&
    !import.meta.env.VITE_SOCKET_URL;
  if (isVercelServerless || import.meta.env.VITE_DISABLE_SOCKET === 'true') {
    return null;
  }
  if (!socket) {
    socket = io(SOCKET_ORIGIN || window.location.origin, {
      // The server refuses connections without a valid token (sent on every (re)connect).
      auth: (cb) => {
        getToken().then((token) => cb({ token })).catch(() => cb({}));
      },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 10,
      reconnectionDelay: 1000
    });
  }
  return socket;
}

/** Close the socket so the next getSocket() connects with the current user's token. */
export function resetSocket() {
  if (socket) {
    try { socket.disconnect(); } catch (_) {}
    socket = null;
  }
}

// Check network status
export function isOnline() {
  return navigator.onLine;
}

// -------------------------------------------------------------
// AUTH TOKEN MANAGEMENT
// Supabase is the primary source; localStorage is the legacy fallback
// for demo/offline tokens created before Supabase integration.
// -------------------------------------------------------------
const TOKEN_KEY = 'punchlist_auth_token';

/** Get the current auth token (Supabase session preferred, legacy fallback). */
export async function getToken() {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) return data.session.access_token;
  } catch (_) {}
  return localStorage.getItem(TOKEN_KEY);
}

/** Store a legacy local token (used only for demo/seed login). */
export function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}

/** Remove the legacy local token. */
export function removeToken() {
  localStorage.removeItem(TOKEN_KEY);
}

/** Prefix API-relative paths ("/api/...") with VITE_API_URL when the API is on another origin. */
export function resolveApiUrl(url) {
  if (typeof url === 'string' && url.startsWith('/api/') && API_ORIGIN) return `${API_ORIGIN}${url}`;
  return url;
}

// Authenticated fetch wrapper — attaches JWT to every request
async function authFetch(url, options = {}) {
  const token = await getToken();
  const headers = { ...(options.headers || {}) };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return fetch(url, { ...options, headers });
}

// -------------------------------------------------------------
// API CLIENT
// -------------------------------------------------------------
const BASE_URL = API_ORIGIN ? `${API_ORIGIN}/api` : '/api';

let _meInFlightPromise = null;

export const api = {
  // AUTH
  /**
   * Authenticate against the backend database first, falling back to Supabase Auth
   * only if backend login does not succeed and Supabase is configured.
   */
  async login(email, password) {
    try {
      const backendRes = await fetch(`${BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (backendRes.ok) {
        const data = await backendRes.json();
        if (data.token) setToken(data.token);
        return data;
      }

      if (backendRes.status === 403 || backendRes.status === 429) {
        const errData = await backendRes.json().catch(() => ({}));
        const fallback = backendRes.status === 429
          ? 'Too many sign-in attempts. Wait a few minutes, then try again.'
          : 'Account access denied.';
        const authErr = new Error(errData.detail || errData.error || fallback);
        authErr.isAuthRejection = true;
        throw authErr;
      }
    } catch (backendErr) {
      if (backendErr?.isAuthRejection) throw backendErr;
      console.warn('Backend login unavailable:', backendErr);
    }

    if (isSupabaseConfigured) {
      try {
        const { session, error } = await signInWithPassword(email, password);

        if (session && !error) {
          const res = await fetch(`${BASE_URL}/auth/supabase-callback`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${session.access_token}`,
            },
          });

          if (!res.ok) {
            await supabaseSignOut().catch(() => {});
            const errData = await res.json().catch(() => ({}));
            const authErr = new Error(errData.detail || 'Account is not authorized for this workspace.');
            authErr.isAuthRejection = true;
            throw authErr;
          }

          const userProfile = await res.json();
          return { token: session.access_token, user: userProfile };
        }
      } catch (supaErr) {
        if (supaErr?.isAuthRejection) throw supaErr;
        console.warn('Supabase sign-in failed:', supaErr);
      }
    }

    throw new Error('Invalid email or password');
  },

  async getMe() {
    if (_meInFlightPromise) {
      return _meInFlightPromise;
    }
    _meInFlightPromise = (async () => {
      const res = await authFetch(`${BASE_URL}/auth/me`);
      if (!res.ok) throw new Error('Not authenticated');
      return await res.json();
    })().finally(() => {
      _meInFlightPromise = null;
    });
    return _meInFlightPromise;
  },

  async updateProfile(payload) {
    const res = await authFetch(`${BASE_URL}/auth/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Failed to update profile');
    }
    return await res.json();
  },

  /** Whether the server offers the read-only demo. Any failure means "no". */
  async getDemoStatus() {
    try {
      const res = await fetch(`${BASE_URL}/auth/demo-status`);
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data?.enabled);
    } catch {
      return false;
    }
  },

  /** Start a read-only demo session (the server must have DEMO_MODE_ENABLED). */
  async startDemoSession() {
    const res = await fetch(`${BASE_URL}/auth/demo-session`, { method: 'POST' });
    if (!res.ok) throw new Error('Demo is not available');
    const { token } = await res.json();
    if (!token) throw new Error('Demo is not available');
    setToken(token);
    return token;
  },

  async logout() {
    // Keep changes still waiting to sync; drop the cached project data.
    try {
      await Promise.all(['projects', 'sheets', 'pins', 'photos', 'markups'].map((t) => localDb[t].clear()));
    } catch (err) {
      console.warn('Could not clear the offline cache:', err);
    }
    resetSocket();
    forgetSharedReads();
    invalidateDirectoryCaches();
    invalidateProjectPhotosClientCache();
    removeToken();
    try { await supabaseSignOut(); } catch (_) {}
  },

  // PROJECTS
  async getProjects() {
    if (_projectsInflight) return _projectsInflight;
    _projectsInflight = (async () => {
      try {
        if (!navigator.onLine) {
          return await localDb.projects.toArray();
        }
        const res = await authFetch(`${BASE_URL}/projects`);
        if (!res.ok) throw new Error('Failed to fetch projects');
        const data = await res.json();
        // Cache in IndexedDB
        await replaceCachedRows('projects', null, data);
        return data;
      } catch (err) {
        console.warn('Falling back to local projects cache:', err);
        return await localDb.projects.toArray();
      }
    })();
    try {
      return await _projectsInflight;
    } finally {
      _projectsInflight = null;
    }
  },

  async updateProject(projectId, payload) {
    const res = await authFetch(`${BASE_URL}/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(detail.detail || 'Could not save the project.');
    }
    const updated = await res.json();
    try { await localDb.projects.put(updated); } catch { /* cache is best effort */ }
    return updated;
  },

  async createProject(payload) {
    const res = await authFetch(`${BASE_URL}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Failed to create project');
    const created = await res.json();
    await localDb.projects.put(created);
    return created;
  },

  async assignProjectGc(projectId, gcUserId) {
    const res = await authFetch(`${BASE_URL}/projects/${projectId}/assign-gc`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gc_user_id: gcUserId })
    });
    if (!res.ok) throw new Error('Failed to assign General Contractor');
    return await res.json();
  },

  async getProjectMembers(projectId) {
    const res = await authFetch(`${BASE_URL}/projects/${projectId}/members`);
    if (!res.ok) throw new Error('Failed to fetch project members');
    return await res.json();
  },

  async addProjectMember(projectId, userId, role = 'sub_contractor') {
    const res = await authFetch(`${BASE_URL}/projects/${projectId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, role })
    });
    if (!res.ok) throw new Error('Failed to add team member');
    return await res.json();
  },

  async removeProjectMember(projectId, userId) {
    const res = await authFetch(`${BASE_URL}/projects/${projectId}/members/${userId}`, {
      method: 'DELETE'
    });
    if (!res.ok) throw new Error('Failed to remove team member');
    return await res.json();
  },

  // SHEETS
  async getSheets(projectId) {
    if (_sheetsInflightByProject.has(projectId)) {
      return _sheetsInflightByProject.get(projectId);
    }
    const reqPromise = (async () => {
      try {
        if (!navigator.onLine) {
          return await localDb.sheets.where('project_id').equals(projectId).toArray();
        }
        const res = await authFetch(`${BASE_URL}/projects/${projectId}/sheets`);
        if (!res.ok) throw new Error('Failed to fetch sheets');
        const data = await res.json();
        await replaceCachedRows('sheets', projectId, data);
        return data;
      } catch (err) {
        console.warn('Falling back to local sheets cache:', err);
        return await localDb.sheets.where('project_id').equals(projectId).toArray();
      }
    })();
    _sheetsInflightByProject.set(projectId, reqPromise);
    try {
      return await reqPromise;
    } finally {
      _sheetsInflightByProject.delete(projectId);
    }
  },

  async uploadDrawingSet(projectId, formData) {
    forgetSharedReads('documents');
    const token = await getToken();
    const res = await fetch(`${BASE_URL}/projects/${projectId}/sheets/upload`, {
      method: 'POST',
      headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      body: formData
    });
    if (!res.ok) throw new Error('Failed to upload drawing set PDF');
    return await res.json();
  },

  /**
   * uploadRaw(endpoint, formData)
   * Generic authenticated multipart upload — used by BlueprintUploadModal
   * for both PDF sheets (/api/projects/:id/sheets/upload) and image blueprints
   * (/api/projects/:id/blueprints/upload).
   */
  async uploadRaw(endpoint, formData) {
    const token = await getToken();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      body: formData
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Upload failed' }));
      throw new Error(err.error || `Upload failed (${res.status})`);
    }
    return await res.json();
  },

  /**
   * uploadBlueprint(projectId, formData)
   * Upload a single image blueprint (PNG / JPEG / TIFF) to the project.
   */
  async uploadBlueprint(projectId, formData) {
    return this.uploadRaw(`${BASE_URL}/projects/${projectId}/blueprints/upload`, formData);
  },

  /**
   * uploadSheetVersion(sheetId, formData)
   * Upload the latest version / revision file for a given building sheet.
   * Preserves all existing pins and markups.
   */
  async uploadSheetVersion(sheetId, formData) {
    forgetSharedReads('documents');
    return this.uploadRaw(`${BASE_URL}/sheets/${sheetId}/versions`, formData);
  },

  /**
   * getSheetVersions(sheetId)
   * Retrieve the version history timeline for a sheet.
   */
  async getSheetVersions(sheetId) {
    const res = await authFetch(`${BASE_URL}/sheets/${sheetId}/versions`);
    if (!res.ok) throw new Error('Failed to fetch sheet versions');
    return await res.json();
  },

  async getCachedSheets(projectId) {
    try {
      return projectId
        ? await localDb.sheets.where('project_id').equals(projectId).toArray()
        : await localDb.sheets.toArray();
    } catch {
      return [];
    }
  },

  // PINS
  async getCachedProjectPins(projectId) {
    try {
      return projectId
        ? await localDb.pins.where('project_id').equals(projectId).toArray()
        : await localDb.pins.toArray();
    } catch {
      return [];
    }
  },

  async getAllProjectPins(projectId, params = {}) {
    const qs = new URLSearchParams(params).toString();
    const inflightKey = `${projectId}:${qs}`;
    if (_pinsInflightByKey.has(inflightKey)) {
      return _pinsInflightByKey.get(inflightKey);
    }
    const reqPromise = (async () => {
      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          return await this.getCachedProjectPins(projectId);
        }
        const res = await authFetch(`${BASE_URL}/projects/${projectId}/pins${qs ? '?' + qs : ''}`);
        if (!res.ok) throw new Error('Failed to fetch project pins');
        const data = await res.json();
        const hasFilters = Boolean(params.status || params.discipline || params.priority || params.search);
        if (Array.isArray(data) && !hasFilters) {
          try {
            await replaceCachedRows('pins', projectId, data);
          } catch (_) {}
        }
        return data;
      } catch (err) {
        const cached = await this.getCachedProjectPins(projectId);
        if (cached.length > 0) return cached;
        throw err;
      }
    })();
    _pinsInflightByKey.set(inflightKey, reqPromise);
    try {
      return await reqPromise;
    } finally {
      _pinsInflightByKey.delete(inflightKey);
    }
  },

  async getPin(id) {
    const res = await authFetch(`${BASE_URL}/pins/${id}`);
    if (!res.ok) throw new Error('Pin not found');
    return await res.json();
  },

  async createPin(payload) {
    const { photoFile, ...pinData } = payload;

    if (!navigator.onLine) {
      const offlinePin = {
        ...pinData,
        id: `offline-pin-${Date.now()}`,
        item_number: 900 + Math.floor(Math.random() * 99),
        created_at: new Date().toISOString(),
        is_offline_pending: true
      };
      await localDb.pins.put(offlinePin);
      await localDb.syncQueue.add({
        entity: 'pin',
        type: 'create',
        data: offlinePin,
        timestamp: Date.now()
      });
      return offlinePin;
    }

    const res = await authFetch(`${BASE_URL}/pins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pinData)
    });
    if (!res.ok) throw new Error('Failed to create pin');
    const created = await res.json();

    if (photoFile) {
      try {
        const formData = await buildCompressedPhotoFormData(photoFile, {
          caption: pinData.title || 'Inspection Photo',
          type: 'issue',
        });
        const photo = await this.uploadPhoto(created.id, formData);
        created.photos = [photo];
      } catch (err) {
        console.warn('Failed to upload initial photo attachment:', err);
      }
    }

    await localDb.pins.put(created);
    return created;
  },

  async updatePin(id, payload) {
    if (!navigator.onLine) {
      const existing = await localDb.pins.get(id);
      const updated = { ...existing, ...payload, is_offline_pending: true };
      await localDb.pins.put(updated);
      await localDb.syncQueue.add({
        entity: 'pin',
        type: 'update',
        data: { id, ...payload },
        timestamp: Date.now()
      });
      return updated;
    }

    const res = await authFetch(`${BASE_URL}/pins/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Failed to update pin');
    const updated = await res.json();
    // The server has the change; the device cache is best effort
    try { if (updated?.id) await localDb.pins.put(updated); } catch (err) { console.warn('Could not cache the updated pin:', err); }
    return updated;
  },

  async updatePinStatus(id, status, comment = '') {
    const res = await authFetch(`${BASE_URL}/pins/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, comment })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      // FastAPI puts the reason in "detail" (e.g. a role that may not make this change)
      const reason = typeof err.detail === 'string' ? err.detail : err.error;
      throw new Error(reason || 'Couldn’t change the status.');
    }
    const updated = await res.json();
    // The server has the change; the device cache is best effort
    try { if (updated?.id) await localDb.pins.put(updated); } catch (err) { console.warn('Could not cache the updated pin:', err); }
    return updated;
  },

  async assignPin(id, payload) {
    const res = await authFetch(`${BASE_URL}/pins/${id}/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const reason = typeof err.detail === 'string' ? err.detail : err.error;
      throw new Error(reason || 'Couldn’t assign the punch item.');
    }
    const updated = await res.json();
    // The server has the change; the device cache is best effort
    try { if (updated?.id) await localDb.pins.put(updated); } catch (err) { console.warn('Could not cache the updated pin:', err); }
    return updated;
  },

  // COMPANIES & AUDIT LOGS
  async getCompanies({ force = false } = {}) {
    const now = Date.now();
    if (!force && _companiesCache && (now - _companiesCacheAt) < SHORT_CACHE_TTL_MS) {
      return _companiesCache;
    }
    if (!force && _companiesInflight) return _companiesInflight;
    _companiesInflight = (async () => {
      const res = await authFetch(`${BASE_URL}/companies`);
      if (!res.ok) throw new Error('Failed to fetch companies');
      const data = await res.json();
      _companiesCache = data;
      _companiesCacheAt = Date.now();
      return data;
    })();
    try {
      return await _companiesInflight;
    } finally {
      _companiesInflight = null;
    }
  },

  async createCompany(payload) {
    const res = await authFetch(`${BASE_URL}/companies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create company' }));
      throw new Error(err.error || 'Failed to create company');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async updateCompany(id, payload) {
    const res = await authFetch(`${BASE_URL}/companies/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update company' }));
      throw new Error(err.error || 'Failed to update company');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async deleteCompany(id) {
    const res = await authFetch(`${BASE_URL}/companies/${id}`, {
      method: 'DELETE'
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete company' }));
      throw new Error(err.error || 'Failed to delete company');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  // PHOTOS
  async uploadPhoto(pinId, formData) {
    const token = await getToken();
    const res = await fetch(`${BASE_URL}/pins/${pinId}/photos`, {
      method: 'POST',
      headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      body: formData
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || err.error || 'Failed to upload photo');
    }
    const created = await res.json();
    invalidateProjectPhotosClientCache();
    try {
      if (created?.id && localDb.photos) {
        await localDb.photos.put({ ...created, pin_id: created.pin_id || pinId });
      }
    } catch (_) {}
    return created;
  },

  async getCachedProjectPhotos(projectId) {
    if (!projectId) return [];
    const mem = _photosCacheByProject.get(projectId);
    if (mem && Array.isArray(mem.data)) {
      return mem.data;
    }
    try {
      if (!localDb.photos) return [];
      const rows = await localDb.photos.where('project_id').equals(projectId).toArray();
      return rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    } catch {
      return [];
    }
  },

  async getProjectPhotos(projectId, { force = false } = {}) {
    if (!projectId) return [];
    const now = Date.now();
    const cached = _photosCacheByProject.get(projectId);
    if (!force && cached && (now - cached.at) < SHORT_CACHE_TTL_MS) {
      return cached.data;
    }
    if (!force && _photosInflightByProject.has(projectId)) {
      return _photosInflightByProject.get(projectId);
    }

    const reqPromise = (async () => {
      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          return await this.getCachedProjectPhotos(projectId);
        }
        const res = await authFetch(`${BASE_URL}/projects/${projectId}/photos`);
        if (!res.ok) throw new Error('Failed to fetch project photos');
        const data = await res.json();
        const rows = Array.isArray(data) ? data : [];
        _photosCacheByProject.set(projectId, { data: rows, at: Date.now() });
        try {
          if (localDb.photos) {
            await localDb.photos.where('project_id').equals(projectId).delete();
            if (rows.length > 0) {
              await localDb.photos.bulkPut(
                rows.map((ph) => ({ ...ph, project_id: ph.project_id || projectId }))
              );
            }
          }
        } catch (_) {}
        return rows;
      } catch (err) {
        const fallback = await this.getCachedProjectPhotos(projectId);
        if (fallback.length > 0) return fallback;
        throw err;
      }
    })();

    _photosInflightByProject.set(projectId, reqPromise);
    try {
      return await reqPromise;
    } finally {
      _photosInflightByProject.delete(projectId);
    }
  },

  // COMMENTS & FIELD REPORTS
  async addComment(pinId, payload) {
    const res = await authFetch(`${BASE_URL}/pins/${pinId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || err.error || 'Failed to post comment');
    }
    return await res.json();
  },

  async getProjectComments(projectId) {
    const res = await authFetch(`${BASE_URL}/projects/${projectId}/comments`);
    if (!res.ok) throw new Error('Failed to fetch project comments');
    return await res.json();
  },

  // DOCUMENTS
  async getDocuments(params = {}) {
    const cleanParams = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
    );
    const qs = new URLSearchParams(cleanParams).toString();
    return sharedRead(`documents?${qs}`, 15000, async () => {
      const res = await authFetch(`${BASE_URL}/documents${qs ? '?' + qs : ''}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || err.error || 'Failed to fetch documents');
      }
      return await res.json();
    });
  },

  async uploadDocument(formData) {
    forgetSharedReads('documents');
    const token = await getToken();
    const res = await fetch(`${BASE_URL}/documents/upload`, {
      method: 'POST',
      headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      body: formData
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to upload document' }));
      throw new Error(err.detail || err.error || 'Upload failed');
    }
    return await res.json();
  },

  async deleteDocument(id) {
    forgetSharedReads('documents');
    const res = await authFetch(`${BASE_URL}/documents/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || err.error || 'Failed to delete document');
    }
    return await res.json();
  },

  async openOrDownloadDocument(doc, { download = false } = {}) {
    if (!doc?.id) throw new Error('Invalid document');
    const q = download ? '?download=1' : '';
    const fileUrl = doc.url && doc.url.startsWith('/api/')
      ? `${API_ORIGIN}${doc.url}${q}`
      : `${BASE_URL}/documents/${doc.id}/file${q}`;
    const res = await authFetch(fileUrl);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || err.error || 'Unable to retrieve document file');
    }
    const blob = await res.blob();
    const blobUrl = window.URL.createObjectURL(blob);
    const filename = doc.file_name || doc.name || 'document';
    if (download) {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1500);
    } else {
      const win = window.open(blobUrl, '_blank', 'noopener,noreferrer');
      if (!win) {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
      setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
    }
  },

  // AUDIT LOGS
  async getAuditLogs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return sharedRead(`audit-logs?${qs}`, 10000, async () => {
      const res = await authFetch(`${BASE_URL}/audit-logs${qs ? '?' + qs : ''}`);
      if (!res.ok) throw new Error('Failed to fetch audit logs');
      return await res.json();
    });
  },

  async createAuditLog(payload) {
    forgetSharedReads('audit-logs');
    const res = await authFetch(`${BASE_URL}/audit-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Failed to record audit log');
    return await res.json();
  },

  async clearAuditLogs(projectId) {
    forgetSharedReads('audit-logs');
    const qs = projectId ? `?project_id=${projectId}` : '';
    const res = await authFetch(`${BASE_URL}/audit-logs${qs}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to clear audit logs');
    return await res.json();
  },

  // RBAC MATRIX
  async getRolePermissions() {
    return sharedRead('rbac', 60000, async () => {
      const res = await authFetch(`${BASE_URL}/rbac/permissions`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || err.error || 'Failed to fetch role permissions');
      }
      return await res.json();
    });
  },

  async saveRolePermissions(permissions) {
    forgetSharedReads('rbac');
    const res = await authFetch(`${BASE_URL}/rbac/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || err.error || 'Failed to save role permissions');
    }
    return await res.json();
  },

  async resetRolePermissions() {
    const res = await authFetch(`${BASE_URL}/rbac/permissions/reset`, { method: 'POST' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || err.error || 'Failed to reset role permissions');
    }
    return await res.json();
  },

  // ONBOARDING & CREDENTIAL HANDOFF
  async verifyInvitation(token) {
    const res = await fetch(`${BASE_URL}/auth/invitation?token=${encodeURIComponent(token)}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Invitation verification failed' }));
      throw new Error(err.detail || err.error || 'Invalid or expired invitation token');
    }
    return await res.json();
  },

  async completeOnboarding({ token, password }) {
    const res = await fetch(`${BASE_URL}/auth/complete-onboarding`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to complete onboarding' }));
      throw new Error(err.detail || err.error || 'Password setup failed');
    }
    const data = await res.json();
    if (data.token) {
      setToken(data.token);
    }
    return data;
  },

  // TEAM & APPROVAL LIFECYCLE
  async getTeam({ force = false } = {}) {
    const now = Date.now();
    if (!force && _teamCache && (now - _teamCacheAt) < SHORT_CACHE_TTL_MS) {
      return _teamCache;
    }
    if (!force && _teamInflight) return _teamInflight;
    _teamInflight = (async () => {
      const res = await authFetch(`${BASE_URL}/team`);
      if (!res.ok) throw new Error('Failed to fetch team members');
      const data = await res.json();
      _teamCache = data;
      _teamCacheAt = Date.now();
      return data;
    })();
    try {
      return await _teamInflight;
    } finally {
      _teamInflight = null;
    }
  },

  async addTeamMember(payload) {
    const res = await authFetch(`${BASE_URL}/team`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to add team member' }));
      throw new Error(err.detail || err.error || 'Failed to add team member');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async approveTeamMember(userId) {
    const res = await authFetch(`${BASE_URL}/team/${userId}/approve`, {
      method: 'POST'
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to approve account' }));
      throw new Error(err.detail || err.error || 'Failed to approve account');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async rejectTeamMember(userId, reason) {
    const res = await authFetch(`${BASE_URL}/team/${userId}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to reject account' }));
      throw new Error(err.detail || err.error || 'Failed to reject account');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async suspendTeamMember(userId) {
    const res = await authFetch(`${BASE_URL}/team/${userId}/suspend`, {
      method: 'POST'
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to suspend account' }));
      throw new Error(err.detail || err.error || 'Failed to suspend account');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async reactivateTeamMember(userId) {
    const res = await authFetch(`${BASE_URL}/team/${userId}/reactivate`, {
      method: 'POST'
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to reactivate account' }));
      throw new Error(err.detail || err.error || 'Failed to reactivate account');
    }
    invalidateDirectoryCaches();
    return await res.json();
  },

  async resendInvitation(userId) {
    const res = await authFetch(`${BASE_URL}/team/${userId}/resend-invitation`, {
      method: 'POST'
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to resend invitation' }));
      throw new Error(err.detail || err.error || 'Failed to resend invitation');
    }
    return await res.json();
  },

  async deleteTeamMember(id) {
    const res = await authFetch(`${BASE_URL}/team/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to remove team member');
    invalidateDirectoryCaches();
    return await res.json();
  },

  // OFFLINE CACHE & SYNC QUEUE
  getOfflineSyncPrefs() {
    try {
      const raw = localStorage.getItem('punchlist_offline_prefs');
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          autoSyncCellular: Boolean(parsed.autoSyncCellular),
          backgroundSync: parsed.backgroundSync !== false
        };
      }
    } catch {
      // ignore storage errors
    }
    return { autoSyncCellular: false, backgroundSync: true };
  },

  saveOfflineSyncPrefs(prefs) {
    try {
      localStorage.setItem('punchlist_offline_prefs', JSON.stringify({
        autoSyncCellular: Boolean(prefs.autoSyncCellular),
        backgroundSync: prefs.backgroundSync !== false
      }));
    } catch {
      // ignore storage errors
    }
  },

  async getOfflineCacheStats() {
    try {
      const [sheetsCount, pinsCount, queuedCount] = await Promise.all([
        localDb.sheets.count(),
        localDb.pins.count(),
        localDb.syncQueue.count()
      ]);
      return { sheetsCount, pinsCount, queuedCount };
    } catch (err) {
      console.warn('Could not read IndexedDB cache stats:', err);
      return { sheetsCount: 0, pinsCount: 0, queuedCount: 0 };
    }
  },

  async purgeOfflineCache() {
    try {
      await Promise.all([
        localDb.sheets.clear(),
        localDb.pins.clear(),
        localDb.markups.clear(),
        localDb.photos.clear(),
        localDb.projects.clear()
      ]);
    } catch (err) {
      console.warn('Failed to purge IndexedDB cache:', err);
    }
    return this.getOfflineCacheStats();
  },

  async processSyncQueue() {
    if (!navigator.onLine) return { synced: 0 };
    const queue = await localDb.syncQueue.toArray();
    if (queue.length === 0) return { synced: 0 };

    try {
      const res = await authFetch(`${BASE_URL}/sync/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mutations: queue })
      });
      if (res.ok) {
        const result = await res.json();
        const ids = queue.map((item) => item.id).filter((id) => id !== undefined);
        if (ids.length > 0) {
          await localDb.syncQueue.bulkDelete(ids);
        } else {
          await localDb.syncQueue.clear();
        }
        // The synced pins now exist on the server under their real ids
        const offlinePinIds = queue
          .filter((item) => item.entity === 'pin' && item.type === 'create' && item.data?.id)
          .map((item) => item.data.id);
        if (offlinePinIds.length > 0) await localDb.pins.bulkDelete(offlinePinIds);
        return { synced: result.syncedCount ?? queue.length };
      }
    } catch (err) {
      console.error('Failed to sync offline queue:', err);
    }
    return { synced: 0 };
  },

  /**
   * Download a project, sheet, or single-pin deliverable (.pdf, .xlsx, .csv).
   */
  async exportProjectDeliverable({
    projectId,
    projectCode = 'PRJ',
    format = 'punch-report',
    sheetId = null,
    pinId = null,
    pinIds = null,
    itemNumber = null,
  }) {
    if (!projectId) {
      throw new Error('No active project selected.');
    }

    const params = new URLSearchParams();
    const selection = Array.isArray(pinIds) ? pinIds.filter(Boolean) : [];
    if (pinId) {
      params.set('pinId', pinId);
    } else if (selection.length > 0) {
      params.set('pinIds', selection.join(','));
    } else if (sheetId && sheetId !== 'all') {
      params.set('sheetId', sheetId);
    }
    const qs = params.toString() ? `?${params.toString()}` : '';

    const suffixByFormat = {
      'annotated-pdf': 'Annotated_PlanSet.pdf',
      'punch-report': 'PunchList_Report.pdf',
      excel: 'Project_Report.xlsx',
      csv: 'PunchList.csv',
    };
    const suffix = suffixByFormat[format] || 'PunchList.csv';
    const prefix = pinId
      ? `${projectCode}_Pin_${itemNumber || pinId}`
      : selection.length > 0 ? `${projectCode}_${selection.length}_Items` : projectCode;
    const filename = `${prefix}_${suffix}`;
    const url = `${BASE_URL}/projects/${projectId}/export/${format}${qs}`;

    const token = await getToken();
    if (!token) {
      throw new Error('Authentication required: please sign in again.');
    }

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({ detail: `Server error (${res.status})` }));
      throw new Error(errData.detail || errData.error || `Export failed with status ${res.status}`);
    }

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(objectUrl);
  }
};
