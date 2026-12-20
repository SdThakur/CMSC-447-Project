import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { Toast, PageBoundary } from './ui';
import { lazyWithRetry } from './utils/lazyWithRetry';

// ── Critical path: load these synchronously (needed for first paint) ────────
import { api, getSocket } from './services/api';
import { supabase } from './services/supabase';
import { hasCapability, hydrateRolePermissions } from './data/rbac';
import { normalizePin, normalizePinComment, normalizePinHistoryEntry } from './utils/pinNormalize';
import { buildCompressedPhotoFormData } from './utils/imageCompressor';

// ── Lazy-loaded pages: each becomes its own JS chunk ───────────────────────
// Chunks only download when the user first visits that section; after a new
// deploy, a missing chunk reloads the tab once (utils/lazyWithRetry.js).
const LoginPage             = lazyWithRetry(() => import('./components/LoginPage'));
const AppShell              = lazyWithRetry(() => import('./components/AppShell'));
const Dashboard             = lazyWithRetry(() => import('./components/Dashboard'));
const BlueprintViewer       = lazyWithRetry(() => import('./components/BlueprintViewer'));
const DocumentsPage         = lazyWithRetry(() => import('./components/DocumentsPage'));
const PhotosPage            = lazyWithRetry(() => import('./components/PhotosPage'));
const TeamPage              = lazyWithRetry(() => import('./components/TeamPage'));
const SettingsPage          = lazyWithRetry(() => import('./components/SettingsPage'));
const PrivacyPolicy         = lazyWithRetry(() => import('./components/PrivacyPolicy'));
const TermsAndConditions    = lazyWithRetry(() => import('./components/TermsAndConditions'));
const OnboardingPage        = lazyWithRetry(() => import('./components/OnboardingPage'));
const LandingPage           = lazyWithRetry(() => import('./components/LandingPage'));

// ── Lazy-loaded modals: only load when modal opens ──
const QuickSearchModal      = lazyWithRetry(() => import('./components/QuickSearchModal'));
const NewPunchModal         = lazyWithRetry(() => import('./components/NewPunchModal'));
const BlueprintUploadModal  = lazyWithRetry(() => import('./components/BlueprintUploadModal'));
const ExportModal           = lazyWithRetry(() => import('./components/ExportModal'));
const PhotoZoomLightbox     = lazyWithRetry(() => import('./components/PhotoZoomLightbox'));

