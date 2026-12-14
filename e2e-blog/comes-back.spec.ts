import { test, expect } from '../e2e/fixtures';
import { seedItemLabel, seedSavedArticle } from '../e2e/seed';
import { DAY, ESSAY, openSaved, prettifyAccount, quote, seedEssay, shootRegion, shot } from './shared';

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop shots');
});

test('end of an article: Come back to this and Watch for updates', async ({ authedPage: page, testUser }) => {
  const { uri } = await seedEssay(testUser);
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  const row = reader.locator('.come-back');
  await expect(row.getByRole('button', { name: /Come back to this/ })).toBeVisible({ timeout: 15_000 });
  await expect(row.getByRole('button', { name: 'Watch for updates' })).toBeEnabled({ timeout: 15_000 });
  await row.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 0));
  const last = reader.locator('.reader-body p').last();
  await shootRegion(page, last, row, 'come-back-row');

  await row.getByRole('button', { name: /Come back to this/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Come back to this' });
  await expect(dialog).toBeVisible();
  await shootRegion(page, dialog, dialog, 'come-back-picker', 16);
});

test('Back again lane on Home', async ({ authedPage: page, testUser }) => {
  await seedEssay(testUser);
  await seedItemLabel(testUser, {
    itemKey: ESSAY.url,
    itemType: 'saved',
    label: 'resurface',
    props: JSON.stringify({ at: Date.now() - DAY, setAt: Date.now() - 31 * DAY }),
  });
  await prettifyAccount(page);
  await page.goto('/home');
  const lane = page.getByRole('region', { name: 'Back again' });
  await expect(lane).toBeVisible({ timeout: 15_000 });
  await shootRegion(page, lane, lane, 'back-again-lane');
});

test('earlier readings', async ({ authedPage: page, testUser }) => {
  const { uri } = await seedEssay(testUser);
  const first = Date.now() - 90 * DAY;
  const second = Date.now() - DAY;
  await seedItemLabel(testUser, {
    itemKey: uri,
    itemType: 'saved',
    label: 'highlights',
    props: JSON.stringify({
      highlights: [
        quote('A note in the margin is not decoration on top of reading', first + DAY, {
          note: 'Is it, though? Some notes really are just decoration.',
        }),
        quote('Every mark is a small decision about what matters', first + DAY + 1000),
        quote('you are reviewing a previous self in conversation with it', second + 1000, {
          note: 'Exactly what this feels like now.',
        }),
      ],
    }),
  });
  await seedItemLabel(testUser, {
    itemKey: uri,
    itemType: 'saved',
    label: 'readings',
    props: JSON.stringify({ readings: [{ startedAt: first }, { startedAt: second }] }),
  });
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  await expect(page.getByText(/Your second reading · first read/)).toBeVisible({ timeout: 15_000 });
  await expect(reader.locator('mark.highlight[data-reading="earlier"]')).toHaveCount(2);
  await shot(page, 'earlier-readings');
});
