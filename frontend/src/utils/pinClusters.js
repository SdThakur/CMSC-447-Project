/**
 * Pin geometry for the blueprint viewer.
 *
 * Pins are stored as percentages of the sheet (x_pct / y_pct, 0–100). The viewer
 * draws the sheet at `zoom` with its top-left corner at `pan`, but draws pins in
 * screen space so they stay the same size at every zoom level.
 */

export const PIN_HIT_SIZE = 44;   // tap target, px (WCAG 2.5.5)
export const CLUSTER_RADIUS = 36; // pins closer than this on screen would overlap, so they are grouped, px

/** Sheet percentage → screen pixel position inside the viewer container. */
export function sheetToScreen(xPct, yPct, { sheetW, sheetH, zoom, pan }) {
  return {
    x: pan.x + (Number(xPct) / 100) * sheetW * zoom,
    y: pan.y + (Number(yPct) / 100) * sheetH * zoom,
  };
}

/**
 * Greedy screen-space clustering. Each point joins the first cluster whose centre
 * is within `radius`; the centre is the running mean of its members. Points are
 * processed in input order, so pass them sorted for stable results.
 *
 * @param {{id: string, x: number, y: number}[]} points
 * @returns {{id: string, x: number, y: number, members: object[]}[]}
 */
export function clusterPoints(points, radius = CLUSTER_RADIUS) {
  const clusters = [];
  const r2 = radius * radius;
  for (const p of points) {
    let target = null;
    for (const c of clusters) {
      const dx = c.x - p.x;
      const dy = c.y - p.y;
      if (dx * dx + dy * dy < r2) {
        target = c;
        break;
      }
    }
    if (target) {
      target.members.push(p);
      const n = target.members.length;
      target.x += (p.x - target.x) / n;
      target.y += (p.y - target.y) / n;
    } else {
      clusters.push({ id: `cluster-${p.id}`, x: p.x, y: p.y, members: [p] });
    }
  }
  return clusters;
}

const CLOSED = new Set(['resolved', 'closed', 'approved', 'verified']);

export function isPinClosed(pin) {
  return CLOSED.has(String(pin?.status || '').toLowerCase());
}

export function isPinCritical(pin) {
  return String(pin?.priority || '').toLowerCase() === 'critical' && !isPinClosed(pin);
}

export function pinNumber(pin) {
  if (pin?.item_number != null) return String(pin.item_number);
  if (pin?.number != null) return String(pin.number);
  return pin?.id ? String(pin.id).slice(-3) : '';
}

/** "Item 103, Architectural, High priority, Open" */
export function pinLabel(pin, tradeName) {
  const parts = [`Item ${pinNumber(pin)}`];
  if (pin?.title) parts.push(pin.title);
  if (tradeName) parts.push(tradeName);
  if (pin?.priority) parts.push(`${pin.priority} priority`);
  if (pin?.status) parts.push(pin.status);
  return parts.join(', ');
}
