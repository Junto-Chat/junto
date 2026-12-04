import { defineConfig } from '@playwright/test';

// UI smoke tests against the dev stack (`pnpm dev`: fake identities, no Docker).
// `pnpm e2e` starts the stack itself unless one is already running on :5173.
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  // All tests share one dev server (and its watchers/snapshots): one worker keeps timings predictable.
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    // Use a system browser instead of Playwright's download: PLAYWRIGHT_CHROMIUM=/usr/bin/chromium
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM }
      : {},
  },
  webServer: {
    // Fresh data each time the suite starts its own server (CI always does).
    command: 'rm -rf .dev/e2e-data .dev/e2e-workspace && pnpm dev',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 90_000,
    // The workspace alias matches the recorded Claude fixtures used by the AI tests.
    env: {
      JUNTO_DATA_DIR: '../../.dev/e2e-data',
      JUNTO_WORKSPACE_DIR: '../../.dev/e2e-workspace',
      JUNTO_WS_HOSTNAME: 'junto-fixture-ws',
      // Dev workspace container only (ADR 0006 addendum): lets main.dev.ts start despite /.dockerenv.
      ...(process.env.JUNTO_E2E_IN_CONTAINER === '1' ? { JUNTO_DEV_ALLOW_CONTAINER: '1' } : {}),
    },
  },
});
