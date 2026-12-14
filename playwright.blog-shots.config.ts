import { defineConfig, devices } from '@playwright/test';
import baseConfig from './playwright.config';

// Screenshots for a dev-log post (not committed to docs): same stack and
// fixtures as the docs shots, writing to BLOG_SHOTS_DIR.
export default defineConfig({
  ...baseConfig,
  testDir: './e2e-blog',
  retries: 0,
  reporter: 'list',
  timeout: 90_000,
  projects: [
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1200, height: 860 },
        deviceScaleFactor: 2,
        colorScheme: 'light',
        launchOptions: { executablePath: '/opt/pw-browsers/chromium' },
      },
    },
    {
      name: 'phone',
      use: {
        ...devices['Pixel 7'],
        colorScheme: 'light',
        launchOptions: { executablePath: '/opt/pw-browsers/chromium' },
      },
    },
  ],
});
