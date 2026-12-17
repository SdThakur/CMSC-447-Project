import { describe, it, expect } from 'vitest';
import { clusterPoints, sheetToScreen, isPinClosed, isPinCritical, pinLabel } from '../utils/pinClusters';

describe('sheetToScreen', () => {
  it('maps sheet percentages through zoom and pan', () => {
    const view = { sheetW: 1000, sheetH: 500, zoom: 2, pan: { x: 10, y: 20 } };
    expect(sheetToScreen(50, 50, view)).toEqual({ x: 10 + 1000, y: 20 + 500 });
    expect(sheetToScreen(0, 0, view)).toEqual({ x: 10, y: 20 });
  });
});

describe('clusterPoints', () => {
  it('groups points closer than the radius and keeps distant ones apart', () => {
    const groups = clusterPoints([
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
      { id: 'c', x: 200, y: 200 },
    ], 28);
    expect(groups).toHaveLength(2);
    expect(groups[0].members.map((m) => m.id)).toEqual(['a', 'b']);
    expect(groups[0].x).toBe(5);
    expect(groups[1].members.map((m) => m.id)).toEqual(['c']);
  });

  it('separates the same pins once zoomed in far enough', () => {
    const pts = (zoom) => [
      { id: 'a', ...sheetToScreen(10, 10, { sheetW: 1000, sheetH: 1000, zoom, pan: { x: 0, y: 0 } }) },
      { id: 'b', ...sheetToScreen(11, 10, { sheetW: 1000, sheetH: 1000, zoom, pan: { x: 0, y: 0 } }) },
    ];
    expect(clusterPoints(pts(1))).toHaveLength(1);  // 10px apart
    expect(clusterPoints(pts(4))).toHaveLength(2);  // 40px apart
  });
});

describe('pin state helpers', () => {
  it('treats resolved pins as closed and never critical', () => {
    expect(isPinClosed({ status: 'Resolved' })).toBe(true);
    expect(isPinCritical({ status: 'Resolved', priority: 'Critical' })).toBe(false);
    expect(isPinCritical({ status: 'Open', priority: 'Critical' })).toBe(true);
  });

  it('builds a spoken label', () => {
    expect(pinLabel({ item_number: 7, title: 'Cracked tile', priority: 'High', status: 'Open' }, 'Flooring'))
      .toBe('Item 7, Cracked tile, Flooring, High priority, Open');
  });
});
