/**
 * Helpers for the Recent activity feed: relative times, sentence case and
 * splitting account (admin) events from field events.
 */

/** Parse an ISO string, epoch number or Date. Returns null when unknown. */
export function parseWhen(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Just now", "10 min ago", "3 h ago", "Yesterday", "4 days ago", or a date. */
export function relativeTime(value, now = new Date()) {
  const d = parseWhen(value);
  if (!d) return '';
  const sec = Math.round((now.getTime() - d.getTime()) / 1000);
  if (sec < 45) return 'Just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} h ago`;
  const day = Math.round(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 7) return `${day} days ago`;
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** Full date and time, for hover / long-press. */
export function exactTime(value) {
  const d = parseWhen(value);
  if (!d) return '';
  return d.toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

const KEEP_UPPER = /^[A-Z0-9]{2,5}$/; // GC, PDF, HVAC, A101

/**
 * "PHOTO_UPLOADED" → "Photo uploaded"; "Pin Status Changed" → "Pin status changed".
 * Acronyms (GC, PDF) and proper nouns that are not plain Title-case words stay.
 */
export function sentenceCase(raw = '') {
  let s = String(raw || '').trim();
  if (!s) return 'Field update';
  if (s === s.toUpperCase() && /[A-Z]/.test(s) && (/[_\s]/.test(s) || !KEEP_UPPER.test(s))) {
    s = s.toLowerCase().replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  const words = s.replace(/_/g, ' ').split(/(\s+)/);
  let seenWord = false;
  return words
    .map((w) => {
      if (!w.trim()) return w;
      if (!seenWord) {
        seenWord = true;
        return KEEP_UPPER.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1);
      }
      return /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w;
    })
    .join('');
}

const ACCOUNT_WORDS = /\b(suspend|reactivat|deactivat|provision|invit|sign[- ]?up|registration|account|role changed|access (approved|rejected|request)|user (approved|rejected|created|deleted)|member)/i;

/** Account and admin events (suspend, reactivate, invite…) vs. field work. */
export function isAccountEvent(log) {
  if (!log) return false;
  if (String(log.category || '').toLowerCase() === 'team') return true;
  return ACCOUNT_WORDS.test(`${log.action || ''} ${log.details || ''}`);
}
