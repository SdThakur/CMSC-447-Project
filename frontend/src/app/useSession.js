import { useState, useEffect, useCallback } from 'react';
import { api } from '../services/api';
import { supabase } from '../services/supabase';
import { parseLocationRoute } from './routes';

/** The read-only demo visitor; also the user shown while signed out. */
export const DEMO_USER = {
  id: 'demo-visitor',
  name: 'Demo Visitor',
  email: 'demo@punchlistpro.demo',
  role: 'owner',
  company: 'Guest Walkthrough (Read-Only)',
  // No photo: the avatar shows the person's initials
  avatar: null,
  avatar_url: null,
  isDemo: true,
};

/**
 * Who is signed in. Restores the session on load (Supabase first, then the
 * app's own token), follows Supabase sign-in events, and signs out.
 */
export function useSession() {
  // -------------------------------------------------------------
  // AUTH STATE & INITIALIZATION
  // -------------------------------------------------------------
  const hasCachedSessionToken = () => {
    try {
      const savedUser = localStorage.getItem('punchlist_user');
      const savedToken = localStorage.getItem('punchlist_auth_token');
      return Boolean(savedUser && savedToken);
    } catch (_) {
      return false;
    }
  };

  const [authInitializing, setAuthInitializing] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get('auth') === 'true') return false;
      if (hasCachedSessionToken()) return false;
    } catch (_) {}
    return true;
  });
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get('auth') === 'true') return true;
      if (hasCachedSessionToken()) return true;
    } catch (_) {}
    return false;
  });
  const [publicView, setPublicView] = useState(() => parseLocationRoute().publicView);
  const [loginNotice, setLoginNotice] = useState('');
  const [onboardingToken, setOnboardingToken] = useState(() => {
    try {
      if (typeof window === 'undefined') return null;
      const searchParams = new URLSearchParams(window.location.search);
      const sToken = searchParams.get('token') || searchParams.get('onboard_token');
      if (sToken) return sToken;
      if (window.location.hash) {
        const hash = window.location.hash.replace(/^#/, '');
        const qIdx = hash.indexOf('?');
        if (qIdx !== -1) {
          const hParams = new URLSearchParams(hash.substring(qIdx));
          return hParams.get('token') || hParams.get('onboard_token');
        }
      }
    } catch (_) {}
    return null;
  });
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem('punchlist_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        const av = parsed.avatar_url || parsed.avatar;
        if (av) {
          parsed.avatar = av;
          parsed.avatar_url = av;
        }
        parsed.isDemo = Boolean(parsed.isDemo && parsed.email === 'demo@punchlistpro.demo');
        return parsed;
      }
      return DEMO_USER;
    } catch {
      return DEMO_USER;
    }
  });

  // Internal helper: map any user object (Supabase or local) to app state & persist
  const _handleLoginUser = useCallback((userInfo) => {
    if (!userInfo) return;
    const isDemoUser = Boolean(userInfo.isDemo && userInfo.email === 'demo@punchlistpro.demo');
    const resolvedAvatar = userInfo.avatar_url || userInfo.avatar || null;
    const finalUser = {
      ...userInfo,
      isDemo: isDemoUser,
      avatar: resolvedAvatar,
      avatar_url: resolvedAvatar,
      name: userInfo.name || userInfo.email?.split('@')[0] || 'Field User',
      company: userInfo.company || userInfo.organization || 'UMBC Facility Operations',
    };
    setCurrentUser(finalUser);
    try {
      localStorage.setItem('punchlist_user', JSON.stringify(finalUser));
    } catch (_) {}
    setIsAuthenticated(true);
  }, []);

  /** Sign out of the app; the caller clears its own workspace data first. */
  const signOut = useCallback(async () => {
    setIsAuthenticated(false);
    setPublicView('landing');
    setCurrentUser(DEMO_USER);
    // api.logout clears this user's offline cache, so it runs while the
    // saved user still says whose cache that is.
    try {
      await api.logout();
    } catch (_) {}
    try {
      localStorage.removeItem('punchlist_user');
      localStorage.removeItem('punchlist_auth_token');
    } catch (_) {}
  }, []);

  // -------------------------------------------------------------------
  // INITIAL AUTH RESTORATION (Session & Local Cache)
  // Restores active session on page refresh so user isn't forced back to login
  // -------------------------------------------------------------------
  useEffect(() => {
    let isMounted = true;

    async function restoreSession() {
      try {
        try {
          const p = new URLSearchParams(window.location.search);
          if (p.get('auth') === 'true') {
            if (isMounted) setAuthInitializing(false);
            return;
          }
        } catch (_) {}

        // 1. Check Supabase session first
        const { data } = await supabase.auth.getSession();
        if (data?.session) {
          try {
            const res = await fetch('/api/auth/supabase-callback', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${data.session.access_token}`,
              },
            });
            if (!res.ok) {
              await supabase.auth.signOut().catch(() => {});
              localStorage.removeItem('punchlist_user');
              localStorage.removeItem('punchlist_auth_token');
              if (isMounted) {
                setIsAuthenticated(false);
                setCurrentUser(DEMO_USER);
              }
              if (isMounted) setAuthInitializing(false);
              return;
            }
            const userProfile = await res.json();
            const merged = { ...data.session.user, ...userProfile };
            if (isMounted) _handleLoginUser(merged);
          } catch (_) {
            if (navigator.onLine === false) {
              try {
                const cached = JSON.parse(localStorage.getItem('punchlist_user') || 'null');
                if (cached && isMounted) _handleLoginUser(cached);
              } catch (__) {}
            }
          }
          if (isMounted) setAuthInitializing(false);
          return;
        }

        // 2. Fallback: check stored local token & cached user profile
        const localUserStr = localStorage.getItem('punchlist_user');
        const token = localStorage.getItem('punchlist_auth_token');
        if (token && localUserStr) {
          try {
            const me = await api.getMe();
            if (isMounted) _handleLoginUser(me);
          } catch (err) {
            if (navigator.onLine === false) {
              try {
                const cached = JSON.parse(localUserStr);
                if (cached && isMounted) _handleLoginUser(cached);
              } catch (_) {}
            } else {
              localStorage.removeItem('punchlist_user');
              localStorage.removeItem('punchlist_auth_token');
              if (isMounted) {
                setIsAuthenticated(false);
                setCurrentUser(DEMO_USER);
              }
            }
          }
        } else if (localUserStr) {
          localStorage.removeItem('punchlist_user');
        }
      } catch (err) {
        console.warn('Auth restoration encountered error:', err);
      } finally {
        if (isMounted) setAuthInitializing(false);
      }
    }

    restoreSession();
    return () => { isMounted = false; };
  }, [_handleLoginUser]);

  // -------------------------------------------------------------------
  // SUPABASE AUTH STATE LISTENER
  // Handles OAuth redirects (Google, Apple) & session token refresh events
  // -------------------------------------------------------------------
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session) {
          try {
            const res = await fetch('/api/auth/supabase-callback', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`,
              },
            });
            if (!res.ok) {
              await supabase.auth.signOut().catch(() => {});
              try {
                localStorage.removeItem('punchlist_user');
                localStorage.removeItem('punchlist_auth_token');
              } catch (_) {}
              return;
            }
            const userProfile = await res.json();
            const merged = { ...session.user, ...userProfile };
            _handleLoginUser(merged);
          } catch (_) {
            // Do not auto-login with unverified Supabase claims on callback failure
          }
        }
        if (event === 'SIGNED_OUT') {
          setIsAuthenticated(false);
          setCurrentUser(DEMO_USER);
          try {
            localStorage.removeItem('punchlist_user');
            localStorage.removeItem('punchlist_auth_token');
          } catch (_) {}
        }
      }
    );
    return () => subscription.unsubscribe();
  }, [_handleLoginUser]);

  return {
    authInitializing,
    isAuthenticated,
    publicView,
    setPublicView,
    loginNotice,
    setLoginNotice,
    onboardingToken,
    setOnboardingToken,
    currentUser,
    setCurrentUser,
    loginUser: _handleLoginUser,
    signOut,
  };
}
