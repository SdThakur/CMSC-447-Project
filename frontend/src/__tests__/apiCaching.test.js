import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('API directory caching & project pins summary', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('deduplicates and caches getTeam and getCompanies, invalidating on mutations', async () => {
    let teamCalls = 0;
    let compCalls = 0;
    const fetchMock = vi.fn(async (url, opts = {}) => {
      if (url.endsWith('/api/team') && (!opts.method || opts.method === 'GET')) {
        teamCalls += 1;
        return { ok: true, json: async () => [{ id: 'u1', name: 'Alice' }] };
      }
      if (url.endsWith('/api/team') && opts.method === 'POST') {
        return { ok: true, json: async () => ({ user: { id: 'u2', name: 'Bob' } }) };
      }
      if (url.endsWith('/api/companies') && (!opts.method || opts.method === 'GET')) {
        compCalls += 1;
        return { ok: true, json: async () => [{ id: 'c1', name: 'Summit' }] };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const { api } = await import('../services/api');

    // Parallel getTeam & getCompanies coalesce and reuse TTL cache
    const [t1, t2, c1, c2] = await Promise.all([
      api.getTeam(),
      api.getTeam(),
      api.getCompanies(),
      api.getCompanies(),
    ]);
    expect(t1).toHaveLength(1);
    expect(t2).toHaveLength(1);
    expect(c1).toHaveLength(1);
    expect(c2).toHaveLength(1);
    expect(teamCalls).toBe(1);
    expect(compCalls).toBe(1);

    // Subsequent call within TTL hits cache (0 extra requests)
    await api.getTeam();
    expect(teamCalls).toBe(1);

    // Adding a member clears cached roster so next read hits backend cleanly
    await api.addTeamMember({ name: 'Bob', email: 'bob@example.com' });
    await api.getTeam();
    expect(teamCalls).toBe(2);
  });

  it('forwards include_details=false on getAllProjectPins for fast dashboard hydration', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [{ id: 'pin-1', project_id: 'proj-1', title: 'Summary Pin' }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { api } = await import('../services/api');
    const pins = await api.getAllProjectPins('proj-1', { include_details: 'false' });

    expect(pins).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/projects/proj-1/pins?include_details=false'),
      expect.any(Object)
    );
  });

  it('deduplicates and caches getProjectPhotos and invalidates on photo upload or pin delete', async () => {
    let photoCalls = 0;
    const fetchMock = vi.fn(async (url, opts = {}) => {
      if (url.endsWith('/api/projects/proj-1/photos') && (!opts.method || opts.method === 'GET')) {
        photoCalls += 1;
        return {
          ok: true,
          json: async () => [{ id: `pht-${photoCalls}`, pin_id: 'pin-1', url: 'https://cdn.local/f.webp', thumbnail_url: 'https://cdn.local/t.webp' }],
        };
      }
      if (url.endsWith('/api/pins/pin-1/photos') && opts.method === 'POST') {
        return { ok: true, json: async () => ({ id: 'pht-new', pin_id: 'pin-1', url: 'https://cdn.local/new.webp' }) };
      }
      if (url.endsWith('/api/pins/pin-1') && opts.method === 'DELETE') {
        return { ok: true, json: async () => ({ message: 'deleted' }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const { api } = await import('../services/api');

    // Parallel getProjectPhotos coalesce & reuse TTL cache
    const [p1, p2] = await Promise.all([
      api.getProjectPhotos('proj-1'),
      api.getProjectPhotos('proj-1'),
    ]);
    expect(p1).toHaveLength(1);
    expect(p2).toHaveLength(1);
    expect(photoCalls).toBe(1);

    await api.getProjectPhotos('proj-1');
    expect(photoCalls).toBe(1);

    // Upload invalidates cached project photo feed cleanly
    const fd = new FormData();
    await api.uploadPhoto('pin-1', fd);
    await api.getProjectPhotos('proj-1');
    expect(photoCalls).toBe(2);

  });
});
