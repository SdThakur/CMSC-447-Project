import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from './Button';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal dialog: centered on tablets and desktops, a bottom sheet on phones.
 * Escape and the backdrop close it; focus moves in on open, is kept inside, and
 * returns to whatever opened it on close.
 */
export function Dialog({ open, onClose, title, description, icon = null, width = 520, footer, children, as: Body = 'div', bodyProps = {} }) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const panel = panelRef.current;
    const first = panel?.querySelector('[data-autofocus]') || panel?.querySelector(FOCUSABLE);
    first?.focus();

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const nodes = [...panel.querySelectorAll(FOCUSABLE)];
      if (nodes.length === 0) return;
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === firstNode) {
        e.preventDefault();
        lastNode.focus();
      } else if (!e.shiftKey && document.activeElement === lastNode) {
        e.preventDefault();
        firstNode.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener && typeof opener.focus === 'function') opener.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="ui-dialog-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div
        ref={panelRef}
        className="ui-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        style={{ '--dialog-width': `${width}px` }}
      >
        <Body className="ui-dialog__form" style={{ display: 'contents' }} {...bodyProps}>
          <div className="ui-dialog__header">
            {icon}
            <div className="ui-dialog__heading">
              <h2 id={titleId} className="ui-dialog__title">{title}</h2>
              {description && <p id={descId} className="ui-dialog__description">{description}</p>}
            </div>
            <IconButton label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></IconButton>
          </div>
          <div className="ui-dialog__body">{children}</div>
          {footer && <div className="ui-dialog__footer">{footer}</div>}
        </Body>
      </div>
    </div>,
    document.body,
  );
}
