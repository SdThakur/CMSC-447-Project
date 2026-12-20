import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { PageBoundary } from './ui';
import { lazyWithRetry } from './utils/lazyWithRetry';

// ── Critical path: load these synchronously (needed for first paint) ────────
import { api } from './services/api';
import { hydrateRolePermissions } from './data/rbac';
import { normalizePin } from './utils/pinNormalize';

// App state, split by concern (see src/app/)
import { PAGE_NAMES, parseLocationRoute, buildAppUrl } from './app/routes';
import { useSession, DEMO_USER } from './app/useSession';
import { useAppToast, AppToast } from './app/useAppToast';
import { useAuditLog } from './app/useAuditLog';
import { useLiveUpdates } from './app/useLiveUpdates';
import { useOfflineSync } from './app/useOfflineSync';
import { usePermissions } from './app/usePermissions';
import { usePunchActions } from './app/usePunchActions';
import PageLoader from './app/PageLoader';
import DemoOverviewOnly from './app/DemoOverviewOnly';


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

import { PROJECTS, SHEETS, INITIAL_PUNCH_ITEMS } from './data/constants';
import { getBuildingById, sheetMatchesBuildingAndFloor } from './data/umbcBuildings';

import './styles/theme.css';

export default function App() {
  // -------------------------------------------------------------
  // SESSION: who is signed in (app/useSession.js)
  // -------------------------------------------------------------
  const {
    authInitializing,
    isAuthenticated,
    publicView,
    setPublicView,
    loginNotice,
    setLoginNotice,
    onboardingToken,
    setOnboardingToken,
    currentUser,
    setCurrentUser,
    loginUser: _handleLoginUser,
    signOut,
  } = useSession();

  // What this user may do (app/usePermissions.js)
  const {
    isDemoMode,
    canDropPins,
    canEditDocs,
    canManageBlueprints,
    canApprovePunches,
    canExportProject,
    canUpdateWorkStatus,
    canAssignPunches,
  } = usePermissions({ currentUser });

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

  const handleLogout = useCallback(async () => {
    setSelectedPinId(null);
    setProjectDocuments([]);
    setSheets([]);
    setPunchItems([]);
    await signOut();
  }, [signOut]);

  // -------------------------------------------------------------
  // VIEW NAVIGATION & SYNC STATE
  // -------------------------------------------------------------
  const [activeModule, setActiveModule] = useState(() => parseLocationRoute().module);
  const { syncState, queuedCount, handleToggleSyncState } = useOfflineSync({ isAuthenticated });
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
  const { appToast, setAppToast, showAppToast } = useAppToast();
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

  // Activity log (app/useAuditLog.js)
  const { auditLogs, setAuditLogs, addAuditLog, handleClearLogs } = useAuditLog({ isAuthenticated, currentUser, activeProject });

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

  // Changes from other people, pushed over the socket (app/useLiveUpdates.js)
  useLiveUpdates({
    isAuthenticated,
    authInitializing,
    activeProject,
    addAuditLog,
    setAuditLogs,
    setPunchItems,
    setProjectDocuments,
  });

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
    const nextUrl = buildAppUrl({
      isAuthenticated,
      isDemoUser: currentUser?.isDemo,
      publicView,
      module: activeModule,
      buildingId: selectedBuildingId,
      floorId: selectedFloorId,
      sheetId: activeSheet?.id,
      pinId: selectedPinId,
    });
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

  // Punch item actions (app/usePunchActions.js)
  const {
    handleUpdatePunchStatus,
    handleApprovePunch,
    handleHydratePinDetails,
    handleAddComment,
    handleUploadPinPhoto,
    handleAssignPunch,
    handleBulkUpdateStatus,
    handleBulkAssign,
    handleAddNewPunch,
  } = usePunchActions({
    currentUser,
    activeProject,
    activeSheet,
    punchItemsRef,
    setPunchItems,
    setSheets,
    setSelectedPinId,
    setPendingPunchDraft,
    addAuditLog,
    showAppToast,
    canDropPins,
    onOpenPunch: handleSelectPunchFromAnywhere,
  });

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
              onBulkUpdateStatus={canUpdateWorkStatus ? handleBulkUpdateStatus : undefined}
              onBulkAssign={canAssignPunches ? handleBulkAssign : undefined}
              onSignIn={isDemoMode ? () => { handleLogout(); setPublicView('login'); } : undefined}
              currentUser={currentUser}
            />
          </Suspense>
        )}

        {/* Demo Mode Restriction for Blueprints, Documents, Photos, Team, Settings */}
        {isDemoMode && activeModule !== 'dashboard' && (
          <DemoOverviewOnly
            onBack={() => setActiveModule('dashboard')}
            onSignIn={() => { handleLogout(); setPublicView('login'); }}
          />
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

        <AppToast toast={appToast} onDismiss={() => setAppToast(null)} />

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
