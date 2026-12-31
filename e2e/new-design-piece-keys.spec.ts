import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedItemLabel, seedSavedArticle, seedShelfCollection, type TestUser } from './seed';

/** `j`, `k`, `Enter`, `e`, `p` and `o` on Home, the Shelf and Highlights in the new design. */
test.use({ viewport: { width: 1440, height: 900 } });

const PIECES = ['First Piece', 'Second Piece', 'Third Piece'];
const urlOf = (title: string) => `https://${title.toLowerCase().replace(' ', '-')}.example/essay`;

async function seedPieces(user: TestUser) {
  const rkeys: string[] = [];
  for (const title of PIECES) {
    rkeys.push(
      await seedSavedArticle(user, {
        url: urlOf(title),
        title,
        domain: new URL(urlOf(title)).host,
        contentType: 'article',
        content: Array.from({ length: 30 }, (_, n) => `<p>Words ${n} of ${title}.</p>`).join(''),
        wordCount: 900,
      })
    );
  }
  return rkeys;
}

const readerTitle = (page: Page) => page.locator('.reader-overlay:visible .reader-title');
const focused = (page: Page) => page.locator('[data-step]:focus');
const step = (page: Page, name: string) => page.locator('[data-step]', { hasText: name });

test('on the Shelf, j and k go along the piles, and through one that Enter opens', async ({
  authedPage: page,
  testUser,
}) => {
  const rkeys = await seedPieces(testUser);
  await seedShelfCollection(testUser, { id: 'c1', name: 'Essays', position: 0, items: rkeys });
  // From another page's own j and k.
  await page.goto('/saved');
  await expect(page.locator('.bookmark-card')).toHaveCount(3);
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await expect(step(page, 'Essays')).toBeVisible();
  await page.keyboard.press('j');
  await expect(focused(page)).toContainText('Everything');
  await page.keyboard.press('j');
  await expect(focused(page)).toContainText('Essays');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Essays', level: 1 })).toBeFocused();
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await expect(focused(page)).toHaveText('Second Piece');

  // The reader's own while it's open, and on from the same piece after.
  await page.keyboard.press('Enter');
  await expect(readerTitle(page)).toHaveText('Second Piece');
  await page.keyboard.press('j');
  await page.keyboard.press('Escape');
  await expect(readerTitle(page)).toHaveCount(0);
  await page.keyboard.press('j');
  await expect(focused(page)).toHaveText('Third Piece');
  await page.keyboard.press('k');
  await expect(focused(page)).toHaveText('Second Piece');
});

test('on the Shelf, e finishes the focused piece, p pins it and o opens the original', async ({
  authedPage: page,
  testUser,
}) => {
  const rkeys = await seedPieces(testUser);
  await seedShelfCollection(testUser, { id: 'c1', name: 'Essays', position: 0, items: rkeys });
  await page.goto('/shelf?collection=c1&show=queue');
  await expect(page.locator('.shelf-card')).toHaveCount(3);
  // With nothing focused they do nothing.
  await page.keyboard.press('e');
  await expect(page.locator('.shelf-card')).toHaveCount(3);
  await page.keyboard.press('j');
  await expect(focused(page)).toHaveText('First Piece');
  await page.keyboard.press('e');
  await expect(page.locator('.shelf-card')).toHaveCount(2);
  // What took its place has the keys.
  await expect(focused(page)).toHaveText('Second Piece');
  await page.keyboard.press('p');
  await expect(page.getByText('Pinned to your Desk', { exact: true })).toBeVisible();
  await page.context().route('**/*.example/**', (route) => route.fulfill({ body: 'original' }));
  const [original] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('o')]);
  expect(original.url()).toBe(urlOf('Second Piece'));
  await original.close();
  await page.keyboard.press('g');
  await page.keyboard.press('h');
  await expect(
    page
      .getByRole('region', { name: 'Your Desk' })
      .getByRole('button', { name: 'Read “Second Piece”' })
  ).toBeVisible();
});

test('on Home, the keys go from the Desk into the lanes, and act on the focused card', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPieces(testUser);
  await page.goto('/home');
  const lane = page.getByRole('region', { name: 'Recently saved' });
  await expect(lane.locator('.lane-card')).toHaveCount(3);
  const desk = page.getByRole('region', { name: 'Your Desk' });
  await lane.locator('.lane-card', { hasText: 'Second Piece' }).focus();
  await page.keyboard.press('p');
  const sheet = desk.getByRole('button', { name: 'Read “Second Piece”' });
  await expect(sheet).toBeVisible();
  // Up from the lanes to the piece on the Desk.
  for (let n = 0; n < 12 && !(await sheet.evaluate((el) => el === document.activeElement)); n++) {
    await page.keyboard.press('k');
  }
  await expect(sheet).toBeFocused();
  await page.keyboard.press('e');
  await expect(sheet).toHaveCount(0);
  await expect(focused(page)).toHaveCount(1);
  // Nor behind a dialog.
  await page.getByRole('button', { name: 'Arrange Home' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('j');
  await expect(focused(page)).toHaveCount(0);
});

test('in Highlights, j and k go from passage to passage, and Enter opens the article', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPieces(testUser);
  const now = Date.now();
  await seedItemLabel(testUser, {
    itemKey: urlOf('First Piece'),
    itemType: 'saved',
    label: 'highlights',
    props: JSON.stringify({
      highlights: [1, 2, 3].map((n) => ({
        id: `h${n}`,
        selector: {
          type: 'TextQuoteSelector',
          exact: `Words ${n} of First Piece.`,
          prefix: '',
          suffix: '',
        },
        createdAt: now + n,
      })),
    }),
  });
  await page.goto('/highlights');
  await expect(page.locator('.passage-quote')).toHaveCount(3);
  await page.keyboard.press('j');
  const first = await focused(page).textContent();
  await page.keyboard.press('j');
  await expect(focused(page)).not.toHaveText(first!);
  await page.keyboard.press('k');
  await expect(focused(page)).toHaveText(first!);
  await page.keyboard.press('Enter');
  await expect(readerTitle(page)).toHaveText('First Piece');
});

test.describe('the old design', () => {
  test.use({ oldDesign: true });
  test('has none of them on the Shelf', async ({ authedPage: page, testUser }) => {
    await seedPieces(testUser);
    await page.goto('/shelf');
    await expect(page.locator('.shelf-card')).toHaveCount(3);
    await page.keyboard.press('j');
    await expect(focused(page)).toHaveCount(0);
  });
});
