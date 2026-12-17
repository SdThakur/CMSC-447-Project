import React from 'react';
import { CountBadge } from './Chip';
import { cx } from './Button';

/**
 * A row of filters.
 * variant "tabs": one choice that switches the view (role=tablist, aria-selected).
 * variant "pills": a narrowing filter (toggle buttons, aria-pressed).
 * items: [{ key, label, count?, dot?, alert? }]
 */
export function FilterBar({ items, value, onChange, variant = 'tabs', label, className }) {
  const isTabs = variant === 'tabs';
  return (
    <div
      className={cx('ui-filter', `ui-filter--${variant}`, className)}
      role={isTabs ? 'tablist' : 'group'}
      aria-label={label}
    >
      {items.map((item) => {
        const active = item.key === value;
        const stateProps = isTabs
          ? { role: 'tab', 'aria-selected': active }
          : { 'aria-pressed': active };
        const showCount = item.count !== undefined && (isTabs || item.count > 0);
        return (
          <button
            key={item.key}
            id={item.id}
            type="button"
            className="ui-filter__item"
            onClick={() => onChange(item.key)}
            {...stateProps}
          >
            {item.dot && <span className="ui-filter__dot" style={{ backgroundColor: item.dot }} aria-hidden="true" />}
            <span>{item.label}</span>
            {showCount && (
              <CountBadge tone={item.alert ? 'alert' : active && isTabs ? 'strong' : 'neutral'}>{item.count}</CountBadge>
            )}
          </button>
        );
      })}
    </div>
  );
}
