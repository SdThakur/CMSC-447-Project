/**
 * Screen-reader announcements (DESIGN_PLAN D6).
 *
 * Screen readers only speak a live region when its text changes, and many
 * ignore a region that appears already holding its message. So two empty
 * regions live in <body> for the whole session, and messages are written into
 * them after a short delay.
 */
let regions = null;

function ensureRegions() {
  if (regions || typeof document === 'undefined' || !document.body) return regions;
  const make = (politeness) => {
    const el = document.createElement('div');
    el.className = 'sr-only';
    el.setAttribute('aria-live', politeness);
    el.setAttribute('aria-atomic', 'true');
    el.setAttribute('role', politeness === 'assertive' ? 'alert' : 'status');
    el.dataset.announcer = politeness;
    document.body.appendChild(el);
    return el;
  };
  regions = { polite: make('polite'), assertive: make('assertive') };
  return regions;
}

/** Create the (empty) regions early, so the first message is not missed. */
export function initAnnouncer() {
  ensureRegions();
}

/** Speak `message`. Use `assertive` only for errors that need attention now. */
export function announce(message, { assertive = false } = {}) {
  const r = ensureRegions();
  const text = String(message || '').trim();
  if (!r || !text) return;
  const el = assertive ? r.assertive : r.polite;
  el.textContent = '';
  setTimeout(() => {
    el.textContent = text;
  }, 60);
}
