import { describe, it, expect, afterEach } from 'vitest';
import { parseLocationRoute, buildAppUrl } from '../app/routes';

const at = (url) => window.history.replaceState(null, '', url);

describe('parseLocationRoute', () => {
  afterEach(() => at('/'));

  it('reads the page from the path and the view from the query', () => {
    at('/blueprints?building=ILSB&floor=2&sheet=s-1&pin=p-9');
    expect(parseLocationRoute()).toEqual({
      module: 'blueprints',
      publicView: 'landing',
      buildingId: 'ILSB',
      floorId: '2',
      sheetId: 's-1',
      pinId: 'p-9',
    });
  });

  it('reads demo pages from ?tab= and public pages from the path', () => {
    at('/demo?tab=photos');
    expect(parseLocationRoute()).toMatchObject({ module: 'photos', publicView: 'demo' });
    at('/login');
    expect(parseLocationRoute()).toMatchObject({ module: 'dashboard', publicView: 'login' });
    at('/terms');
    expect(parseLocationRoute().publicView).toBe('terms');
  });

  it('falls back to the dashboard and landing for unknown paths', () => {
    at('/nowhere?tab=secret');
    expect(parseLocationRoute()).toMatchObject({ module: 'dashboard', publicView: 'landing' });
  });
});

describe('buildAppUrl', () => {
  const signedIn = { isAuthenticated: true, isDemoUser: false, publicView: 'landing' };

  it('puts the page in the path and the view in the query', () => {
    expect(buildAppUrl({ ...signedIn, module: 'blueprints', buildingId: 'ILSB', floorId: '2', sheetId: 's-1', pinId: 'p-9' }))
      .toBe('/blueprints?building=ILSB&floor=2&sheet=s-1&pin=p-9');
  });

  it('keeps the sheet only on the drawing viewer', () => {
    expect(buildAppUrl({ ...signedIn, module: 'dashboard', sheetId: 's-1' })).toBe('/dashboard');
  });

  it('sends unknown pages to the dashboard', () => {
    expect(buildAppUrl({ ...signedIn, module: 'admin' })).toBe('/dashboard');
  });

  it('keeps the demo under /demo, with other pages in ?tab=', () => {
    const demo = { isAuthenticated: true, isDemoUser: true, publicView: 'landing' };
    expect(buildAppUrl({ ...demo, module: 'dashboard' })).toBe('/demo');
    expect(buildAppUrl({ ...demo, module: 'photos' })).toBe('/demo?tab=photos');
  });

  it('gives public pages their own path and no workspace query', () => {
    const out = { isAuthenticated: false, isDemoUser: false, module: 'blueprints', pinId: 'p-9' };
    expect(buildAppUrl({ ...out, publicView: 'login' })).toBe('/login');
    expect(buildAppUrl({ ...out, publicView: 'privacy' })).toBe('/privacy');
    expect(buildAppUrl({ ...out, publicView: 'landing' })).toBe('/');
  });

  it('round-trips through parseLocationRoute', () => {
    const url = buildAppUrl({ ...signedIn, module: 'blueprints', buildingId: 'ENG', floorId: 'B1', sheetId: 's-2', pinId: 'p-1' });
    at(url);
    expect(parseLocationRoute()).toMatchObject({ module: 'blueprints', buildingId: 'ENG', floorId: 'B1', sheetId: 's-2', pinId: 'p-1' });
    at('/');
  });
});
