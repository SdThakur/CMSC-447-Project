import React from 'react';
import { Ban, CheckCircle2, Circle, Clock, Eye, Loader, Mail, X } from 'lucide-react';
import { TRADES } from '../data/constants';
import { cx } from './Button';

/** Small label. tone: neutral | muted | go | hold | info | danger | review | plain */
export function Chip({ tone = 'neutral', icon = null, dot = null, className, children, ...rest }) {
  return (
    <span className={cx('ui-chip', `ui-chip--${tone}`, className)} {...rest}>
      {dot && <span className="ui-chip__dot" style={{ backgroundColor: dot }} aria-hidden="true" />}
      {icon}
      {children}
    </span>
  );
}

/** Pill-shaped number. tone: neutral | strong | alert */
export function CountBadge({ tone = 'neutral', children, ...rest }) {
  return <span className={cx('ui-count', tone !== 'neutral' && `ui-count--${tone}`)} {...rest}>{children}</span>;
}

const ICON = { size: 12, 'aria-hidden': true };

export const ACCOUNT_STATUS = {
  active: { tone: 'go', label: 'Active', Icon: CheckCircle2 },
  pending_approval: { tone: 'hold', label: 'Pending approval', Icon: Clock },
  pending_invitation: { tone: 'info', label: 'Invite sent', Icon: Mail },
  suspended: { tone: 'danger', label: 'Suspended', Icon: Ban },
  rejected: { tone: 'muted', label: 'Rejected', Icon: X },
};

export const PUNCH_STATUS = {
  open: { tone: 'info', label: 'Open', Icon: Circle },
  'in progress': { tone: 'hold', label: 'In progress', Icon: Loader },
  'in review': { tone: 'review', label: 'In review', Icon: Eye },
  resolved: { tone: 'go', label: 'Resolved', Icon: CheckCircle2 },
};

/** Status with icon + words + tint (never color alone). kind: account | punch */
export function StatusChip({ status, kind = 'account', ...rest }) {
  const table = kind === 'punch' ? PUNCH_STATUS : ACCOUNT_STATUS;
  const key = kind === 'punch' ? String(status || 'open').toLowerCase().replace(/_/g, ' ') : (status || 'active');
  const meta = table[key] || { tone: 'muted', label: String(status || 'Unknown'), Icon: Circle };
  const { Icon } = meta;
  return (
    <Chip tone={meta.tone} icon={<Icon {...ICON} />} {...rest}>{meta.label}</Chip>
  );
}

/** Two-letter trade stamp in the trade's color. Unknown trades show a dash. */
export function TradeBadge({ trade, className, ...rest }) {
  const info = trade ? TRADES[String(trade).toUpperCase()] : null;
  if (!info) {
    return <span className={cx('ui-trade', 'ui-trade--empty', className)} aria-label="No trade" {...rest}>—</span>;
  }
  return (
    <span
      className={cx('ui-trade', 'type-condensed', className)}
      style={{ backgroundColor: info.color }}
      title={info.name}
      aria-label={info.name}
      {...rest}
    >
      {info.code}
    </span>
  );
}
