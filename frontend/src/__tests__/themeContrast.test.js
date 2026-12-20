/**
 * Every text/background pair the design system promises must meet WCAG AA
 * (4.5:1 for normal text). Token values are read from styles/theme.css, so
 * changing a color there re-runs these checks.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TRADES } from '../data/constants';

const css = readFileSync(resolve(__dirname, '../styles/theme.css'), 'utf8');
const rootStart = css.indexOf(':root,');
const rootBlock = css.slice(rootStart, css.indexOf('\n}', rootStart));

const darkStart = css.indexOf(":root[data-theme='dark'] {");
const darkBlock = css.slice(darkStart, css.indexOf('\n}', darkStart));

const read = (block) => {
  const out = {};
  for (const m of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
};
const THEMES = {
  light: read(rootBlock),
  dark: { ...read(rootBlock), ...read(darkBlock) },
};
let raw = THEMES.light;

function token(name, seen = new Set()) {
  const value = raw[name];
  if (!value) throw new Error(`Unknown token --${name}`);
  const ref = value.match(/^var\(--([\w-]+)\)$/);
  if (ref) {
    if (seen.has(name)) throw new Error(`Circular token --${name}`);
    seen.add(name);
    return token(ref[1], seen);
  }
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`--${name} is not a hex color: ${value}`);
  return value;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE = '#FFFFFF';

// [foreground token, background token]
const TOKEN_PAIRS = [
  ['text-main', 'bg'], ['text-secondary', 'bg'], ['text-muted', 'bg'], ['text-light', 'bg'],
  ['text-main', 'surface'], ['text-muted', 'surface'], ['text-light', 'surface'], ['text-light', 'surface-muted'],
  ['on-hivis', 'hivis'], ['on-hivis', 'hivis-hover'], ['on-hivis', 'hivis-press'],
  ['text-main', 'surface-hover'], ['text-muted', 'surface-muted'], ['blueline', 'vellum'],
  ['hivis-ink', 'sheet'], ['hivis-ink', 'hivis-tint'], ['hivis-ink', 'vellum'], ['amber', 'amber-light'],
  ['redline', 'sheet'], ['redline', 'redline-tint'], ['blueline', 'sheet'], ['blueline', 'blueline-tint'],
  ['go', 'sheet'], ['go', 'go-tint'], ['hold', 'sheet'], ['hold', 'hold-tint'],
  ['status-open', 'status-open-bg'], ['status-progress', 'status-progress-bg'],
  ['status-review', 'status-review-bg'], ['status-resolved', 'status-resolved-bg'],
  ['danger', 'danger-bg'], ['success', 'success-light'], ['warning', 'warning-bg'], ['info', 'info-bg'],
  ['text-on-dark-muted', 'ink-fill'], ['danger', 'sheet'], ['go', 'vellum'], ['redline', 'vellum'],
  ['hivis-ink-hover', 'amber-soft'], ['hivis-ink-hover', 'amber-soft-tint'],
];

// White text sits on these fills (buttons, badges, pin numbers, trade stamps)
const WHITE_ON = ['amber-fill', 'hivis-ink-fill', 'redline-fill', 'blueline-fill', 'go-fill', 'hold-fill',
  'ink-fill', 'graphite-fill', 'danger-fill', 'crimson-fill', 'muted-fill',
  'trade-mp', 'trade-ac', 'trade-el', 'trade-fp', 'trade-st', 'trade-gl', 'trade-dw', 'trade-fl'];

describe.each(['light', 'dark'])('%s theme contrast (WCAG AA, 4.5:1)', (theme) => {
  beforeAll(() => { raw = THEMES[theme]; });
  afterAll(() => { raw = THEMES.light; });

  it.each(TOKEN_PAIRS)('--%s on --%s', (fg, bg) => {
    expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(WHITE_ON)('white text on --%s', (bg) => {
    expect(contrast(WHITE, token(bg))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('dark theme keeps fills and paper fixed', () => {
  it.each(['paper', 'on-hivis', 'hivis', ...WHITE_ON])('--%s is the same in both themes', (name) => {
    expect(THEMES.dark[name]).toBe(THEMES.light[name]);
  });
});

describe('theme tokens', () => {
  it.each(Object.values(TRADES).map((t) => [t.code, t.color, t.text, t.bg]))(
    'trade %s: white on color, text on tint', (_code, color, text, bg) => {
      expect(contrast(WHITE, color)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('JS trade colors match the CSS trade tokens', () => {
    for (const t of Object.values(TRADES)) {
      expect(token(`trade-${t.code.toLowerCase()}`).toUpperCase()).toBe(t.color.toUpperCase());
    }
  });
});
