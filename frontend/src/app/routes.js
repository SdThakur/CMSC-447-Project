/**
 * The app's URLs. Each workspace page has a path (/dashboard, /blueprints, ...);
 * the building, floor, sheet and pin in view are query parameters, so a link
 * opens the same view. The demo lives under /demo with ?tab= for other pages.
 */

export const PAGE_NAMES = {
  dashboard: 'The dashboard',
  blueprints: 'The drawing viewer',
  documents: 'Documents',
  photos: 'Photos',
  team: 'Team',
  settings: 'Settings',
};

export const VALID_WORKSPACE_MODULES = new Set(['dashboard', 'blueprints', 'documents', 'photos', 'team', 'settings']);
export const VALID_PUBLIC_VIEWS = new Set(['landing', 'login', 'demo', 'privacy', 'terms']);

export function parseLocationRoute() {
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

/**
 * The URL for the current view. Public pages get their own path; in the
 * workspace, building, floor, sheet (on the drawing viewer only) and pin
 * go in the query.
 */
export function buildAppUrl({
  isAuthenticated,
  isDemoUser,
  publicView,
  module,
  buildingId = null,
  floorId = null,
  sheetId = null,
  pinId = null,
}) {
  const isDemoSession = Boolean(isAuthenticated && isDemoUser) || (!isAuthenticated && publicView === 'demo');
  const isWorkspace = isAuthenticated || publicView === 'demo';
  let targetPath = '/';
  const params = new URLSearchParams();

  if (!isWorkspace) {
    if (publicView === 'login') targetPath = '/login';
    else if (publicView === 'privacy') targetPath = '/privacy';
    else if (publicView === 'terms') targetPath = '/terms';
  } else {
    const mod = VALID_WORKSPACE_MODULES.has(module) ? module : 'dashboard';
    targetPath = isDemoSession ? '/demo' : `/${mod}`;
    if (isDemoSession && mod !== 'dashboard') params.set('tab', mod);
    if (buildingId) params.set('building', buildingId);
    if (floorId) params.set('floor', floorId);
    if (mod === 'blueprints' && sheetId) params.set('sheet', sheetId);
    if (pinId) params.set('pin', pinId);
  }

  const qs = params.toString();
  return qs ? `${targetPath}?${qs}` : targetPath;
}
