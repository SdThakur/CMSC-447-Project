import React, { Children, cloneElement, forwardRef, isValidElement, useId } from 'react';
import { Search } from 'lucide-react';
import { cx } from './Button';

/**
 * Label + control + hint/error. The label is linked to the control automatically:
 * the single child gets an id (unless it has one) and aria-describedby for the hint.
 */
export function Field({ label, required = false, hint, error, action, className, children }) {
  const autoId = useId();
  const child = Children.only(children);
  const id = (isValidElement(child) && child.props.id) || `field-${autoId}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(child)
    ? cloneElement(child, {
        id,
        required: child.props.required ?? required,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : child.props['aria-invalid'],
      })
    : child;
  return (
    <div className={cx('ui-field', className)}>
      {label && (
        <div className="ui-field__label">
          <label htmlFor={id}>
            {label}
            {required && <span className="ui-field__required" aria-hidden="true">*</span>}
          </label>
          {action}
        </div>
      )}
      {control}
      {hint && <div id={hintId} className="ui-field__hint">{hint}</div>}
      {error && <div id={errorId} className="ui-field__error" role="alert">{error}</div>}
    </div>
  );
}

export const Input = forwardRef(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx('ui-input', className)} {...rest} />;
});

export const Select = forwardRef(function Select({ className, children, ...rest }, ref) {
  return <select ref={ref} className={cx('ui-select', className)} {...rest}>{children}</select>;
});

export const Textarea = forwardRef(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx('ui-textarea', className)} {...rest} />;
});

/** Text input with a leading search icon. Needs an aria-label (or a Field label). */
export const SearchInput = forwardRef(function SearchInput({ className, style, ...rest }, ref) {
  return (
    <span className={cx('ui-search', className)} style={style}>
      <Search size={16} className="ui-search__icon" aria-hidden="true" />
      <Input ref={ref} type="search" {...rest} />
    </span>
  );
});
