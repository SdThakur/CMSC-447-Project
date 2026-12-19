import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Scan, ZoomIn, ZoomOut } from 'lucide-react';
import usePanZoom from '../../hooks/usePanZoom';
import { renderPdfToCanvas, drawCadArchitecturalPlan } from '../../services/pdfRenderer';
import { computeGridLocation } from '../../utils/blueprintCoords';
import { resolveTradeInfo } from '../../utils/tradeInfo';
import { isPinClosed } from '../../utils/pinClusters';
import './SheetPicker.css';

const INSETS = { top: 12, right: 12, bottom: 12, left: 12 };

/** Where a sheet's drawing comes from: an image, a PDF, or neither. */
export function sheetSource(sheet) {
  if (!sheet) return { imageUrl: null, pdfUrl: null };
  const image = typeof sheet.image_url === 'string' && !sheet.image_url.endsWith('.pdf') ? sheet.image_url : null;
  const pdf = sheet.pdf_url
    || (sheet.file_path && !image ? `/api/sheets/${sheet.id}/pdf` : null)
    || (typeof sheet.image_url === 'string' && sheet.image_url.endsWith('.pdf') ? sheet.image_url : null);
  return { imageUrl: image, pdfUrl: image ? null : pdf };
}

const clampPct = (v) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;

/**
 * The blueprint viewer in a compact form, for choosing where a new punch item goes.
 * Same pan/zoom engine and pin drawing as the full viewer, so a spot placed here is
 * the same x/y percentage of the drawing there. The sheet's other items show as
 * small markers in their trade colour, for orientation only.
 *
 * Click or tap places the pin; drag pans; the wheel and the buttons zoom. With the
 * drawing focused, arrow keys move the pin 1% (Shift: 5%), Enter places it in the
 * middle of the visible area.
 */
