import React, { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from './Button';
import { useFocusTrap } from '../hooks/useFocusTrap';

/**
 * Modal dialog: centered on tablets and desktops, a bottom sheet on phones.
 * Escape and the backdrop close it; focus moves in on open, is kept inside, and
 * returns to whatever opened it on close.
 */
export function Dialog({ open, onClose, title, description, icon = null, width = 520, footer, children, as: Body = 'div', bodyProps = {} }) {
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef(null);

  useFocusTrap(panelRef, open, { onEscape: () => onClose?.() });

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
