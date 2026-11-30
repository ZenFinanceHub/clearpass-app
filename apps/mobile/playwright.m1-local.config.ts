// LOCAL ONLY: runs the M1 (#120/#123/#124) specs, which read
// BASE_URL, against an already-served local export. main's config (#109)
// refuses BASE_URL, hence this file. No webServer; never a remote URL.
import { defineConfig, devices } from '@playwright/test';
const BASE_URL = process.env.BASE_URL ?? '';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE_URL)) throw new Error('BASE_URL must be a loopback origin');
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: BASE_URL, trace: 'off', screenshot: 'only-on-failure', serviceWorkers: 'block' },
  outputDir: 'test-results-m1-local',
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
