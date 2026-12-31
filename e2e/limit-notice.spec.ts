import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

// The upgrade prompt shown when a reader hits a plan limit. Two things have to
// hold everywhere it appears: it names the wall honestly and offers a route to
// /supporter, and it says "park", never "remove" — over-limit feeds are kept,
// not destroyed, and copy that says otherwise tells readers to throw away data.
//
// The limit is forced through the client-side pre-check (auth.user.limits, in
// localStorage and in a stubbed /api/auth/me) rather than by editing backend
// config, so the suite never depends on a temporary edit to tier-limits.ts
// being reverted.

/**
 * Rewrite the plan so the app believes this reader is at/over a cap: in the
 * cached user, and in `/api/auth/me`, which the app shell re-reads on every
 * boot so a real plan change reaches an open session.
 */
async function setPlan(
  page: Page,
  plan: { tier?: string; maxSubscriptions?: number; maxUrlSavesPerMonth?: number }
) {
  const user = await page.evaluate((p) => {
    const raw = localStorage.getItem('skyreader-auth');
    const parsed = raw ? JSON.parse(raw) : { user: {} };
    parsed.user = {
      ...parsed.user,
      tier: p.tier ?? parsed.user.tier,
      limits: {
        maxSubscriptions: p.maxSubscriptions ?? 100,
        maxMirroredSubscriptions: 1000,
        maxUrlSavesPerMonth: p.maxUrlSavesPerMonth ?? 100,
      },
    };
    localStorage.setItem('skyreader-auth', JSON.stringify(parsed));
    return parsed.user;
  }, plan);
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: user }));
  await page.reload();
}

/** Follow a site from the "+" control's Add dialog. */
async function openAddFeedModal(page: Page) {
  await page.locator('button.add-trigger[aria-label="Add"]:visible').first().click();
  await page.getByRole('textbox', { name: 'A link, a website or an @name' }).fill('example.com');
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
}

test.describe('Limit notice', () => {
  test('a free reader at the feed cap is told to park, and offered the upgrade', async ({
    authedPage,
  }) => {
    await setPlan(authedPage, { maxSubscriptions: 0 });

    await openAddFeedModal(authedPage);

    const notice = authedPage.locator('.limit-notice');
    await expect(notice).toBeVisible({ timeout: 15_000 });

    // Says what happened, and what to do about it, in the parking model.
    await expect(notice).toContainText('active limit');
    await expect(notice).toContainText('Park a feed');
    // The old copy told readers to destroy feeds. It must not come back.
    await expect(notice).not.toContainText('Remove some feeds');

    // And offers exactly one route out.
    const upgrade = notice.getByRole('link', { name: 'Become a Supporter' });
    await expect(upgrade).toBeVisible();
    await expect(upgrade).toHaveAttribute('href', '/supporter');
  });

  // The upsell is a link, and the modals that carry it are rendered by the
  // persistent shell — so before Modal watched for navigation, taking the offer
  // landed the reader on /supporter with the dialog still over the page.
  test('taking the offer leaves the modal behind', async ({ authedPage }) => {
    await setPlan(authedPage, { maxSubscriptions: 0 });

    await openAddFeedModal(authedPage);
    const notice = authedPage.locator('.limit-notice');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(authedPage.locator('.modal-backdrop')).toBeVisible();

    await notice.getByRole('link', { name: 'Become a Supporter' }).click();

    await expect(authedPage).toHaveURL(/\/supporter/);
    await expect(authedPage.locator('.modal-backdrop')).toHaveCount(0);
  });

  test('a Supporter at their own ceiling gets the fact with no sales pitch', async ({
    authedPage,
  }) => {
    await setPlan(authedPage, { tier: 'supporter', maxSubscriptions: 0 });

    await openAddFeedModal(authedPage);

    const notice = authedPage.locator('.limit-notice');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(notice).toContainText('active limit');
    await expect(notice.getByRole('link', { name: 'Become a Supporter' })).toHaveCount(0);
  });
});

test.describe('Supporter page', () => {
  test('offers a free reader the features that send them there', async ({ authedPage }) => {
    await authedPage.goto('/supporter');
    const list = authedPage.locator('.plan-features');
    for (const name of ['AI apps', 'Obsidian and Zotero sync', 'Newsletters by email', 'PDFs']) {
      await expect(list).toContainText(name);
    }
    await expect(authedPage.getByRole('heading', { level: 1 })).toHaveText('Become a Supporter');
  });

  test('after paying: first steps, and the way back', async ({ authedPage: page }) => {
    await page.goto('/settings/library');
    // A navigation within the app, as every limit's link is.
    await page.getByRole('button', { name: 'Account and more' }).click();
    await page.getByRole('link', { name: 'Become a Supporter' }).click();
    await expect(page).toHaveURL(/\/supporter$/);

    const user = await page.evaluate(async () => {
      const raw = localStorage.getItem('skyreader-auth');
      return raw ? JSON.parse(raw).user : {};
    });
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({ json: { ...user, tier: 'supporter', tierSource: 'polar_subscription' } })
    );
    await page.goto('/supporter?checkout=success');

    await expect(page.getByRole('heading', { name: 'Start here' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('link', { name: 'Get your address' })).toHaveAttribute(
      'href',
      '/settings/newsletters'
    );
    await page.getByRole('link', { name: 'Back to where you were' }).click();
    await expect(page).toHaveURL(/\/settings\/library$/);
  });
});
