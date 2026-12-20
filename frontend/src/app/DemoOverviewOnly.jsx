import React from 'react';

/** Shown in the demo for every page but the dashboard. */
export default function DemoOverviewOnly({ onBack, onSignIn }) {
  return (
    <div className="page-container" style={{ alignItems: 'center', justifyContent: 'center' }}>
      <div style={{
        maxWidth: 460,
        width: '100%',
        backgroundColor: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 14,
        padding: '28px 24px',
        textAlign: 'center',
        boxShadow: '0 2px 10px rgba(24, 24, 27, 0.05)'
      }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--ink)', margin: '0 0 8px' }}>
          Overview only
        </h2>
        <p style={{ fontSize: 'var(--text-15)', color: 'var(--text-secondary)', margin: '0 0 20px', lineHeight: 1.5 }}>
          Demo preview does not grant access to project blueprints, punch items, documents, or field photos. Sign in with an authorized account to view project records.
        </p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onBack}
          >
            Back to overview
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onSignIn}
          >
            Sign in
          </button>
        </div>
      </div>
    </div>
  );
}
