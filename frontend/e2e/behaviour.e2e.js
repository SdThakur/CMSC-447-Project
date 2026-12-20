import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';

const AXE_PATH = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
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

  // Exactly one New punch button at every width, on either side of the 820px switch
  for (const width of [375, 820, 821, 1024, 1440]) {
    test(`exactly one New punch button shows at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, '/dashboard', 'main');
      const count = await page.locator(':is(button, a):visible').evaluateAll((els) => els.filter((el) => {
        const name = (el.getAttribute('aria-label') || el.textContent || '').trim();
        return name === 'New punch item' || name === 'New punch';
      }).length);
      expect(count).toBe(1);
    });
  }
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

  test('coming back to a sheet keeps the zoom you left it at', async ({ page }) => {
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    await zoomIn.click();
    await zoomIn.click();
    await page.waitForTimeout(500); // the view is saved once it settles
    const left = await zoomPercent(page);

    await page.getByRole('navigation', { name: 'Main' }).first().getByRole('button', { name: /^Dashboard/ }).click();
    await page.getByRole('button', { name: 'Open blueprint' }).click();
    await page.locator('.sheet-pin').first().waitFor();

    expect(await zoomPercent(page)).toBe(left);
  });

  test('Darker lines darkens the drawing and stays on after a reload', async ({ page }) => {
    const drawing = page.locator('img[src*="fixtures.test/sheet"]');
    await expect(drawing).toHaveCSS('filter', 'none');
    await page.getByRole('button', { name: 'Layers' }).click();
    await page.getByRole('checkbox', { name: 'Darker lines' }).check();
    await expect(drawing).toHaveCSS('filter', /contrast/);

    await page.reload();
    await page.locator('.sheet-pin').first().waitFor();
    await expect(drawing).toHaveCSS('filter', /contrast/);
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
    await expect(dialog.locator('.np-pin-status__value')).toHaveText(/Grid [A-Z]-\d+ \([\d.]+%, [\d.]+%\)/);
  });
});

/** Read "Grid D-3 (37.7%, 49.9%)" from the form. */
async function placedSpot(page) {
  const text = await page.getByRole('dialog').locator('.np-pin-status__value').innerText();
  const m = /\(([\d.]+)%, ([\d.]+)%\)/.exec(text);
  return { x: Number(m[1]), y: Number(m[2]) };
}

/** Click the point at (fx, fy) of a drawing element's box. */
async function clickDrawingAt(page, box, fx, fy) {
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}

async function openFormFromRail(page) {
  await page.locator('.desktop-rail').getByLabel('New punch item').click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Building').selectOption('albin-o-kuhn-library');
  await form.getByLabel('Floor').selectOption('1st Floor');
  await expect(form.getByRole('application')).toBeVisible();
  return form;
}

test.describe('the form', () => {
  test('wheel bursts in the drawing stay small and never scroll the form', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
    const form = await openFormFromRail(page);
    const hudZoom = form.locator('.sheet-picker__zoom');
    await expect(hudZoom).toHaveText('100%');

    const box = await form.getByRole('application').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 60; i += 1) await page.mouse.wheel(0, -4);
    await page.waitForTimeout(200);
    const zoomed = Number((await hudZoom.innerText()).replace('%', ''));
    expect(zoomed).toBeGreaterThan(100);
    expect(zoomed).toBeLessThan(200);
    expect(await form.locator('.np-pane--details').evaluate((el) => el.scrollTop)).toBe(0);
  });

  test('the same spot on the drawing gives the same x/y from the viewer and from the form', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/blueprints?sheet=sht-e2e-1', '.sheet-pin', { sheets: [sheetInBuilding] });

    // Viewer: New punch here, click 40% across and 55% down the drawing
    await page.getByRole('button', { name: 'New punch here' }).click();
    const viewerSheet = await page.evaluate(() => {
      const node = [...document.querySelectorAll('main div')].find((d) => String(d.style.transform).includes('scale('));
      const r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    await clickDrawingAt(page, viewerSheet, 0.4, 0.55);
    const fromViewer = await placedSpot(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

    // Form: same sheet, same point of the drawing
    const form = await openFormFromRail(page);
    const pickerSheet = await form.locator('.sheet-picker__sheet').boundingBox();
    await clickDrawingAt(page, pickerSheet, 0.4, 0.55);
    const fromForm = await placedSpot(page);

    expect(Math.abs(fromViewer.x - 40)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(fromViewer.y - 55)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(fromForm.x - fromViewer.x)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(fromForm.y - fromViewer.y)).toBeLessThanOrEqual(0.3);
  });

  test('on a phone it is two steps, and Next asks for the pin first', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
    await page.locator('.mobile-new-punch').click();
    const form = page.getByRole('dialog');
    await form.getByLabel('Building').selectOption('albin-o-kuhn-library');
    await form.getByLabel('Floor').selectOption('1st Floor');

    await form.getByRole('button', { name: 'Next: details' }).click();
    await expect(form.locator('.np-pin-status')).toHaveText(/Place the pin on the drawing\./);
    await expect(form.getByLabel(/Title/)).toBeHidden();

    const box = await form.locator('.sheet-picker__sheet').boundingBox();
    await clickDrawingAt(page, box, 0.5, 0.5);
    await form.getByRole('button', { name: 'Next: details' }).click();
    await expect(form.getByLabel(/Title/)).toBeVisible();
    await expect(form.locator('.np-placed')).toBeVisible();
    // The sticky footer stays on screen
    const footer = await form.locator('.np-footer').boundingBox();
    expect(footer.y + footer.height).toBeLessThanOrEqual(812);
  });
});

test.describe('the form looks right', () => {
  for (const [width, height] of [[375, 812], [1024, 768], [1440, 900]]) {
    test(`at ${width}px, both steps`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
      if (width < 821) await page.locator('.mobile-new-punch').click();
      else await page.locator('.desktop-rail').getByLabel('New punch item').click();
      const form = page.getByRole('dialog');
      await form.getByLabel('Building').selectOption('albin-o-kuhn-library');
      await form.getByLabel('Floor').selectOption('1st Floor');
      const box = await form.locator('.sheet-picker__sheet').boundingBox();
      await clickDrawingAt(page, box, 0.62, 0.35);
      const shot = { animations: 'disabled', maxDiffPixelRatio: 0.01 };
      await expect(page).toHaveScreenshot(`new-punch-location-${width}.png`, shot);
      if (width < 1024) {
        await form.getByRole('button', { name: 'Next: details' }).click();
        await expect(page).toHaveScreenshot(`new-punch-details-${width}.png`, shot);
      }
    });
  }

  test('has no serious accessibility issues, contrast included', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
    await openFormFromRail(page);
    await page.addScriptTag({ path: AXE_PATH });
    const violations = await page.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const res = await axe.run(document.querySelector('.np-dialog'), { resultTypes: ['violations'] });
      return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ')) }));
    });
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
  });
});

test.describe('the form in dark mode', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('punchlist-theme', 'dark'));
  });

  test('looks right at 1440px, drawing still on white paper', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
    const form = await openFormFromRail(page);
    await form.getByLabel('Building').selectOption('albin-o-kuhn-library');
    await form.getByLabel('Floor').selectOption('1st Floor');
    await page.waitForLoadState('networkidle');
    const paper = await form.locator('.sheet-picker__sheet').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(paper).toBe('rgb(255, 255, 255)');
    await expect(page).toHaveScreenshot('dark-new-punch-1440.png', { animations: 'disabled', maxDiffPixelRatio: 0.01 });
  });

  test('has no serious accessibility issues, contrast included', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
    await openFormFromRail(page);
    await page.addScriptTag({ path: AXE_PATH });
    const violations = await page.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const res = await axe.run(document.querySelector('.np-dialog'), { resultTypes: ['violations'] });
      return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} :: ${(n.any[0]?.message || '').slice(0, 120)}`) }));
    });
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
  });
});

