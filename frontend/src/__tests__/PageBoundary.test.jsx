import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PageBoundary, isChunkLoadError } from '../ui/PageBoundary';

let shouldThrow = true;
function Flaky() {
  if (shouldThrow) throw new Error('Cannot read properties of undefined (reading "map")');
  return <p>Page content</p>;
}
function ChunkMissing() {
  throw new TypeError('Failed to fetch dynamically imported module: https://app.test/assets/Dashboard-abc.js');
}

describe('PageBoundary', () => {
  beforeEach(() => {
    shouldThrow = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows a retry panel instead of the page, and Try again renders it again', () => {
    render(<PageBoundary name="The dashboard"><Flaky /></PageBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent('The dashboard didn’t load');
    expect(screen.getByText(/reading "map"/)).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Page content')).toBeInTheDocument();
  });

  it('clears the error when another page is opened', () => {
    function Shell() {
      const [page, setPage] = useState('dashboard');
      return (
        <>
          <button type="button" onClick={() => { shouldThrow = false; setPage('photos'); }}>Photos</button>
          <PageBoundary name="This page" resetKey={page}><Flaky /></PageBoundary>
        </>
      );
    }
    render(<Shell />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Photos' }));
    expect(screen.getByText('Page content')).toBeInTheDocument();
  });

  it('asks for a reload when a page file is missing after a new deploy', () => {
    render(<PageBoundary name="Photos"><ChunkMissing /></PageBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent('Photos needs a reload');
    expect(screen.getByText(/newer version/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
  });

  it('recognises the browsers\u2019 different missing-file errors', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: x.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Unexpected token <'))).toBe(false);
  });
});

describe('Supabase client loading', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.doUnmock('@supabase/supabase-js');
    localStorage.clear();
  });

  async function loadWithSupabaseConfigured() {
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example-ref.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'public-anon-key-for-tests');
    const createClient = vi.fn(() => ({
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 'tok' } } }),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        signInWithPassword: vi.fn().mockResolvedValue({ data: {}, error: null }),
        signOut: vi.fn().mockResolvedValue({ error: null }),
      },
    }));
    vi.doMock('@supabase/supabase-js', () => ({ createClient }));
    const mod = await import('../services/supabase');
    return { mod, createClient };
  }

  it('does not load the library for a visitor with no Supabase session', async () => {
    const { mod, createClient } = await loadWithSupabaseConfigured();
    const sub = mod.supabase.auth.onAuthStateChange(() => {});
    const { data } = await mod.supabase.auth.getSession();
    expect(data.session).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    sub.data.subscription.unsubscribe();
  });

  it('loads it once someone signs in, and attaches listeners registered earlier', async () => {
    const { mod, createClient } = await loadWithSupabaseConfigured();
    const callback = vi.fn();
    mod.supabase.auth.onAuthStateChange(callback);
    await mod.supabase.auth.signInWithPassword({ email: 'a@b.test', password: 'x' });
    expect(createClient).toHaveBeenCalledTimes(1);
    const client = createClient.mock.results[0].value;
    expect(client.auth.onAuthStateChange).toHaveBeenCalledWith(callback);
  });

  it('loads it straight away when a Supabase session is saved on this device', async () => {
    localStorage.setItem('sb-example-ref-auth-token', '{}');
    const { mod, createClient } = await loadWithSupabaseConfigured();
    const { data } = await mod.supabase.auth.getSession();
    expect(data.session.access_token).toBe('tok');
    expect(createClient).toHaveBeenCalledTimes(1);
  });
});
