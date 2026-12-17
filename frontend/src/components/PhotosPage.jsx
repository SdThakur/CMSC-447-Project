import React, { useState, useEffect, useMemo } from 'react';
import {
  Camera,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  X,
  MapPin,
  Calendar,
  User,
  ArrowRight,
  Maximize2,
  Building2,
  Layers
} from 'lucide-react';
import { TRADES } from '../data/mockData';
import { api } from '../services/api';
import './PhotosPage.css';

const DISCIPLINE_TO_TRADE = {
  architectural: 'AC',
  mechanical: 'MP',
  plumbing: 'MP',
  electrical: 'EL',
  fire: 'FP',
  'fire protection': 'FP',
  structural: 'ST',
  glazing: 'GL',
  drywall: 'DW',
  flooring: 'FL',
};

function resolveTradeInfo(pin) {
  const raw = (pin?.trade || pin?.stamp_initials || '').toString().trim().toUpperCase();
  if (raw && TRADES[raw]) return TRADES[raw];
  const disc = (pin?.discipline || '').toString().trim().toLowerCase();
  const mappedCode = DISCIPLINE_TO_TRADE[disc];
  if (mappedCode && TRADES[mappedCode]) return TRADES[mappedCode];
  if (raw) return { code: raw.slice(0, 2), name: raw, color: 'var(--amber)' };
  return TRADES.AC || { code: 'AC', name: 'Architectural', color: '#4F46E5' };
}

function formatPinLabel(pin, fallbackId = '') {
  if (pin?.item_number != null) return `#${pin.item_number}`;
  if (pin?.pin_item_number != null) return `#${pin.pin_item_number}`;
  const id = String(pin?.id || fallbackId || '');
  if (id.startsWith('pin-')) return `#${id.slice(4, 10).toUpperCase()}`;
  return id || '—';
}

function formatStageLabel(type = 'progress') {
  const t = String(type || 'progress').toLowerCase();
  if (t === 'resolved' || t === 'completion') return 'Completion';
  if (t === 'issue') return 'Issue';
  return 'Progress';
}

