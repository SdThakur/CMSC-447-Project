import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  MapPin,
  Ruler,
  Layers as LayersIcon,
  X,
  Send,
  Check,
  RotateCcw,
  Crosshair,
  Compass,
  Building,
  Calendar,
  User,
  ExternalLink,
  ChevronRight,
  AlertCircle,
  Plus,
  Upload,
  RefreshCw,
  Download,
  Camera,
  Loader2
} from 'lucide-react';
import { TRADES } from '../data/mockData';
import PinLayer from './viewer/PinLayer';
import { hasCapability } from '../data/rbac';
import { renderPdfToCanvas } from '../services/pdfRenderer';
import { computeGridLocation } from '../utils/blueprintCoords';
import { resolvePinAssignee, fetchAssignablePartners, normalizePinComment, normalizePinHistoryEntry } from '../utils/pinNormalize';
import { api } from '../services/api';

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

function formatPinId(pin) {
  if (pin?.item_number != null) return `#${pin.item_number}`;
  const id = String(pin?.id || '');
  if (id.startsWith('pin-')) return `#${id.slice(4, 10).toUpperCase()}`;
  return id || '—';
}

export default function BlueprintViewer({
  sheets,
  activeSheet,
  onSelectSheet,
  punchItems,
  selectedPinId,
  onSelectPin,
  onCloseDrawer,
  onUpdatePunchStatus,
  onAssignPunch,
  onHydratePin,
  onAddComment,
  onUploadPinPhoto,
  onOpenPhotoLightbox,
  onCreatePinAtCoords,
  onOpenUploadModal,
  onExportProject,
  selectedBuilding,
  selectedFloor,
  currentUser,
  requestedTool = null,
  onToolConsumed
}) {
  const containerRef = useRef(null);
  const pdfCanvasRef = useRef(null);
  const [pdfRendered, setPdfRendered] = useState(false);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const [pdfLoadFailed, setPdfLoadFailed] = useState(false);

  const pdfUrl = activeSheet?.pdf_url ||
    (activeSheet?.file_path ? `/api/sheets/${activeSheet.id}/pdf` : null) ||
    (typeof activeSheet?.image_url === 'string' && activeSheet.image_url.endsWith('.pdf') ? activeSheet.image_url : null);

  useEffect(() => {
    setImageLoadFailed(false);
    setPdfLoadFailed(false);
  }, [activeSheet?.id, activeSheet?.image_url, pdfUrl]);

  const [isHydratingPin, setIsHydratingPin] = useState(false);

  useEffect(() => {
    let active = true;
    setIsReassigning(false);
    setReassignFeedback('');
    setCommentError('');
    setFailedPhotoKeys({});
    if (selectedPinId && onHydratePin) {
      setIsHydratingPin(true);
      Promise.resolve(onHydratePin(selectedPinId)).finally(() => {
        if (active) setIsHydratingPin(false);
      });
    } else {
      setIsHydratingPin(false);
    }
    return () => { active = false; };
  }, [selectedPinId, onHydratePin]);

  const canAssignPin = hasCapability(currentUser?.role, 'assignPunches');
  const canManageBlueprints = Boolean(onOpenUploadModal) && hasCapability(currentUser?.role, 'manageBlueprints');
  const canUploadPhotos = Boolean(onUploadPinPhoto) && hasCapability(currentUser?.role, 'uploadPhotos');
  const canPostComments = hasCapability(currentUser?.role, 'postComments');
  const canUpdateWorkStatus = hasCapability(currentUser?.role, 'updateWorkStatus');

  const handleOpenReassign = async () => {
    if (!selectedPin) return;
    if (isReassigning) {
      setIsReassigning(false);
      return;
    }
    setIsReassigning(true);
    try {
      const list = reassignPartners.length > 0 ? reassignPartners : await fetchAssignablePartners(api);
      setReassignPartners(list);
      const currentMatch =
        list.find((p) => selectedPin.assigned_to_user_id && p.userId === selectedPin.assigned_to_user_id) ||
        list.find((p) => selectedPin.assigned_subcontractor_id && p.companyId === selectedPin.assigned_subcontractor_id) ||
        list.find((p) => selectedPin.assigned_contractor_id && p.companyId === selectedPin.assigned_contractor_id);
      setReassignPartnerId(currentMatch ? currentMatch.id : '');
    } catch (err) {
      console.warn('Could not load assignable partners:', err);
    }
  };

  const handleConfirmReassign = async () => {
    if (!selectedPin || isSavingReassign) return;
    setIsSavingReassign(true);
    try {
      const partner = reassignPartners.find((p) => p.id === reassignPartnerId) || null;
      const payload = !partner
        ? {
            subcontractor_company_id: null,
            contractor_company_id: null,
            user_id: null,
            assigned_to_name: '',
            assigned_to_company: '',
          }
        : partner.role === 'general_contractor'
          ? {
              contractor_company_id: partner.companyId,
              user_id: partner.userId,
              assigned_to_name: partner.name || '',
              assigned_to_company: partner.company || '',
            }
          : {
              subcontractor_company_id: partner.companyId,
              user_id: partner.userId,
              assigned_to_name: partner.name || '',
              assigned_to_company: partner.company || '',
            };

      if (onAssignPunch) {
        await onAssignPunch(selectedPin.id, payload);
      } else {
        await api.assignPin(selectedPin.id, payload);
      }
      const nextLabel = partner ? (partner.name || partner.company) : 'Unassigned';
      setIsReassigning(false);
      setReassignFeedback(`${formatPinId(selectedPin)} assigned to ${nextLabel}.`);
      setTimeout(() => setReassignFeedback(''), 3000);
    } catch (err) {
      setReassignFeedback(err?.message || 'Failed to reassign punch item.');
    } finally {
      setIsSavingReassign(false);
    }
  };

  useEffect(() => {
    let isCurrent = true;
    if (!activeSheet || activeSheet.image_url || !pdfUrl) {
      setPdfRendered(false);
      return;
    }
    const canvas = pdfCanvasRef.current;
    if (!canvas) return;

    renderPdfToCanvas(pdfUrl, activeSheet.page_index || 0, canvas).then(result => {
      if (isCurrent) {
        if (result?.cancelled) return;
        if (result?.success) {
          setPdfRendered(true);
          setPdfLoadFailed(false);
        } else {
          setPdfRendered(false);
          setPdfLoadFailed(true);
        }
      }
    }).catch(err => {
      console.warn('PDF canvas render failed:', err);
      if (isCurrent) {
        setPdfRendered(false);
        setPdfLoadFailed(true);
      }
    });

    return () => { isCurrent = false; };
  }, [activeSheet, pdfUrl]);

  // Pan & Zoom state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [startPan, setStartPan] = useState({ x: 0, y: 0 });
  const activePointersRef = useRef(new Map());
  const pinchStartDistRef = useRef(null);
  const pinchStartZoomRef = useRef(1);
  const pinchStartPanRef = useRef({ x: 0, y: 0 });
  const [showLegend, setShowLegend] = useState(false);
  const pinchStartMidRef = useRef({ x: 0, y: 0 });
  const pointerOriginRef = useRef(null);

  // Cursor coordinates over the 1400x900 sheet
  const [cursorCoords, setCursorCoords] = useState({ x_pct: '50.0', y_pct: '50.0', grid: 'D-3' });

  // Tool states
  const [activeTool, setActiveTool] = useState('select'); // 'select' | 'dropPin' | 'measure'

  useEffect(() => {
    if (requestedTool) {
      setActiveTool(requestedTool);
      onToolConsumed?.();
    }
  }, [requestedTool, onToolConsumed]);
  const [showLayersMenu, setShowLayersMenu] = useState(false);
  const [layers, setLayers] = useState({ pins: true, grid: true, rooms: true, dimensions: true });

  // Measurement tool state
  const [measurePoints, setMeasurePoints] = useState([]);

  // Comment input & progress photo upload in slide-over drawer
  const [newCommentText, setNewCommentText] = useState('');
  const [commentError, setCommentError] = useState('');
  const [isSendingComment, setIsSendingComment] = useState(false);
  const [failedPhotoKeys, setFailedPhotoKeys] = useState({});
  const [reassignFeedback, setReassignFeedback] = useState('');
  const [isReassigning, setIsReassigning] = useState(false);
  const [reassignPartners, setReassignPartners] = useState([]);
  const [reassignPartnerId, setReassignPartnerId] = useState('');
  const [isSavingReassign, setIsSavingReassign] = useState(false);
  const [photoStage, setPhotoStage] = useState('progress'); // 'progress' | 'issue' | 'resolved'
  const [photoCaption, setPhotoCaption] = useState('');
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [photoUploadError, setPhotoUploadError] = useState('');
  const photoInputRef = useRef(null);

  const handleProgressPhotoSelected = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length || !selectedPinId || !onUploadPinPhoto) return;

    setPhotoUploadError('');
    setIsUploadingPhoto(true);
    try {
      for (const file of files) {
        await onUploadPinPhoto(selectedPinId, file, {
          type: photoStage,
          caption: photoCaption.trim(),
        });
      }
      setPhotoCaption('');
    } catch (err) {
      setPhotoUploadError(err?.message || 'Could not upload photo. Please try again.');
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  // Active sheet pins
  const currentSheetPins = activeSheet
    ? punchItems.filter(p => (
        (p.sheetId && p.sheetId === activeSheet.id) ||
        (p.sheet_id && p.sheet_id === activeSheet.id) ||
        (p.sheetNumber && p.sheetNumber === activeSheet.number) ||
        (p.sheet_number && p.sheet_number === activeSheet.sheet_number)
      ))
    : [];
  const selectedPin = punchItems.find(p => p.id === selectedPinId);

  // Reset zoom & pan to fit sheet on mount or sheet change
  const handleFitToSheet = useCallback(() => {
    if (!containerRef.current) return;
    const { clientWidth, clientHeight } = containerRef.current;
    const sheetW = activeSheet?.dimensions?.width || 1400;
    const sheetH = activeSheet?.dimensions?.height || 900;
    // Reserve room for the floating HUD: 72px top bar, 84px right toolbar, 56px bottom chips
    const insets = { top: 72, right: 84, bottom: 56, left: 16 };
    const availW = Math.max(clientWidth - insets.left - insets.right, 120);
    const availH = Math.max(clientHeight - insets.top - insets.bottom, 120);
    const initialScale = Math.min(availW / sheetW, availH / sheetH, 1.2);
    setZoom(initialScale);
    setPan({
      x: insets.left + (availW - sheetW * initialScale) / 2,
      y: insets.top + (availH - sheetH * initialScale) / 2
    });
  }, [activeSheet]);

  useEffect(() => {
    handleFitToSheet();
  }, [activeSheet, handleFitToSheet]);

  const zoomAtClientPoint = useCallback((factor, clientX = null, clientY = null) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const px = clientX !== null ? clientX - rect.left : rect.width / 2;
    const py = clientY !== null ? clientY - rect.top : rect.height / 2;

    setZoom((prevZoom) => {
      const nextZoom = Math.min(Math.max(prevZoom * factor, 0.25), 5.0);
      const ratio = nextZoom / prevZoom;
      setPan((prevPan) => ({
        x: px - (px - prevPan.x) * ratio,
        y: py - (py - prevPan.y) * ratio,
      }));
      return nextZoom;
    });
  }, []);

  // Tapping a pin group zooms in 2x around it (x, y are container coordinates)
  const handleZoomToGroup = useCallback((x, y) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    zoomAtClientPoint(2, rect.left + x, rect.top + y);
  }, [zoomAtClientPoint]);

  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape' && (activeTool === 'dropPin' || activeTool === 'measure')) {
        setActiveTool('select');
      } else if (e.key === '=' || e.key === '+') {
        zoomAtClientPoint(1.25);
      } else if (e.key === '-') {
        zoomAtClientPoint(0.8);
      } else if (e.key === '0') {
        handleFitToSheet();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTool, zoomAtClientPoint, handleFitToSheet]);

  // Mouse wheel zoom (ignore scrolling inside drawer, backdrop, or HUD overlays)
  const handleWheel = (e) => {
    if (e.target.closest('.slide-over-drawer, .drawer-backdrop, .floating-hud, .glass-hud, [data-no-canvas-zoom]')) {
      return;
    }
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
    zoomAtClientPoint(zoomFactor, e.clientX, e.clientY);
  };

  // Double click to zoom in (disabled during pin/measure placement so clicks don't jump)
  const handleDoubleClick = (e) => {
    if (activeTool === 'dropPin' || activeTool === 'measure') return;
    if (e.target.closest('.sheet-pin, .slide-over-drawer, .drawer-backdrop, .floating-hud, .glass-hud, [data-no-canvas-zoom]')) return;
    zoomAtClientPoint(1.4, e.clientX, e.clientY);
  };

  // Pointer / Pan / Pinch-to-Zoom handlers (supports mouse, touch, and stylus; drag > 5px pans even in dropPin mode)
  const handlePointerDown = (e) => {
    if (e.target.closest('.sheet-pin') || e.target.closest('.floating-hud') || e.target.closest('.slide-over-drawer')) {
      return;
    }
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') {
      return;
    }

    if (e.pointerId !== undefined) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (e.currentTarget.setPointerCapture) {
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }

    // Two-finger pinch-to-zoom initialization on touch tablets
    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartDistRef.current = dist || 1;
      pinchStartZoomRef.current = zoom;
      pinchStartPanRef.current = { ...pan };
      pinchStartMidRef.current = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      pointerOriginRef.current = null;
      setIsPanning(false);
      return;
    }

    pointerOriginRef.current = {
      x: e.clientX,
      y: e.clientY,
      moved: false,
      tool: activeTool,
    };
    setIsPanning(true);
    setStartPan({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handlePointerMove = (e) => {
    if (!containerRef.current || !activeSheet) return;

    if (e.pointerId !== undefined && activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Two-finger pinch-to-zoom gesture
    if (activePointersRef.current.size === 2 && pinchStartDistRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const nextZoom = Math.min(Math.max(pinchStartZoomRef.current * (dist / pinchStartDistRef.current), 0.25), 5.0);
      // Keep the sheet point under the starting midpoint under the fingers' current midpoint
      const rect = containerRef.current.getBoundingClientRect();
      const mid0 = pinchStartMidRef.current;
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const p0 = pinchStartPanRef.current;
      const z0 = pinchStartZoomRef.current;
      const sheetX = (mid0.x - rect.left - p0.x) / z0;
      const sheetY = (mid0.y - rect.top - p0.y) / z0;
      setZoom(nextZoom);
      setPan({ x: mid.x - rect.left - sheetX * nextZoom, y: mid.y - rect.top - sheetY * nextZoom });
      return;
    }

    const rect = containerRef.current.getBoundingClientRect();
    const sheetW = activeSheet.dimensions?.width || 1400;
    const sheetH = activeSheet.dimensions?.height || 900;

    // Calculate pointer position relative to the transformed sheet
    const mouseX = (e.clientX - rect.left - pan.x) / zoom;
    const mouseY = (e.clientY - rect.top - pan.y) / zoom;

    const xPct = Math.min(Math.max((mouseX / sheetW) * 100, 0), 100).toFixed(1);
    const yPct = Math.min(Math.max((mouseY / sheetH) * 100, 0), 100).toFixed(1);
    const gridRef = computeGridLocation(xPct, yPct);

    setCursorCoords({ x_pct: xPct, y_pct: yPct, grid: gridRef });

    if (isPanning) {
      const origin = pointerOriginRef.current;
      if (origin && !origin.moved) {
        if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 5) {
          origin.moved = true;
        } else if (origin.tool === 'dropPin' || origin.tool === 'measure') {
          return;
        }
      }
      setPan({ x: e.clientX - startPan.x, y: e.clientY - startPan.y });
    }
  };

  const handlePointerUp = (e) => {
    const origin = pointerOriginRef.current;
    pointerOriginRef.current = null;

    if (e?.pointerId !== undefined) {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2) {
        pinchStartDistRef.current = null;
      }
      if (e.currentTarget?.releasePointerCapture) {
        try {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch (_) {}
      }
    }
    setIsPanning(false);

    if (origin && !origin.moved && e.type === 'pointerup') {
      if (origin.tool === 'dropPin') {
        handleCanvasDropPin(e);
      } else if (origin.tool === 'measure') {
        handleMeasureClick(e);
      }
    }
  };

  // Drop-pin creation on click
  const handleCanvasDropPin = (e) => {
    if (!hasCapability(currentUser?.role, 'dropPins') || !onCreatePinAtCoords) return;
    const rect = containerRef.current.getBoundingClientRect();
    const sheetW = activeSheet.dimensions?.width || 1400;
    const sheetH = activeSheet.dimensions?.height || 900;
    const mouseX = (e.clientX - rect.left - pan.x) / zoom;
    const mouseY = (e.clientY - rect.top - pan.y) / zoom;

    const xPct = parseFloat(((mouseX / sheetW) * 100).toFixed(1));
    const yPct = parseFloat(((mouseY / sheetH) * 100).toFixed(1));

    onCreatePinAtCoords({
      x_pct: xPct,
      y_pct: yPct,
      gridLocation: cursorCoords.grid,
      sheetId: activeSheet.id,
      sheetNumber: activeSheet.number
    });
    setActiveTool('select');
  };

  // Measurement click
  const handleMeasureClick = (e) => {
    const rect = containerRef.current.getBoundingClientRect();
    const mouseX = (e.clientX - rect.left - pan.x) / zoom;
    const mouseY = (e.clientY - rect.top - pan.y) / zoom;

    if (measurePoints.length >= 2) {
      setMeasurePoints([{ x: mouseX, y: mouseY }]);
    } else {
      setMeasurePoints(prev => [...prev, { x: mouseX, y: mouseY }]);
    }
  };

  const handleSendComment = async (e) => {
    e.preventDefault();
    const bodyText = newCommentText.trim();
    if (!bodyText || !selectedPin || !onAddComment || isSendingComment) return;
    setCommentError('');
    setIsSendingComment(true);
    try {
      await onAddComment(selectedPin.id, bodyText);
      setNewCommentText('');
    } catch (err) {
      setCommentError(err?.message || 'Failed to save field comment. Please try again.');
    } finally {
      setIsSendingComment(false);
    }
  };

  // Calculate trades present on active sheet
  // Same trade lookup as the pins, so the key always matches what is drawn
  const tradesOnSheetMap = {};
  currentSheetPins.forEach(p => {
    const trade = resolveTradeInfo(p);
    const entry = tradesOnSheetMap[trade.code] || { ...trade, count: 0 };
    entry.count += 1;
    tradesOnSheetMap[trade.code] = entry;
  });
  const tradesOnSheetList = Object.values(tradesOnSheetMap).sort((a, b) => b.count - a.count);

  // Calculate measurement distance if 2 points exist (scale: 1/8" = 1'-0" ~ 12px = 1 foot)
  let measureDistFeet = null;
  if (measurePoints.length === 2) {
    const dx = measurePoints[1].x - measurePoints[0].x;
    const dy = measurePoints[1].y - measurePoints[0].y;
    const pixelDist = Math.sqrt(dx * dx + dy * dy);
    const feet = (pixelDist / 12).toFixed(1);
    measureDistFeet = `${feet}' - 0"`;
  }

  // Empty State: No blueprint available for this floor yet
  if (!activeSheet) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        width: '100%',
        backgroundColor: 'var(--bg)',
        backgroundImage: 'radial-gradient(rgba(120, 113, 108, 0.16) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
        padding: '32px 24px',
        textAlign: 'center'
      }}>
        <div style={{
          width: '100%',
          maxWidth: 460,
          backgroundColor: '#FFFFFF',
          border: '1px solid var(--border)',
          borderRadius: 12,
          padding: '32px 28px 28px',
          boxShadow: '0 12px 32px rgba(24, 24, 27, 0.06), 0 2px 6px rgba(24, 24, 27, 0.03)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center'
        }}>
          <div style={{
            width: 52,
            height: 52,
            borderRadius: 12,
            backgroundColor: '#FEF3C7',
            border: '1px solid #FDE68A',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 18,
            color: '#B45309'
          }}>
            <LayersIcon size={24} strokeWidth={2} aria-hidden="true" />
          </div>

          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 999,
            backgroundColor: 'var(--surface-muted)',
            border: '1px solid var(--border-subtle, #EDE8DF)',
            fontSize: 11.5,
            fontWeight: 600,
            color: 'var(--text-secondary)',
            marginBottom: 14
          }}>
            <Building size={12} color="var(--amber-hover)" aria-hidden="true" />
            <span>{selectedBuilding?.name || 'Project Site'}</span>
            {selectedFloor && (
              <>
                <span style={{ color: 'var(--text-muted)' }}>·</span>
                <span style={{ color: 'var(--amber-hover)', fontWeight: 700 }}>{selectedFloor}</span>
              </>
            )}
          </div>

          <h2 style={{
            fontSize: 19,
            fontWeight: 700,
            letterSpacing: '-0.02em',
            color: 'var(--ink)',
            margin: '0 0 8px'
          }}>
            No blueprint uploaded for {selectedFloor || 'this floor'}
          </h2>

          <p style={{
            fontSize: 13.5,
            color: 'var(--text-secondary)',
            lineHeight: 1.55,
            margin: '0 0 22px',
            maxWidth: 380
          }}>
            {selectedBuilding?.name
              ? `Attach an architectural PDF or floor plan image for ${selectedBuilding.name} to start dropping trade pins and tracking issues.`
              : 'Select a building and floor from the top bar to view or upload its architectural drawing set.'}
          </p>

          {onOpenUploadModal && selectedBuilding && (
            <button
              type="button"
              onClick={() => onOpenUploadModal('new')}
              className="btn btn-primary"
              style={{
                height: 40,
                padding: '0 20px',
                fontSize: 13,
                fontWeight: 600,
                borderRadius: 8,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8
              }}
            >
              <Upload size={15} strokeWidth={2.2} aria-hidden="true" />
              <span>Upload Blueprint for {selectedFloor || 'Floor'}</span>
            </button>
          )}

          <div style={{
            marginTop: 14,
            fontSize: 11.5,
            color: 'var(--text-muted)'
          }}>
            Supports PDF drawing sets, PNG, JPG, and WebP
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        touchAction: 'none',
        cursor: activeTool === 'dropPin' ? 'crosshair' : isPanning ? 'grabbing' : 'grab',
        backgroundColor: 'var(--bg-canvas)',
        backgroundImage: `
          radial-gradient(#D6D1C4 1px, transparent 1px),
          radial-gradient(#D6D1C4 1px, #EDE8DE 1px)
        `,
        backgroundSize: '24px 24px',
        userSelect: 'none'
      }}
    >
      {/* -------------------------------------------------------------
          CANVAS DRAWING SHEET (Uploaded Image or Inline SVG + Pins)
          ------------------------------------------------------------- */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
          transition: isPanning ? 'none' : 'transform 80ms ease-out',
          boxShadow: '0 20px 60px rgba(0, 0, 0, 0.18), 0 2px 8px rgba(0, 0, 0, 0.08)',
          backgroundColor: '#FFFFFF',
          width: activeSheet?.dimensions?.width || 1400,
          height: activeSheet?.dimensions?.height || 900
        }}
      >
        {/* Inner wrapper — provides position:relative context for image + SVG overlay */}
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>

        {/* ── Mode A: Uploaded Blueprint Image or Rendered PDF Canvas ─────────────────────── */}
        {(activeSheet?.image_url && !imageLoadFailed) || (pdfUrl && !pdfLoadFailed) ? (
          <>
            {activeSheet?.image_url && !imageLoadFailed ? (
              <img
                src={activeSheet.image_url}
                alt={activeSheet.title || activeSheet.name || 'Blueprint'}
                onError={() => setImageLoadFailed(true)}
                style={{
                  display: 'block',
                  width: activeSheet?.dimensions?.width || 1400,
                  height: activeSheet?.dimensions?.height || 900,
                  objectFit: 'contain',
                  userSelect: 'none',
                  pointerEvents: 'none'
                }}
                draggable={false}
              />
            ) : (
              <canvas
                ref={pdfCanvasRef}
                style={{
                  display: 'block',
                  width: activeSheet?.dimensions?.width || 1400,
                  height: activeSheet?.dimensions?.height || 900,
                  objectFit: 'contain',
                  userSelect: 'none',
                  pointerEvents: 'none',
                  backgroundColor: '#FFFFFF'
                }}
              />
            )}

            {/* SVG Annotation Overlay — pins, measurement, title block */}
            <svg
              width={activeSheet?.dimensions?.width || 1400}
              height={activeSheet?.dimensions?.height || 900}
              viewBox={`0 0 ${activeSheet?.dimensions?.width || 1400} ${activeSheet?.dimensions?.height || 900}`}
              style={{ position: 'absolute', top: 0, left: 0, display: 'block', pointerEvents: 'none' }}
            >
              {/* Measurement Dimension Overlay Line */}
              {measurePoints.length === 2 && (
                <g stroke="var(--amber)" strokeWidth="3">
                  <line x1={measurePoints[0].x} y1={measurePoints[0].y} x2={measurePoints[1].x} y2={measurePoints[1].y} strokeDasharray="6 4" />
                  <circle cx={measurePoints[0].x} cy={measurePoints[0].y} r="5" fill="var(--amber)" />
                  <circle cx={measurePoints[1].x} cy={measurePoints[1].y} r="5" fill="var(--amber)" />
                  <rect
                    x={(measurePoints[0].x + measurePoints[1].x) / 2 - 40}
                    y={(measurePoints[0].y + measurePoints[1].y) / 2 - 24}
                    width="80"
                    height="22"
                    rx="4"
                    fill="#18181B"
                  />
                  <text
                    x={(measurePoints[0].x + measurePoints[1].x) / 2}
                    y={(measurePoints[0].y + measurePoints[1].y) / 2 - 9}
                    fill="#FFFFFF"
                    fontSize="11"
                    fontWeight="bold"
                    textAnchor="middle"
                    fontFamily="var(--font-mono)"
                  >
                    {measureDistFeet}
                  </text>
                </g>
              )}

              {/* Sheet label badge — top-left corner overlay */}
              <g transform={`translate(12, ${(activeSheet?.dimensions?.height || 900) - 50})`}>
                <rect width="240" height="38" rx="4" fill="rgba(34,40,43,0.88)" />
                <text x="10" y="15" fontSize="12" fontWeight="600" fill="var(--hivis)" fontFamily="var(--font-sans)">
                  {activeSheet.building_name || 'UPLOADED BLUEPRINT'}
                </text>
                <text x="10" y="29" fontSize="12" fontWeight="800" fill="#FFFFFF" fontFamily="var(--font-mono)">
                  {activeSheet.number || activeSheet.sheet_number} · {activeSheet.floor_level || activeSheet.revision || 'Rev 1'}
                </text>
              </g>
            </svg>
          </>
        ) : (
          /* ── Mode B: Hardcoded SVG Floor Plan (no image_url) ──────── */
          <svg
            width="1400"
            height="900"
            viewBox="0 0 1400 900"
            style={{ display: 'block' }}
          >
          <defs>
            <pattern id="hatch-core" width="12" height="12" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="12" stroke="#E4E4E7" strokeWidth="1.5" />
            </pattern>
            <pattern id="dot-grid" width="30" height="30" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1" fill="#E4DFD5" />
            </pattern>
          </defs>

          {/* Background sheet grid */}
          <rect width="1400" height="900" fill="#FFFFFF" />
          <rect width="1400" height="900" fill="url(#dot-grid)" />

          {/* Exterior Building Boundary */}
          <polygon
            points="80,60 1320,60 1320,840 80,840"
            fill="none"
            stroke="#18181B"
            strokeWidth="5"
          />

          {/* Exterior Mullions & Glass Windows */}
          <g stroke="#0284C7" strokeWidth="2.5" opacity="0.6">
            <line x1="80" y1="180" x2="80" y2="720" strokeDasharray="8 8" />
            <line x1="1320" y1="180" x2="1320" y2="720" strokeDasharray="8 8" />
            <line x1="240" y1="60" x2="1160" y2="60" strokeDasharray="8 8" />
            <line x1="240" y1="840" x2="1160" y2="840" strokeDasharray="8 8" />
          </g>

          {/* Gridlines labeled A–H / 1–6 */}
          {layers.grid && (
            <g opacity="0.85">
              {/* Vertical Column Gridlines A–H */}
              {[
                { label: 'A', x: 180 },
                { label: 'B', x: 340 },
                { label: 'C', x: 500 },
                { label: 'D', x: 660 },
                { label: 'E', x: 820 },
                { label: 'F', x: 980 },
                { label: 'G', x: 1140 },
                { label: 'H', x: 1260 }
              ].map((col) => (
                <g key={col.label}>
                  <line x1={col.x} y1="30" x2={col.x} y2="870" stroke="#71717A" strokeWidth="1" strokeDasharray="10 4 2 4" />
                  <circle cx={col.x} cy="30" r="14" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.5" />
                  <text x={col.x} y="35" textAnchor="middle" fontSize="13" fontWeight="bold" fontFamily="var(--font-mono)" fill="#18181B">{col.label}</text>
                  <circle cx={col.x} cy="870" r="14" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.5" />
                  <text x={col.x} y="875" textAnchor="middle" fontSize="13" fontWeight="bold" fontFamily="var(--font-mono)" fill="#18181B">{col.label}</text>
                </g>
              ))}

              {/* Horizontal Gridlines 1–6 */}
              {[
                { label: '1', y: 120 },
                { label: '2', y: 260 },
                { label: '3', y: 400 },
                { label: '4', y: 540 },
                { label: '5', y: 680 },
                { label: '6', y: 800 }
              ].map((row) => (
                <g key={row.label}>
                  <line x1="50" y1={row.y} x2="1350" y2={row.y} stroke="#71717A" strokeWidth="1" strokeDasharray="10 4 2 4" />
                  <circle cx="50" cy={row.y} r="14" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.5" />
                  <text x="50" y={row.y + 5} textAnchor="middle" fontSize="13" fontWeight="bold" fontFamily="var(--font-mono)" fill="#18181B">{row.label}</text>
                  <circle cx="1350" cy={row.y} r="14" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.5" />
                  <text x="1350" y={row.y + 5} textAnchor="middle" fontSize="13" fontWeight="bold" fontFamily="var(--font-mono)" fill="#18181B">{row.label}</text>
                </g>
              ))}
            </g>
          )}

          {/* Central Structural Core (Stairs, Elevators, Shafts) */}
          <rect x="580" y="300" width="340" height="300" fill="url(#hatch-core)" stroke="#18181B" strokeWidth="4" />

          {/* Dual Elevator Shafts */}
          <rect x="610" y="330" width="80" height="90" fill="#FFFFFF" stroke="#18181B" strokeWidth="2.5" />
          <line x1="610" y1="330" x2="690" y2="420" stroke="#71717A" strokeWidth="1.5" />
          <line x1="690" y1="330" x2="610" y2="420" stroke="#71717A" strokeWidth="1.5" />
          <text x="650" y="380" textAnchor="middle" fontSize="11" fontWeight="700" fill="#18181B" fontFamily="var(--font-mono)">ELEV 1</text>

          <rect x="710" y="330" width="80" height="90" fill="#FFFFFF" stroke="#18181B" strokeWidth="2.5" />
          <line x1="710" y1="330" x2="790" y2="420" stroke="#71717A" strokeWidth="1.5" />
          <line x1="790" y1="330" x2="710" y2="420" stroke="#71717A" strokeWidth="1.5" />
          <text x="750" y="380" textAnchor="middle" fontSize="11" fontWeight="700" fill="#18181B" fontFamily="var(--font-mono)">ELEV 2</text>

          {/* Emergency Stairwell ST-03 */}
          <rect x="610" y="450" width="130" height="120" fill="#FFFFFF" stroke="#18181B" strokeWidth="3" />
          {/* Stair treads */}
          {[465, 480, 495, 510, 525, 540, 555].map((stY, i) => (
            <line key={i} x1="615" y1={stY} x2="735" y2={stY} stroke="#A1A1AA" strokeWidth="1.5" />
          ))}
          <path d="M680 560 L680 470 L720 470" fill="none" stroke="#DC2626" strokeWidth="2" markerEnd="url(#arrow)" />
          <text x="675" y="515" textAnchor="middle" fontSize="10" fontWeight="bold" fill="#5C3A21" fontFamily="var(--font-mono)">STAIR ST-03</text>

          {/* Core Restrooms */}
          <rect x="760" y="450" width="130" height="120" fill="#FFFFFF" stroke="#18181B" strokeWidth="2" />
          <line x1="760" y1="510" x2="890" y2="510" stroke="#18181B" strokeWidth="1.5" />
          <text x="825" y="485" textAnchor="middle" fontSize="11" fontWeight="700" fill="#18181B">M RESTROOM</text>
          <text x="825" y="545" textAnchor="middle" fontSize="11" fontWeight="700" fill="#18181B">W RESTROOM</text>

          {/* Major Architectural Partitions & Room Layouts */}
          {/* Conference Room 304 */}
          <rect x="780" y="100" width="280" height="160" fill="#FAFAF9" stroke="#18181B" strokeWidth="3" />
          <ellipse cx="920" cy="180" rx="70" ry="35" fill="#FFFFFF" stroke="#71717A" strokeWidth="1.5" />
          {/* Door Swing */}
          <path d="M780 200 A 35 35 0 0 1 815 235" fill="none" stroke="#5C3A21" strokeWidth="2" strokeDasharray="3 3" />
          <line x1="780" y1="200" x2="780" y2="235" stroke="#5C3A21" strokeWidth="2.5" />

          {/* Executive Boardroom 308 */}
          <rect x="1080" y="320" width="220" height="240" fill="#FAFAF9" stroke="#18181B" strokeWidth="3" />
          <rect x="1120" y="380" width="140" height="110" rx="8" fill="#FFFFFF" stroke="#71717A" strokeWidth="1.5" />

          {/* West Open Office Floorplate */}
          <rect x="120" y="240" width="420" height="420" fill="#FAFAF9" stroke="#18181B" strokeWidth="3" />
          {/* Workstation Pods */}
          <rect x="160" y="280" width="140" height="120" fill="#FFFFFF" stroke="#D4D4D8" strokeWidth="1.5" strokeDasharray="4 4" />
          <rect x="340" y="280" width="140" height="120" fill="#FFFFFF" stroke="#D4D4D8" strokeWidth="1.5" strokeDasharray="4 4" />
          <rect x="160" y="440" width="140" height="120" fill="#FFFFFF" stroke="#D4D4D8" strokeWidth="1.5" strokeDasharray="4 4" />
          <rect x="340" y="440" width="140" height="120" fill="#FFFFFF" stroke="#D4D4D8" strokeWidth="1.5" strokeDasharray="4 4" />

          {/* Room Labels */}
          {layers.rooms && (
            <g>
              <text x="920" y="185" textAnchor="middle" fontSize="13" fontWeight="800" fill="#18181B" letterSpacing="0.06em">CONF ROOM 304</text>
              <text x="1190" y="440" textAnchor="middle" fontSize="13" fontWeight="800" fill="#18181B" letterSpacing="0.06em">EXEC BOARDROOM</text>
              <text x="330" y="260" textAnchor="middle" fontSize="14" fontWeight="800" fill="#18181B" letterSpacing="0.06em">OPEN OFFICE WEST</text>
              <text x="750" y="280" textAnchor="middle" fontSize="13" fontWeight="800" fill="#18181B" letterSpacing="0.06em">MAIN CORRIDOR 3-N</text>
              <text x="750" y="640" textAnchor="middle" fontSize="13" fontWeight="800" fill="#18181B" letterSpacing="0.06em">COLLAB LOUNGE</text>
              <text x="1190" y="720" textAnchor="middle" fontSize="13" fontWeight="800" fill="#18181B" letterSpacing="0.06em">TERRACE PERIMETER</text>
            </g>
          )}

          {/* Title Block (Lower Right Corner): A-301 · LEVEL 03 · 1/8" = 1'-0" */}
          <g transform="translate(1010, 710)">
            <rect width="290" height="115" fill="#FFFFFF" stroke="#18181B" strokeWidth="2.5" />
            <line x1="0" y1="35" x2="290" y2="35" stroke="#18181B" strokeWidth="1.5" />
            <line x1="0" y1="75" x2="290" y2="75" stroke="#18181B" strokeWidth="1.5" />
            <line x1="180" y1="75" x2="180" y2="115" stroke="#18181B" strokeWidth="1.5" />

            <text x="12" y="24" fontSize="11" fontWeight="800" fill="var(--timber)" letterSpacing="0.08em">APEX CONSTRUCTION GC</text>
            <text x="12" y="54" fontSize="14" fontWeight="800" fill="#18181B" letterSpacing="-0.02em">{activeSheet?.title || activeSheet?.name || 'Architectural Floor Plan'}</text>
            <text x="12" y="76" fontSize="11" fontWeight="700" fill="#71717A" fontFamily="var(--font-mono)">SCALE: {activeSheet?.scale || '1/8" = 1\'-0"'}</text>
            <text x="12" y="98" fontSize="11" fontWeight="700" fill="var(--amber)" fontFamily="var(--font-mono)">{activeSheet?.revision || activeSheet?.version || 'Rev 1'}</text>
            <text x="195" y="98" fontSize="18" fontWeight="900" fill="var(--amber)" fontFamily="var(--font-mono)">{activeSheet?.number || activeSheet?.sheet_number || 'A-101'}</text>
          </g>

          {/* Measurement Dimension Overlay Line */}
          {measurePoints.length === 2 && (
            <g stroke="var(--amber)" strokeWidth="3">
              <line x1={measurePoints[0].x} y1={measurePoints[0].y} x2={measurePoints[1].x} y2={measurePoints[1].y} strokeDasharray="6 4" />
              <circle cx={measurePoints[0].x} cy={measurePoints[0].y} r="5" fill="var(--amber)" />
              <circle cx={measurePoints[1].x} cy={measurePoints[1].y} r="5" fill="var(--amber)" />
              <rect
                x={(measurePoints[0].x + measurePoints[1].x) / 2 - 40}
                y={(measurePoints[0].y + measurePoints[1].y) / 2 - 24}
                width="80"
                height="22"
                rx="4"
                fill="#18181B"
              />
              <text
                x={(measurePoints[0].x + measurePoints[1].x) / 2}
                y={(measurePoints[0].y + measurePoints[1].y) / 2 - 9}
                fill="#FFFFFF"
                fontSize="11"
                fontWeight="bold"
                textAnchor="middle"
                fontFamily="var(--font-mono)"
              >
                {measureDistFeet}
              </text>
            </g>
          )}
          </svg>
        )} {/* end ternary: Mode A image | Mode B SVG */}

        </div> {/* end inner relative wrapper */}
      </div>

      {/* Punch pins: screen-space overlay, constant size at every zoom */}
      {layers.pins && activeSheet && (
        <PinLayer
          pins={currentSheetPins}
          sheetW={activeSheet?.dimensions?.width || 1400}
          sheetH={activeSheet?.dimensions?.height || 900}
          zoom={zoom}
          pan={pan}
          selectedPinId={selectedPinId}
          onSelectPin={onSelectPin}
          onZoomToGroup={handleZoomToGroup}
          getTrade={resolveTradeInfo}
        />
      )}

      {/* -------------------------------------------------------------
          FLOATING GLASS HUD PANELS
          ------------------------------------------------------------- */}

      {/* 1. TOP-LEFT: Active Floor Context + Quick Actions */}
      <div
        className="glass-hud floating-hud"
        style={{
          position: 'absolute',
          top: 16,
          left: 16,
          padding: 6,
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
          zIndex: 25
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 12px',
            borderRadius: 8,
            backgroundColor: 'var(--ink)',
            color: '#FFFFFF',
            fontWeight: 600,
            fontSize: 13
          }}
        >
          <Building size={14} color="var(--amber)" aria-hidden="true" />
          <span>
            {selectedBuilding?.name || activeSheet.building_name || 'Blueprint'}
            {(selectedFloor || activeSheet.floor_level) ? ` · ${selectedFloor || activeSheet.floor_level}` : ''}
          </span>
          {currentSheetPins.filter(p => (p.status || '').toLowerCase() !== 'resolved' && (p.status || '').toLowerCase() !== 'closed').length > 0 && (
            <span style={{
              fontSize: 11,
              padding: '1px 7px',
              borderRadius: 10,
              backgroundColor: 'var(--amber)',
              color: '#FFFFFF',
              fontWeight: 700
            }}>
              {currentSheetPins.filter(p => (p.status || '').toLowerCase() !== 'resolved' && (p.status || '').toLowerCase() !== 'closed').length}
            </span>
          )}
        </div>

        {/* Upload Blueprint Sheet Button */}
        {canManageBlueprints && (
          <button
            onClick={() => onOpenUploadModal && onOpenUploadModal('new')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px dashed var(--amber)',
              cursor: 'pointer',
              backgroundColor: 'rgba(217, 119, 6, 0.08)',
              color: 'var(--amber)',
              fontWeight: 700,
              fontSize: 12,
              transition: 'all var(--ease-quick)'
            }}
            title="Upload New Blueprint Sheet"
          >
            <Plus size={14} strokeWidth={2.5} />
            <span>Add Sheet</span>
          </button>
        )}

        {onExportProject && (
          <button
            type="button"
            onClick={onExportProject}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              cursor: 'pointer',
              backgroundColor: 'var(--surface)',
              color: 'var(--ink)',
              fontWeight: 700,
              fontSize: 12,
              transition: 'all var(--ease-quick)'
            }}
            title="Export Project Info & Punch List (.pdf / .xlsx)"
          >
            <Download size={14} strokeWidth={2.2} />
            <span>Export</span>
          </button>
        )}
      </div>

      {/* Top-Center Pin Placement Mode Pill */}
      {activeTool === 'dropPin' && (
        <div
          className="floating-hud"
          role="status"
          style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '7px 14px',
            borderRadius: 999,
            backgroundColor: '#18181B',
            color: '#FAFAFA',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.22)',
            fontSize: 12,
            fontWeight: 600,
            zIndex: 26,
            whiteSpace: 'nowrap',
          }}
        >
          <Crosshair size={14} aria-hidden="true" style={{ color: '#F59E0B' }} />
          <span>Pin Placement: Click to drop · Drag to slide · Scroll to zoom</span>
          <button
            type="button"
            onClick={() => setActiveTool('select')}
            style={{
              background: 'rgba(255,255,255,0.14)',
              border: 'none',
              color: '#FFFFFF',
              borderRadius: 999,
              padding: '3px 10px',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {/* 2. TOP-RIGHT: Vertical Toolbar (Drop-pin, Measure, Layers, Zoom in/out %, Fit) */}
      <div
        className="glass-hud floating-hud"
        style={{
          position: 'absolute',
          top: 16,
          right: 16,
          padding: 6,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          zIndex: 25
        }}
      >
        {/* Upload Blueprint / Revision */}
        {canManageBlueprints && (
          <button
            onClick={() => onOpenUploadModal('new')}
            className="btn-icon"
            title="Upload New Blueprint or Revision"
            aria-label="Upload blueprint"
            style={{ borderRadius: 8 }}
          >
            <Upload size={19} />
          </button>
        )}

        {/* Drop Pin Mode */}
        {hasCapability(currentUser?.role, 'dropPins') && onCreatePinAtCoords && (
          <button
            onClick={() => setActiveTool(activeTool === 'dropPin' ? 'select' : 'dropPin')}
            className="btn-icon"
            title="Drop New Punch Pin (click sheet to place)"
            aria-label="Drop pin"
            aria-pressed={activeTool === 'dropPin'}
            style={{
              backgroundColor: activeTool === 'dropPin' ? 'var(--amber)' : 'transparent',
              color: activeTool === 'dropPin' ? '#FFFFFF' : 'var(--ink)',
              borderRadius: 8
            }}
          >
            <MapPin size={19} />
          </button>
        )}

        {/* Measure Tool */}
        <button
          onClick={() => {
            setActiveTool(activeTool === 'measure' ? 'select' : 'measure');
            setMeasurePoints([]);
          }}
          className="btn-icon"
          title="Measure Distance on Sheet"
          aria-label="Measure distance"
          aria-pressed={activeTool === 'measure'}
          style={{
            backgroundColor: activeTool === 'measure' ? 'var(--amber)' : 'transparent',
            color: activeTool === 'measure' ? '#FFFFFF' : 'var(--ink)',
            borderRadius: 8
          }}
        >
          <Ruler size={19} />
        </button>

        {/* Layers Toggle */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setShowLayersMenu(!showLayersMenu)}
            aria-label="Layers"
            aria-expanded={showLayersMenu}
            className="btn-icon"
            title="Toggle Blueprint Layers"
            style={{
              backgroundColor: showLayersMenu ? 'var(--surface-hover)' : 'transparent',
              color: 'var(--ink)',
              borderRadius: 8
            }}
          >
            <LayersIcon size={19} />
          </button>

          {showLayersMenu && (
            <div
              className="glass-hud"
              style={{
                position: 'absolute',
                right: '110%',
                top: 0,
                width: 190,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                zIndex: 40
              }}
            >
              <div className="eyebrow" style={{ color: 'var(--timber)', padding: '2px 4px' }}>
                Sheet Layers
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={layers.pins} onChange={(e) => setLayers({ ...layers, pins: e.target.checked })} />
                <span>Punch Pins</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={layers.grid} onChange={(e) => setLayers({ ...layers, grid: e.target.checked })} />
                <span>Column Gridlines</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={layers.rooms} onChange={(e) => setLayers({ ...layers, rooms: e.target.checked })} />
                <span>Room Names</span>
              </label>
            </div>
          )}
        </div>

        <div style={{ height: 1, backgroundColor: 'var(--border)', margin: '2px 4px' }} />

        {/* Zoom In */}
        <button
          onClick={() => zoomAtClientPoint(1.25)}
          className="btn-icon"
          title="Zoom In (+)"
          aria-label="Zoom in"
          style={{ borderRadius: 8 }}
        >
          <ZoomIn size={19} />
        </button>

        {/* Live Zoom % Readout */}
        <div style={{
          textAlign: 'center',
          fontSize: 10,
          fontFamily: 'var(--font-mono)',
          fontWeight: 700,
          color: 'var(--text-muted)',
          padding: '2px 0'
        }}>
          {Math.round(zoom * 100)}%
        </div>

        {/* Zoom Out */}
        <button
          onClick={() => zoomAtClientPoint(0.8)}
          className="btn-icon"
          title="Zoom Out (-)"
          aria-label="Zoom out"
          style={{ borderRadius: 8 }}
        >
          <ZoomOut size={19} />
        </button>

        {/* Fit to Sheet Reset */}
        <button
          onClick={handleFitToSheet}
          className="btn-icon"
          title="Fit Drawing to Screen"
          aria-label="Fit sheet to screen"
          style={{ borderRadius: 8 }}
        >
          <Maximize2 size={19} />
        </button>
      </div>

      {/* 3. BOTTOM-RIGHT: Trade key, collapsed to a chip until opened */}
      <div className="viewer-legend floating-hud" data-no-canvas-zoom>
        {showLegend && (
          <div className="viewer-legend__panel" id="viewer-legend-panel">
            {tradesOnSheetList.length === 0 ? (
              <p className="viewer-legend__empty">No punch items on this sheet yet.</p>
            ) : (
              <ul className="viewer-legend__list">
                {tradesOnSheetList.map((t) => (
                  <li key={t.code}>
                    <span className="viewer-legend__swatch type-condensed" style={{ backgroundColor: t.color }}>{t.code}</span>
                    <span className="viewer-legend__name">{(t.name || t.code || '').split('/')[0].trim()}</span>
                    <span className="viewer-legend__count">{t.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <button
          type="button"
          className="viewer-legend__chip"
          aria-expanded={showLegend}
          aria-controls="viewer-legend-panel"
          onClick={() => setShowLegend((v) => !v)}
        >
          <span className="viewer-legend__dots" aria-hidden="true">
            {tradesOnSheetList.slice(0, 4).map((t) => (
              <span key={t.code} style={{ backgroundColor: t.color }} />
            ))}
          </span>
          {currentSheetPins.length} {currentSheetPins.length === 1 ? 'item' : 'items'} · {tradesOnSheetList.length} {tradesOnSheetList.length === 1 ? 'trade' : 'trades'}
        </button>
      </div>

      {/* 4. BOTTOM-CENTER: Live Coordinate HUD Chip */}
      <div
        style={{
          position: 'absolute',
          bottom: 20,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 25
        }}
      >
        <div className="hud-coord-chip">
          <Crosshair size={14} color="var(--hivis)" aria-hidden="true" />
          <span>Grid {cursorCoords.grid}</span>
          <span className="hud-coord-chip__xy">{cursorCoords.x_pct}%, {cursorCoords.y_pct}%</span>
        </div>
      </div>

      {/* -------------------------------------------------------------
          SLIDE-OVER DETAIL DRAWER (480px)
          ------------------------------------------------------------- */}
      {selectedPin && (
        <>
          <div
            className="drawer-backdrop"
            onClick={onCloseDrawer}
            onWheel={(e) => e.stopPropagation()}
          />
          <div
            className="slide-over-drawer"
            data-no-canvas-zoom="true"
            onWheel={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div style={{
              padding: '20px 24px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              backgroundColor: 'var(--surface-muted)'
            }}>
              {(() => {
                const tr = resolveTradeInfo(selectedPin);
                const prio = selectedPin.priority || 'Medium';
                const statusStr = selectedPin.status || 'Open';
                const statusLower = statusStr.toLowerCase();
                const statusClass =
                  statusLower === 'in progress' || statusLower === 'in_progress'
                    ? 'progress'
                    : statusLower === 'in review' || statusLower === 'in_review'
                    ? 'review'
                    : statusLower === 'resolved' || statusLower === 'closed'
                    ? 'resolved'
                    : 'open';
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span
                      className="trade-stamp-badge lg"
                      style={{ backgroundColor: tr.color }}
                      title={tr.name}
                    >
                      {tr.code}
                    </span>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <span className="chip-mono" style={{ fontSize: 12.5, fontWeight: 700 }}>
                          {formatPinId(selectedPin)}
                        </span>
                        <span className={`chip chip-priority-${prio.toLowerCase()}`}>
                          {prio}
                        </span>
                        <span className={`chip chip-status-${statusClass}`}>
                          {statusStr}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                        {tr.name}
                      </div>
                    </div>
                  </div>
                );
              })()}

              <button
                type="button"
                onClick={onCloseDrawer}
                className="btn-icon"
                aria-label="Close punch item details"
                style={{ width: 32, height: 32, borderRadius: 8 }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Drawer Scrollable Content */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
              {/* Title & Description */}
              <h2 style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.015em', color: 'var(--ink)', lineHeight: 1.35, marginBottom: 6 }}>
                {selectedPin.title}
              </h2>
              <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 18 }}>
                {selectedPin.description || 'No description provided for this punch item.'}
              </p>

              {/* Meta Grid (4px spacing scale, calm hairlines) */}
              <div style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '12px 16px',
                padding: '14px 16px',
                borderRadius: 10,
                backgroundColor: 'var(--surface-muted)',
                border: '1px solid var(--border-subtle, #EDE8DF)',
                marginBottom: 22
              }}>
                {(() => {
                  const assigneeMeta = resolvePinAssignee(selectedPin);
                  return (
                    <>
                      <div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>Assignee</div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
                          {assigneeMeta.primaryLabel}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>Company</div>
                        <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
                          {assigneeMeta.companyName || '—'}
                        </div>
                      </div>
                    </>
                  );
                })()}
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>Location</div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
                    {selectedPin.room || selectedPin.room_location || selectedPin.location || '—'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>Coordinates</div>
                  <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--amber-hover)', fontWeight: 600 }}>
                    X {Number(selectedPin.x_pct ?? selectedPin.xPct ?? 0).toFixed(1)}% · Y {Number(selectedPin.y_pct ?? selectedPin.yPct ?? 0).toFixed(1)}%
                    {(selectedPin.gridLocation || selectedPin.grid_location) ? ` (${selectedPin.gridLocation || selectedPin.grid_location})` : ''}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>Due date</div>
                  <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--ink)' }}>
                    {selectedPin.dueDate || selectedPin.due_date || '—'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 2 }}>Created</div>
                  <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)' }}>
                    {selectedPin.createdAt ? selectedPin.createdAt.split('T')[0] : selectedPin.created_at ? String(selectedPin.created_at).split('T')[0] : '—'}
                  </div>
                </div>
              </div>

              {/* Progress & Field Photos Section (always visible on open punch items) */}
              <div style={{
                marginBottom: 22,
                padding: '14px 16px',
                borderRadius: 10,
                backgroundColor: '#FFFFFF',
                border: '1px solid var(--border)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Camera size={15} color="var(--amber-hover)" aria-hidden="true" />
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>
                      Progress &amp; Field Photos ({selectedPin.photos ? selectedPin.photos.length : 0})
                    </span>
                  </div>

                  {canUploadPhotos && (
                    <button
                      type="button"
                      onClick={() => photoInputRef.current?.click()}
                      disabled={isUploadingPhoto}
                      className="btn btn-primary"
                      style={{
                        height: 30,
                        padding: '0 11px',
                        fontSize: 12,
                        fontWeight: 600,
                        borderRadius: 7,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      {isUploadingPhoto ? (
                        <Loader2 size={13} className="sync-badge__spin" aria-hidden="true" />
                      ) : (
                        <Upload size={13} aria-hidden="true" />
                      )}
                      <span>{isUploadingPhoto ? 'Uploading…' : 'Upload Photo'}</span>
                    </button>
                  )}

                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleProgressPhotoSelected}
                    style={{ display: 'none' }}
                    aria-label="Upload progress photo"
                  />
                </div>

                {/* Stage selector + optional caption */}
                {canUploadPhotos && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {[
                        { id: 'progress', label: 'Progress' },
                        { id: 'issue', label: 'Issue' },
                        { id: 'resolved', label: 'Completion' },
                      ].map((opt) => {
                        const active = photoStage === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setPhotoStage(opt.id)}
                            style={{
                              height: 26,
                              padding: '0 10px',
                              borderRadius: 999,
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                              border: active ? '1px solid var(--amber)' : '1px solid var(--border)',
                              backgroundColor: active ? 'rgba(217, 119, 6, 0.12)' : 'var(--surface-muted)',
                              color: active ? 'var(--amber-hover)' : 'var(--text-secondary)',
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <input
                      type="text"
                      value={photoCaption}
                      onChange={(e) => setPhotoCaption(e.target.value)}
                      placeholder="Optional caption before selecting photo (e.g., Framing repaired)…"
                      className="input-field"
                      style={{ height: 34, fontSize: 12 }}
                    />
                  </div>
                )}

                {photoUploadError && (
                  <div role="alert" style={{ fontSize: 12, color: '#DC2626', marginBottom: 10 }}>
                    {photoUploadError}
                  </div>
                )}

                {selectedPin.photos && selectedPin.photos.length > 0 ? (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))', gap: 10 }}>
                    {selectedPin.photos.map((photoItem, idx) => {
                      const photoKey = (typeof photoItem === 'object' && photoItem?.id) || idx;
                      const fullPhotoUrl = typeof photoItem === 'string' ? photoItem : photoItem?.url;
                      const thumbPhotoUrl = typeof photoItem === 'string'
                        ? photoItem
                        : (photoItem?.thumbnail_url || photoItem?.thumbnailUrl || photoItem?.url);
                      const photoType = typeof photoItem === 'object' ? (photoItem?.type || 'progress') : 'issue';
                      const photoCap = typeof photoItem === 'object' ? photoItem?.caption : '';
                      const photoDate = typeof photoItem === 'object' && photoItem?.created_at
                        ? String(photoItem.created_at).split('T')[0]
                        : (selectedPin.createdAt || selectedPin.created_at ? String(selectedPin.createdAt || selectedPin.created_at).split('T')[0] : 'Recent');
                      const tr = resolveTradeInfo(selectedPin);
                      const isBroken = !thumbPhotoUrl || Boolean(failedPhotoKeys[photoKey]);

                      return (
                        <div
                          key={photoKey}
                          onMouseEnter={() => {
                            if (fullPhotoUrl && typeof Image !== 'undefined') {
                              const pre = new Image();
                              pre.src = fullPhotoUrl;
                            }
                          }}
                          onClick={() => !isBroken && onOpenPhotoLightbox && onOpenPhotoLightbox({
                            title: photoCap || selectedPin.title,
                            punchId: formatPinId(selectedPin),
                            trade: tr.code,
                            gridLocation: selectedPin.gridLocation || selectedPin.grid_location || '—',
                            date: photoDate,
                            capturedBy: (typeof photoItem === 'object' && photoItem?.uploaded_by) || selectedPin.createdBy || selectedPin.created_by_name || 'Field Lead',
                            url: fullPhotoUrl || thumbPhotoUrl
                          })}
                          style={{
                            position: 'relative',
                            borderRadius: 8,
                            overflow: 'hidden',
                            border: '1px solid var(--border)',
                            cursor: isBroken ? 'default' : 'pointer',
                            backgroundColor: 'var(--surface-muted)',
                            aspectRatio: '4 / 3',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                          title={photoCap || 'View full photo'}
                        >
                          {isBroken ? (
                            <span style={{ fontSize: 10.5, color: 'var(--text-muted)', textAlign: 'center', padding: 6 }}>
                              Image unavailable
                            </span>
                          ) : (
                            <img
                              src={thumbPhotoUrl}
                              alt={photoCap || 'Field progress photo'}
                              loading="eager"
                              decoding="async"
                              onError={() => setFailedPhotoKeys((prev) => ({ ...prev, [photoKey]: true }))}
                              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                            />
                          )}
                          <span style={{
                            position: 'absolute',
                            top: 5,
                            left: 5,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontSize: 10,
                            fontWeight: 700,
                            textTransform: 'capitalize',
                            backgroundColor: 'rgba(24, 24, 27, 0.78)',
                            color: '#FFFFFF'
                          }}>
                            {photoType}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (isHydratingPin && !Array.isArray(selectedPin.photos)) ? (
                  <div style={{ padding: '16px 14px', borderRadius: 8, border: '1px solid var(--border)', backgroundColor: 'var(--surface-muted)', fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
                    Loading inspection photos…
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => canUploadPhotos && photoInputRef.current?.click()}
                    disabled={!canUploadPhotos || isUploadingPhoto}
                    style={{
                      width: '100%',
                      padding: '18px 14px',
                      borderRadius: 8,
                      border: '1px dashed var(--border)',
                      backgroundColor: 'var(--surface-muted)',
                      color: 'var(--text-secondary)',
                      fontSize: 12.5,
                      cursor: canUploadPhotos ? 'pointer' : 'default',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 4
                    }}
                  >
                    <span style={{ fontWeight: 600, color: 'var(--ink)' }}>No progress photos attached yet</span>
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {canUploadPhotos
                        ? 'Click here or use Upload Photo above to document site progress'
                        : 'Field photos uploaded by project staff will appear here'}
                    </span>
                  </button>
                )}
              </div>

              {/* Activity Timeline */}
              <div style={{ marginBottom: 22 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', marginBottom: 10 }}>
                  Audit History &amp; Timeline
                </div>
                {selectedPin.history && selectedPin.history.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {selectedPin.history.map((rawH, i) => {
                      const h = normalizePinHistoryEntry(rawH);
                      return (
                        <div key={h.id || i} style={{ display: 'flex', gap: 10, fontSize: 12 }}>
                          <div style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: 'var(--amber)', marginTop: 6, flexShrink: 0 }} />
                          <div style={{ flex: 1 }}>
                            <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{h.action}</span>
                            <span style={{ color: 'var(--text-muted)' }}> by {h.by}</span>
                            {h.details && (
                              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>{h.details}</div>
                            )}
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{h.time}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Logged on {selectedPin.createdAt ? selectedPin.createdAt.split('T')[0] : selectedPin.created_at ? String(selectedPin.created_at).split('T')[0] : 'site walk'}.
                  </div>
                )}
              </div>

              {/* Comments Stream */}
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', marginBottom: 10 }}>
                  Discussion ({selectedPin.comments ? selectedPin.comments.length : 0})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                  {selectedPin.comments && selectedPin.comments.map((rawC, i) => {
                    const c = normalizePinComment(rawC);
                    return (
                      <div key={c.id || i} style={{ padding: '10px 12px', borderRadius: 8, backgroundColor: 'var(--surface-muted)', border: '1px solid var(--border-subtle, #EDE8DF)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, gap: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>
                            {c.author}{c.role ? ` (${c.role})` : ''}
                          </span>
                          <span style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', flexShrink: 0 }}>{c.time}</span>
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{c.text}</div>
                      </div>
                    );
                  })}
                  {(!selectedPin.comments || selectedPin.comments.length === 0) && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No comments recorded yet.</div>
                  )}
                </div>

                {commentError && (
                  <div role="alert" style={{ fontSize: 12, color: '#DC2626', marginBottom: 8 }}>
                    {commentError}
                  </div>
                )}

                {/* Comment Input */}
                {canPostComments && (
                  <form onSubmit={handleSendComment} style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="text"
                      placeholder="Add field note or directive..."
                      value={newCommentText}
                      onChange={(e) => setNewCommentText(e.target.value)}
                      disabled={isSendingComment}
                      className="input-field"
                      style={{ flex: 1, height: 38 }}
                    />
                    <button
                      type="submit"
                      disabled={isSendingComment}
                      className="btn btn-primary"
                      aria-label="Send comment"
                      style={{ height: 38, padding: '0 12px' }}
                    >
                      <Send size={15} />
                    </button>
                  </form>
                )}
              </div>
            </div>

            {/* Drawer Footer Actions */}
            {isReassigning && canAssignPin && (
              <div style={{
                padding: '10px 24px',
                backgroundColor: 'var(--surface-muted, #FAF8F4)',
                borderTop: '1px solid var(--border-subtle, #EDE8DF)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}>
                <select
                  aria-label="Select assignee for punch item"
                  value={reassignPartnerId}
                  onChange={(e) => setReassignPartnerId(e.target.value)}
                  className="select-field"
                  style={{ flex: 1, height: 34, fontSize: 12.5 }}
                >
                  <option value="">Unassigned</option>
                  {reassignPartners.map((tp) => {
                    const label = tp.name
                      ? `${tp.name}${tp.company && tp.company !== tp.name ? ` — ${tp.company}` : ''}`
                      : tp.company;
                    return (
                      <option key={tp.id} value={tp.id}>
                        {label} [{tp.trade}]
                      </option>
                    );
                  })}
                </select>
                <button
                  type="button"
                  onClick={handleConfirmReassign}
                  disabled={isSavingReassign}
                  className="btn btn-primary"
                  style={{ height: 34, padding: '0 12px', fontSize: 12.5 }}
                >
                  {isSavingReassign ? 'Saving…' : 'Save'}
                </button>
              </div>
            )}
            {reassignFeedback && (
              <div
                role="status"
                style={{
                  padding: '8px 24px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--success, #15803D)',
                  backgroundColor: 'var(--success-light, #DCFCE7)',
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                {reassignFeedback}
              </div>
            )}
            {(canUpdateWorkStatus || canAssignPin || canManageBlueprints) && (
              <div style={{
                padding: '14px 24px',
                borderTop: '1px solid var(--border)',
                display: 'flex',
                gap: 10,
                backgroundColor: 'var(--surface)'
              }}>
                {canUpdateWorkStatus && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextStatus = selectedPin.status === 'Resolved' ? 'Open' : 'Resolved';
                      onUpdatePunchStatus(selectedPin.id, nextStatus);
                    }}
                    className="btn btn-primary"
                    style={{ flex: 1, height: 40, borderRadius: 8 }}
                  >
                    <Check size={16} strokeWidth={2.5} />
                    <span>{selectedPin.status === 'Resolved' ? 'Reopen Punch' : 'Mark Resolved'}</span>
                  </button>
                )}

                {canAssignPin && (
                  <button
                    type="button"
                    onClick={handleOpenReassign}
                    style={{
                      height: 40,
                      padding: '0 14px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      backgroundColor: isReassigning ? 'var(--surface-muted, #FAF8F4)' : '#FFFFFF',
                      color: 'var(--ink)',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    <span>{isReassigning ? 'Cancel' : 'Reassign Trade'}</span>
                  </button>
                )}

                {canManageBlueprints && (
                  <button
                    type="button"
                    onClick={() => onOpenUploadModal('version', activeSheet)}
                    style={{
                      height: 40,
                      padding: '0 12px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      backgroundColor: '#FFFFFF',
                      color: 'var(--ink)',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6
                    }}
                    title="Upload Latest Revision for this Sheet"
                  >
                    <RefreshCw size={14} />
                    <span>Revision</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