// ── Lightweight full-screen loader shown while any chunk is downloading ─────
function PageLoader() {
  return (
    <div style={{
      position: 'fixed', inset: 0, display: 'flex', alignItems: 'center',
      justifyContent: 'center', backgroundColor: 'var(--bg, #F8F7F4)',
      zIndex: 9999, gap: 12, fontFamily: 'var(--font-sans, Inter, sans-serif)',
    }}>
      <span style={{
        width: 20, height: 20, borderRadius: '50%',
        border: '2.5px solid #D97706', borderTopColor: 'transparent',
        animation: 'ui-spin 0.7s linear infinite', display: 'inline-block',
      }} />
      <span style={{ fontSize: 14, color: '#78716C', fontWeight: 500 }}>Loading…</span>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

import {
  PROJECTS,
  SHEETS,
  INITIAL_PUNCH_ITEMS,
  TRADE_PARTNERS,
  DOCUMENTS,
  FIELD_PHOTOS
} from './data/constants';
import { umbcBuildings, getBuildingById, sheetMatchesBuildingAndFloor } from './data/umbcBuildings';

import './styles/theme.css';

const DEMO_USER = {
  id: 'demo-visitor',
  name: 'Demo Visitor',
  email: 'demo@punchlistpro.demo',
  role: 'owner',
  company: 'Guest Walkthrough (Read-Only)',
  // No photo: the avatar shows the person's initials
  avatar: null,
  avatar_url: null,
  isDemo: true,
};


const PAGE_NAMES = {
  dashboard: 'The dashboard',
  blueprints: 'The drawing viewer',
  documents: 'Documents',
  photos: 'Photos',
  team: 'Team',
  settings: 'Settings',
};

const VALID_WORKSPACE_MODULES = new Set(['dashboard', 'blueprints', 'documents', 'photos', 'team', 'settings']);
const VALID_PUBLIC_VIEWS = new Set(['landing', 'login', 'demo', 'privacy', 'terms']);

function parseLocationRoute() {
  if (typeof window === 'undefined') {
    return { module: 'dashboard', publicView: 'landing', buildingId: null, floorId: null, sheetId: null, pinId: null };
  }
  const pathSeg = (window.location.pathname || '/').replace(/^\/+|\/+$/g, '').split('/')[0].toLowerCase();
  const params = new URLSearchParams(window.location.search || '');
  const tabParam = (params.get('tab') || '').toLowerCase();
  const module = VALID_WORKSPACE_MODULES.has(pathSeg)
    ? pathSeg
    : (VALID_WORKSPACE_MODULES.has(tabParam) ? tabParam : 'dashboard');

  let publicView = 'landing';
  if (params.get('publicView') && VALID_PUBLIC_VIEWS.has(params.get('publicView'))) {
    publicView = params.get('publicView');
  } else if (pathSeg === 'login') {
    publicView = 'login';
  } else if (pathSeg === 'privacy') {
    publicView = 'privacy';
  } else if (pathSeg === 'terms') {
    publicView = 'terms';
  } else if (pathSeg === 'demo') {
    publicView = 'demo';
  }

  return {
    module,
    publicView,
    buildingId: params.get('building') || null,
    floorId: params.get('floor') || null,
    sheetId: params.get('sheet') || null,
    pinId: params.get('pin') || null,
  };
}

export default function App() {
  // -------------------------------------------------------------
  // AUTH STATE & INITIALIZATION
  // -------------------------------------------------------------
  const hasCachedSessionToken = () => {
    try {
      const savedUser = localStorage.getItem('punchlist_user');
      const savedToken = localStorage.getItem('punchlist_auth_token');
      return Boolean(savedUser && savedToken);
    } catch (_) {
      return false;
    }
  };

  const [authInitializing, setAuthInitializing] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get('auth') === 'true') return false;
      if (hasCachedSessionToken()) return false;
    } catch (_) {}
    return true;
  });
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get('auth') === 'true') return true;
      if (hasCachedSessionToken()) return true;
    } catch (_) {}
    return false;
  });
  const [publicView, setPublicView] = useState(() => parseLocationRoute().publicView);
  const [loginNotice, setLoginNotice] = useState('');
  const [onboardingToken, setOnboardingToken] = useState(() => {
    try {
      if (typeof window === 'undefined') return null;
      const searchParams = new URLSearchParams(window.location.search);
      const sToken = searchParams.get('token') || searchParams.get('onboard_token');
      if (sToken) return sToken;
      if (window.location.hash) {
        const hash = window.location.hash.replace(/^#/, '');
        const qIdx = hash.indexOf('?');
        if (qIdx !== -1) {
          const hParams = new URLSearchParams(hash.substring(qIdx));
          return hParams.get('token') || hParams.get('onboard_token');
        }
      }
    } catch (_) {}
    return null;
  });
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem('punchlist_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        const av = parsed.avatar_url || parsed.avatar;
        if (av) {
          parsed.avatar = av;
          parsed.avatar_url = av;
        }
        parsed.isDemo = Boolean(parsed.isDemo && parsed.email === 'demo@punchlistpro.demo');
        return parsed;
      }
      return DEMO_USER;
    } catch {
      return DEMO_USER;
    }
  });

  // Internal helper: map any user object (Supabase or local) to app state & persist
  const _handleLoginUser = useCallback((userInfo) => {
    if (!userInfo) return;
    const isDemoUser = Boolean(userInfo.isDemo && userInfo.email === 'demo@punchlistpro.demo');
    const resolvedAvatar = userInfo.avatar_url || userInfo.avatar || null;
    const finalUser = {
      ...userInfo,
      isDemo: isDemoUser,
      avatar: resolvedAvatar,
      avatar_url: resolvedAvatar,
      name: userInfo.name || userInfo.email?.split('@')[0] || 'Field User',
      company: userInfo.company || userInfo.organization || 'UMBC Facility Operations',
    };
    setCurrentUser(finalUser);
    try {
      localStorage.setItem('punchlist_user', JSON.stringify(finalUser));
    } catch (_) {}
    setIsAuthenticated(true);
  }, []);

  const handleLogout = useCallback(async () => {
    setIsAuthenticated(false);
    setPublicView('landing');
    setSelectedPinId(null);
    setProjectDocuments([]);
    setSheets([]);
    setPunchItems([]);
    setCurrentUser(DEMO_USER);
    // api.logout clears this user's offline cache, so it runs while the
    // saved user still says whose cache that is.
    try {
      await api.logout();
    } catch (_) {}
    try {
      localStorage.removeItem('punchlist_user');
      localStorage.removeItem('punchlist_auth_token');
    } catch (_) {}
  }, []);

  // -------------------------------------------------------------
  // PROJECT, BUILDING, FLOOR & SHEET CASCADING STATE
  // -------------------------------------------------------------
  const [projects, setProjects] = useState(PROJECTS);
  const [activeProject, setActiveProject] = useState(PROJECTS[0]);
  const [activeBuilding, setActiveBuilding] = useState(() => PROJECTS[0]?.buildings?.[0] || null);
  const [activeFloor, setActiveFloor] = useState(() => PROJECTS[0]?.buildings?.[0]?.floors?.[0] || null);
  const [sheets, setSheets] = useState(SHEETS);
  const [activeSheet, setActiveSheet] = useState(() => SHEETS[0] || null);

  // Track whether we've done the initial DB project load so we don't
  // overwrite a user's project selection on subsequent renders.
  const [projectsLoaded, setProjectsLoaded] = useState(false);

  // -------------------------------------------------------------
  // UMBC CAMPUS BUILDING & FLOOR SELECTION STATE
  // -------------------------------------------------------------
  const [selectedBuildingId, setSelectedBuildingId] = useState(() => parseLocationRoute().buildingId);
  const [selectedFloorId, setSelectedFloorId] = useState(() => parseLocationRoute().floorId);

  // -------------------------------------------------------------
  // PUNCH LIST & APP DATA STATE
  // -------------------------------------------------------------
  const [punchItems, setPunchItems] = useState(INITIAL_PUNCH_ITEMS);
  // Latest list for handlers that run later (an Undo tapped seconds after the change)
  const punchItemsRef = useRef(punchItems);
  punchItemsRef.current = punchItems;
  const [projectDocuments, setProjectDocuments] = useState([]);
  const [selectedPinId, setSelectedPinId] = useState(() => parseLocationRoute().pinId);

  // -------------------------------------------------------------
  // VIEW NAVIGATION & SYNC STATE
  // -------------------------------------------------------------
  const [activeModule, setActiveModule] = useState(() => parseLocationRoute().module);
  const [syncState, setSyncState] = useState(() => (typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'synced')); // 'synced' | 'syncing' | 'offline'
  const [queuedCount, setQueuedCount] = useState(0);
  const [isQuickSearchOpen, setIsQuickSearchOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('modal') === 'search';
    } catch (_) {
      return false;
    }
  });
  const [isNewPunchModalOpen, setIsNewPunchModalOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('modal') === 'new-punch';
    } catch (_) {
      return false;
    }
  });
  // How the open New punch form was started: { sheetId, location, source }
  const [punchStart, setPunchStart] = useState(() => ({ sheetId: null, location: null, source: 'link' }));
  const [pendingPunchDraft, setPendingPunchDraft] = useState(null);
  // One short confirmation at a time, named after the action that caused it
  const [appToast, setAppToast] = useState(null); // { type, message }
  const appToastTimer = useRef(null);
  // action: optional { label, onClick } shown as a button; such toasts stay longer
  const showAppToast = useCallback((message, type = 'success', action = null) => {
    setAppToast({ message, type, action });
    clearTimeout(appToastTimer.current);
    appToastTimer.current = setTimeout(() => setAppToast(null), action ? 8000 : 3500);
  }, []);
  useEffect(() => () => clearTimeout(appToastTimer.current), []);
  const [reopenPunchAfterUpload, setReopenPunchAfterUpload] = useState(false);
  const [blueprintViewerTool, setBlueprintViewerTool] = useState(null);
  const isPopStateNavRef = React.useRef(false);
  const hasSyncedInitialUrlRef = React.useRef(false);
  // The route the page was opened with. The URL sync below rewrites the address
  // before sheets arrive, so a shared ?sheet= link must be read from here.
  const openedRouteRef = React.useRef(parseLocationRoute());

  // Blueprint Upload Modal State
  const [isBlueprintUploadOpen, setIsBlueprintUploadOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('modal') === 'upload';
    } catch (_) {
      return false;
    }
  });
  const [isExportModalOpen, setIsExportModalOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('modal') === 'export';
    } catch (_) {
      return false;
    }
  });
  const [blueprintModalMode, setBlueprintModalMode] = useState('new'); // 'new' | 'version'
  const [blueprintTargetSheet, setBlueprintTargetSheet] = useState(null);
  const [blueprintLightboxPhoto, setBlueprintLightboxPhoto] = useState(null);

  const handleOpenUploadBlueprint = (mode = 'new', target = null) => {
    setBlueprintModalMode(mode);
    setBlueprintTargetSheet(target || activeSheet);
    setIsBlueprintUploadOpen(true);
  };

  // -------------------------------------------------------------
  // -------------------------------------------------------------
  // REAL-TIME AUDIT LOGS STATE (100% Dynamic, PostgreSQL Persisted)
  // -------------------------------------------------------------
  const [auditLogs, setAuditLogs] = useState(() => {
    try {
      const saved = localStorage.getItem('punchlist_realtime_audit_logs');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Fetch persisted logs scoped cleanly to active project (never blocking dashboard paint)
  useEffect(() => {
    if (!isAuthenticated || currentUser?.isDemo) return;
    let active = true;
    async function loadAuditLogs() {
      try {
        const params = activeProject?.id ? { project_id: activeProject.id, limit: '50' } : { limit: '50' };
        const dbLogs = await api.getAuditLogs(params);
        if (active && Array.isArray(dbLogs)) {
          setAuditLogs(dbLogs);
        }
      } catch (err) {
        console.warn('Could not load audit logs from database:', err);
      }
    }
    loadAuditLogs();
    return () => { active = false; };
  }, [isAuthenticated, currentUser?.isDemo, activeProject?.id]);

  // -----------------------------------------------------------------
  // Fetch projects from the database on first mount.
  // Falls back to static mock data if the API is unreachable.
  // -----------------------------------------------------------------
  useEffect(() => {
    if (!isAuthenticated || currentUser?.isDemo) return;
    async function loadProjects() {
      try {
        const dbProjects = await api.getProjects();
        if (Array.isArray(dbProjects) && dbProjects.length > 0) {
          setProjects(dbProjects);
          // Only auto-select the first DB project if we haven't yet
          if (!projectsLoaded) {
            setActiveProject(dbProjects[0]);
          }
        }
      } catch (err) {
        console.warn('Could not load projects from database, using mock data:', err);
      } finally {
        setProjectsLoaded(true);
      }
    }
    loadProjects();
    api.getRolePermissions()
      .then((res) => {
        if (Array.isArray(res?.permissions)) {
          hydrateRolePermissions(res.permissions);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, currentUser?.isDemo]);

  // -----------------------------------------------------------------
  // Hydrate cached projects & punch items immediately from IndexedDB,
  // then fetch lightweight summary punch items + sheets + docs in parallel.
  // -----------------------------------------------------------------
  useEffect(() => {
    if (!isAuthenticated || currentUser?.isDemo || !activeProject?.id) return;
    let active = true;
    async function loadProjectWorkspace() {
      const pId = activeProject.id;

      // Instant optimistic hydration from IndexedDB while network fetches run
      Promise.all([
        api.getCachedSheets ? api.getCachedSheets(pId) : Promise.resolve([]),
        api.getCachedProjectPins ? api.getCachedProjectPins(pId) : Promise.resolve([]),
      ]).then(([cachedSheets, cachedPins]) => {
        if (!active) return;
        if (Array.isArray(cachedSheets) && cachedSheets.length > 0) {
          setSheets(prev => (prev.length === 0 ? cachedSheets : prev));
        }
        if (Array.isArray(cachedPins) && cachedPins.length > 0) {
          const normCached = cachedPins.map(normalizePin);
          setPunchItems(prev => {
            if (prev === INITIAL_PUNCH_ITEMS || prev.length === 0) return normCached;
            return prev;
          });
        }
      }).catch(() => {});

      const [sheetsRes, pinsRes, docsRes] = await Promise.allSettled([
        api.getSheets(pId),
        api.getAllProjectPins(pId, { include_details: 'false' }),
        api.getDocuments({ project_id: pId }),
      ]);
      if (!active) return;

      if (sheetsRes.status === 'fulfilled') {
        const dbSheets = sheetsRes.value;
        if (Array.isArray(dbSheets) && dbSheets.length > 0) {
          setSheets(prev => {
            // The server's list wins; only sheets added offline and not yet synced stay
            const dbIds = new Set(dbSheets.map(s => s.id));
            const offlinePending = prev.filter(s => s.is_offline_pending && !dbIds.has(s.id));
            return [...dbSheets, ...offlinePending];
          });
          const opened = openedRouteRef.current;
          openedRouteRef.current = null;
          const route = opened?.sheetId || (opened?.buildingId && opened?.floorId) ? opened : parseLocationRoute();
          setActiveSheet(prev => {
            if (route.sheetId) {
              const byUrl = dbSheets.find(s => s.id === route.sheetId);
              if (byUrl) return byUrl;
            }
            if (route.buildingId && route.floorId) {
              const byBldFloor = dbSheets.find(s => sheetMatchesBuildingAndFloor(s, route.buildingId, route.floorId));
              if (byBldFloor) return byBldFloor;
            }
            if (prev && !dbSheets.some(s => s.id === prev.id)) return dbSheets[0] || null;
            return prev;
          });
        } else {
          setSheets([]);
          setActiveSheet(null);
        }
      } else {
        console.warn('Could not load sheets from database:', sheetsRes.reason);
      }

      if (pinsRes.status === 'fulfilled') {
        const dbPins = pinsRes.value;
        if (Array.isArray(dbPins)) {
          const normalizedDbPins = dbPins.map(normalizePin);
          setPunchItems(prev => {
            const dbIds = new Set(normalizedDbPins.map(p => p.id));
            const offlinePending = prev
              .filter(p => p.is_offline_pending && !dbIds.has(p.id))
              .map(normalizePin);
            return [...normalizedDbPins, ...offlinePending];
          });
        }
      } else {
        console.warn('Could not load punch items from database:', pinsRes.reason);
      }

      if (docsRes.status === 'fulfilled' && Array.isArray(docsRes.value)) {
        setProjectDocuments(docsRes.value);
      } else {
        setProjectDocuments([]);
      }

      // Non-blocking background photo warmup: hydrate IndexedDB / single-JOIN photo metadata
      // into both project photo cache and punchItems without delaying Dashboard first paint.
      const mergePhotoRowsIntoPins = (photoRows) => {
        if (!active || !Array.isArray(photoRows) || photoRows.length === 0) return;
        const byPin = new Map();
        for (const ph of photoRows) {
          if (!ph?.pin_id) continue;
          const list = byPin.get(ph.pin_id) || [];
          list.push(ph);
          byPin.set(ph.pin_id, list);
        }
        if (byPin.size === 0) return;
        setPunchItems((prev) =>
          prev.map((pin) => {
            const matched = byPin.get(pin.id);
            if (!matched) return pin;
            if (Array.isArray(pin.photos) && pin.photos.length >= matched.length) return pin;
            return { ...pin, photos: matched };
          })
        );
      };

      if (api.getCachedProjectPhotos) {
        api.getCachedProjectPhotos(pId).then(mergePhotoRowsIntoPins).catch(() => {});
      }
      const warmupTimer = setTimeout(() => {
        if (!active || typeof api.getProjectPhotos !== 'function') return;
        api.getProjectPhotos(pId).then(mergePhotoRowsIntoPins).catch(() => {});
      }, 120);
      return () => {
        active = false;
        clearTimeout(warmupTimer);
      };
    }
    let cleanupWarmup = null;
    loadProjectWorkspace().then((fn) => {
      if (typeof fn === 'function') {
        if (active) cleanupWarmup = fn;
        else fn();
      }
    });
    return () => {
      active = false;
      if (cleanupWarmup) cleanupWarmup();
    };
  }, [isAuthenticated, activeProject?.id]);


  useEffect(() => {
    try {
      localStorage.setItem('punchlist_realtime_audit_logs', JSON.stringify(auditLogs));
    } catch (e) {
      // ignore
    }
  }, [auditLogs]);

  const addAuditLog = useCallback(({ category, action, details, target, actor, role, company, projectId, pinId, skipServer = false }) => {
    const cat = category || 'Status';
    const targetStr = target != null ? String(target) : '—';
    const newLog = {
      id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      category: cat,
      action: action || 'Action Recorded',
      details: details || '',
      target: targetStr,
      actor: actor || currentUser?.name || 'Field Inspector',
      actorRole: role || currentUser?.role || 'Field Operations',
      actorCompany: company || currentUser?.company || 'Apex Construction GC',
      time: 'Just now',
      created_at: new Date().toISOString(),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      color: cat === 'Projects' ? '#2563EB' : cat === 'Blueprints' ? '#7C3AED' : cat === 'Assignments' ? 'var(--amber)' : cat === 'Team' ? '#16A34A' : '#059669',
      bg: cat === 'Projects' ? '#DBEAFE' : cat === 'Blueprints' ? '#EDE9FE' : cat === 'Assignments' ? '#FEF3C7' : cat === 'Team' ? '#DCFCE7' : '#D1FAE5'
    };
    setAuditLogs(prev => [newLog, ...prev]);

    if (skipServer) return;

    // Persist to PostgreSQL audit_logs table
    api.createAuditLog({
      category: cat,
      action: action || 'Action Recorded',
      details: details || '',
      target: targetStr,
      project_id: projectId || activeProject?.id,
      pin_id: pinId != null ? String(pinId) : undefined,
      actor: actor || currentUser?.name || 'Field Inspector',
      role: role || currentUser?.role || 'Inspector',
      company: company || currentUser?.company || 'Apex Construction GC'
    }).catch(err => console.warn('Could not save audit log to DB:', err));
  }, [currentUser, activeProject?.id]);

  const handleClearLogs = async () => {
    try {
      await api.clearAuditLogs();
    } catch (e) {
      console.warn('Could not clear logs on server:', e);
    }
    setAuditLogs([]);
    localStorage.removeItem('punchlist_realtime_audit_logs');
  };

  // Real-time WebSocket event listener for audit logs & live updates
  useEffect(() => {
    if (!isAuthenticated || authInitializing) return;
    const socket = getSocket();
    if (!socket) return;

    // Project-scoped broadcasts (pins, photos, comments) go to the project's room.
    const joinActiveProject = () => {
      if (activeProject?.id) socket.emit('join:project', activeProject.id);
    };
    joinActiveProject();
    socket.on('connect', joinActiveProject);

    const handleAuditLogSocket = (newLog) => {
      setAuditLogs(prev => {
        if (prev.some(l => l.id === newLog.id)) return prev;
        return [newLog, ...prev];
      });
    };

    const handleProjectCreated = (data) => {
      addAuditLog({
        category: 'Projects',
        action: 'New Project Added',
        details: `Project "${data?.name || 'New Project'}" was registered`,
        target: data?.code || data?.id || 'Project',
        actor: data?.created_by || 'Admin',
        skipServer: true
      });
    };

    const handleSheetsSocket = (data) => {
      const sName = data?.sheets?.[0]?.name || data?.sheet?.name || 'New Drawing Sheet';
      addAuditLog({
        category: 'Blueprints',
        action: 'Blueprint Uploaded',
        details: `Drawing set "${sName}" uploaded to server`,
        target: sName,
        actor: 'CAD Engineer',
        skipServer: true
      });
    };

    const handlePinCreated = (data) => {
      if (data?.id && (!data?.project_id || !activeProject?.id || data.project_id === activeProject.id)) {
        const norm = normalizePin(data);
        setPunchItems(prev => {
          if (prev.some(p => p.id === norm.id)) {
            return prev.map(p => (p.id === norm.id ? normalizePin({ ...p, ...norm }) : p));
          }
          return [norm, ...prev];
        });
      }
      const normData = data ? normalizePin(data) : data;
      addAuditLog({
        category: 'Assignments',
        action: 'Punch Assigned',
        details: `Punch item "${normData?.title || normData?.id}" assigned to ${normData?.assignee || normData?.trade || 'contractor'}`,
        target: normData?.item_number || normData?.id || 'Punch',
        actor: normData?.created_by_name || 'Inspector',
        skipServer: true
      });
    };

    const handlePinUpdated = (data) => {
      if (data?.id && (!data?.project_id || !activeProject?.id || data.project_id === activeProject.id)) {
        const norm = normalizePin(data);
        setPunchItems(prev => prev.map(p => (p.id === norm.id ? normalizePin({ ...p, ...norm }) : p)));
      }
      addAuditLog({
        category: 'Status',
        action: 'Status Transition',
        details: `Punch item ${data?.id || ''} status moved to "${data?.status || 'Updated'}"`,
        target: data?.item_number || data?.id || 'Punch',
        actor: 'Field User',
        skipServer: true
      });
    };

    const handleDocumentCreated = (doc) => {
      if (doc?.id && (!doc.project_id || !activeProject?.id || doc.project_id === activeProject.id)) {
        setProjectDocuments(prev => (prev.some(d => d.id === doc.id) ? prev : [doc, ...prev]));
      }
    };

    const handleDocumentDeleted = (payload) => {
      if (payload?.id) {
        setProjectDocuments(prev => prev.filter(d => d.id !== payload.id));
      }
    };

    const handlePhotoAdded = (payload) => {
      const pinId = payload?.pinId;
      const photo = payload?.photo;
      if (!pinId || !photo) return;
      if (payload?.projectId && activeProject?.id && payload.projectId !== activeProject.id) return;
      setPunchItems(prev => prev.map(p => {
        if (p.id !== pinId) return p;
        const existing = Array.isArray(p.photos) ? p.photos : [];
        if (photo.id && existing.some(ph => typeof ph === 'object' && ph.id === photo.id)) return p;
        return { ...p, photos: [...existing, photo] };
      }));
    };

    const handleCommentAdded = (payload) => {
      const pinId = payload?.pinId;
      const rawComment = payload?.comment;
      if (!pinId || !rawComment) return;
      if (payload?.projectId && activeProject?.id && payload.projectId !== activeProject.id) return;
      const normComment = normalizePinComment(rawComment);
      setPunchItems(prev => prev.map(p => {
        if (p.id !== pinId) return p;
        const existing = Array.isArray(p.comments) ? p.comments : [];
        if (normComment.id && existing.some(c => c.id === normComment.id)) return p;
        return { ...p, comments: [...existing, normComment] };
      }));
    };

    const handleRbacUpdated = (payload) => {
      if (Array.isArray(payload?.permissions)) {
        hydrateRolePermissions(payload.permissions);
      }
    };

    socket.on('audit:log', handleAuditLogSocket);
    socket.on('project:created', handleProjectCreated);
    socket.on('sheets:uploaded', handleSheetsSocket);
    socket.on('sheet:version_uploaded', handleSheetsSocket);
    socket.on('pin:created', handlePinCreated);
    socket.on('task:created', handlePinCreated);
    socket.on('pin:updated', handlePinUpdated);
    socket.on('task:status', handlePinUpdated);
    socket.on('document:created', handleDocumentCreated);
    socket.on('document:deleted', handleDocumentDeleted);
    socket.on('photo:added', handlePhotoAdded);
    socket.on('comment:added', handleCommentAdded);
    socket.on('rbac:updated', handleRbacUpdated);

    return () => {
      socket.off('audit:log', handleAuditLogSocket);
      socket.off('project:created', handleProjectCreated);
      socket.off('sheets:uploaded', handleSheetsSocket);
      socket.off('sheet:version_uploaded', handleSheetsSocket);
      socket.off('pin:created', handlePinCreated);
      socket.off('task:created', handlePinCreated);
      socket.off('pin:updated', handlePinUpdated);
      socket.off('task:status', handlePinUpdated);
      socket.off('document:created', handleDocumentCreated);
      socket.off('document:deleted', handleDocumentDeleted);
      socket.off('photo:added', handlePhotoAdded);
      socket.off('comment:added', handleCommentAdded);
      socket.off('rbac:updated', handleRbacUpdated);
      socket.off('connect', joinActiveProject);
      if (activeProject?.id) socket.emit('leave:project', activeProject.id);
    };
  }, [addAuditLog, activeProject?.id, isAuthenticated, authInitializing]);

  const handleSheetsUploaded = (uploadedList) => {
    if (!uploadedList || uploadedList.length === 0) return;
    const firstSheet = uploadedList[0];
    const sheetName = firstSheet?.name || firstSheet?.sheet_number || firstSheet?.number || 'Blueprint Set';
    addAuditLog({
      category: 'Blueprints',
      action: blueprintModalMode === 'version' ? 'Blueprint Revision Uploaded' : 'Blueprint Uploaded',
      details: `Drawing set "${sheetName}" was uploaded and CAD aligned`,
      target: sheetName
    });
    if (blueprintModalMode === 'version') {
      const updated = uploadedList[0];
      setSheets(prev => prev.map(s => s.id === updated.id ? { ...s, ...updated } : s));
      setActiveSheet(prev => (prev?.id === updated.id ? { ...prev, ...updated } : prev));
    } else {
      setSheets(prev => [...uploadedList, ...prev]);
      setActiveSheet(firstSheet);
      if (firstSheet?.building_id) {
        setSelectedBuildingId(firstSheet.building_id);
      }
      if (firstSheet?.floor_level) {
        setSelectedFloorId(firstSheet.floor_level);
      }
    }
    if (reopenPunchAfterUpload) {
      setReopenPunchAfterUpload(false);
      startPunch({ sheetId: firstSheet?.id || null, source: 'upload' });
    } else {
      setActiveModule('blueprints');
    }
  };

  // Global ⌘K keyboard shortcut for Quick Search
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsQuickSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Browser Back / Forward navigation (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const route = parseLocationRoute();
      isPopStateNavRef.current = true;
      setPublicView(route.publicView);
      setActiveModule(route.module);
      setSelectedBuildingId(route.buildingId);
      setSelectedFloorId(route.floorId);
      setSelectedPinId(route.pinId);

      if (route.sheetId) {
        const match = sheets.find(s => s.id === route.sheetId);
        if (match) setActiveSheet(match);
      } else if (route.buildingId && route.floorId) {
        const match = sheets.find(s => sheetMatchesBuildingAndFloor(s, route.buildingId, route.floorId));
        setActiveSheet(match || null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [sheets]);

  // Sync active route, building/floor, sheet, and pin to URL path + history
  useEffect(() => {
    if (typeof window === 'undefined' || authInitializing || onboardingToken) return;
    const isDemoSession = Boolean(isAuthenticated && currentUser?.isDemo) || (!isAuthenticated && publicView === 'demo');
    const isWorkspace = isAuthenticated || publicView === 'demo';
    let targetPath = '/';
    const params = new URLSearchParams();

    if (!isWorkspace) {
      if (publicView === 'login') targetPath = '/login';
      else if (publicView === 'privacy') targetPath = '/privacy';
      else if (publicView === 'terms') targetPath = '/terms';
      else targetPath = '/';
    } else {
      const mod = VALID_WORKSPACE_MODULES.has(activeModule) ? activeModule : 'dashboard';
      targetPath = isDemoSession ? '/demo' : `/${mod}`;
      if (isDemoSession && mod !== 'dashboard') {
        params.set('tab', mod);
      }
      if (selectedBuildingId) params.set('building', selectedBuildingId);
      if (selectedFloorId) params.set('floor', selectedFloorId);
      if (mod === 'blueprints' && activeSheet?.id) params.set('sheet', activeSheet.id);
      if (selectedPinId) params.set('pin', selectedPinId);
    }

    const qs = params.toString();
    const nextUrl = qs ? `${targetPath}?${qs}` : targetPath;
    const currentUrl = `${window.location.pathname}${window.location.search}`;

    if (isPopStateNavRef.current) {
      isPopStateNavRef.current = false;
      return;
    }

    if (nextUrl !== currentUrl) {
      if (!hasSyncedInitialUrlRef.current) {
        window.history.replaceState({}, document.title, nextUrl);
      } else {
        window.history.pushState({}, document.title, nextUrl);
      }
    }
    hasSyncedInitialUrlRef.current = true;
  }, [
    authInitializing,
    onboardingToken,
    isAuthenticated,
    currentUser?.isDemo,
    publicView,
    activeModule,
    selectedBuildingId,
    selectedFloorId,
    activeSheet?.id,
    selectedPinId,
  ]);

  // -------------------------------------------------------------------
  // INITIAL AUTH RESTORATION (Session & Local Cache)
  // Restores active session on page refresh so user isn't forced back to login
  // -------------------------------------------------------------------
  useEffect(() => {
    let isMounted = true;

    async function restoreSession() {
      try {
        try {
          const p = new URLSearchParams(window.location.search);
          if (p.get('auth') === 'true') {
            if (isMounted) setAuthInitializing(false);
            return;
          }
        } catch (_) {}

        // 1. Check Supabase session first
        const { data } = await supabase.auth.getSession();
        if (data?.session) {
          try {
            const res = await fetch('/api/auth/supabase-callback', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${data.session.access_token}`,
              },
            });
            if (!res.ok) {
              await supabase.auth.signOut().catch(() => {});
              localStorage.removeItem('punchlist_user');
              localStorage.removeItem('punchlist_auth_token');
              if (isMounted) {
                setIsAuthenticated(false);
                setCurrentUser(DEMO_USER);
              }
              if (isMounted) setAuthInitializing(false);
              return;
            }
            const userProfile = await res.json();
            const merged = { ...data.session.user, ...userProfile };
            if (isMounted) _handleLoginUser(merged);
          } catch (_) {
            if (navigator.onLine === false) {
              try {
                const cached = JSON.parse(localStorage.getItem('punchlist_user') || 'null');
                if (cached && isMounted) _handleLoginUser(cached);
              } catch (__) {}
            }
          }
          if (isMounted) setAuthInitializing(false);
          return;
        }

        // 2. Fallback: check stored local token & cached user profile
        const localUserStr = localStorage.getItem('punchlist_user');
        const token = localStorage.getItem('punchlist_auth_token');
        if (token && localUserStr) {
          try {
            const me = await api.getMe();
            if (isMounted) _handleLoginUser(me);
          } catch (err) {
            if (navigator.onLine === false) {
              try {
                const cached = JSON.parse(localUserStr);
                if (cached && isMounted) _handleLoginUser(cached);
              } catch (_) {}
            } else {
              localStorage.removeItem('punchlist_user');
              localStorage.removeItem('punchlist_auth_token');
              if (isMounted) {
                setIsAuthenticated(false);
                setCurrentUser(DEMO_USER);
              }
            }
          }
        } else if (localUserStr) {
          localStorage.removeItem('punchlist_user');
        }
      } catch (err) {
        console.warn('Auth restoration encountered error:', err);
      } finally {
        if (isMounted) setAuthInitializing(false);
      }
    }

    restoreSession();
    return () => { isMounted = false; };
  }, [_handleLoginUser]);

  // -------------------------------------------------------------------
  // SUPABASE AUTH STATE LISTENER
  // Handles OAuth redirects (Google, Apple) & session token refresh events
  // -------------------------------------------------------------------
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session) {
          try {
            const res = await fetch('/api/auth/supabase-callback', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`,
              },
            });
            if (!res.ok) {
              await supabase.auth.signOut().catch(() => {});
              try {
                localStorage.removeItem('punchlist_user');
                localStorage.removeItem('punchlist_auth_token');
              } catch (_) {}
              return;
            }
            const userProfile = await res.json();
            const merged = { ...session.user, ...userProfile };
            _handleLoginUser(merged);
          } catch (_) {
            // Do not auto-login with unverified Supabase claims on callback failure
          }
        }
        if (event === 'SIGNED_OUT') {
          setIsAuthenticated(false);
          setCurrentUser(DEMO_USER);
          try {
            localStorage.removeItem('punchlist_user');
            localStorage.removeItem('punchlist_auth_token');
          } catch (_) {}
        }
      }
    );
    return () => subscription.unsubscribe();
  }, [_handleLoginUser]);

  // Preload tab chunks & storage preconnect in background when authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    try {
      const supaUrl = import.meta.env.VITE_SUPABASE_URL;
      if (supaUrl && typeof document !== 'undefined') {
        const origin = new URL(supaUrl).origin;
        if (!document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) {
          const link = document.createElement('link');
          link.rel = 'preconnect';
          link.href = origin;
          link.crossOrigin = 'anonymous';
          document.head.appendChild(link);
        }
      }
    } catch (_) {}
    const timer = setTimeout(() => {
      import('./components/DocumentsPage');
      import('./components/PhotosPage');
      import('./components/TeamPage');
      import('./components/SettingsPage');
    }, 500);
    return () => clearTimeout(timer);
  }, [isAuthenticated]);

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

  // Cascading switcher handlers
  const handleSelectProject = (project) => {
    setActiveProject(project);
    if (project.buildings && project.buildings.length > 0) {
      const bld = project.buildings[0];
      setActiveBuilding(bld);
      if (bld.floors && bld.floors.length > 0) {
        setActiveFloor(bld.floors[0]);
      }
    }
  };

  const handleSelectBuilding = (building) => {
    setActiveBuilding(building);
    if (building.floors && building.floors.length > 0) {
      setActiveFloor(building.floors[0]);
    }
  };

  const handleSelectFloor = (floor) => {
    setActiveFloor(floor);
    // Find matching sheet for this floor if specified
    if (floor.defaultSheet) {
      const matching = sheets.find(s => s.number === floor.defaultSheet);
      if (matching) setActiveSheet(matching);
    }
  };

  // -------------------------------------------------------------
  // UMBC BUILDING → FLOOR SELECTION WORKFLOW
  // -------------------------------------------------------------
  // When building changes: selectedBuildingId = new building, selectedFloorId = null. Do not retain the previous building's floor.
  const handleSelectUmbcBuilding = (buildingId) => {
    setSelectedBuildingId(buildingId);
    setSelectedFloorId(null);
    const bObj = getBuildingById(buildingId);
    if (bObj) {
      setActiveBuilding({
        id: bObj.id,
        name: bObj.name,
        floors: bObj.floors.map((f, i) => ({ id: `flr-${i}`, name: f }))
      });
    }
  };

  // When floor changes: selectedFloorId = selected floor
  // Workflow: Building → Floor → Floor Blueprint → Current Projects
  // "The user must first select a building, then select a floor. Only after a floor is selected should the application open the blueprint for that specific floor."
  const handleSelectUmbcFloor = (floorName, buildingId = null) => {
    const targetBuildingId = buildingId || selectedBuildingId;
    if (buildingId && buildingId !== selectedBuildingId) {
      setSelectedBuildingId(buildingId);
      const bObj = getBuildingById(buildingId);
      if (bObj) {
        setActiveBuilding({
          id: bObj.id,
          name: bObj.name,
          floors: bObj.floors.map((f, i) => ({ id: `flr-${i}`, name: f }))
        });
      }
    }
    setSelectedFloorId(floorName);

    // Navigate to Blueprints
    setActiveModule('blueprints');

    // If blueprint already exists, use existing blueprint/viewer workflow
    // If no blueprint exists, display empty state ("No blueprint available for this floor yet.")
    const matchingSheet = sheets.find(s => sheetMatchesBuildingAndFloor(s, targetBuildingId, floorName));
    if (matchingSheet) {
      setActiveSheet(matchingSheet);
    } else {
      setActiveSheet(null);
    }
  };

  // Prepare selector so projects can eventually be filtered using:
  // project.buildingId === selectedBuildingId && project.floorId === selectedFloorId
  const filteredProjects = projects.filter(project => {
    if (selectedBuildingId && project.buildingId && project.buildingId !== selectedBuildingId) return false;
    if (selectedFloorId && project.floorId && project.floorId !== selectedFloorId) return false;
    return true;
  });

  // Punch actions
  const handleUpdatePunchStatus = (punchId, newStatus, { offerUndo = true } = {}) => {
    // Read the item before the optimistic update: a state updater can run later
    const affectedPunch = punchItemsRef.current.find(p => p.id === punchId) || null;
    const previousStatus = affectedPunch?.status ?? null;

    // Optimistic update
    setPunchItems(prev => prev.map(p => {
      if (p.id !== punchId) return p;
      return {
        ...p,
        status: newStatus,
        history: [
          ...(p.history || []),
          { action: `Status changed to ${newStatus}`, by: currentUser?.name || 'Field Inspector', time: 'Just now' }
        ]
      };
    }));

    api.updatePinStatus(punchId, newStatus).then(updated => {
      // Reconcile with the actual persisted data returned by the server
      if (updated && updated.id) {
        setPunchItems(prev => prev.map(p => p.id === punchId ? normalizePin({ ...p, ...updated }) : p));
      }
      // Resolving is the change people most often make by mistake on a tablet:
      // offer a one-tap way back once the server has accepted it
      const resolved = String(newStatus).toLowerCase() === 'resolved';
      const number = affectedPunch?.item_number;
      if (offerUndo && resolved && previousStatus && previousStatus !== newStatus) {
        showAppToast(number != null ? `Punch item #${number} marked resolved.` : 'Punch item marked resolved.', 'success', {
          label: 'Undo',
          onClick: () => handleUpdatePunchStatus(punchId, previousStatus, { offerUndo: false }),
        });
      } else if (!offerUndo) {
        // This call is the Undo: name the status the item is back to
        showAppToast(`Undone. ${number != null ? `Punch item #${number}` : 'The punch item'} is ${String(newStatus).replace(/_/g, ' ').toLowerCase()} again.`);
      }
    }).catch(err => {
      console.warn('Could not update punch status in DB — rolling back:', err);
      // Roll back the optimistic update so the UI stays consistent with DB
      setPunchItems(prev => prev.map(p =>
        p.id === punchId ? { ...p, status: previousStatus ?? p.status } : p
      ));
      showAppToast(err?.message && !/fetch|network/i.test(err.message)
        ? err.message
        : 'Couldn’t change the status. Check your connection and try again.', 'error');
    });

    addAuditLog({
      category: 'Status',
      action: 'Status Transition',
      details: `Punch item "${affectedPunch?.title || punchId}" status moved to "${newStatus}"`,
      target: affectedPunch?.item_number || punchId,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Inspector',
      company: currentUser?.company || 'Apex Construction GC',
      projectId: activeProject?.id,
      pinId: punchId
    });
  };

  const handleApprovePunch = (punchId) => {
    handleUpdatePunchStatus(punchId, 'Resolved');
  };

  const handleHydratePinDetails = useCallback(async (pinId) => {
    if (!pinId) return;
    try {
      const fullPin = await api.getPin(pinId);
      if (!fullPin || !fullPin.id) return;
      setPunchItems(prev =>
        prev.map(p => (p.id === pinId ? normalizePin({ ...p, ...fullPin }) : p))
      );
    } catch (err) {
      console.warn('Could not refresh punch details:', err);
    }
  }, []);

  const handleAddComment = async (punchId, commentText) => {
    const tempId = `temp-cmt-${Date.now()}`;
    const optimisticComment = normalizePinComment({
      id: tempId,
      author: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'inspector',
      text: commentText,
      time: 'Just now'
    });

    setPunchItems(prev => prev.map(p => {
      if (p.id !== punchId) return p;
      return {
        ...p,
        comments: [...(Array.isArray(p.comments) ? p.comments : []), optimisticComment]
      };
    }));

    try {
      const saved = await api.addComment(punchId, { body: commentText });
      const normSaved = normalizePinComment(saved || {});
      const normHist = normalizePinHistoryEntry({
        action: 'COMMENT_ADDED',
        by: currentUser?.name || 'Field Inspector',
        details: commentText.slice(0, 60),
        time: 'Just now',
      });
      setPunchItems(prev => prev.map(p => {
        if (p.id !== punchId) return p;
        const currentComments = Array.isArray(p.comments) ? p.comments : [];
        const withoutTemp = currentComments.filter(c => c.id !== tempId);
        const alreadySaved = normSaved.id && withoutTemp.some(c => c.id === normSaved.id);
        const nextComments = alreadySaved ? withoutTemp : [...withoutTemp, normSaved];
        const nextHistory = [normHist, ...(Array.isArray(p.history) ? p.history : [])];
        return { ...p, comments: nextComments, history: nextHistory };
      }));

      addAuditLog({
        category: 'Assignments',
        action: 'Observation Note',
        details: `Comment added to punch item "${punchId}"`,
        target: punchId,
        actor: currentUser?.name || 'Field Inspector',
        role: currentUser?.role || 'Operations',
        projectId: activeProject?.id,
        pinId: punchId
      });
      return normSaved;
    } catch (err) {
      // Roll back optimistic comment on failure so UI reflects persisted DB state
      setPunchItems(prev => prev.map(p => {
        if (p.id !== punchId) return p;
        return {
          ...p,
          comments: (Array.isArray(p.comments) ? p.comments : []).filter(c => c.id !== tempId)
        };
      }));
      throw err;
    }
  };

  const handleUploadPinPhoto = async (pinId, file, { type = 'progress', caption = '' } = {}) => {
    if (!pinId || !file) return null;
    const resolvedCaption =
      caption || `${type === 'progress' ? 'Progress' : type === 'resolved' ? 'Completion' : 'Inspection'} photo`;
    const formData = await buildCompressedPhotoFormData(file, {
      type,
      caption: resolvedCaption,
    });

    const uploaded = await api.uploadPhoto(pinId, formData);
    const normHist = normalizePinHistoryEntry({
      action: 'PHOTO_UPLOADED',
      by: currentUser?.name || 'Field Inspector',
      details: caption || `Photo attached: ${type}`,
      time: 'Just now',
    });
    setPunchItems((prev) =>
      prev.map((p) => {
        if (p.id !== pinId) return p;
        const existing = Array.isArray(p.photos) ? p.photos : [];
        const nextPhotos = uploaded?.id && existing.some((ph) => typeof ph === 'object' && ph.id === uploaded.id)
          ? existing
          : [...existing, uploaded];
        const nextHistory = [normHist, ...(Array.isArray(p.history) ? p.history : [])];
        return { ...p, photos: nextPhotos, history: nextHistory };
      })
    );

    addAuditLog({
      category: 'Photos',
      action: 'Progress Photo Uploaded',
      details: caption || `Attached ${type} photo to punch item`,
      target: pinId,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Operations',
      projectId: activeProject?.id,
      pinId
    });
    return uploaded;
  };

  /**
   * The one way to open the New punch form. Rail, mobile and dashboard buttons pass
   * nothing and the form starts on the location; the viewer passes the sheet and the
   * spot it was given, and the form starts on the details.
   */
  function startPunch({ sheetId = null, location = null, source = 'button' } = {}) {
    if (!canDropPins) return;
    setPunchStart({ sheetId, location, source });
    setIsNewPunchModalOpen(true);
  }

  const handleCreatePinAtCoords = (coords) => {
    startPunch({ sheetId: activeSheet?.id || null, location: coords, source: 'viewer' });
  };

  const handleAssignPunch = useCallback(async (punchId, payload) => {
    const updated = await api.assignPin(punchId, payload);
    const norm = normalizePin(updated);
    setPunchItems(prev =>
      prev.map(p => (p.id === punchId ? normalizePin({ ...p, ...norm }) : p))
    );
    addAuditLog({
      category: 'Assignments',
      action: 'Punch Reassigned',
      details: `Punch item "${norm.title || punchId}" assigned to ${norm.assignee || 'contractor'}`,
      target: norm.item_number || punchId,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Inspector',
      company: currentUser?.company || 'Apex Construction GC',
      projectId: activeProject?.id,
      pinId: punchId
    });
    return norm;
  }, [addAuditLog, currentUser, activeProject?.id]);

  // ── Bulk actions from the dashboard selection ─────────────────────────
  // Every item is sent separately (the server checks each against the user's
  // role); one toast reports the outcome, with Undo for status changes.
  const itemCount = (n) => `${n} ${n === 1 ? 'item' : 'items'}`;
  const firstReason = (failed) => {
    const msg = failed[0]?.reason?.message || '';
    return msg && !/fetch|network/i.test(msg) ? msg : 'Check your connection and try again.';
  };

  const handleBulkUpdateStatus = useCallback(async (ids, newStatus, { restore = null } = {}) => {
    const before = new Map(punchItemsRef.current.filter(p => ids.includes(p.id)).map(p => [p.id, p.status]));
    const targetFor = (id) => (restore ? restore.get(id) : newStatus);
    const order = [...before.keys()].filter(id => targetFor(id) && targetFor(id) !== before.get(id));
    if (order.length === 0) {
      showAppToast(restore ? 'Nothing to undo.' : `Already ${String(newStatus).toLowerCase()}.`);
      return { done: 0, failed: 0 };
    }

    setPunchItems(prev => prev.map(p => (order.includes(p.id) ? { ...p, status: targetFor(p.id) } : p)));
    const results = await Promise.allSettled(order.map(id => api.updatePinStatus(id, targetFor(id))));
    const done = [];
    const failed = [];
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') done.push({ id: order[i], updated: res.value });
      else failed.push({ id: order[i], reason: res.reason });
    });
    setPunchItems(prev => prev.map(p => {
      const ok = done.find(d => d.id === p.id);
      if (ok?.updated?.id) return normalizePin({ ...p, ...ok.updated });
      if (failed.some(f => f.id === p.id)) return { ...p, status: before.get(p.id) };
      return p;
    }));

    if (done.length > 0) {
      addAuditLog({
        category: 'Status',
        action: 'Bulk Status Change',
        details: restore
          ? `Undid a status change on ${itemCount(done.length)}`
          : `${itemCount(done.length)} moved to "${newStatus}"`,
        target: itemCount(done.length),
        actor: currentUser?.name || 'Field Inspector',
        role: currentUser?.role || 'Inspector',
        company: currentUser?.company || '',
        projectId: activeProject?.id,
        skipServer: true,
      });
    }

    if (failed.length > 0) {
      showAppToast(
        `${done.length > 0 ? `${done.length} of ${order.length} changed. ` : ''}${itemCount(failed.length)} couldn’t be changed: ${firstReason(failed)}`,
        'error'
      );
    } else if (restore) {
      showAppToast(`Undone. ${itemCount(done.length)} back to their previous status.`);
    } else {
      const doneIds = new Map(done.map(d => [d.id, before.get(d.id)]));
      showAppToast(`${itemCount(done.length)} marked ${String(newStatus).toLowerCase()}.`, 'success', {
        label: 'Undo',
        onClick: () => handleBulkUpdateStatus([...doneIds.keys()], null, { restore: doneIds }),
      });
    }
    return { done: done.length, failed: failed.length };
  }, [showAppToast, addAuditLog, currentUser, activeProject?.id]);

  const handleBulkAssign = useCallback(async (ids, payload, label) => {
    const results = await Promise.allSettled(ids.map(id => api.assignPin(id, payload)));
    const done = [];
    const failed = [];
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') done.push({ id: ids[i], updated: res.value });
      else failed.push({ id: ids[i], reason: res.reason });
    });
    setPunchItems(prev => prev.map(p => {
      const ok = done.find(d => d.id === p.id);
      return ok?.updated ? normalizePin({ ...p, ...normalizePin(ok.updated) }) : p;
    }));
    if (done.length > 0) {
      addAuditLog({
        category: 'Assignments',
        action: 'Bulk Reassign',
        details: `${itemCount(done.length)} assigned to ${label}`,
        target: itemCount(done.length),
        actor: currentUser?.name || 'Field Inspector',
        role: currentUser?.role || 'Inspector',
        company: currentUser?.company || '',
        projectId: activeProject?.id,
        skipServer: true,
      });
    }
    if (failed.length > 0) {
      showAppToast(
        `${done.length > 0 ? `${done.length} of ${ids.length} assigned. ` : ''}${itemCount(failed.length)} couldn’t be assigned: ${firstReason(failed)}`,
        'error'
      );
    } else {
      showAppToast(`${itemCount(done.length)} assigned to ${label}.`);
    }
    return { done: done.length, failed: failed.length };
  }, [showAppToast, addAuditLog, currentUser, activeProject?.id]);

  const handleAddNewPunch = async (newPunch) => {
    if (!canDropPins) return;
    const projectId = activeProject?.id || 'proj-1';
    const targetSheetId = newPunch.sheetId || activeSheet?.id;

    // createPin uploads photoFile (compressed) once the pin exists
    const { photoFile, ...pinFields } = newPunch;
    const persistedPin = await api.createPin({
      ...newPunch,
      project_id: projectId,
      sheet_id: targetSheetId,
      grid_location: newPunch.gridLocation || newPunch.grid_location || null,
    });

    const savedPin = normalizePin({
      ...pinFields,
      ...persistedPin,
      sheetId: persistedPin?.sheet_id || targetSheetId,
      gridLocation: persistedPin?.grid_location || newPunch.gridLocation,
      is_offline_pending: false,
    });

    setPendingPunchDraft(null);
    const photoMissing = Boolean(photoFile) && !(Array.isArray(persistedPin?.photos) && persistedPin.photos.length > 0);
    if (persistedPin?.is_offline_pending) {
      showAppToast(photoMissing
        ? 'Saved on this device. It will sync when you’re back online; add the photo then.'
        : 'Saved on this device. It will sync when you’re back online.', 'info');
    } else if (photoMissing) {
      showAppToast('Punch item created, but its photo didn’t upload. Add it from the item.', 'error', {
        label: 'Open item',
        onClick: () => handleSelectPunchFromAnywhere(savedPin),
      });
    } else {
      const number = savedPin.item_number ?? persistedPin?.item_number;
      showAppToast(number != null ? `Punch item #${number} created.` : 'Punch item created.', 'success', {
        label: 'View on drawing',
        onClick: () => handleSelectPunchFromAnywhere(savedPin),
      });
    }
    setPunchItems(prev => [savedPin, ...prev.filter(p => p.id !== savedPin.id)]);
    setSelectedPinId(savedPin.id);
    setSheets(prev =>
      prev.map(s =>
        s.id === targetSheetId ? { ...s, pin_count: Number(s.pin_count || 0) + 1 } : s
      )
    );

    addAuditLog({
      category: 'Assignments',
      action: 'Punch Assigned',
      details: `Punch item "${savedPin.title || savedPin.id}" assigned to ${savedPin.assignee || savedPin.trade || 'sub-contractor'}`,
      target: savedPin.item_number || savedPin.id,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Inspector',
      company: currentUser?.company || 'Apex Construction GC',
      projectId: activeProject?.id,
      pinId: savedPin.id
    });

    return savedPin;
  };

  // Navigate directly to Blueprint sheet & pin
  const handleSelectPunchFromAnywhere = (punch) => {
    const sheetId = punch.sheetId || punch.sheet_id;
    const sheetNum = punch.sheetNumber || punch.sheet_number;
    const targetSheet = sheets.find(s => (sheetId && s.id === sheetId) || (sheetNum && s.number === sheetNum));
    if (targetSheet) {
      setActiveSheet(targetSheet);
    }
    setSelectedPinId(punch.id);
    setActiveModule('blueprints');
  };

  const handleSelectPunchById = (punchId) => {
    const punch = punchItems.find(p => p.id === punchId);
    if (punch) {
      handleSelectPunchFromAnywhere(punch);
    }
  };

  const handleNavigateBlueprintWithSheet = (sheetRef) => {
    const target = typeof sheetRef === 'object' && sheetRef !== null
      ? sheetRef
      : sheets.find(s => s.id === sheetRef || s.sheet_number === sheetRef || s.number === sheetRef);
    if (target) {
      setActiveSheet(target);
    }
    if (!currentUser?.isDemo) {
      setActiveModule('blueprints');
    }
  };

  // RBAC live capability flags (reactive to SettingsPage RBAC matrix saves)
  const isDemoMode = Boolean(currentUser?.isDemo);
  const [rbacVersion, setRbacVersion] = React.useState(0);
  useEffect(() => {
    const onRbacUpdate = () => setRbacVersion((v) => v + 1);
    window.addEventListener('punchlist:rbac-updated', onRbacUpdate);
    return () => window.removeEventListener('punchlist:rbac-updated', onRbacUpdate);
  }, []);
  const canDropPins = React.useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'dropPins'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canEditDocs = React.useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'editDocs'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canManageBlueprints = React.useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'manageBlueprints'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canApprovePunches = React.useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'approvePunches'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canExportProject = React.useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'exportReports'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );

  // Open punch count for badges
  const openPunchCount = isDemoMode ? 0 : punchItems.filter(p => p.status !== 'Resolved').length;

  // -------------------------------------------------------------
  // RENDER LOGIN SCREEN IF NOT AUTHENTICATED
  // -------------------------------------------------------------

  const [legalPage, setLegalPage] = React.useState(null); // null | 'privacy' | 'terms'

  // Show full-screen loader while restoring auth session on mount/refresh
  if (authInitializing) {
    return <PageLoader />;
  }

  // If visiting with an invitation or credential-handoff token, render onboarding workflow
  if (onboardingToken) {
    return (
      <Suspense fallback={<PageLoader />}>
        <OnboardingPage
          token={onboardingToken}
          onComplete={(userInfo) => {
            setOnboardingToken(null);
            try {
              window.history.replaceState({}, document.title, window.location.pathname);
            } catch (_) {}
            _handleLoginUser(userInfo);
          }}
          onBackToLogin={() => {
            setOnboardingToken(null);
            try {
              window.history.replaceState({}, document.title, window.location.pathname);
            } catch (_) {}
          }}
        />
      </Suspense>
    );
  }

  if (!isAuthenticated) {
    if (legalPage === 'privacy') return <Suspense fallback={<PageLoader />}><PrivacyPolicy onBack={() => setLegalPage(null)} /></Suspense>;
    if (legalPage === 'terms')   return <Suspense fallback={<PageLoader />}><TermsAndConditions onBack={() => setLegalPage(null)} /></Suspense>;
    if (publicView === 'login') {
      return (
        <Suspense fallback={<PageLoader />}>
          <LoginPage
            onLogin={(userInfo) => { _handleLoginUser(userInfo); }}
            onLegalPage={(page) => setLegalPage(page)}
            notice={loginNotice}
            onBackToLanding={() => { setLoginNotice(''); setPublicView('landing'); }}
          />
        </Suspense>
      );
    }
    return (
      <Suspense fallback={<PageLoader />}>
        <LandingPage
          onLaunchWorkspace={async () => {
            try {
              await api.startDemoSession();
              _handleLoginUser(DEMO_USER);
            } catch (_) {
              setLoginNotice('The demo isn’t available right now. Sign in with your account instead.');
              setPublicView('login');
            }
          }}
          onOpenLogin={() => { setLoginNotice(''); setPublicView('login'); }}
          onLegalPage={(page) => setLegalPage(page)}
        />
      </Suspense>
    );
  }

  // -------------------------------------------------------------
  // SIGNED-IN APPLICATION SHELL
  // -------------------------------------------------------------
  return (
    <Suspense fallback={<PageLoader />}>
      <AppShell
        activeModule={activeModule}
        onNavigate={(mod) => {
          setActiveModule(mod);
          if (mod !== 'blueprints') {
            setSelectedPinId(null);
          }
        }}
        onBrandClick={() => {
          setSelectedBuildingId(null);
          setSelectedFloorId(null);
          setSelectedPinId(null);
          setActiveSheet(sheets[0] || null);
          setIsNewPunchModalOpen(false);
          setIsBlueprintUploadOpen(false);
          setIsExportModalOpen(false);
          setIsQuickSearchOpen(false);
          if (isDemoMode) {
            handleLogout();
          } else {
            setActiveModule('dashboard');
          }
        }}
        projects={filteredProjects}
        activeProject={activeProject}
        onSelectProject={handleSelectProject}
        activeBuilding={activeBuilding}
        onSelectBuilding={handleSelectBuilding}
        activeFloor={activeFloor}
        onSelectFloor={handleSelectFloor}
        selectedBuildingId={selectedBuildingId}
        selectedFloorId={selectedFloorId}
        onSelectUmbcBuilding={handleSelectUmbcBuilding}
        onSelectUmbcFloor={handleSelectUmbcFloor}
        currentUser={currentUser}
        openPunchCount={openPunchCount}
        syncState={syncState}
        queuedCount={queuedCount}
        onToggleSyncState={handleToggleSyncState}
        onOpenQuickSearch={isDemoMode ? undefined : () => setIsQuickSearchOpen(true)}
        onNewPunch={canDropPins ? () => startPunch({ source: 'shell' }) : undefined}
        onLogout={handleLogout}
      >
        {/* One page failing shows a retry panel; the menu and other pages keep working */}
        <PageBoundary name={PAGE_NAMES[activeModule] || 'This page'} resetKey={activeModule}>
        {/* 4.2 Dashboard View (or Basic Overview in Demo Mode) */}
        {activeModule === 'dashboard' && (
          <Suspense fallback={<PageLoader />}>
            <Dashboard
              project={activeProject}
              building={activeBuilding}
              floor={activeFloor}
              selectedBuilding={getBuildingById(selectedBuildingId)}
              selectedFloor={selectedFloorId}
              punchItems={isDemoMode ? [] : punchItems}
              auditLogs={isDemoMode ? [] : auditLogs}
              onClearLogs={isDemoMode ? undefined : handleClearLogs}
              onOpenBlueprint={isDemoMode ? undefined : () => setActiveModule('blueprints')}
              onNewPunch={canDropPins ? () => startPunch({ source: 'dashboard' }) : undefined}
              onUploadBlueprint={canManageBlueprints ? () => handleOpenUploadBlueprint('new') : undefined}
              onExportProject={isDemoMode ? undefined : (canExportProject ? () => setIsExportModalOpen(true) : undefined)}
              onSelectPunch={isDemoMode ? undefined : handleSelectPunchFromAnywhere}
              onApprovePunch={canApprovePunches ? handleApprovePunch : undefined}
              onBulkUpdateStatus={!isDemoMode && hasCapability(currentUser?.role, 'updateWorkStatus') ? handleBulkUpdateStatus : undefined}
              onBulkAssign={!isDemoMode && hasCapability(currentUser?.role, 'assignPunches') ? handleBulkAssign : undefined}
              onSignIn={isDemoMode ? () => { handleLogout(); setPublicView('login'); } : undefined}
              currentUser={currentUser}
            />
          </Suspense>
        )}

        {/* Demo Mode Restriction for Blueprints, Documents, Photos, Team, Settings */}
        {isDemoMode && activeModule !== 'dashboard' && (
          <div className="page-container" style={{ alignItems: 'center', justifyContent: 'center' }}>
            <div style={{
              maxWidth: 460,
              width: '100%',
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--border)',
              borderRadius: 14,
              padding: '28px 24px',
              textAlign: 'center',
              boxShadow: '0 2px 10px rgba(24, 24, 27, 0.05)'
            }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--ink)', margin: '0 0 8px' }}>
                Overview only
              </h2>
              <p style={{ fontSize: 'var(--text-15)', color: 'var(--text-secondary)', margin: '0 0 20px', lineHeight: 1.5 }}>
                Demo preview does not grant access to project blueprints, punch items, documents, or field photos. Sign in with an authorized account to view project records.
              </p>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setActiveModule('dashboard')}
                >
                  Back to overview
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => { handleLogout(); setPublicView('login'); }}
                >
                  Sign in
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 4.3 Blueprint Viewer (Full-Bleed Centerpiece) */}
        {!isDemoMode && activeModule === 'blueprints' && (
          <Suspense fallback={<PageLoader />}>
            <BlueprintViewer
              sheets={sheets}
              activeSheet={activeSheet}
              onSelectSheet={setActiveSheet}
              selectedBuilding={getBuildingById(selectedBuildingId)}
              selectedFloor={selectedFloorId}
              punchItems={punchItems}
              selectedPinId={selectedPinId}
              onSelectPin={(pin) => setSelectedPinId(pin.id)}
              onCloseDrawer={() => setSelectedPinId(null)}
              onUpdatePunchStatus={handleUpdatePunchStatus}
              onAssignPunch={handleAssignPunch}
              onHydratePin={handleHydratePinDetails}
              onAddComment={handleAddComment}
              onUploadPinPhoto={handleUploadPinPhoto}
              onOpenPhotoLightbox={(photoMeta) => {
                if (photoMeta?.url) {
                  setBlueprintLightboxPhoto(photoMeta);
                }
              }}
              onCreatePinAtCoords={canDropPins ? handleCreatePinAtCoords : undefined}
              onOpenUploadModal={canManageBlueprints ? (mode, target) => handleOpenUploadBlueprint(mode, target) : undefined}
              onExportProject={canExportProject ? () => setIsExportModalOpen(true) : undefined}
              currentUser={currentUser}
              requestedTool={blueprintViewerTool}
              onToolConsumed={() => setBlueprintViewerTool(null)}
            />
          </Suspense>
        )}

        {/* 4.4 Documents View */}
        {!isDemoMode && activeModule === 'documents' && (
          <Suspense fallback={<PageLoader />}>
            <DocumentsPage
              projectId={activeProject?.id}
              documents={projectDocuments}
              sheets={sheets}
              onDocumentsChange={setProjectDocuments}
              canManageDocuments={canEditDocs}
              onNavigateBlueprintWithSheet={handleNavigateBlueprintWithSheet}
              onUploadBlueprint={canManageBlueprints ? () => handleOpenUploadBlueprint('new') : undefined}
            />
          </Suspense>
        )}

        {/* 4.5 Photos View */}
        {!isDemoMode && activeModule === 'photos' && (
          <Suspense fallback={<PageLoader />}>
            <PhotosPage
              project={activeProject}
              sheets={sheets}
              punchItems={punchItems}
              onSelectPunchById={handleSelectPunchById}
            />
          </Suspense>
        )}

        {/* 4.6 Team View */}
        {!isDemoMode && activeModule === 'team' && (
          <Suspense fallback={<PageLoader />}>
            <TeamPage currentUser={currentUser} projects={projects} />
          </Suspense>
        )}

        {/* 4.7 Settings View */}
        {!isDemoMode && activeModule === 'settings' && (
          <Suspense fallback={<PageLoader />}>
            <SettingsPage
              project={activeProject}
              currentUser={currentUser}
              onUpdateUser={(updated) => {
                const merged = { ...currentUser, ...updated };
                setCurrentUser(merged);
                try {
                  localStorage.setItem('punchlist_user', JSON.stringify(merged));
                } catch (_) {}
              }}
              onSaveProject={(updated) => {
                setActiveProject({ ...activeProject, ...updated });
                addAuditLog({
                  category: 'Projects',
                  action: 'Project Updated',
                  details: `Project "${updated.name || activeProject?.name}" settings updated`,
                  target: activeProject?.code || 'Project',
                  actor: currentUser?.name || 'Admin',
                  role: currentUser?.role || 'Admin',
                  company: currentUser?.company || 'Apex Construction GC'
                });
              }}
            />
          </Suspense>
        )}

        </PageBoundary>

        {/* Global Quick Search Modal (⌘K) */}
        {isQuickSearchOpen && (
          <Suspense fallback={null}>
            <QuickSearchModal
              isOpen={isQuickSearchOpen}
              onClose={() => setIsQuickSearchOpen(false)}
              punchItems={punchItems}
              sheets={sheets}
              documents={projectDocuments}
              teamMembers={[]}
              onSelectPunch={handleSelectPunchFromAnywhere}
              onSelectSheet={(sheet) => {
                setActiveSheet(sheet);
                setActiveModule('blueprints');
              }}
              onNavigateModule={(mod) => setActiveModule(mod)}
            />
          </Suspense>
        )}

        {/* New Punch Creation Modal */}
        {canDropPins && isNewPunchModalOpen && (
          <Suspense fallback={null}>
            <NewPunchModal
              isOpen={isNewPunchModalOpen}
              onClose={() => {
                setIsNewPunchModalOpen(false);
                setPendingPunchDraft(null);
              }}
              onSubmit={handleAddNewPunch}
              start={punchStart}
              activeSheet={activeSheet}
              sheets={sheets}
              pins={punchItems}
              selectedBuildingId={selectedBuildingId}
              selectedFloorId={selectedFloorId}
              initialDraft={pendingPunchDraft}
              onRequestBlueprintUpload={({ buildingId: reqBldId, floorLevel: reqFloor, draft }) => {
                setPendingPunchDraft(draft || null);
                setReopenPunchAfterUpload(true);
                if (reqBldId) setSelectedBuildingId(reqBldId);
                if (reqFloor) setSelectedFloorId(reqFloor);
                setBlueprintModalMode('new');
                setBlueprintTargetSheet(null);
                setIsNewPunchModalOpen(false);
                setIsBlueprintUploadOpen(true);
              }}
            />
          </Suspense>
        )}

        {/* Blueprint Upload Modal */}
        {canManageBlueprints && isBlueprintUploadOpen && (
          <Suspense fallback={null}>
            <BlueprintUploadModal
              projectId={activeProject?.id}
              projectName={activeProject?.name}
              existingSheets={sheets}
              initialSheetId={blueprintTargetSheet?.id}
              initialMode={blueprintModalMode}
              initialBuildingId={selectedBuildingId || ''}
              initialBuildingName={
                selectedBuildingId
                  ? (getBuildingById(selectedBuildingId)?.name || activeBuilding?.name || '')
                  : (activeBuilding?.name || '')
              }
              initialFloorLevel={selectedFloorId || activeFloor?.name || ''}
              onClose={() => {
                setIsBlueprintUploadOpen(false);
                if (reopenPunchAfterUpload) {
                  setReopenPunchAfterUpload(false);
                  startPunch({ source: 'upload' });
                }
              }}
              onUploaded={handleSheetsUploaded}
            />
          </Suspense>
        )}

        {appToast && (
          <Toast type={appToast.type}>
            {appToast.action ? (
              <>
                {appToast.message}{' '}
                <button
                  type="button"
                  className="ui-toast__action"
                  onClick={() => { const { onClick } = appToast.action; setAppToast(null); onClick(); }}
                >
                  {appToast.action.label}
                </button>
              </>
            ) : appToast.message}
          </Toast>
        )}

        {/* Export Project Deliverables Modal (.pdf / .xlsx / .csv) */}
        {isExportModalOpen && (
          <Suspense fallback={null}>
            <ExportModal
              project={activeProject}
              sheets={sheets}
              activeSheet={activeSheet}
              selectedBuildingId={selectedBuildingId}
              selectedFloorId={selectedFloorId}
              onClose={() => setIsExportModalOpen(false)}
            />
          </Suspense>
        )}

        {/* Inline Lightbox for Pin Drawer Inspection Photos */}
        {blueprintLightboxPhoto && (
          <Suspense fallback={null}>
            <PhotoZoomLightbox
              imageUrl={blueprintLightboxPhoto.url}
              title={blueprintLightboxPhoto.title || 'Inspection Photo'}
              caption={[blueprintLightboxPhoto.punchId, blueprintLightboxPhoto.trade, blueprintLightboxPhoto.gridLocation ? `Grid ${blueprintLightboxPhoto.gridLocation}` : ''].filter(Boolean).join(' · ')}
              uploadedBy={blueprintLightboxPhoto.capturedBy || ''}
              createdAt={blueprintLightboxPhoto.date || ''}
              onClose={() => setBlueprintLightboxPhoto(null)}
            />
          </Suspense>
        )}
      </AppShell>
    </Suspense>
  );
}
