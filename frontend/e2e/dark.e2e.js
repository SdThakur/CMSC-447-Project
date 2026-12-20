import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { stubNetwork, signIn } from './fixtures.js';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');

// Dark theme: the same pages, checked for contrast and saved as screenshots.
const PAGES = [
  { name: 'landing', path: '/', ready: 'h1' },
  { name: 'login', path: '/login', ready: 'input[autocomplete="username"]' },
  { name: 'dashboard', path: '/dashboard', ready: 'main', auth: true },
  { name: 'viewer', path: '/blueprints?sheet=sht-e2e-1', ready: '.sheet-pin', auth: true },
  { name: 'documents', path: '/documents', ready: 'main', auth: true },
  { name: 'team', path: '/team', ready: 'main', auth: true },
  { name: 'settings', path: '/settings', ready: 'main', auth: true },
];

async function openDark(page, { path, ready, auth }) {
  await page.addInitScript(() => localStorage.setItem('punchlist-theme', 'dark'));
  await stubNetwork(page);
  if (auth) await signIn(page);
  await page.goto(path);
  await page.locator(ready).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
}

for (const target of PAGES) {
  test.describe(`dark ${target.name}`, () => {
    for (const width of [375, 1440]) {
      test(`looks right at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width < 768 ? 812 : 900 });
        await openDark(page, target);
        await expect(page).toHaveScreenshot(`dark-${target.name}-${width}.png`, {
          fullPage: false,
          animations: 'disabled',
          maxDiffPixelRatio: 0.01,
        });
      });
    }

    test('has no serious accessibility issues, contrast included', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openDark(page, target);
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
      await page.addScriptTag({ path: AXE_PATH });
      const violations = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        const res = await axe.run(document, { resultTypes: ['violations'] });
        return res.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 6).map((n) => `${n.target.join(' ')} :: ${(n.any[0]?.message || '').slice(0, 140)}`) }));
      });
      expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
    });
  });
}

test('the drawing stays on white paper in dark mode', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDark(page, PAGES.find((p) => p.name === 'viewer'));
  const paper = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
  expect(paper.toUpperCase()).toBe('#FFFFFF');
});

test('Settings switches the theme and remembers it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubNetwork(page);
  await signIn(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/settings');
  await page.locator('main').waitFor();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await page.getByLabel('Theme').selectOption('dark');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await page.reload();
  await page.locator('main').waitFor();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await page.getByLabel('Theme').selectOption('system');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
});
