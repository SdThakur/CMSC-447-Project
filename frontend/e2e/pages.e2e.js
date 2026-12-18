import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { stubNetwork, signIn } from './fixtures.js';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');

const WIDTHS = [375, 1024, 1440];

const PAGES = [
  { name: 'landing', path: '/', ready: 'h1' },
  { name: 'login', path: '/login', ready: 'input[autocomplete="username"]' },
  { name: 'dashboard', path: '/dashboard', ready: 'main', auth: true },
  { name: 'viewer', path: '/blueprints?sheet=sht-e2e-1', ready: '.sheet-pin', auth: true },
  { name: 'documents', path: '/documents', ready: 'main', auth: true },
  { name: 'team', path: '/team', ready: 'main', auth: true },
];

async function open(page, { path, ready, auth }) {
  await stubNetwork(page);
  if (auth) await signIn(page);
  await page.goto(path);
  await page.locator(ready).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Let data load and the app settle before measuring or capturing
  await page.waitForLoadState('networkidle');
}

for (const target of PAGES) {
  test.describe(target.name, () => {
    for (const width of WIDTHS) {
      test(`looks right at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width < 768 ? 812 : 900 });
        await open(page, target);
        await expect(page).toHaveScreenshot(`${target.name}-${width}.png`, {
          fullPage: false,
          animations: 'disabled',
          maxDiffPixelRatio: 0.01,
        });
      });
    }

    test('has no serious accessibility issues, contrast included', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, target);
      await page.addScriptTag({ path: AXE_PATH });
      const violations = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        const res = await axe.run(document, { resultTypes: ['violations'] });
        return res.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')}  ${n.html.slice(0, 220)}`) }));
      });
      expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
    });
  });
}