export default function SheetPicker({
  sheet,
  buildingName = '',
  pins = [],
  placed = null,
  trade = 'AC',
  onPlace,
  expanded = false,
  onToggleExpand,
  label = 'Drawing. Click where the punch item is. Drag to pan, scroll to zoom.',
}) {
  const sheetW = sheet?.dimensions?.width || 1400;
  const sheetH = sheet?.dimensions?.height || 900;
  const {
    containerRef, view, smooth, fitZoom, zoomBy, panTo, fit, clientToContentPct,
  } = usePanZoom({
    contentWidth: sheetW,
    contentHeight: sheetH,
    fitKey: sheet?.id,
    insets: INSETS,
    maxFitScale: 4,
    ignoreWheelSelector: '.sheet-picker__hud',
  });

  // Refit when the picker changes size on purpose (full screen in and out)
  const firstExpand = useRef(true);
  useEffect(() => {
    if (firstExpand.current) { firstExpand.current = false; return undefined; }
    const id = requestAnimationFrame(() => fit({ animate: false }));
    return () => cancelAnimationFrame(id);
  }, [expanded, fit]);

  const { imageUrl, pdfUrl } = sheetSource(sheet);
  const canvasRef = useRef(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [pdfState, setPdfState] = useState('idle'); // idle | loading | done | failed

  useEffect(() => { setImgFailed(false); }, [sheet?.id, imageUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!sheet || !canvas) return undefined;
    const fallback = () => {
      canvas.width = sheetW;
      canvas.height = sheetH;
      drawCadArchitecturalPlan(canvas, sheet, { name: buildingName || sheet.building_name });
    };
    if (imageUrl && !imgFailed) return undefined;
    if (!pdfUrl) { fallback(); setPdfState('failed'); return undefined; }
    let live = true;
    setPdfState('loading');
    renderPdfToCanvas(pdfUrl, sheet.page_index || 0, canvas, 1.5)
      .then((res) => {
        if (!live || res?.cancelled) return;
        if (res?.success) setPdfState('done');
        else { fallback(); setPdfState('failed'); }
      })
      .catch(() => { if (live) { fallback(); setPdfState('failed'); } });
    return () => { live = false; };
  }, [sheet, imageUrl, imgFailed, pdfUrl, sheetW, sheetH, buildingName]);

  // Click places, drag pans
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (e) => {
    if (e.target.closest('.sheet-picker__hud')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch (_) { /* not supported */ }
    drag.current = { x: e.clientX, y: e.clientY, startX: view.x, startY: view.y, moved: false };
    setDragging(true);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 5) d.moved = true;
    if (d.moved) panTo(d.startX + dx, d.startY + dy);
  };
  const onPointerUp = (e) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    try { if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    if (!d || d.moved || e.type !== 'pointerup') return;
    const spot = clientToContentPct(e.clientX, e.clientY);
    if (spot) onPlace?.({ ...spot, gridLocation: computeGridLocation(spot.x_pct, spot.y_pct) });
  };

  const place = (x, y) => {
    const xp = clampPct(x);
    const yp = clampPct(y);
    onPlace?.({ x_pct: xp, y_pct: yp, gridLocation: computeGridLocation(xp, yp) });
  };
  const visibleCentre = () => {
    const el = containerRef.current;
    if (!el) return { x: 50, y: 50 };
    const r = el.getBoundingClientRect();
    return clientToContentPct(r.left + r.width / 2, r.top + r.height / 2, { clamp: true }) || { x_pct: 50, y_pct: 50 };
  };
  const onKeyDown = (e) => {
    const step = e.shiftKey ? 5 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) {
      e.preventDefault();
      if (!placed) { const c = visibleCentre(); place(c.x_pct, c.y_pct); return; }
      place(placed.x_pct + moves[e.key][0], placed.y_pct + moves[e.key][1]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const c = visibleCentre();
      place(c.x_pct, c.y_pct);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault(); zoomBy(1.25);
    } else if (e.key === '-') {
      e.preventDefault(); zoomBy(0.8);
    }
  };

  const zoomPct = Math.round((view.zoom / (fitZoom || 1)) * 100);
  const tradeInfo = resolveTradeInfo({ trade });

  return (
    <div className={`sheet-picker${expanded ? ' is-expanded' : ''}`}>
      <div
        ref={containerRef}
        className={`sheet-picker__viewport${dragging && drag.current?.moved ? ' is-dragging' : ''}${placed ? ' has-pin' : ''}`}
        role="application"
        tabIndex={0}
        aria-label={label}
        aria-describedby="sheet-picker-keys"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <div
          className={`sheet-picker__sheet${smooth && !dragging ? ' is-smooth' : ''}`}
          style={{
            width: sheetW,
            height: sheetH,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
          }}
        >
          {imageUrl && !imgFailed ? (
            <img src={imageUrl} alt="" draggable={false} onError={() => setImgFailed(true)} />
          ) : (
            <canvas ref={canvasRef} aria-hidden="true" />
          )}
        </div>

        {/* The sheet's other items, as plain markers for orientation: no text, not focusable */}
        <div className="sheet-picker__others" aria-hidden="true">
          {pins.map((p) => (
            <span
              key={p.id}
              className={`sheet-picker__other${isPinClosed(p) ? ' is-closed' : ''}`}
              style={{
                left: view.x + ((p.x_pct ?? p.xPct ?? 50) / 100) * sheetW * view.zoom,
                top: view.y + ((p.y_pct ?? p.yPct ?? 50) / 100) * sheetH * view.zoom,
                '--pin-color': resolveTradeInfo(p).color,
              }}
            />
          ))}
        </div>

        {placed && (
          <div
            className="sheet-picker__pin"
            aria-hidden="true"
            style={{
              left: view.x + (placed.x_pct / 100) * sheetW * view.zoom,
              top: view.y + (placed.y_pct / 100) * sheetH * view.zoom,
              '--pin-color': tradeInfo.color,
            }}
          >
            <span className="sheet-picker__pin-head">{tradeInfo.code}</span>
            <span className="sheet-picker__pin-stem" />
          </div>
        )}

        {pdfState === 'loading' && <div className="sheet-picker__loading">Loading drawing…</div>}

        <div className="sheet-picker__hud" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom out" title="Zoom out"><ZoomOut size={16} aria-hidden="true" /></button>
          <span className="sheet-picker__zoom" aria-live="off">{zoomPct}%</span>
          <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in"><ZoomIn size={16} aria-hidden="true" /></button>
          <button type="button" onClick={() => fit({ animate: true })} aria-label="Fit drawing" title="Fit drawing"><Scan size={16} aria-hidden="true" /></button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={expanded ? 'Exit full screen' : 'Full screen'}
              title={expanded ? 'Exit full screen' : 'Full screen'}
              aria-pressed={expanded}
            >
              {expanded ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>
      <p id="sheet-picker-keys" className="sr-only">
        Arrow keys move the pin, Shift with an arrow moves it further. Enter places it in the middle of the view. Plus and minus zoom.
      </p>
    </div>
  );
}
