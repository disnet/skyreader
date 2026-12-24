import { defineConfig, devices } from '@playwright/test';

// The reader page in the two phones' browser engines, at a phone's size. Locally only
// the engines you have installed: `npx playwright test --project chromium`.
const phone = { viewport: { width: 390, height: 660 }, hasTouch: true };

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...phone,
        // For a machine with its own Chromium.
        launchOptions: { executablePath: process.env.CHROMIUM_PATH },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], ...phone } },
  ],
});
