import React, { useMemo, useRef } from 'react';
import {
  clusterPoints,
  isPinClosed,
  isPinCritical,
  pinLabel,
  pinNumber,
  sheetToScreen,
} from '../../utils/pinClusters';
import './PinLayer.css';

/**
 * Screen-space pin overlay for the blueprint viewer.
 *
 * Pins are positioned from the sheet transform but not scaled by it, so a pin is
 * the same size (32px head, 44px tap target) at every zoom. Pins that would sit
 * within 36px of each other are drawn as one numbered group; tapping a group
 * zooms in on it.
 */
export default function PinLayer({
  pins,
  sheetW,
  sheetH,
  zoom,
  pan,
  selectedPinId,
  onSelectPin,
  onZoomToGroup,
  getTrade,
}) {
  const pinRefs = useRef(new Map());

  // Pins seen on first render are not animated; pins that appear later "drop in".
  const knownIdsRef = useRef(null);
  if (knownIdsRef.current === null) knownIdsRef.current = new Set(pins.map((p) => p.id));
  const newIds = new Set();
  for (const p of pins) {
    if (!knownIdsRef.current.has(p.id)) {
      newIds.add(p.id);
      knownIdsRef.current.add(p.id);
    }
  }
  const newIdsRef = useRef(new Set());
  newIds.forEach((id) => newIdsRef.current.add(id));

  const ordered = useMemo(
    () => [...pins].sort((a, b) => Number(pinNumber(a)) - Number(pinNumber(b)) || String(a.id).localeCompare(String(b.id))),
    [pins],
  );

  const view = { sheetW, sheetH, zoom, pan };
  const points = ordered.map((pin) => ({
    id: pin.id,
    pin,
    ...sheetToScreen(pin.x_pct ?? pin.xPct ?? 50, pin.y_pct ?? pin.yPct ?? 50, view),
  }));

  // The selected pin is never hidden inside a group.
  const selectedPoint = points.find((p) => p.id === selectedPinId);
  const groups = clusterPoints(points.filter((p) => p.id !== selectedPinId));
  if (selectedPoint) groups.push({ id: `cluster-${selectedPoint.id}`, x: selectedPoint.x, y: selectedPoint.y, members: [selectedPoint] });

  const focusPin = (index) => {
    const target = ordered[(index + ordered.length) % ordered.length];
    const el = target && pinRefs.current.get(target.id);
    if (el) el.focus();
  };

  const onPinKeyDown = (e, pin) => {
    const index = ordered.findIndex((p) => p.id === pin.id);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusPin(index + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusPin(index - 1);
    }
  };

  return (
    <div className="pin-layer" aria-label={`${pins.length} punch items on this sheet`} role="group">
      {groups.map((group) => {
        if (group.members.length > 1) {
          const numbers = group.members.map((m) => pinNumber(m.pin)).join(', ');
          const hasCritical = group.members.some((m) => isPinCritical(m.pin));
          return (
            <button
              key={group.id}
              type="button"
              className={`sheet-pin sheet-pin--group${hasCritical ? ' is-critical' : ''}`}
              style={{ left: group.x, top: group.y }}
              aria-label={`${group.members.length} items here (${numbers}). Zoom in to separate them.`}
              title={`Items ${numbers}`}
              onClick={(e) => {
                e.stopPropagation();
                onZoomToGroup(group.x, group.y);
              }}
            >
              <span className="sheet-pin__head type-condensed">{group.members.length}</span>
            </button>
          );
        }

        const { pin } = group.members[0];
        const trade = getTrade(pin) || {};
        const isSelected = pin.id === selectedPinId;
        const classes = [
          'sheet-pin',
          isSelected && 'is-selected',
          isPinClosed(pin) && 'is-closed',
          isPinCritical(pin) && 'is-critical',
          newIdsRef.current.has(pin.id) && 'is-new',
        ].filter(Boolean).join(' ');

        return (
          <button
            key={pin.id}
            ref={(el) => {
              if (el) pinRefs.current.set(pin.id, el);
              else pinRefs.current.delete(pin.id);
            }}
            type="button"
            className={classes}
            style={{ left: group.x, top: group.y, '--pin-trade': trade.color || 'var(--graphite-45)' }}
            aria-pressed={isSelected}
            title={`#${pinNumber(pin)} ${pin.title || ''}`.trim()}
            onClick={(e) => {
              e.stopPropagation();
              onSelectPin(pin);
            }}
            onKeyDown={(e) => onPinKeyDown(e, pin)}
            onAnimationEnd={() => newIdsRef.current.delete(pin.id)}
          >
            {/* Number and trade code are shorthand; the full description is the name */}
            <span className="sheet-pin__head type-condensed" aria-hidden="true">{pinNumber(pin)}</span>
            {trade.code && <span className="sheet-pin__trade type-condensed" aria-hidden="true">{trade.code}</span>}
            <span className="sr-only">{pinLabel(pin, trade.name)}</span>
          </button>
        );
      })}
    </div>
  );
}
