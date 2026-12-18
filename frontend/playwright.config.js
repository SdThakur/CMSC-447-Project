import { defineConfig } from '@playwright/test';

/**
 * D7 quality checks: screenshots at 375, 1024 and 1440px plus axe in a real
 * browser. Runs its own production preview on port 4317 with every API call
 * stubbed (see e2e/fixtures.js), so it never reaches a real backend.
 *
 *   npm run test:e2e            compare against the saved screenshots
 *   npm run test:e2e:update     accept the current look as the new baseline
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.js',
  timeout: 45_000,
  fullyParallel: true,
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/screenshots/{arg}{ext}',
  use: {
    baseURL: 'http://127.0.0.1:4317',
    // Use the installed Chrome, so no browser download is needed
    channel: 'chrome',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  },
  webServer: {
    command: 'npm run build && npx vite preview --host 127.0.0.1 --port 4317 --strictPort',
    url: 'http://127.0.0.1:4317',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
