import { test, expect } from '@playwright/test';
import { stubNetwork, signIn, manyPins, sheetInBuilding } from './fixtures.js';

/**
 * PUNCH_CREATE_PLAN.md P1-P3: scrolling, the New punch button on small screens,
 * and wheel zoom that stays under control. Same stubbed API as pages.e2e.js.
 */

async function open(page, path, ready, opts) {
  await stubNetwork(page, opts);
  await signIn(page);
  await page.goto(path);
  await page.locator(ready).first().waitFor();
  await page.waitForLoadState('networkidle');
}

const zoomPercent = async (page) => Number((await page.locator('.viewer-tools__zoom').innerText()).replace('%', ''));

test.describe('scrolling', () => {
  for (const size of [{ width: 375, height: 812 }, { width: 1024, height: 700 }, { width: 1440, height: 900 }]) {
    test(`the last punch item can be reached at ${size.width}px`, async ({ page }) => {
      await page.setViewportSize(size);
      await open(page, '/dashboard', 'main', { pins: manyPins(60) });
      const last = page.getByText('Check item 259').first();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      // The page itself scrolled; nothing is clipped by a fixed-height box
      const scrolled = await page.locator('.dashboard-container').evaluate((el) => el.scrollTop);
      expect(scrolled).toBeGreaterThan(0);
    });
  }
});

test.describe('New punch on small screens', () => {
  test('a New punch button floats above the tab bar at 375px and opens the form', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, '/dashboard', 'main');
    const button = page.locator('.mobile-new-punch');
    await expect(button).toBeVisible();
    const tabBar = await page.locator('.mobile-tab-bar').boundingBox();
    const box = await button.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(tabBar.y);
    await button.click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('the last item can scroll clear of the button', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, '/documents', 'main');
    await page.locator('.page-container').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const fab = await page.locator('.mobile-new-punch').boundingBox();
    const lastAction = await page.getByRole('button', { name: /delete|remove/i }).last().boundingBox();
    expect(lastAction.y + lastAction.height).toBeLessThanOrEqual(fab.y);
  });

  test('the button is not shown on wide screens, where the rail has it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/dashboard', 'main');
    await expect(page.locator('.mobile-new-punch')).toBeHidden();
    await expect(page.locator('.desktop-rail').getByLabel('New punch item')).toBeVisible();
  });
});

test.describe('viewer zoom', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/blueprints?sheet=sht-e2e-1', '.sheet-pin');
  });

  test('a burst of trackpad-sized wheel events zooms a little, not to the limit', async ({ page }) => {
    const before = await zoomPercent(page);
    await page.mouse.move(700, 450);
    for (let i = 0; i < 60; i += 1) await page.mouse.wheel(0, -4);
    await page.waitForTimeout(200);
    const after = await zoomPercent(page);
    expect(after).toBeGreaterThan(before);
    expect(after / before).toBeLessThan(2);
  });

  test('zooming the drawing never scrolls the page', async ({ page }) => {
    await page.mouse.move(700, 450);
    for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 120);
    await page.waitForTimeout(200);
    const scrolls = await page.evaluate(() => [window.scrollY, document.querySelector('.shell-content')?.scrollTop || 0]);
    expect(scrolls).toEqual([0, 0]);
  });

  test('zooming out stops at a limit and the drawing stays on screen', async ({ page }) => {
    await page.mouse.move(700, 450);
    for (let i = 0; i < 80; i += 1) await page.mouse.wheel(0, 400);
    await page.waitForTimeout(200);
    const min = await zoomPercent(page);
    for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 400);
    await page.waitForTimeout(200);
    expect(await zoomPercent(page)).toBe(min);
    await expect(page.locator('.sheet-pin').first()).toBeInViewport();
  });

  test('New punch here opens the form; a click off the drawing does not', async ({ page }) => {
    await page.getByRole('button', { name: 'New punch here' }).click();
    // Just left of the fitted drawing: canvas margin, not the drawing
    const drawing = await page.evaluate(() => {
      const node = [...document.querySelectorAll('main div')].find((d) => String(d.style.transform).includes('scale('));
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, height: r.height };
    });
    await page.mouse.click(drawing.left - 8, drawing.top + drawing.height / 2);
    await expect(page.getByText('Click on the drawing to place the pin.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const pinBox = await page.locator('.sheet-pin').first().boundingBox();
    await page.mouse.click(pinBox.x + pinBox.width + 40, pinBox.y + pinBox.height + 40);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Grid [A-Z]-\d+ \(X \d/)).toBeVisible();
  });
});

test.describe('location picker in the form', () => {
  test('wheel bursts stay small, and the pin lands where it was clicked', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
    await page.locator('.desktop-rail').getByLabel('New punch item').click();
    const form = page.getByRole('dialog');
    await form.getByLabel('Building').selectOption('albin-o-kuhn-library');
    await form.getByLabel('Floor / Level').selectOption('1st Floor');
    const picker = page.getByRole('button', { name: /Click on blueprint to place punch pin/ });
    await expect(picker).toBeVisible();
    const hudZoom = picker.locator('[data-picker-hud] span');
    await expect(hudZoom).toHaveText('100%');

    const box = await picker.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 60; i += 1) await page.mouse.wheel(0, -4);
    await page.waitForTimeout(200);
    const zoomed = Number((await hudZoom.innerText()).replace('%', ''));
    expect(zoomed).toBeGreaterThan(100);
    expect(zoomed).toBeLessThan(200);

    // The modal body did not scroll while the drawing zoomed
    expect(await page.locator('.modal-card').evaluate((el) => el.scrollTop)).toBe(0);

    // Click the middle of the picker: the pin is placed there, inside 0-100
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByRole('dialog').getByText(/Grid [A-Z]-\d+ · X [\d.]+% · Y [\d.]+%/)).toBeVisible();
  });
});
