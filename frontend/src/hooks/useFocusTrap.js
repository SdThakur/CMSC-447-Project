import { useEffect, useRef } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** Open traps in the order they opened. Only the innermost handles Tab and Escape. */
const stack = [];

/** The most recently opened trap, or a trap nested inside it in the DOM
 *  (children's effects run first when parent and child open together). */
function innermost() {
  let top = stack[stack.length - 1];
  for (let moved = true; moved && top;) {
    moved = false;
    for (const entry of stack) {
      if (entry !== top && top.panel.contains(entry.panel)) {
        top = entry;
        moved = true;
      }
    }
  }
  return top;
}

function focusables(panel) {
  return [...panel.querySelectorAll(FOCUSABLE)].filter(
    (el) => !el.closest('[inert], [aria-hidden="true"]') && (el.offsetParent !== null || el === document.activeElement),
  );
}

/**
 * Keep keyboard focus inside a modal surface while it is open.
 * - Moves focus in on open: the element marked `data-autofocus`, else the first control, else the panel.
 * - Tab and Shift+Tab wrap inside the panel.
 * - Escape calls `onEscape` (only for the innermost open trap).
 * - On close, focus returns to whatever had it before.
 *
 * `onEscape` is read from a ref, so passing a new function each render does not
 * re-run the effect (which used to yank focus back to the first field).
 */
export function useFocusTrap(ref, active, { onEscape, autoFocus = true } = {}) {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  // Remember the opener during the render that opens the trap: by the time the
  // effect runs, an autoFocus child may already have taken focus.
  const openerRef = useRef(null);
  const wasActive = useRef(false);
  if (active && !wasActive.current && typeof document !== 'undefined') {
    openerRef.current = document.activeElement;
  }
  wasActive.current = active;

  useEffect(() => {
    const panel = ref.current;
    if (!active || !panel) return undefined;

    const token = { panel };
    stack.push(token);
    const opener = openerRef.current || document.activeElement;

    if (autoFocus && !panel.contains(document.activeElement)) {
      const target = panel.querySelector('[data-autofocus]') || focusables(panel)[0] || panel;
      if (target === panel && !panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }

    const onKeyDown = (e) => {
      if (innermost() !== token) return;
      if (e.key === 'Escape' && escapeRef.current) {
        e.stopPropagation();
        escapeRef.current(e);
        return;
      }
      if (e.key !== 'Tab') return;
      const nodes = focusables(panel);
      if (nodes.length === 0) {
        e.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!panel.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const i = stack.indexOf(token);
      if (i !== -1) stack.splice(i, 1);
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [active, ref, autoFocus]);
}
