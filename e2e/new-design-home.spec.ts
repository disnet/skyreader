import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedItemLabel, seedSavedArticle, type TestUser } from './seed';

/**
 * Home in the new desktop design: the Desk's pieces lie at the top as pages, at
 * the place each was left. With nothing on it, what's half read lies there.
 */
const paragraphs = (title: string) =>
  Array.from(
    { length: 40 },
    (_, n) => `<p>Paragraph ${n} of “${title}”, an essay about reading on the web.</p>`
  ).join('');

async function seedPiece(user: TestUser, title: string, at?: number) {
  const url = `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/essay`;
  await seedSavedArticle(user, {
    url,
    title,
    domain: new URL(url).host,
    contentType: 'article',
    content: paragraphs(title),
    wordCount: 900,
  });
  if (at === undefined) return;
  await seedItemLabel(user, {
    itemKey: url,
    itemType: 'saved',
    label: 'readProgress',
    props: JSON.stringify({ paragraphIndex: at, totalParagraphs: 40, lastReadAt: Date.now() }),
  });
}

async function switchOn(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem('skyreader-preferences', JSON.stringify({ newDesign: true }))
  );
}

const desk = (page: Page) => page.getByRole('region', { name: 'Your Desk' });
const continueLane = (page: Page) => page.getByRole('region', { name: 'Continue reading' });
const reader = (page: Page) => page.locator('.reader-overlay');

test.describe('Home as the Desk', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('half-read pieces lie at the top, at their place, until something is on the Desk', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Half Read One', 12);
    await seedPiece(testUser, 'Half Read Two', 20);
    await seedPiece(testUser, 'Never Opened');
    await switchOn(page);
    await page.goto('/home');

    const sheet = desk(page).getByRole('button', { name: 'Read “Half Read One”' });
    await expect(sheet).toContainText('Paragraph 12 of', { timeout: 15_000 });
    await expect(sheet).not.toContainText('Paragraph 11 of');
    await expect(desk(page).getByRole('listitem')).toHaveCount(2);
    // Not twice on one page.
    await expect(continueLane(page)).toHaveCount(0);

    // It opens where the page showed it.
    await sheet.click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Half Read One');
    await expect(
      reader(page).locator('.reader-body p', { hasText: 'Paragraph 12 of' })
    ).toBeInViewport();

    // Put on the Desk, it lies there alone, and the other is back in its lane.
    await reader(page).getByRole('button', { name: /^Desk/ }).click();
    await page.getByRole('button', { name: 'Put this on the Desk' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(reader(page)).toHaveCount(0);
    await expect(desk(page).getByRole('listitem')).toHaveCount(1);
    await expect(continueLane(page).getByText('Half Read Two')).toBeVisible();
    await expect(continueLane(page).getByText('Half Read One')).toHaveCount(0);

    // Still there on the next start, and it can be taken off.
    await page.reload();
    await expect(sheet).toContainText('Paragraph 12 of', { timeout: 15_000 });
    await desk(page).getByRole('button', { name: 'Take “Half Read One” off the Desk' }).click();
    await expect(desk(page).getByRole('listitem')).toHaveCount(2);
  });

  test('a finished or archived piece no longer lies there', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Read To The End', 12);
    await switchOn(page);
    await page.goto('/home');
    await desk(page).getByRole('button', { name: 'Read “Read To The End”' }).click();
    await reader(page).getByRole('button', { name: /^Desk/ }).click();
    await page.getByRole('button', { name: 'Put this on the Desk' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    await expect(reader(page)).toHaveCount(0);
    await expect(desk(page)).toHaveCount(0);
  });

  test('the old design keeps its Continue reading lane', async ({ authedPage: page, testUser }) => {
    await seedPiece(testUser, 'Half Read One', 12);
    await page.goto('/home');
    await expect(continueLane(page).getByText('Half Read One')).toBeVisible({ timeout: 15_000 });
    await expect(desk(page)).toHaveCount(0);
  });

  test('the switcher still opens from the keyboard', async ({ authedPage: page }) => {
    await switchOn(page);
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press('g');
    await expect(page.getByPlaceholder('Quick switch...')).toBeFocused();
  });
});