export default function PhotosPage({ project, sheets = [], punchItems = [], onSelectPunchById }) {
  const [selectedPhotoIndex, setSelectedPhotoIndex] = useState(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [stageFilter, setStageFilter] = useState('all'); // 'all' | 'progress' | 'issue' | 'resolved'
  const [serverPhotos, setServerPhotos] = useState([]);
  const [loadingPhotos, setLoadingPhotos] = useState(Boolean(project?.id));
  const [brokenPhotoIds, setBrokenPhotoIds] = useState({});

  useEffect(() => {
    let active = true;
    if (!project?.id) {
      setServerPhotos([]);
      setLoadingPhotos(false);
      return undefined;
    }

    let hadCached = false;
    if (typeof api.getCachedProjectPhotos === 'function') {
      api.getCachedProjectPhotos(project.id)
        .then((cachedRows) => {
          if (active && Array.isArray(cachedRows) && cachedRows.length > 0) {
            hadCached = true;
            setServerPhotos(cachedRows);
            setLoadingPhotos(false);
          }
        })
        .catch(() => {});
    }

    if (!hadCached) setLoadingPhotos(true);
    Promise.resolve(api.getProjectPhotos(project.id))
      .then((rows) => {
        if (active && Array.isArray(rows)) setServerPhotos(rows);
      })
      .catch((err) => {
        console.warn('Could not load project photos:', err);
      })
      .finally(() => {
        if (active) setLoadingPhotos(false);
      });
    return () => { active = false; };
  }, [project?.id]);

  const sheetById = useMemo(() => {
    const map = new Map();
    for (const s of sheets) map.set(s.id, s);
    return map;
  }, [sheets]);

  const pinById = useMemo(() => {
    const map = new Map();
    for (const p of punchItems) map.set(p.id, p);
    return map;
  }, [punchItems]);

  const photos = useMemo(() => {
    const byKey = new Map();

    // 1. Live photos attached to punchItems in memory (immediate sync on upload)
    for (const pin of punchItems) {
      const pinPhotos = Array.isArray(pin.photos) ? pin.photos : [];
      const sheet = sheetById.get(pin.sheet_id || pin.sheetId);
      const tr = resolveTradeInfo(pin);
      for (let i = 0; i < pinPhotos.length; i++) {
        const entry = pinPhotos[i];
        const url = typeof entry === 'string' ? entry : entry?.url;
        if (!url) continue;
        const entryId = (typeof entry === 'object' && entry?.id) || `${pin.id}-photo-${i}`;
        const rawType = (typeof entry === 'object' && entry?.type) || 'progress';
        const key = (typeof entry === 'object' && entry?.id) || url;
        byKey.set(key, {
          id: entryId,
          url,
          thumbnailUrl: (typeof entry === 'object' && (entry?.thumbnail_url || entry?.thumbnailUrl)) || url,
          type: String(rawType).toLowerCase(),
          stageLabel: formatStageLabel(rawType),
          title: pin.title || 'Field Observation',
          caption: (typeof entry === 'object' && entry?.caption) || pin.description || 'Field progress photo.',
          trade: tr.code,
          tradeName: tr.name,
          tradeColor: tr.color,
          punchId: pin.id,
          pinLabel: formatPinLabel(pin),
          pinStatus: pin.status || 'Open',
          projectName: project?.name || 'UMBC Campus',
          projectCode: project?.code || '',
          buildingName: sheet?.building_name || pin.building_name || '',
          floorLevel: sheet?.floor_level || pin.floor_level || '',
          sheetNumber: sheet?.sheet_number || sheet?.number || '',
          room: pin.room || pin.room_location || sheet?.name || 'Site Location',
          gridLocation: pin.gridLocation || pin.grid_location || '',
          capturedBy: (typeof entry === 'object' && entry?.uploaded_by) || pin.createdBy || pin.created_by_name || 'Field Inspector',
          date: ((typeof entry === 'object' && entry?.created_at) || pin.createdAt || pin.created_at || '').slice(0, 10) || 'Recent',
        });
      }
    }

    // 2. Persisted photos from /api/projects/:id/photos (ensures full sync across reloads/floors)
    for (const sp of serverPhotos) {
      const key = sp.id || sp.url;
      if (!sp.url || byKey.has(key)) continue;
      const pin = pinById.get(sp.pin_id);
      const sheet = sheetById.get(sp.sheet_id || pin?.sheet_id);
      const tr = resolveTradeInfo(pin || {});
      byKey.set(key, {
        id: sp.id,
        url: sp.url,
        thumbnailUrl: sp.thumbnail_url || sp.thumbnailUrl || sp.url,
        type: String(sp.type || 'progress').toLowerCase(),
        stageLabel: formatStageLabel(sp.type),
        title: sp.pin_title || pin?.title || 'Field Observation',
        caption: sp.caption || sp.comment_body || 'Field progress photo.',
        trade: tr.code,
        tradeName: tr.name,
        tradeColor: tr.color,
        punchId: sp.pin_id,
        pinLabel: formatPinLabel(pin || sp, sp.pin_id),
        pinStatus: sp.pin_status || pin?.status || 'Open',
        projectName: project?.name || 'UMBC Campus',
        projectCode: project?.code || '',
        buildingName: sheet?.building_name || '',
        floorLevel: sheet?.floor_level || '',
        sheetNumber: sp.sheet_number || sheet?.sheet_number || '',
        room: sp.location || pin?.room_location || 'Site Location',
        gridLocation: pin?.gridLocation || pin?.grid_location || '',
        capturedBy: sp.uploaded_by || 'Field Inspector',
        date: String(sp.created_at || '').slice(0, 10) || 'Recent',
      });
    }

    return Array.from(byKey.values());
  }, [punchItems, serverPhotos, sheetById, pinById, project]);

  const filteredPhotos = useMemo(() => {
    if (stageFilter === 'all') return photos;
    return photos.filter((p) => p.type === stageFilter);
  }, [photos, stageFilter]);

  const activePhoto = selectedPhotoIndex !== null ? filteredPhotos[selectedPhotoIndex] : null;

  useEffect(() => {
    if (selectedPhotoIndex === null) return;
    // Pre-warm full-resolution adjacent slides so Prev/Next navigation feels instant
    if (typeof Image !== 'undefined' && filteredPhotos.length > 1) {
      const prevIdx = selectedPhotoIndex > 0 ? selectedPhotoIndex - 1 : filteredPhotos.length - 1;
      const nextIdx = selectedPhotoIndex < filteredPhotos.length - 1 ? selectedPhotoIndex + 1 : 0;
      for (const candidate of [filteredPhotos[prevIdx], filteredPhotos[nextIdx]]) {
        if (candidate?.url) {
          const preload = new Image();
          preload.src = candidate.url;
        }
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelectedPhotoIndex(null);
      if (e.key === 'ArrowLeft') {
        setLightboxZoom(1);
        setSelectedPhotoIndex(prev => (prev > 0 ? prev - 1 : filteredPhotos.length - 1));
      }
      if (e.key === 'ArrowRight') {
        setLightboxZoom(1);
        setSelectedPhotoIndex(prev => (prev < filteredPhotos.length - 1 ? prev + 1 : 0));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedPhotoIndex, filteredPhotos.length]);

  const handlePrev = (e) => {
    e.stopPropagation();
    setLightboxZoom(1);
    setSelectedPhotoIndex(prev => (prev > 0 ? prev - 1 : filteredPhotos.length - 1));
  };

  const handleNext = (e) => {
    e.stopPropagation();
    setLightboxZoom(1);
    setSelectedPhotoIndex(prev => (prev < filteredPhotos.length - 1 ? prev + 1 : 0));
  };

  return (
    <div className="page-container photos-page">
      {/* Header */}
      <header className="photos-header">
        <div className="photos-header__identity">
          <h1 className="page-title">Progress &amp; Field Photos</h1>
          <div className="photos-header__sub">
            <span className="photos-header__project">
              <Building2 size={13} color="var(--amber-hover)" aria-hidden="true" />
              <span>{project?.name || 'UMBC Campus'}</span>
              {project?.code && <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>· {project.code}</span>}
            </span>
            <span className="photos-header__sep" aria-hidden="true">·</span>
            <span>Site progress and inspection photos synced directly from punch items.</span>
          </div>
        </div>

        <div className="photos-filters" role="group" aria-label="Filter photos by stage">
          {[
            { id: 'all', label: `All (${photos.length})` },
            { id: 'progress', label: 'Progress' },
            { id: 'issue', label: 'Issue' },
            { id: 'resolved', label: 'Completion' },
          ].map((tab) => {
            const active = stageFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className={`photos-filter-pill${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  setStageFilter(tab.id);
                  setSelectedPhotoIndex(null);
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Grid of Field & Progress Photos — skeleton while loading, or empty state */}
      {loadingPhotos && filteredPhotos.length === 0 ? (
        <div className="photos-grid" aria-busy="true" aria-label="Loading field photos">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="card photo-tile photo-tile--skeleton" aria-hidden="true">
              <div className="photo-tile__media photo-tile__media--skeleton" />
              <div className="photo-tile__body">
                <div className="photo-tile__skel-line photo-tile__skel-line--title" />
                <div className="photo-tile__skel-line photo-tile__skel-line--meta" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredPhotos.length === 0 ? (
        <div className="photos-empty">
          <div className="photos-empty__icon">
            <Camera size={22} aria-hidden="true" />
          </div>
          <div className="photos-empty__title">
            {photos.length === 0 ? 'No progress or field photos yet' : 'No photos match this filter'}
          </div>
          <div className="photos-empty__desc">
            {photos.length === 0
              ? 'Open any punch item on a blueprint and upload a progress photo — it will sync here with full project details.'
              : 'Try switching the stage filter above to view all captured photos.'}
          </div>
        </div>
      ) : (
        <div className="photos-grid">
          {filteredPhotos.map((photo, index) => {
            const locationParts = [
              photo.buildingName,
              photo.floorLevel,
              photo.room,
            ].filter(Boolean);
            const compactLocation = photo.room || photo.buildingName || photo.projectName;
            const tileTooltip = `${photo.pinLabel} · ${photo.title}${locationParts.length ? ` — ${locationParts.join(' · ')}` : ''} (${photo.capturedBy}, ${photo.date})`;

            return (
              <button
                key={photo.id}
                type="button"
                onClick={() => {
                  setSelectedPhotoIndex(index);
                  setLightboxZoom(1);
                }}
                onMouseEnter={() => {
                  if (photo.url && typeof Image !== 'undefined') {
                    const pre = new Image();
                    pre.src = photo.url;
                  }
                }}
                className="card photo-tile"
                title={tileTooltip}
              >
                {/* Image Frame */}
                <div className="photo-tile__media">
                  {brokenPhotoIds[photo.id] ? (
                    <span className="photo-tile__broken">
                      Photo file unavailable on server
                    </span>
                  ) : (
                    <img
                      className="photo-tile__img"
                      src={photo.thumbnailUrl || photo.url}
                      alt={photo.title}
                      loading={index < 16 ? 'eager' : 'lazy'}
                      decoding="async"
                      fetchpriority={index < 8 ? 'high' : 'auto'}
                      onError={() => setBrokenPhotoIds((prev) => ({ ...prev, [photo.id]: true }))}
                    />
                  )}

                  {/* Top Badges */}
                  <div className="photo-tile__badges">
                    <div className="photo-tile__badges-left">
                      <span
                        className="photo-tile__trade"
                        style={{ backgroundColor: photo.tradeColor }}
                      >
                        {photo.trade}
                      </span>
                      <span className="photo-tile__pin">{photo.pinLabel}</span>
                    </div>

                    <span className="photo-tile__stage">{photo.stageLabel}</span>
                  </div>
                </div>

                {/* Compact Project Details Footer */}
                <div className="photo-tile__body">
                  <div className="photo-tile__title">{photo.title}</div>
                  <div className="photo-tile__meta">
                    <span className="photo-tile__location">
                      <Layers size={11} color="var(--amber-hover)" style={{ flexShrink: 0 }} aria-hidden="true" />
                      <span>{compactLocation}</span>
                    </span>
                    <span className="photo-tile__date">{photo.date}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* -------------------------------------------------------------
          INTERACTIVE PHOTO LIGHTBOX
          ------------------------------------------------------------- */}
      {activePhoto && (
        <div
          className="modal-overlay photo-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={activePhoto.title || 'Field photo lightbox'}
          onClick={() => setSelectedPhotoIndex(null)}
        >
          <div
            className="photo-lightbox__shell"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close Button Top Right */}
            <button
              type="button"
              onClick={() => setSelectedPhotoIndex(null)}
              className="btn-icon photo-lightbox__close"
              aria-label="Close photo lightbox"
            >
              <X size={20} aria-hidden="true" />
            </button>

            {/* Main Photo Zoom Canvas Area */}
            <div className="photo-lightbox__stage">
              <button
                type="button"
                onClick={handlePrev}
                className="btn-icon photo-lightbox__nav photo-lightbox__nav--prev"
                aria-label="Previous photo"
              >
                <ChevronLeft size={26} aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={handleNext}
                className="btn-icon photo-lightbox__nav photo-lightbox__nav--next"
                aria-label="Next photo"
              >
                <ChevronRight size={26} aria-hidden="true" />
              </button>
              <div className="photo-lightbox__viewport">
                <img
                  src={activePhoto.url}
                  alt={activePhoto.title}
                  className="photo-lightbox__img"
                  style={{
                    transform: `scale(${lightboxZoom})`,
                    cursor: lightboxZoom === 1 ? 'zoom-in' : 'zoom-out'
                  }}
                  onClick={() => setLightboxZoom(prev => (prev === 1 ? 1.7 : 1))}
                />
              </div>

              {/* Floating Zoom Controls Bar */}
              <div className="photo-lightbox__zoom-bar">
                <button
                  type="button"
                  onClick={() => setLightboxZoom(z => Math.max(z - 0.3, 0.7))}
                  className="btn-icon photo-lightbox__zoom-btn"
                  aria-label="Zoom out"
                >
                  <ZoomOut size={16} aria-hidden="true" />
                </button>
                <span className="photo-lightbox__zoom-val">
                  {Math.round(lightboxZoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setLightboxZoom(z => Math.min(z + 0.3, 3))}
                  className="btn-icon photo-lightbox__zoom-btn"
                  aria-label="Zoom in"
                >
                  <ZoomIn size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxZoom(1)}
                  className="btn-icon photo-lightbox__zoom-btn"
                  aria-label="Reset zoom"
                  title="Reset Zoom"
                >
                  <Maximize2 size={16} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Side Metadata Panel */}
            <div className="photo-lightbox__sidebar">
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                  <span
                    className="trade-stamp-badge lg"
                    style={{ backgroundColor: activePhoto.tradeColor || TRADES[activePhoto.trade]?.color || 'var(--amber)' }}
                  >
                    {activePhoto.trade}
                  </span>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="chip-mono" style={{ backgroundColor: '#27272A', color: '#F4F4F5', border: '1px solid #3F3F46' }}>
                        {activePhoto.pinLabel || activePhoto.punchId}
                      </span>
                      <span style={{ padding: '2px 7px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, backgroundColor: 'rgba(217, 119, 6, 0.2)', color: '#FBBF24' }}>
                        {activePhoto.stageLabel || 'Progress'}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: '#A1A1AA', marginTop: 3 }}>
                      {activePhoto.tradeName || TRADES[activePhoto.trade]?.name}
                    </div>
                  </div>
                </div>

                <h3 style={{ fontSize: 18, fontWeight: 700, color: '#FFFFFF', marginBottom: 10 }}>
                  {activePhoto.title}
                </h3>

                <p style={{ fontSize: 13, color: '#A1A1AA', lineHeight: 1.6, marginBottom: 20 }}>
                  {activePhoto.caption}
                </p>

                {/* Metadata List */}
                <div className="photo-lightbox__meta-box">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Building2 size={16} color="var(--amber)" />
                    <div>
                      <div style={{ fontSize: 11, color: '#A1A1AA' }}>Project &amp; Floor</div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#FFFFFF' }}>
                        {activePhoto.projectName}
                        {activePhoto.buildingName ? ` · ${activePhoto.buildingName}` : ''}
                        {activePhoto.floorLevel ? ` · ${activePhoto.floorLevel}` : ''}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <MapPin size={16} color="var(--amber)" />
                    <div>
                      <div style={{ fontSize: 11, color: '#A1A1AA' }}>Location{activePhoto.gridLocation ? ' / Grid' : ''}</div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#FFFFFF' }}>
                        {activePhoto.room}{activePhoto.gridLocation ? ` (Grid ${activePhoto.gridLocation})` : ''}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <User size={16} color="var(--timber)" />
                    <div>
                      <div style={{ fontSize: 11, color: '#A1A1AA' }}>Captured By</div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#FFFFFF' }}>{activePhoto.capturedBy}</div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Calendar size={16} color="#0284C7" />
                    <div>
                      <div style={{ fontSize: 11, color: '#A1A1AA' }}>Timestamp</div>
                      <div style={{ fontSize: 13, fontFamily: 'var(--font-mono)', color: '#FFFFFF' }}>{activePhoto.date} EDT</div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Action Button: Open Punch Item */}
              <button
                type="button"
                onClick={() => {
                  setSelectedPhotoIndex(null);
                  onSelectPunchById(activePhoto.punchId);
                }}
                className="btn btn-primary"
                style={{ width: '100%', height: 44 }}
              >
                <span>Open Punch Item on Blueprint</span>
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
