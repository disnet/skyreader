import { test as base, type Page } from '@playwright/test';
import { seedTestUser, cleanupTestData, type TestUser } from './seed';

interface TestFixtures {
  /** What readers get until they turn on "Use the new design" in Settings. Tests
   *  have the new design unless they say `test.use({ oldDesign: true })`. */
  oldDesign: boolean;
  testUser: TestUser;
  authedPage: Page;
}

export const test = base.extend<TestFixtures>({
  oldDesign: [false, { option: true }],

  testUser: async ({}, use) => {
    const user = await seedTestUser();
    await use(user);
    await cleanupTestData(user);
  },

  authedPage: async ({ context, testUser, oldDesign }, use) => {
    // Set the session cookie so the backend recognizes us
    await context.addCookies([
      {
        name: 'session_id',
        value: testUser.sessionId,
        domain: '127.0.0.1',
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);

    const page = await context.newPage();

    // Navigate to a page so we can set localStorage
    await page.goto('/');

    // Set the auth localStorage so the frontend renders the main app (not WelcomePage)
    await page.evaluate(
      ({ handle, did, oldDesign }) => {
        localStorage.setItem(
          'skyreader-auth',
          JSON.stringify({
            user: {
              did,
              handle,
              displayName: 'Test User',
              // Seed plan limits so the settings "Plan" card renders its
              // subscription/save usage rows (gated on `auth.user.limits`).
              limits: {
                maxSubscriptions: 100,
                maxUrlSavesPerMonth: 100,
              },
            },
          })
        );
        localStorage.setItem(
          'skyreader-preferences',
          JSON.stringify({ feedsBySite: false, newDesign: !oldDesign })
        );
      },
      { handle: testUser.handle, did: testUser.did, oldDesign }
    );

    // Reload to pick up the localStorage auth state
    await page.reload();

    await use(page);
  },
});

export { expect } from '@playwright/test';