test('creating a punch item saves the spot, confirms, and offers View on drawing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/dashboard', 'main', { sheets: [sheetInBuilding] });
  const created = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/.*pins/.test(new URL(r.url()).pathname));
  const form = await openFormFromRail(page);
  const box = await form.locator('.sheet-picker__sheet').boundingBox();
  await clickDrawingAt(page, box, 0.3, 0.6);
  await form.getByLabel(/Title/).fill('Loose closer arm');
  await form.getByRole('radio', { name: 'Electrical' }).click();
  await form.getByRole('button', { name: 'Create punch item' }).click();

  const body = (await created).postDataJSON();
  expect(body).toMatchObject({ title: 'Loose closer arm', trade: 'EL', sheet_id: 'sht-e2e-1' });
  expect(Math.abs(body.x_pct - 30)).toBeLessThanOrEqual(0.3);
  expect(Math.abs(body.y_pct - 60)).toBeLessThanOrEqual(0.3);

  await expect(page.getByRole('dialog')).toHaveCount(0);
  const toast = page.locator('.ui-toast');
  await expect(toast).toContainText('Punch item #104 created.');
  await toast.getByRole('button', { name: 'View on drawing' }).click();
  await expect(page).toHaveURL(/blueprints/);
});

test.describe('dashboard bulk actions', () => {
  test('select two items, mark them resolved, then Undo puts them back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const statusCalls = [];
    page.on('request', (req) => {
      const m = new URL(req.url()).pathname.match(/^\/api\/pins\/([^/]+)\/status$/);
      if (m && req.method() === 'PATCH') statusCalls.push([m[1], req.postDataJSON().status]);
    });
    await open(page, '/dashboard', '.dashboard-table');

    const row = (n) => page.getByRole('row').filter({ hasText: `#${n}` });
    await page.getByRole('checkbox', { name: 'Select #101' }).check();
    await page.getByRole('checkbox', { name: 'Select #102' }).check();
    const bar = page.getByRole('region', { name: 'Actions for selected items' });
    await expect(bar).toContainText('2 selected');

    await bar.getByRole('combobox', { name: 'New status for the selected items' }).selectOption('Resolved');
    await bar.getByRole('button', { name: 'Apply' }).click();

    await expect(page.getByText('2 items marked resolved.')).toBeVisible();
    await expect(row(101)).toContainText('Resolved');
    await expect(row(102)).toContainText('Resolved');
    expect(statusCalls).toEqual(expect.arrayContaining([['pin-e2e-101', 'Resolved'], ['pin-e2e-102', 'Resolved']]));

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Undone. 2 items back to their previous status.')).toBeVisible();
    await expect(row(101)).not.toContainText('Resolved');
    expect(statusCalls).toHaveLength(4);
  });
});

test('Mark resolved in the pin panel offers Undo, which reopens the item', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/blueprints?sheet=sht-e2e-1', '.sheet-pin');
  await page.locator('.sheet-pin[title^="#101"]').click();
  await page.getByRole('button', { name: 'Mark resolved' }).click();

  const toast = page.locator('.ui-toast');
  await expect(toast).toContainText('Punch item #101 marked resolved.');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toContainText('Undone. Punch item #101 is open again.');
  await expect(page.getByRole('button', { name: 'Mark resolved' })).toBeVisible();
});
