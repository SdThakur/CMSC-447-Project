import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

/**
 * Pan and zoom for a drawing shown inside a fixed box: the blueprint viewer and
 * the location picker both use this, so they behave the same.
 *
 * The drawing ("content", contentWidth x contentHeight in its own units) is drawn
 * with `transform: translate(x, y) scale(zoom)` and `transform-origin: 0 0` inside
 * the container. The view is one value, { zoom, x, y }, changed only through
 * pure functions, so zoom and pan can never drift apart.
 *
 * Wheel zoom is proportional to how far the wheel or trackpad moved, so a burst
 * of small trackpad events (and the momentum after the fingers lift) adds up to
 * a small change instead of running away. Wheel events are collected and applied
 * once per animation frame. The listener is attached natively with
 * { passive: false }, so the page never scrolls while the drawing zooms.
 */

const DEFAULT_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

/** Smallest part of the drawing, in pixels, that always stays on screen. */
export const MIN_VISIBLE_PX = 80;

/** How much one wheel event zooms. Proportional to its size, capped per event. */
export function wheelZoomFactor({ deltaY = 0, deltaMode = 0, ctrlKey = false }, pageHeight = 800) {
  // deltaMode 1 = lines, 2 = pages: convert to pixels like a mouse in pixel mode
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * pageHeight : deltaY;
  // A trackpad pinch arrives as a ctrl+wheel with small deltas: zoom it faster
  const rate = ctrlKey ? 0.01 : 0.0015;
  const factor = Math.exp(-px * rate);
  return Math.min(Math.max(factor, 0.8), 1.25);
}

/** The view that fits the whole drawing inside the container, minus insets. */
export function fitView({ containerWidth, containerHeight, contentWidth, contentHeight, insets = DEFAULT_INSETS, maxFitScale = 1.2 }) {
  const availW = Math.max(containerWidth - insets.left - insets.right, 40);
  const availH = Math.max(containerHeight - insets.top - insets.bottom, 40);
  const zoom = Math.min(availW / contentWidth, availH / contentHeight, maxFitScale);
  return {
    zoom,
    x: insets.left + (availW - contentWidth * zoom) / 2,
    y: insets.top + (availH - contentHeight * zoom) / 2,
  };
}

/** Zoom limits relative to the fitted scale: half of "fit" out, 8x in (at least 4x). */
export function zoomLimits(fitZoom) {
  const fit = fitZoom > 0 ? fitZoom : 1;
  return { min: fit * 0.5, max: Math.max(fit * 8, 4) };
}

/** Keep the zoom within limits and at least MIN_VISIBLE_PX of the drawing on screen. */
export function clampView(view, { containerWidth, containerHeight, contentWidth, contentHeight, limits }) {
  const zoom = Math.min(Math.max(view.zoom, limits.min), limits.max);
  const w = contentWidth * zoom;
  const h = contentHeight * zoom;
  const mx = Math.min(MIN_VISIBLE_PX, w, containerWidth);
  const my = Math.min(MIN_VISIBLE_PX, h, containerHeight);
  const x = Math.min(Math.max(view.x, mx - w), containerWidth - mx);
  const y = Math.min(Math.max(view.y, my - h), containerHeight - my);
  return { zoom, x, y };
}

/**
 * Zoom by `factor` keeping the content under `point` (container pixels) still.
 * Pure: the same input always gives the same output.
 */
export function zoomAt(view, factor, point, limits) {
  const zoom = Math.min(Math.max(view.zoom * factor, limits.min), limits.max);
  const ratio = zoom / view.zoom;
  return {
    zoom,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  };
}

/**
 * A container point as a percentage of the drawing, or null when the point is off
 * the drawing. With { clamp: true } a point off the drawing is pulled to its edge.
 */
export function pointToContentPct(point, view, contentWidth, contentHeight, { clamp = false } = {}) {
  const xPct = (((point.x - view.x) / view.zoom) / contentWidth) * 100;
  const yPct = (((point.y - view.y) / view.zoom) / contentHeight) * 100;
  const inside = xPct >= 0 && xPct <= 100 && yPct >= 0 && yPct <= 100;
  if (!inside && !clamp) return null;
  const round = (v) => Math.round(Math.min(Math.max(v, 0), 100) * 10) / 10;
  return { x_pct: round(xPct), y_pct: round(yPct) };
}

