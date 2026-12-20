/**
 * supabase.js — Supabase client singleton for PunchList Pro.
 *
 * Uses the public anon key (safe to ship in the browser).
 * The service role key lives ONLY in the backend .env and is never sent here.
 */

const supabaseUrl  = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnon = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
  supabaseAnon &&
  !supabaseUrl.includes('your-project') &&
  !supabaseAnon.includes('your-anon-key')
);

if (!isSupabaseConfigured) {
  console.warn(
    '[PunchList Pro] Supabase frontend environment variables are missing or unconfigured.\n' +
    'Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel / frontend/.env.\n' +
    'Falling back to local backend authentication.'
  );
}

// Used when Supabase isn't configured: answers like a signed-out client.
const notConfigured = {
  auth: {
    async getSession() {
      return { data: { session: null }, error: null };
    },
    onAuthStateChange() {
      return { data: { subscription: { unsubscribe: () => {} } } };
    },
    async signInWithPassword() {
      return {
        data: { session: null, user: null },
        error: new Error('Supabase Auth is not configured on this deployment. Use demo/backend credentials instead.'),
      };
    },
    async signInWithOAuth() {
      return {
        data: null,
        error: new Error('Supabase Auth is not configured on this deployment.'),
      };
    },
    async signOut() {
      return { error: null };
    },
  },
};

// The Supabase library (~220 KB) downloads on first use, not with the first
// page: the landing page and deployments without Supabase never need it.
let clientPromise = null;
// Sign-in listeners registered before the client exists; attached when it loads
const pendingListeners = new Set();

/** Supabase keeps its session in localStorage as sb-<project>-auth-token. */
function hasStoredSupabaseSession() {
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) return true;
    }
  } catch { /* storage blocked: treat as signed out */ }
  return false;
}

export function loadSupabaseClient() {
  if (!isSupabaseConfigured) return Promise.resolve(notConfigured);
  if (!clientPromise) {
    clientPromise = import('@supabase/supabase-js')
      .then(({ createClient }) => {
        const client = createClient(supabaseUrl, supabaseAnon, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: false,
          },
        });
        for (const listener of pendingListeners) listener.attach(client);
        pendingListeners.clear();
        return client;
      })
      .catch((err) => {
        clientPromise = null; // let the next call try again
        throw err;
      });
  }
  return clientPromise;
}

// Nothing to ask Supabase while no Supabase session is saved on this device
const needsClient = () => isSupabaseConfigured && (clientPromise != null || hasStoredSupabaseSession());

/** Same calls as the Supabase client's auth API, each loading the client first. */
export const supabase = {
  auth: {
    async getSession() {
      if (!needsClient()) return notConfigured.auth.getSession();
      return (await loadSupabaseClient()).auth.getSession();
    },
    onAuthStateChange(callback) {
      let subscription = null;
      let cancelled = false;
      const listener = {
        attach(client) {
          if (cancelled) return;
          subscription = client.auth.onAuthStateChange(callback)?.data?.subscription || null;
        },
      };
      if (needsClient()) {
        loadSupabaseClient()
          .then((client) => listener.attach(client))
          .catch((err) => console.warn('Could not load Supabase auth:', err));
      } else if (isSupabaseConfigured) {
        pendingListeners.add(listener); // attached if someone signs in with Supabase later
      }
      return {
        data: {
          subscription: {
            unsubscribe() {
              cancelled = true;
              pendingListeners.delete(listener);
              subscription?.unsubscribe?.();
            },
          },
        },
      };
    },
    async signInWithPassword(credentials) {
      return (await loadSupabaseClient()).auth.signInWithPassword(credentials);
    },
    async signInWithOAuth(options) {
      return (await loadSupabaseClient()).auth.signInWithOAuth(options);
    },
    async signOut() {
      if (!needsClient()) return notConfigured.auth.signOut();
      return (await loadSupabaseClient()).auth.signOut();
    },
  },
};

/**
 * Get the current Supabase access token (Bearer value for API requests).
 * Returns null if the user is not signed in.
 */
export async function getSupabaseAccessToken() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token ?? null;
}

/**
 * Sign the user in with email + password via Supabase Auth.
 * @returns {{ session, user, error }}
 */
export async function signInWithPassword(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  return { session: data?.session, user: data?.user, error };
}

/**
 * Sign in with an OAuth provider (e.g. 'google', 'apple').
 * Opens the provider's consent screen. On success, Supabase redirects
 * the user back to `redirectTo` with the session already established.
 * @param {'google'|'apple'} provider
 */
export async function signInWithOAuth(provider) {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: window.location.origin,
      queryParams: provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : {},
    },
  });
  return { data, error };
}

/**
 * Sign the user out of Supabase and clear the local session.
 */
export async function signOut() {
  await supabase.auth.signOut();
}
