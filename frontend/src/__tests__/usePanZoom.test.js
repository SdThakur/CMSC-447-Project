import { describe, it, expect } from 'vitest';
import {
  wheelZoomFactor,
  fitView,
  zoomLimits,
  clampView,
  zoomAt,
  pointToContentPct,
  MIN_VISIBLE_PX,
} from '../hooks/usePanZoom';

const container = { containerWidth: 1000, containerHeight: 600 };
const content = { contentWidth: 1400, contentHeight: 900 };

describe('usePanZoom math', () => {
  it('fits the drawing inside the container, centred', () => {
    const v = fitView({ ...container, ...content });
    expect(v.zoom).toBeCloseTo(Math.min(1000 / 1400, 600 / 900));
    expect(v.x + (1400 * v.zoom) / 2).toBeCloseTo(500);
    expect(v.y + (900 * v.zoom) / 2).toBeCloseTo(300);
  });

  it('a trackpad burst of 60 small wheel events zooms less than 2x', () => {
    const fit = fitView({ ...container, ...content });
    const limits = zoomLimits(fit.zoom);
    let v = fit;
    for (let i = 0; i < 60; i += 1) {
      v = zoomAt(v, wheelZoomFactor({ deltaY: -4 }), { x: 500, y: 300 }, limits);
    }
    expect(v.zoom / fit.zoom).toBeLessThan(2);
    expect(v.zoom / fit.zoom).toBeGreaterThan(1);
  });

  it('caps a single huge wheel event', () => {
    expect(wheelZoomFactor({ deltaY: -5000 })).toBe(1.25);
    expect(wheelZoomFactor({ deltaY: 5000 })).toBe(0.8);
    // Line mode counts as 16px per line
    expect(wheelZoomFactor({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(Math.exp(48 * 0.0015));
  });

  it('keeps zoom within limits', () => {
    const limits = zoomLimits(0.5);
    let v = { zoom: 0.5, x: 0, y: 0 };
    for (let i = 0; i < 100; i += 1) v = zoomAt(v, 1.25, { x: 0, y: 0 }, limits);
    expect(v.zoom).toBe(limits.max);
    for (let i = 0; i < 100; i += 1) v = zoomAt(v, 0.8, { x: 0, y: 0 }, limits);
    expect(v.zoom).toBe(limits.min);
  });

  it('zooming in then out around the same point returns to the same view', () => {
    const limits = zoomLimits(1);
    const start = { zoom: 1, x: 37, y: -12 };
    const p = { x: 420, y: 260 };
    const back = zoomAt(zoomAt(start, 1.25, p, limits), 0.8, p, limits);
    expect(back.zoom).toBeCloseTo(1);
    expect(back.x).toBeCloseTo(37);
    expect(back.y).toBeCloseTo(-12);
  });

  it('keeps part of the drawing on screen however far it is dragged', () => {
    const g = { ...container, ...content, limits: zoomLimits(0.6) };
    const far = clampView({ zoom: 0.6, x: -99999, y: 99999 }, g);
    expect(far.x + 1400 * 0.6).toBeGreaterThanOrEqual(MIN_VISIBLE_PX);
    expect(far.y).toBeLessThanOrEqual(600 - MIN_VISIBLE_PX);
  });

  it('turns a point into a percentage of the drawing, null off the drawing', () => {
    const v = { zoom: 0.5, x: 100, y: 50 };
    expect(pointToContentPct({ x: 100 + 350, y: 50 + 225 }, v, 1400, 900)).toEqual({ x_pct: 50, y_pct: 50 });
    expect(pointToContentPct({ x: 90, y: 60 }, v, 1400, 900)).toBeNull();
    expect(pointToContentPct({ x: 90, y: 60 }, v, 1400, 900, { clamp: true })).toEqual({ x_pct: 0, y_pct: 2.2 });
  });

  it('gives the same percentage for the same spot at any zoom or pan', () => {
    // The spot 30% across, 70% down the drawing, seen through two different views
    const spot = (v) => ({ x: v.x + 0.3 * 1400 * v.zoom, y: v.y + 0.7 * 900 * v.zoom });
    const a = { zoom: 0.2, x: 10, y: 5 };
    const b = { zoom: 2.5, x: -800, y: -1200 };
    expect(pointToContentPct(spot(a), a, 1400, 900)).toEqual({ x_pct: 30, y_pct: 70 });
    expect(pointToContentPct(spot(b), b, 1400, 900)).toEqual({ x_pct: 30, y_pct: 70 });
  });
});
