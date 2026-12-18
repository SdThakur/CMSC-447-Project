import React, { useEffect, useRef } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { cx } from './Button';
import { announce } from './announce';

const NOTICE_ICON = { hold: Info, info: Info, danger: AlertTriangle, go: CheckCircle2 };

/** Inline message block. tone: hold | info | danger | go */
export function Notice({ tone = 'info', title, className, children, ...rest }) {
  const Icon = NOTICE_ICON[tone] || Info;
  return (
    <div className={cx('ui-notice', `ui-notice--${tone}`, className)} {...rest}>
      <Icon size={16} aria-hidden="true" />
      <div>
        {title && <strong>{title} </strong>}
        {children}
      </div>
    </div>
  );
}

const TOAST_ICON = { success: CheckCircle2, error: AlertTriangle, info: Info };

/**
 * Transient status message. type: success | error | info
 * It is spoken through the shared announcer (errors assertively), so the visible
 * box itself is not a live region and nothing is read twice.
 */
export function Toast({ type = 'success', children }) {
  const Icon = TOAST_ICON[type] || Info;
  const textRef = useRef(null);
  const text = typeof children === 'string' ? children : null;
  useEffect(() => {
    announce(text ?? textRef.current?.textContent, { assertive: type === 'error' });
  }, [text, type]);
  return (
    <div className={cx('ui-toast', `ui-toast--${type}`)}>
      <Icon size={16} aria-hidden="true" />
      <span ref={textRef}>{children}</span>
    </div>
  );
}

export function Spinner({ size = 16, label = 'Loading' }) {
  return <span className="ui-spinner" style={{ '--spinner-size': `${size}px` }} role="status" aria-label={label} />;
}

/** What to show when a list is empty: what happened, and what to do next. */
export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="ui-empty">
      {Icon && <Icon size={28} className="ui-empty__icon" aria-hidden="true" />}
      <div className="ui-empty__title">{title}</div>
      {children && <div className="ui-empty__body">{children}</div>}
      {action}
    </div>
  );
}
