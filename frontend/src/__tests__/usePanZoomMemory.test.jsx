import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import usePanZoom from '../hooks/usePanZoom';

let latest = null;
function Harness({ sheet, rememberAs = 'test-view' }) {
  latest = usePanZoom({ contentWidth: 1000, contentHeight: 500, fitKey: sheet, rememberAs });
  return <div ref={latest.containerRef} />;
}

let size = { width: 800, height: 600 };

describe('usePanZoom remembers each drawing\u2019s view', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    size = { width: 800, height: 600 };
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.width);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size.height);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const settle = () => act(() => { vi.advanceTimersByTime(400); });

  it('restores the zoom you left a sheet at', () => {
    const { rerender } = render(<Harness sheet="A" />);
    const fitted = latest.view;
    act(() => latest.zoomBy(2));
    settle();
    const zoomedA = latest.view;
    expect(zoomedA.zoom).toBeCloseTo(fitted.zoom * 2);

    rerender(<Harness sheet="B" />);
    settle();
    expect(latest.view.zoom).toBeCloseTo(fitted.zoom);

    rerender(<Harness sheet="A" />);
    expect(latest.view).toEqual(zoomedA);
  });

  it('never stores one sheet\u2019s view under another', () => {
    const { rerender } = render(<Harness sheet="A" />);
    act(() => latest.zoomBy(3));
    rerender(<Harness sheet="B" />); // switch before the save timer fires
    settle();
    const savedB = JSON.parse(sessionStorage.getItem('test-view:B'));
    expect(savedB.zoom).toBeCloseTo(latest.fitZoom);
  });

  it('refits when the screen size has changed a lot since', () => {
    const { unmount } = render(<Harness sheet="A" />);
    act(() => latest.zoomBy(2));
    settle();
    unmount();

    size = { width: 400, height: 800 }; // a rotated tablet
    render(<Harness sheet="A" />);
    expect(latest.view.zoom).toBeCloseTo(latest.fitZoom);
  });

  it('does nothing without rememberAs', () => {
    const { rerender } = render(<Harness sheet="A" rememberAs={null} />);
    act(() => latest.zoomBy(2));
    settle();
    rerender(<Harness sheet="B" rememberAs={null} />);
    rerender(<Harness sheet="A" rememberAs={null} />);
    expect(latest.view.zoom).toBeCloseTo(latest.fitZoom);
    expect(sessionStorage.length).toBe(0);
  });
});
