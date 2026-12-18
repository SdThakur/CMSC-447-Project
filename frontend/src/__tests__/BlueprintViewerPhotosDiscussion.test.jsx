import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import BlueprintViewer from '../components/BlueprintViewer';
import PhotosPage from '../components/PhotosPage';
import { normalizePin } from '../utils/pinNormalize';
import { api } from '../services/api';
import { expectNoSeriousA11yIssues } from '../test/axe';

describe('Progress Photos, Discussions & API Auth', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('BlueprintViewer renders DB photos, discussion comments, and audit history cleanly and preserves failed comment drafts', async () => {
    const dbPin = normalizePin({
      id: 'pin-101',
      sheet_id: 'sht-1',
      item_number: 101,
      title: 'Conduit Missing Clamp',
      status: 'open',
      priority: 'high',
      discipline: 'electrical',
      x_pct: 50,
      y_pct: 50,
      assigned_to_company: 'Summit Electric',
      photos: [
        {
          id: 'pht-9',
          url: 'https://example.com/progress.jpg',
          type: 'progress',
          caption: 'Clamp installed on bay 2',
          uploaded_by: 'Satya Thakur',
          created_at: '2026-12-04T12:00:00Z',
        },
      ],
      comments: [
        {
          id: 'cmt-9',
          author_name: 'Owner Rep',
          author_role: 'owner',
          body: 'Please verify UL listing before closeout.',
          created_at: '2026-12-04T12:30:00Z',
        },
      ],
      history: [
        {
          id: 'log-9',
          action: 'PHOTO_UPLOADED',
          user_name: 'Satya Thakur',
          details: 'Clamp installed on bay 2',
          created_at: '2026-12-04T12:00:00Z',
        },
      ],
    });

    const onHydratePin = vi.fn();
    const onAddComment = vi.fn().mockRejectedValueOnce(new Error('Comment permission error'));

    render(
      <BlueprintViewer
        sheets={[{ id: 'sht-1', sheet_number: 'A-101', image_url: 'https://example.com/sheet.png', name: 'Ground Floor' }]}
        activeSheet={{ id: 'sht-1', sheet_number: 'A-101', image_url: 'https://example.com/sheet.png', name: 'Ground Floor' }}
        onSelectSheet={vi.fn()}
        punchItems={[dbPin]}
        selectedPinId="pin-101"
        onSelectPin={vi.fn()}
        onCloseDrawer={vi.fn()}
        onUpdatePunchStatus={vi.fn()}
        onHydratePin={onHydratePin}
        onAddComment={onAddComment}
        onUploadPinPhoto={vi.fn()}
        currentUser={{ id: 'u1', name: 'Satya Thakur', role: 'admin' }}
      />
    );

    expect(onHydratePin).toHaveBeenCalledWith('pin-101');
    expect(screen.getByText('Photos (1)')).toBeInTheDocument();
    expect(screen.getByAltText('Clamp installed on bay 2')).toBeInTheDocument();

    expect(screen.getByText('Discussion (1)')).toBeInTheDocument();
    expect(screen.getByText(/Owner Rep \(owner\)/i)).toBeInTheDocument();
    expect(screen.getByText('Please verify UL listing before closeout.')).toBeInTheDocument();

    expect(screen.getByText('Photo uploaded')).toBeInTheDocument();
    expect(screen.getByText(/by Satya Thakur/i)).toBeInTheDocument();

    // Failed comment submit shows error banner and preserves typed draft
    const input = screen.getByPlaceholderText(/Add field note or directive/i);
    fireEvent.change(input, { target: { value: 'Follow-up note' } });
    fireEvent.click(screen.getByRole('button', { name: /Send comment/i }));

    await waitFor(() => {
      expect(screen.getByText('Comment permission error')).toBeInTheDocument();
    });
    expect(input.value).toBe('Follow-up note');
  });

  it('PhotosPage displays persisted pin photos and handles fallback if an image errors', async () => {
    vi.spyOn(api, 'getProjectPhotos').mockResolvedValue([]);
    const pin = {
      id: 'pin-201',
      sheet_id: 'sht-1',
      item_number: 201,
      title: 'Duct Sealing Check',
      discipline: 'mechanical',
      status: 'open',
      room_location: 'Room 204',
      photos: [
        {
          id: 'pht-201',
          url: '/uploads/missing-local.jpg',
          type: 'progress',
          caption: 'Duct mastic applied',
          uploaded_by: 'Satya Thakur',
          created_at: '2026-12-04T14:00:00Z',
        },
      ],
    };

    render(
      <PhotosPage
        project={{ id: 'proj-1', name: 'UMBC Campus', code: 'UMBC' }}
        sheets={[{ id: 'sht-1', sheet_number: 'M-101', building_name: 'Engineering', floor_level: '2nd Floor' }]}
        punchItems={[pin]}
        onSelectPunchById={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /^All\s*1$/ })).toBeInTheDocument();
    const img = screen.getByAltText('Duct Sealing Check');
    fireEvent.error(img);

    await waitFor(() => {
      expect(screen.getByText('Photo file unavailable on server')).toBeInTheDocument();
    });
  });

  it('PhotosPage renders dense gallery tiles for 16+ photos and opens lightbox cleanly', async () => {
    vi.spyOn(api, 'getProjectPhotos').mockResolvedValue([]);
    const pins = Array.from({ length: 16 }, (_, idx) => ({
      id: `pin-bulk-${idx + 1}`,
      sheet_id: 'sht-1',
      item_number: 300 + idx,
      title: `Field Check ${idx + 1}`,
      discipline: 'architectural',
      status: 'open',
      room_location: `Room ${101 + idx}`,
      photos: [
        {
          id: `pht-bulk-${idx + 1}`,
          url: `https://example.com/photo-${idx + 1}-full.webp`,
          thumbnail_url: `https://example.com/photo-${idx + 1}-thumb.webp`,
          type: 'progress',
          caption: `Caption ${idx + 1}`,
          uploaded_by: 'Satya Thakur',
          created_at: '2026-12-04T15:00:00Z',
        },
      ],
    }));

    const { container } = render(
      <PhotosPage
        project={{ id: 'proj-1', name: 'UMBC Campus', code: 'UMBC' }}
        sheets={[{ id: 'sht-1', sheet_number: 'A-101', building_name: 'Engineering', floor_level: '1st Floor' }]}
        punchItems={pins}
        onSelectPunchById={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /^All\s*16$/ })).toBeInTheDocument();
    const tiles = container.querySelectorAll('.photos-grid .photo-tile');
    expect(tiles).toHaveLength(16);
    expect(tiles[0].querySelector('img').getAttribute('src')).toBe('https://example.com/photo-1-thumb.webp');

    fireEvent.click(tiles[0]);
    const dialog = screen.getByRole('dialog', { name: 'Field Check 1' });
    expect(dialog).toBeInTheDocument();
    expect(dialog.querySelector('img').getAttribute('src')).toBe('https://example.com/photo-1-full.webp');
    expect(screen.getByRole('button', { name: /Open item on blueprint/i })).toBeInTheDocument();
  });

  it('PhotosPage does not re-fetch getProjectPhotos when punchItems updates for the same project', async () => {
    const photosSpy = vi.spyOn(api, 'getProjectPhotos').mockResolvedValue([
      {
        id: 'pht-srv-1',
        pin_id: 'pin-1',
        url: 'https://example.com/srv-1.webp',
        thumbnail_url: 'https://example.com/srv-1-thumb.webp',
        caption: 'Server photo 1',
        type: 'progress',
        created_at: '2026-12-04T12:00:00Z',
      },
    ]);

    const { rerender } = render(
      <PhotosPage
        project={{ id: 'proj-stable', name: 'UMBC Campus', code: 'UMBC' }}
        sheets={[{ id: 'sht-1', sheet_number: 'A-101' }]}
        punchItems={[{ id: 'pin-1', sheet_id: 'sht-1', title: 'Initial Title', status: 'open' }]}
        onSelectPunchById={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^All\s*1$/ })).toBeInTheDocument();
    });
    expect(photosSpy).toHaveBeenCalledTimes(1);

    rerender(
      <PhotosPage
        project={{ id: 'proj-stable', name: 'UMBC Campus', code: 'UMBC' }}
        sheets={[{ id: 'sht-1', sheet_number: 'A-101' }]}
        punchItems={[{ id: 'pin-1', sheet_id: 'sht-1', title: 'Updated Status Title', status: 'resolved' }]}
        onSelectPunchById={vi.fn()}
      />
    );

    expect(photosSpy).toHaveBeenCalledTimes(1);
  });

  it('api.uploadPhoto awaits async getToken() and attaches a valid Bearer token string', async () => {
    vi.resetModules();
    vi.doMock('../services/supabase', () => ({
      supabase: {
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { access_token: 'real-supabase-jwt-token' } },
          }),
        },
      },
      signInWithPassword: vi.fn(),
      signOut: vi.fn(),
      isSupabaseConfigured: true,
    }));

    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'pht-1', url: 'https://cdn.local/p.jpg' }),
    });
    vi.stubGlobal('fetch', fetchSpy);

    const { api: freshApi } = await import('../services/api');
    const fd = new FormData();
    fd.append('photo', new File(['img'], 'test.jpg', { type: 'image/jpeg' }));

    const res = await freshApi.uploadPhoto('pin-1', fd);
    expect(res.id).toBe('pht-1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, opts] = fetchSpy.mock.calls[0];
    expect(opts.headers.Authorization).toBe('Bearer real-supabase-jwt-token');
    expect(opts.headers.Authorization).not.toContain('Promise');
  });

  it('PhotosPage pairs a completion photo with the earlier issue photo of the same item', () => {
    vi.spyOn(api, 'getProjectPhotos').mockResolvedValue([]);
    const pin = {
      id: 'pin-ba', item_number: 77, title: 'Cracked tile', status: 'resolved',
      photos: [
        { id: 'ph-after', url: 'https://example.com/after.jpg', type: 'resolved', created_at: '2026-12-06T10:00:00Z' },
        { id: 'ph-before', url: 'https://example.com/before.jpg', type: 'issue', created_at: '2026-12-01T10:00:00Z' },
      ],
    };
    const { container } = render(<PhotosPage project={{ id: 'p' }} punchItems={[pin]} onSelectPunchById={vi.fn()} />);
    const tiles = container.querySelectorAll('.photos-grid .photo-tile');
    const afterTile = Array.from(tiles).find((t) => t.querySelector('img').getAttribute('src') === 'https://example.com/after.jpg');
    fireEvent.click(afterTile);
    const compare = screen.getByRole('button', { name: /Before and after/i });
    expect(compare).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(compare);
    expect(screen.getByAltText('Before: Cracked tile').getAttribute('src')).toBe('https://example.com/before.jpg');
    expect(screen.getByAltText('After: Cracked tile').getAttribute('src')).toBe('https://example.com/after.jpg');
  });
});

