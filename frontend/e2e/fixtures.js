/**
 * Fixture data and network stubs for the D7 screenshot and axe checks.
 * Every /api call is answered here, sockets are refused and any other outside
 * request is blocked, so the checks never touch a real backend or database.
 */
export const user = {
  id: 'u-e2e-admin',
  email: 'admin@example.test',
  name: 'Test Admin',
  role: 'admin',
  company: 'Example GC',
  status: 'active',
  presence: 'active',
};

const project = { id: 'proj-e2e', name: 'Library renovation', address: '1000 Example Way', status: 'active' };

const sheet = {
  id: 'sht-e2e-1',
  project_id: project.id,
  sheet_number: 'A-101',
  name: 'Level 1 floor plan',
  building_name: 'Library',
  floor_level: '1',
  image_url: 'https://fixtures.test/sheet.svg',
  version: 'Rev 1',
  pin_count: 3,
};

const pin = (n, title, status, trade, x, y) => ({
  id: `pin-e2e-${n}`,
  item_number: n,
  project_id: project.id,
  sheet_id: sheet.id,
  title,
  status,
  priority: n % 2 ? 'high' : 'medium',
  discipline: trade,
  trade,
  x_pct: x,
  y_pct: y,
  assigned_to_company: 'Summit Electric',
  created_at: '2026-12-01T14:00:00Z',
  updated_at: '2026-12-03T10:00:00Z',
  photos: [],
  comments: [],
});

const pins = [
  pin(101, 'Conduit missing clamp at bay 2', 'open', 'electrical', 32, 41),
  pin(102, 'Cracked floor tile by entry', 'in_progress', 'flooring', 58, 63),
  pin(103, 'Paint touch-up at stair rail', 'resolved', 'painting', 71, 28),
];

const team = [
  user,
  { id: 'u-e2e-2', email: 'gc@example.test', name: 'Jordan Lee', role: 'general_contractor', company: 'Example GC', status: 'active', presence: 'active' },
  { id: 'u-e2e-3', email: 'sub@example.test', name: 'Sam Rivera', role: 'sub_contractor', company: 'Summit Electric', status: 'pending', presence: 'away' },
];

const documents = [
  { id: 'doc-e2e-1', project_id: project.id, name: 'Electrical spec 26 05 00', file_name: 'electrical-spec-260500.pdf', category: 'Specifications', file_type: 'pdf', size: 482000, uploaded_by: 'Test Admin', created_at: '2026-11-20T15:00:00Z' },
  { id: 'doc-e2e-2', project_id: project.id, name: 'RFI 014 handrail height', file_name: 'rfi-014.pdf', category: 'RFIs', file_type: 'pdf', size: 120000, uploaded_by: 'Jordan Lee', created_at: '2026-11-28T15:00:00Z' },
];

const SHEET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1100" viewBox="0 0 1600 1100">
<rect width="1600" height="1100" fill="#fbfaf6"/>
<g fill="none" stroke="#2b2b2b" stroke-width="6"><rect x="120" y="120" width="1360" height="860"/>
<path d="M120 520h560v460M680 120v280M900 120v860M900 640h580M1180 120v520"/></g>
<g fill="none" stroke="#2b2b2b" stroke-width="2"><path d="M700 300h180M700 340h180M700 380h180"/></g></svg>`;

/** The test sheet, placed in a real campus building so the form's picker finds it. */
export const sheetInBuilding = { ...sheet, building_id: 'albin-o-kuhn-library', floor_level: '1st Floor' };

/** Extra pins for scroll checks: `count` more items spread over the sheet. */
export function manyPins(count) {
  const extra = Array.from({ length: count }, (_, i) =>
    pin(200 + i, `Check item ${200 + i}`, i % 3 === 0 ? 'open' : 'in_progress', 'electrical', 10 + ((i * 7) % 80), 10 + ((i * 11) % 80)));
  return [...pins, ...extra];
}

function apiResponse(path, method, opts = {}, body = null) {
  const allPins = opts.pins || pins;
  // A created pin comes back with an id and the next item number
  if (method === 'POST' && (path === '/api/pins' || /^\/api\/projects\/[^/]+\/pins$/.test(path))) {
    return { ...(body || {}), id: 'pin-e2e-new', item_number: 104, created_at: '2026-12-18T12:00:00Z' };
  }
  // A status change or assignment comes back as the updated pin
  const pinAction = path.match(/^\/api\/pins\/([^/]+)\/(status|assign)$/);
  if (pinAction && method !== 'GET') {
    const found = allPins.find((p) => p.id === pinAction[1]) || { id: pinAction[1] };
    return pinAction[2] === 'status' ? { ...found, status: body?.status } : { ...found, ...(body || {}) };
  }
  if (method !== 'GET') return {};
  if (path === '/api/auth/me') return user;
  if (path === '/api/auth/demo-status') return { enabled: false };
  if (path === '/api/projects') return [project];
  if (/^\/api\/projects\/[^/]+\/sheets$/.test(path)) return opts.sheets || [sheet];
  if (/^\/api\/projects\/[^/]+\/pins$/.test(path) || path === '/api/pins') return allPins;
  if (/^\/api\/projects\/[^/]+\/members$/.test(path)) return team;
  if (path === '/api/team') return team;
  if (path === '/api/documents') return documents;
  if (path === '/api/rbac/permissions') return {};
  if (/^\/api\/pins\/[^/]+$/.test(path)) return allPins.find((p) => path.endsWith(p.id)) || {};
  return [];
}

const safeJson = (req) => { try { return req.postDataJSON(); } catch (_) { return null; } };

/** Stub the network. Call before the first navigation. */
export async function stubNetwork(page, opts = {}) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.hostname === 'fixtures.test') {
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SHEET_SVG });
    }
    if (local && url.pathname.startsWith('/socket.io')) return route.abort();
    if (local && url.pathname.startsWith('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiResponse(url.pathname, route.request().method(), opts, safeJson(route.request()))) });
    }
    if (local) return route.continue();
    return route.abort();
  });
}

/** Seed a signed-in session the way the app stores one after login. */
export async function signIn(page) {
  await page.addInitScript((u) => {
    localStorage.setItem('punchlist_user', JSON.stringify(u));
    localStorage.setItem('punchlist_auth_token', 'e2e-fixture-token');
  }, user);
}