export default function usePanZoom({
  contentWidth,
  contentHeight,
  fitKey,
  insets = DEFAULT_INSETS,
  maxFitScale = 1.2,
  ignoreWheelSelector = null,
  enabled = true,
  // When set, each drawing's last view (keyed by fitKey) is kept for this
  // browser session and restored instead of refitting
  rememberAs = null,
}) {
  // A callback ref that also has .current, so the effects below re-run when the
  // container mounts later (both screens render it only once a sheet exists).
  const [node, setNode] = useState(null);
  const containerRef = useMemo(() => {
    const ref = (el) => {
      ref.current = el;
      setNode(el);
    };
    ref.current = null;
    return ref;
  }, []);
  const [view, setRawView] = useState({ zoom: 1, x: 0, y: 0 });
  // Smooth transitions only for button and keyboard zoom, never during gestures
  const [smooth, setSmooth] = useState(false);
  const smoothTimer = useRef(null);

  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef({ width: 0, height: 0 });
  const fitZoomRef = useRef(1);
  const insetsRef = useRef(insets);
  insetsRef.current = insets;
  const contentRef = useRef({ contentWidth, contentHeight, maxFitScale });
  contentRef.current = { contentWidth, contentHeight, maxFitScale };

  const geometry = useCallback(() => ({
    containerWidth: sizeRef.current.width,
    containerHeight: sizeRef.current.height,
    contentWidth: contentRef.current.contentWidth,
    contentHeight: contentRef.current.contentHeight,
    limits: zoomLimits(fitZoomRef.current),
  }), []);

  /** Set the view (object or updater); the result is always kept within limits. */
  const setView = useCallback((next) => {
    setRawView((prev) => {
      const candidate = typeof next === 'function' ? next(prev) : next;
      const g = geometry();
      if (!g.containerWidth || !g.containerHeight) return candidate;
      return clampView(candidate, g);
    });
  }, [geometry]);

  const markSmooth = useCallback((on) => {
    clearTimeout(smoothTimer.current);
    setSmooth(on);
    if (on) smoothTimer.current = setTimeout(() => setSmooth(false), 180);
  }, []);
  useEffect(() => () => clearTimeout(smoothTimer.current), []);

  const fit = useCallback(({ animate = false } = {}) => {
    const { width, height } = sizeRef.current;
    if (!width || !height) return;
    const next = fitView({
      containerWidth: width,
      containerHeight: height,
      contentWidth: contentRef.current.contentWidth,
      contentHeight: contentRef.current.contentHeight,
      insets: insetsRef.current,
      maxFitScale: contentRef.current.maxFitScale,
    });
    fitZoomRef.current = next.zoom;
    markSmooth(animate);
    setRawView(next);
  }, [markSmooth]);

  // Saved views: restored only if the screen is about the same size as when the
  // view was saved, so a rotated tablet refits instead of showing a corner.
  const rememberRef = useRef({ prefix: rememberAs, key: fitKey });
  rememberRef.current = { prefix: rememberAs, key: fitKey };
  const savedViewFor = useCallback((key) => {
    const { prefix } = rememberRef.current;
    if (!prefix || key == null) return null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(`${prefix}:${key}`) || 'null');
      if (!saved || ![saved.zoom, saved.x, saved.y, saved.w, saved.h].every(Number.isFinite)) return null;
      const { width, height } = sizeRef.current;
      const similar = (a, b) => Math.abs(a - b) / Math.max(b, 1) <= 0.2;
      return similar(width, saved.w) && similar(height, saved.h) ? { zoom: saved.zoom, x: saved.x, y: saved.y } : null;
    } catch {
      return null;
    }
  }, []);
  const viewKeyRef = useRef(fitKey);
  const fitOrRestore = useCallback(() => {
    fit();
    viewKeyRef.current = rememberRef.current.key;
    const saved = savedViewFor(viewKeyRef.current);
    if (saved) setView(saved);
  }, [fit, savedViewFor, setView]);

  useEffect(() => {
    if (!rememberAs) return undefined;
    // Save the settled view only: a change of drawing re-runs this before the
    // timer fires, so one sheet's view is never stored under another
    const timer = setTimeout(() => {
      const { width: w, height: h } = sizeRef.current;
      if (!w || !h || viewKeyRef.current == null) return;
      try {
        sessionStorage.setItem(`${rememberAs}:${viewKeyRef.current}`, JSON.stringify({ ...view, w, h }));
      } catch { /* storage full or blocked: not worth failing over */ }
    }, 300);
    return () => clearTimeout(timer);
  }, [view, rememberAs]);

  /** Container-relative point for a client (viewport) point; the centre when omitted. */
  const toContainerPoint = useCallback((clientX, clientY) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    if (clientX == null || clientY == null) return { x: rect.width / 2, y: rect.height / 2 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  /** Zoom by a factor around a client point (buttons and keys: around the centre). */
  const zoomBy = useCallback((factor, clientX = null, clientY = null) => {
    const point = toContainerPoint(clientX, clientY);
    markSmooth(clientX == null);
    setView((prev) => zoomAt(prev, factor, point, geometry().limits));
  }, [toContainerPoint, markSmooth, setView, geometry]);

  /** Move the drawing so its top-left corner is at (x, y) container pixels. */
  const panTo = useCallback((x, y) => {
    markSmooth(false);
    setView((prev) => ({ ...prev, x, y }));
  }, [markSmooth, setView]);

  /** A client point as a percentage of the drawing (see pointToContentPct). */
  const clientToContentPct = useCallback((clientX, clientY, options) => {
    const point = toContainerPoint(clientX, clientY);
    const { contentWidth: w, contentHeight: h } = contentRef.current;
    return pointToContentPct(point, viewRef.current, w, h, options);
  }, [toContainerPoint]);

  // Measure the container. Fit once it has a size; afterwards a resize only
  // re-applies the limits, so zooming in survives a window resize.
  useLayoutEffect(() => {
    const el = node;
    if (!el) {
      sizeRef.current = { width: 0, height: 0 };
      return undefined;
    }
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = el;
      const hadSize = sizeRef.current.width > 0 && sizeRef.current.height > 0;
      sizeRef.current = { width, height };
      if (!width || !height) return;
      if (!hadSize) fitOrRestore();
      else setView((prev) => prev);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [node, fitOrRestore, setView]);

  // Refit only when a different drawing is shown (fitKey, usually the sheet id),
  // never because the same sheet arrived again as a new object.
  useLayoutEffect(() => {
    fitOrRestore();
  }, [fitKey, contentWidth, contentHeight, fitOrRestore]);

  // Wheel zoom: native, non-passive, batched per animation frame.
  const ignoreRef = useRef(ignoreWheelSelector);
  ignoreRef.current = ignoreWheelSelector;
  useEffect(() => {
    const el = node;
    if (!el || !enabled) return undefined;
    let frame = 0;
    let pendingFactor = 1;
    let pendingPoint = null;

    const flush = () => {
      frame = 0;
      const factor = pendingFactor;
      const point = pendingPoint;
      pendingFactor = 1;
      if (!point || factor === 1) return;
      setView((prev) => zoomAt(prev, factor, point, geometry().limits));
    };

    const onWheel = (e) => {
      if (ignoreRef.current && e.target?.closest?.(ignoreRef.current)) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      pendingPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      pendingFactor *= wheelZoomFactor(e, rect.height);
      // Never more than one frame's worth of zoom at once
      pendingFactor = Math.min(Math.max(pendingFactor, 0.6), 1.6);
      if (!frame) {
        setSmooth(false);
        frame = requestAnimationFrame(flush);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [node, enabled, setView, geometry]);

  return {
    containerRef,
    view,
    smooth,
    limits: zoomLimits(fitZoomRef.current),
    fitZoom: fitZoomRef.current,
    setView,
    zoomBy,
    panTo,
    fit,
    clientToContentPct,
  };
}
