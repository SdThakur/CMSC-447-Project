import React, { forwardRef } from 'react';

const cx = (...parts) => parts.filter(Boolean).join(' ');

/**
 * Button. variant: primary | secondary | ghost | dark | danger | go | danger-soft | link
 * size: sm (32px) | md (40px) | lg (48px, for field use). Pass `href` to render a link.
 */
export const Button = forwardRef(function Button(
  { variant = 'secondary', size = 'md', block = false, icon = null, iconEnd = null, href, className, children, type = 'button', ...rest },
  ref,
) {
  const classes = cx('ui-btn', `ui-btn--${variant}`, size !== 'md' && `ui-btn--${size}`, block && 'ui-btn--block', className);
  const content = (
    <>
      {icon}
      {children != null && children !== false && <span>{children}</span>}
      {iconEnd}
    </>
  );
  if (href) {
    return <a ref={ref} href={href} className={classes} {...rest}>{content}</a>;
  }
  return <button ref={ref} type={type} className={classes} {...rest}>{content}</button>;
});

/**
 * Icon-only button. `label` is required: it becomes the accessible name and tooltip.
 * tone: neutral | outline | go | danger | info. size: md (36px, 44px hit area) | lg (44px).
 */
export const IconButton = forwardRef(function IconButton(
  { label, tone = 'neutral', size = 'md', href, className, children, type = 'button', ...rest },
  ref,
) {
  if (!label && import.meta.env?.DEV) {
    // eslint-disable-next-line no-console
    console.warn('IconButton needs a label for screen readers');
  }
  const classes = cx('ui-icon-btn', tone !== 'neutral' && `ui-icon-btn--${tone}`, size === 'lg' && 'ui-icon-btn--lg', className);
  if (href) {
    return <a ref={ref} href={href} className={classes} aria-label={label} title={label} {...rest}>{children}</a>;
  }
  return <button ref={ref} type={type} className={classes} aria-label={label} title={label} {...rest}>{children}</button>;
});

export { cx };
