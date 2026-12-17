import { useCallback, useEffect, useRef, useState } from 'react';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Zoom a view about a point. Points are relative to the viewport centre,
 * matching `transform: translate(x, y) scale(s)` with a centred origin.
 * Back at the minimum scale the view re-centres.
 */
export function zoomAbout(view, factor, px = 0, py = 0, min = 1, max = 6) {
  const scale = clamp(view.scale * factor, min, max);
  if (scale <= min + 1e-6) return { scale: min, x: 0, y: 0 };
  const k = scale / view.scale;
  return { scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

const RESET = { scale: 1, x: 0, y: 0 };

/**
 * Pinch, drag, wheel and double-tap zoom for an image viewport.
 * Spread `bind` on the viewport element and `style` on the zoomed child.
 */
export function usePinchZoom({ min = 1, max = 6 } = {}) {
  const [view, setView] = useState(RESET);
  const viewRef = useRef(view);
  viewRef.current = view;
  const ref = useRef(null);
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });

  const toLocal = useCallback((clientX, clientY) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) };
  }, []);

  const startGesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture.current = {
        kind: 'pinch',
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        view: viewRef.current,
      };
    } else if (pts.length === 1) {
      gesture.current = { kind: 'pan', from: pts[0], view: viewRef.current };
    } else {
      gesture.current = null;
    }
  };

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, toLocal(e.clientX, e.clientY));
    startGesture();
  };

  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, toLocal(e.clientX, e.clientY));
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.kind === 'pinch' && pts.length >= 2) {
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAbout(g.view, dist / g.dist, g.mid.x, g.mid.y, min, max);
      setView(zoomed.scale === min ? zoomed : { ...zoomed, x: zoomed.x + (mid.x - g.mid.x), y: zoomed.y + (mid.y - g.mid.y) });
    } else if (g.kind === 'pan' && g.view.scale > min) {
      const p = pts[0];
      setView({ ...g.view, x: g.view.x + (p.x - g.from.x), y: g.view.y + (p.y - g.from.y) });
    }
  };

  const onPointerUp = (e) => {
    const p = pointers.current.get(e.pointerId);
    const wasPan = gesture.current?.kind === 'pan';
    pointers.current.delete(e.pointerId);
    // Double-tap / double-click toggles between fit and 2.5x at the tap point
    if (p && wasPan && pointers.current.size === 0) {
      const now = Date.now();
      const moved = gesture.current && Math.hypot(p.x - gesture.current.from.x, p.y - gesture.current.from.y) > 8;
      if (!moved && now - lastTap.current.t < 300 && Math.hypot(p.x - lastTap.current.x, p.y - lastTap.current.y) < 24) {
        const v = viewRef.current;
        setView(v.scale > min ? RESET : zoomAbout(v, 2.5, p.x, p.y, min, max));
        lastTap.current = { t: 0, x: 0, y: 0 };
      } else if (!moved) {
        lastTap.current = { t: now, x: p.x, y: p.y };
      }
    }
    startGesture();
  };

  // Wheel needs a non-passive listener so the page does not scroll
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const p = toLocal(e.clientX, e.clientY);
      setView((v) => zoomAbout(v, e.deltaY < 0 ? 1.2 : 1 / 1.2, p.x, p.y, min, max));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [toLocal, min, max]);

  const zoomBy = useCallback((factor) => setView((v) => zoomAbout(v, factor, 0, 0, min, max)), [min, max]);
  const reset = useCallback(() => setView(RESET), []);

  return {
    view,
    zoomBy,
    reset,
    bind: {
      ref,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      style: { touchAction: 'none', cursor: view.scale > min ? 'grab' : 'zoom-in' },
    },
    style: { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, transformOrigin: 'center center' },
  };
}
