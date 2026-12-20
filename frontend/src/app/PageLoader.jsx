import React from 'react';

/** Full-screen loader shown while a page's code downloads. */
export default function PageLoader() {
  return (
    <div style={{
      position: 'fixed', inset: 0, display: 'flex', alignItems: 'center',
      justifyContent: 'center', backgroundColor: 'var(--bg, #F8F7F4)',
      zIndex: 9999, gap: 12, fontFamily: 'var(--font-sans, Inter, sans-serif)',
    }}>
      <span style={{
        width: 20, height: 20, borderRadius: '50%',
        border: '2.5px solid var(--hivis-ink)', borderTopColor: 'transparent',
        animation: 'ui-spin 0.7s linear infinite', display: 'inline-block',
      }} />
      <span style={{ fontSize: 14, color: 'var(--text-muted)', fontWeight: 500 }}>Loading…</span>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
