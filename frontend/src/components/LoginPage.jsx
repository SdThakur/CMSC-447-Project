import React, { useEffect, useState } from 'react';
import { ArrowLeft, HardHat } from 'lucide-react';
import { Button, Field, Input, Notice, Spinner } from '../ui';
import './LoginPage.css';

/** Turn what the server says into what the person should do next. */
export function friendlyLoginError(message) {
  const text = String(message || '').trim();
  if (!text || /invalid email or password/i.test(text)) {
    return 'Email or password doesn’t match. Check both and try again.';
  }
  if (/failed to fetch|network|load failed/i.test(text)) {
    return 'Can’t reach the server. Check your connection and try again.';
  }
  return text;
}

// api is imported lazily inside handleSubmit so it doesn't block first paint
export default function LoginPage({ onLogin, onLegalPage, onBackToLanding, notice = '' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [savePassword, setSavePassword] = useState(() => {
    try {
      return localStorage.getItem('punchlist_save_creds') === 'true';
    } catch {
      return false;
    }
  });
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [showReset, setShowReset] = useState(false);

  // Prefill the remembered email
  useEffect(() => {
    try {
      if (localStorage.getItem('punchlist_save_creds') === 'true') {
        const saved = localStorage.getItem('punchlist_saved_creds');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed.email) setEmail(parsed.email);
          // Older versions stored the password in plain text: remove it.
          if (parsed.password) {
            localStorage.setItem('punchlist_saved_creds', JSON.stringify({ email: parsed.email || '' }));
          }
        }
      }
    } catch (_) {}
  }, []);

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setAuthError('Enter your email and password to sign in.');
      return;
    }
    setLoading(true);
    setAuthError('');

    try {
      const { api } = await import('../services/api');
      const { user } = await api.login(email.trim(), password);

      // "Remember me" keeps the email only. Passwords are never stored by the app;
      // the browser's own password manager can offer to save them.
      try {
        if (savePassword) {
          localStorage.setItem('punchlist_save_creds', 'true');
          localStorage.setItem('punchlist_saved_creds', JSON.stringify({ email: email.trim() }));
        } else {
          localStorage.removeItem('punchlist_save_creds');
          localStorage.removeItem('punchlist_saved_creds');
        }
      } catch (_) {}

      onLogin({ email: email.trim(), role: user.role || 'admin', ...user });
    } catch (err) {
      setAuthError(friendlyLoginError(err?.message));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <aside className="login-aside" aria-hidden="true">
        <div className="login-brand">
          <span className="login-brand__logo"><HardHat size={18} /></span>
          <span>PunchList Pro</span>
        </div>
        <p className="login-aside__line type-condensed">
          Mark defects on the drawing. Track every fix to sign-off.
        </p>
        <svg className="login-aside__sheet" viewBox="0 0 320 180" focusable="false">
          <rect x="8" y="8" width="304" height="164" />
          <line x1="120" y1="8" x2="120" y2="172" />
          <line x1="8" y1="96" x2="120" y2="96" />
          <line x1="220" y1="8" x2="220" y2="120" />
          <circle className="is-pin" cx="70" cy="56" r="11" />
          <circle className="is-pin" cx="182" cy="132" r="11" />
          <circle className="is-closed" cx="268" cy="60" r="11" />
        </svg>
      </aside>

      <main id="main-content" className="login-main" aria-labelledby="login-title">
        <div className="login-card">
          {onBackToLanding && (
            <Button variant="link" size="sm" icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBackToLanding} className="login-back">
              Back
            </Button>
          )}

          <div className="login-brand login-brand--compact" aria-hidden="true">
            <span className="login-brand__logo"><HardHat size={18} /></span>
            <span>PunchList Pro</span>
          </div>

          <h1 id="login-title" className="login-title">Sign in</h1>
          <p className="login-subtitle">Use the account your project admin set up for you.</p>

          {notice && <Notice tone="info" className="login-notice">{notice}</Notice>}

          <form onSubmit={handleSubmit} className="login-form" noValidate>
            <Field label="Email or username" required>
              <Input
                id="login-email"
                name="email"
                type="text"
                inputMode="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
              />
            </Field>

            <Field label="Password" required>
              <Input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>

            <div className="login-options">
              <label className="login-remember">
                <input
                  id="save-password-toggle"
                  name="savePassword"
                  type="checkbox"
                  checked={savePassword}
                  onChange={(e) => setSavePassword(e.target.checked)}
                />
                <span>Remember me</span>
              </label>
              <Button
                variant="link"
                size="sm"
                aria-expanded={showReset}
                aria-controls="login-reset-help"
                onClick={() => setShowReset((v) => !v)}
              >
                Forgot password?
              </Button>
            </div>

            <div id="login-reset-help" role="status" aria-live="polite">
              {showReset && (
                <Notice tone="info">
                  Your project admin resets passwords. Ask them to send you a new sign-in link.
                </Notice>
              )}
            </div>

            {authError && (
              <div role="alert" className="login-error">{authError}</div>
            )}

            <Button type="submit" variant="primary" size="lg" block disabled={loading}>
              {loading ? <><Spinner size={16} label="Signing in" /> Signing in…</> : 'Sign in'}
            </Button>
          </form>

          <p className="login-policy">
            Use of UMBC computing resources is governed by the{' '}
            <a href="https://my.umbc.edu/go/responsible-computing" target="_blank" rel="noopener noreferrer">
              UMBC Policy for Responsible Computing
            </a>.
            {onLegalPage && (
              <>
                {' '}See our{' '}
                <button type="button" className="login-inline-link" onClick={() => onLegalPage('privacy')}>privacy policy</button>
                {' '}and{' '}
                <button type="button" className="login-inline-link" onClick={() => onLegalPage('terms')}>terms</button>.
              </>
            )}
          </p>
        </div>
      </main>
    </div>
  );
}
