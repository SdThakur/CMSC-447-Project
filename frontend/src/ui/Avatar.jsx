import React, { useState } from 'react';

export function initialsOf(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

// Generated placeholder images (letters on a color) are drawn locally instead,
// so no third-party request is made just to show someone's initials.
const PLACEHOLDER_HOSTS = /(^|\/\/)(ui-avatars\.com|i\.pravatar\.cc|api\.dicebear\.com|robohash\.org|via\.placeholder\.com)/i;
export const isPlaceholderAvatar = (src) => PLACEHOLDER_HOSTS.test(String(src || ''));

/** Real photo when there is one (and it loads); otherwise initials. */
export function Avatar({ src, name = '', size = 36, className, ...rest }) {
  const [failed, setFailed] = useState(false);
  const showImage = src && !failed && !isPlaceholderAvatar(src);
  return (
    <span
      className={['ui-avatar', className].filter(Boolean).join(' ')}
      style={{ '--avatar-size': `${size}px` }}
      {...(showImage ? {} : { role: 'img', 'aria-label': name || 'User' })}
      {...rest}
    >
      {showImage ? <img src={src} alt={name} onError={() => setFailed(true)} /> : <span aria-hidden="true">{initialsOf(name)}</span>}
    </span>
  );
}
