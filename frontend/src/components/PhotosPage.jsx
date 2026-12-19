import React, { useState, useEffect, useMemo, useRef } from 'react';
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
  Columns2,
} from 'lucide-react';
import { usePinchZoom } from '../hooks/usePinchZoom';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { FilterBar, EmptyState } from '../ui';
import { TRADES } from '../data/constants';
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
          createdAt: (typeof entry === 'object' && entry?.created_at) || pin.createdAt || pin.created_at || '',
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
        createdAt: sp.created_at || '',
        date: String(sp.created_at || '').slice(0, 10) || 'Recent',
      });
    }

    return Array.from(byKey.values());
  }, [punchItems, serverPhotos, sheetById, pinById, project]);

  const filteredPhotos = useMemo(() => {
    if (stageFilter === 'all') return photos;
    return photos.filter((p) => p.type === stageFilter);
  }, [photos, stageFilter]);

  const stageCounts = useMemo(() => {
    const c = { all: photos.length, progress: 0, issue: 0, resolved: 0 };
    for (const p of photos) if (c[p.type] != null) c[p.type] += 1;
    return c;
  }, [photos]);

  // For a completion photo: the earliest issue photo of the same item (else the earliest progress photo)
  const beforeFor = useMemo(() => {
    const byPin = new Map();
    for (const p of photos) {
      if (!p.punchId) continue;
      if (!byPin.has(p.punchId)) byPin.set(p.punchId, []);
      byPin.get(p.punchId).push(p);
    }
    const map = new Map();
    for (const list of byPin.values()) {
      const earlier = list
        .filter((p) => p.type !== 'resolved')
        .sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
      const before = earlier.find((p) => p.type === 'issue') || earlier[0];
      if (!before) continue;
      for (const p of list) if (p.type === 'resolved') map.set(p.id, before);
    }
    return map;
  }, [photos]);

  const activePhoto = selectedPhotoIndex !== null ? filteredPhotos[selectedPhotoIndex] : null;
  const beforePhoto = activePhoto ? beforeFor.get(activePhoto.id) : null;
  const [compare, setCompare] = useState(false);
  const zoom = usePinchZoom({ min: 1, max: 6 });
  const { reset: resetZoom } = zoom;
  const lightboxRef = useRef(null);
  useFocusTrap(lightboxRef, Boolean(activePhoto), { onEscape: () => setSelectedPhotoIndex(null) });

  useEffect(() => {
    resetZoom();
  }, [selectedPhotoIndex, compare, resetZoom]);

  useEffect(() => {
    if (!beforePhoto) setCompare(false);
  }, [beforePhoto]);

  const step = (dir) => setSelectedPhotoIndex((prev) => {
    if (prev === null || filteredPhotos.length === 0) return prev;
    return (prev + dir + filteredPhotos.length) % filteredPhotos.length;
  });

  useEffect(() => {
    if (selectedPhotoIndex === null) return undefined;
    // Pre-warm adjacent full-size photos so Previous / Next feel instant
    if (typeof Image !== 'undefined' && filteredPhotos.length > 1) {
      const n = filteredPhotos.length;
      for (const candidate of [filteredPhotos[(selectedPhotoIndex - 1 + n) % n], filteredPhotos[(selectedPhotoIndex + 1) % n]]) {
        if (candidate?.url) {
          const preload = new Image();
          preload.src = candidate.url;
        }
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
      if (e.key === '+' || e.key === '=') zoom.zoomBy(1.25);
      if (e.key === '-') zoom.zoomBy(0.8);
      if (e.key === '0') zoom.reset();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPhotoIndex, filteredPhotos.length]);

  const filterItems = [
    { key: 'all', label: 'All', count: stageCounts.all },
    { key: 'issue', label: 'Issue', count: stageCounts.issue },
    { key: 'progress', label: 'Progress', count: stageCounts.progress },
    { key: 'resolved', label: 'Completion', count: stageCounts.resolved },
  ];

  return (
    <div className="page-container photos-page">
      <header className="photos-header">
        <div className="photos-header__identity">
          <h1 className="page-title">Photos</h1>
          <div className="photos-header__sub">
            <Building2 size={14} aria-hidden="true" />
            <span>{project?.name || 'Project'}</span>
            <span aria-hidden="true">·</span>
            <span>{photos.length} {photos.length === 1 ? 'photo' : 'photos'} from punch items</span>
          </div>
        </div>
        <FilterBar
          variant="pills"
          label="Filter photos by stage"
          items={filterItems}
          value={stageFilter}
          onChange={(key) => {
            setStageFilter(key);
            setSelectedPhotoIndex(null);
          }}
        />
      </header>

      {loadingPhotos && filteredPhotos.length === 0 ? (
        <div className="photos-grid" aria-busy="true" aria-label="Loading photos">
          {Array.from({ length: 18 }).map((_, i) => (
            <div key={i} className="photo-tile photo-tile--skeleton" aria-hidden="true" />
          ))}
        </div>
      ) : filteredPhotos.length === 0 ? (
        <EmptyState icon={Camera} title={photos.length === 0 ? 'No photos yet' : 'No photos at this stage'}>
          {photos.length === 0
            ? 'Open a punch item on a blueprint and add a photo. It shows up here.'
            : 'Choose another stage above to see more photos.'}
        </EmptyState>
      ) : (
        <ul className="photos-grid">
          {filteredPhotos.map((photo, index) => {
            const where = [photo.buildingName, photo.floorLevel, photo.room].filter(Boolean).join(', ');
            const hasPair = beforeFor.has(photo.id);
            return (
              <li key={photo.id} className="photo-tile-wrap">
                <button
                  type="button"
                  className="photo-tile"
                  onClick={() => {
                    setCompare(false);
                    setSelectedPhotoIndex(index);
                  }}
                  onMouseEnter={() => {
                    if (photo.url && typeof Image !== 'undefined') {
                      const pre = new Image();
                      pre.src = photo.url;
                    }
                  }}
                  aria-label={`${photo.pinLabel} ${photo.title}, ${photo.stageLabel.toLowerCase()} photo${where ? `, ${where}` : ''}, ${photo.date}`}
                >
                  {brokenPhotoIds[photo.id] ? (
                    <span className="photo-tile__broken">Photo file unavailable on server</span>
                  ) : (
                    <img
                      className="photo-tile__img"
                      src={photo.thumbnailUrl || photo.url}
                      alt={photo.title}
                      loading={index < 24 ? 'eager' : 'lazy'}
                      decoding="async"
                      fetchpriority={index < 8 ? 'high' : 'auto'}
                      onError={() => setBrokenPhotoIds((prev) => ({ ...prev, [photo.id]: true }))}
                    />
                  )}
                  <span className="photo-tile__overlay" aria-hidden="true">
                    <span className="photo-tile__pin">{photo.pinLabel}</span>
                    <span className={`photo-tile__stage photo-tile__stage--${photo.type}`}>
                      {hasPair && <Columns2 size={12} aria-hidden="true" />}
                      {photo.stageLabel}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {activePhoto && (
        <div
          className="modal-overlay photo-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={activePhoto.title || 'Photo'}
          onClick={() => setSelectedPhotoIndex(null)}
        >
          <div className="photo-lightbox__shell" ref={lightboxRef} onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setSelectedPhotoIndex(null)}
              className="btn-icon photo-lightbox__close"
              aria-label="Close photo"
            >
              <X size={20} aria-hidden="true" />
            </button>

            <div className="photo-lightbox__stage">
              {filteredPhotos.length > 1 && (
                <>
                  <button type="button" onClick={() => step(-1)} className="btn-icon photo-lightbox__nav photo-lightbox__nav--prev" aria-label="Previous photo">
                    <ChevronLeft size={26} aria-hidden="true" />
                  </button>
                  <button type="button" onClick={() => step(1)} className="btn-icon photo-lightbox__nav photo-lightbox__nav--next" aria-label="Next photo">
                    <ChevronRight size={26} aria-hidden="true" />
                  </button>
                </>
              )}

              {compare && beforePhoto ? (
                <div className="photo-compare" {...zoom.bind}>
                  {[{ label: 'Before', photo: beforePhoto }, { label: 'After', photo: activePhoto }].map(({ label, photo }) => (
                    <figure key={label} className="photo-compare__side">
                      <div className="photo-compare__frame">
                        <img src={photo.url} alt={`${label}: ${photo.title}`} className="photo-lightbox__img" style={zoom.style} draggable={false} />
                      </div>
                      <figcaption>
                        <strong>{label}</strong> · {photo.stageLabel} · {photo.date}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              ) : (
                <div className="photo-lightbox__viewport" {...zoom.bind}>
                  <img src={activePhoto.url} alt={activePhoto.title} className="photo-lightbox__img" style={zoom.style} draggable={false} />
                </div>
              )}

              <div className="photo-lightbox__zoom-bar">
                <button type="button" onClick={() => zoom.zoomBy(0.8)} className="btn-icon photo-lightbox__zoom-btn" aria-label="Zoom out">
                  <ZoomOut size={16} aria-hidden="true" />
                </button>
                <span className="photo-lightbox__zoom-val" aria-live="polite">{Math.round(zoom.view.scale * 100)}%</span>
                <button type="button" onClick={() => zoom.zoomBy(1.25)} className="btn-icon photo-lightbox__zoom-btn" aria-label="Zoom in">
                  <ZoomIn size={16} aria-hidden="true" />
                </button>
                <button type="button" onClick={zoom.reset} className="btn-icon photo-lightbox__zoom-btn" aria-label="Fit photo">
                  <Maximize2 size={16} aria-hidden="true" />
                </button>
                {beforePhoto && (
                  <button
                    type="button"
                    className="photo-lightbox__compare-btn"
                    aria-pressed={compare}
                    onClick={() => setCompare((v) => !v)}
                  >
                    <Columns2 size={16} aria-hidden="true" />
                    Before and after
                  </button>
                )}
              </div>
            </div>

            <aside className="photo-lightbox__sidebar">
              <div>
                <div className="photo-lightbox__tags">
                  <span className="trade-stamp-badge lg" style={{ backgroundColor: activePhoto.tradeColor || TRADES[activePhoto.trade]?.color }}>
                    {activePhoto.trade}
                  </span>
                  <div>
                    <div className="photo-lightbox__tag-row">
                      <span className="photo-lightbox__pin">{activePhoto.pinLabel || activePhoto.punchId}</span>
                      <span className={`photo-lightbox__stage-tag photo-tile__stage--${activePhoto.type}`}>{activePhoto.stageLabel}</span>
                    </div>
                    <div className="photo-lightbox__trade">{activePhoto.tradeName || TRADES[activePhoto.trade]?.name}</div>
                  </div>
                </div>

                <h3 className="photo-lightbox__title">{activePhoto.title}</h3>
                {activePhoto.caption && <p className="photo-lightbox__caption">{activePhoto.caption}</p>}

                <dl className="photo-lightbox__meta-box">
                  <div>
                    <Building2 size={16} aria-hidden="true" />
                    <dt>Project</dt>
                    <dd>{[activePhoto.projectName, activePhoto.buildingName, activePhoto.floorLevel].filter(Boolean).join(' · ')}</dd>
                  </div>
                  <div>
                    <MapPin size={16} aria-hidden="true" />
                    <dt>Location</dt>
                    <dd>{activePhoto.room}{activePhoto.gridLocation ? `, grid ${activePhoto.gridLocation}` : ''}</dd>
                  </div>
                  <div>
                    <User size={16} aria-hidden="true" />
                    <dt>Taken by</dt>
                    <dd>{activePhoto.capturedBy}</dd>
                  </div>
                  <div>
                    <Calendar size={16} aria-hidden="true" />
                    <dt>Date</dt>
                    <dd>{activePhoto.date}</dd>
                  </div>
                </dl>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSelectedPhotoIndex(null);
                  onSelectPunchById(activePhoto.punchId);
                }}
                className="btn btn-primary photo-lightbox__open"
              >
                <span>Open item on blueprint</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}