describe('Viewer and Photos accessibility', () => {
  const sheet = { id: 'sht-1', sheet_number: 'A-101', image_url: 'https://example.com/sheet.png', name: 'Ground Floor' };
  const pin = normalizePin({
    id: 'pin-201', sheet_id: 'sht-1', item_number: 201, title: 'Loose handrail', status: 'open',
    priority: 'high', discipline: 'carpentry', x_pct: 40, y_pct: 60, photos: [], comments: [],
  });

  it('viewer with the pin drawer open has no serious accessibility issues', async () => {
    const { container } = render(
      <BlueprintViewer
        sheets={[sheet]} activeSheet={sheet} onSelectSheet={vi.fn()} punchItems={[pin]}
        selectedPinId="pin-201" onSelectPin={vi.fn()} onCloseDrawer={vi.fn()}
        onUpdatePunchStatus={vi.fn()} onHydratePin={vi.fn()} onAddComment={vi.fn()} onUploadPinPhoto={vi.fn()}
        currentUser={{ id: 'u1', name: 'Test Admin', role: 'admin' }}
      />
    );
    await expectNoSeriousA11yIssues(container);
  });

  it('photos page has no serious accessibility issues', async () => {
    const withPhoto = { ...pin, photos: [{ id: 'ph-1', url: 'https://example.com/a.jpg', type: 'issue', caption: 'Handrail', created_at: '2026-12-01T10:00:00Z' }] };
    const { container } = render(<PhotosPage project={{ id: 'p' }} punchItems={[withPhoto]} onSelectPunchById={vi.fn()} />);
    await expectNoSeriousA11yIssues(container);
  });
});
