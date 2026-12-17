import { describe, it, expect } from 'vitest';
import { zoomAbout } from '../hooks/usePinchZoom';

describe('zoomAbout', () => {
  const fit = { scale: 1, x: 0, y: 0 };
  it('keeps the point under the fingers still while zooming', () => {
    const v = zoomAbout(fit, 2, 100, 50);
    expect(v.scale).toBe(2);
    // image point under (100, 50) before: (100 - 0) / 1 = 100; after: (100 - v.x) / 2 must still be 100
    expect((100 - v.x) / v.scale).toBeCloseTo(100);
    expect((50 - v.y) / v.scale).toBeCloseTo(50);
  });
  it('clamps to the limits and re-centres at fit', () => {
    expect(zoomAbout(fit, 100, 0, 0, 1, 6).scale).toBe(6);
    expect(zoomAbout({ scale: 3, x: 40, y: -20 }, 0.1, 10, 10)).toEqual({ scale: 1, x: 0, y: 0 });
  });
});
