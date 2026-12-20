/**
 * Light or dark theme. The choice is "system" (follow the device), "light" or
 * "dark", saved per browser. index.html applies it before the first paint so
 * the page never flashes the wrong theme; this module keeps it in step after.
 */
export const THEME_KEY = 'punchlist-theme';
export const THEME_CHOICES = ['system', 'light', 'dark'];
const BAR_COLOR = { light: '#F2F4F3', dark: '#15191B' };
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function getThemeChoice() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return THEME_CHOICES.includes(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

function systemPrefersDark() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(choice = getThemeChoice()) {
  if (choice === 'dark' || choice === 'light') return choice;
  return systemPrefersDark() ? 'dark' : 'light';
}

export function applyTheme(choice = getThemeChoice()) {
  if (typeof document === 'undefined') return 'light';
  const theme = resolveTheme(choice);
  document.documentElement.setAttribute('data-theme', theme);
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.setAttribute('content', BAR_COLOR[theme]);
  return theme;
}

export function setThemeChoice(choice) {
  const next = THEME_CHOICES.includes(choice) ? choice : 'system';
  try {
    if (next === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, next);
  } catch { /* storage blocked: still apply for this visit */ }
  return applyTheme(next);
}

/** Follow the device's setting while the choice is "system". Returns a cleanup. */
export function watchSystemTheme() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(DARK_QUERY);
  const onChange = () => { if (getThemeChoice() === 'system') applyTheme('system'); };
  mq.addEventListener?.('change', onChange);
  return () => mq.removeEventListener?.('change', onChange);
}
