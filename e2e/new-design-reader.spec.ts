import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedItemLabel, seedSavedArticle, type TestUser } from './seed';

/**
 * Reading in the new desktop design: the page lies on the ground under the
 * places bar, its notes beside it, the rest of the Desk as spines. Leaving a
 * page puts it on the Desk.
 */
async function seedPiece(user: TestUser, title: string, at?: number) {
  const url = `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/essay`;
  const rkey = await seedSavedArticle(user, {
    url,
    title,
    domain: new URL(url).host,
    contentType: 'article',
    content: Array.from(
      { length: 40 },
      (_, n) => `<p>Paragraph ${n} of “${title}”, an essay about reading on the web.</p>`
    ).join(''),
    wordCount: 900,
  });
  if (at === undefined) return rkey;
  await seedItemLabel(user, {
    itemKey: url,
    itemType: 'saved',
    label: 'readProgress',
    props: JSON.stringify({ paragraphIndex: at, totalParagraphs: 40, lastReadAt: Date.now() }),
  });
  return rkey;
}

async function openQueue(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem('skyreader-preferences', JSON.stringify({ newDesign: true }))
  );
  await page.goto('/saved');
}

const reader = (page: Page) => page.locator('.reader-overlay');
const card = (page: Page, title: string) =>
  page.locator('#app-scroll .bookmark-card', { hasText: title }).locator('.bookmark-content');
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const spines = (page: Page) => page.getByRole('navigation', { name: 'Your Desk' });
const sheets = (page: Page) =>
  page.getByRole('region', { name: 'Your Desk' }).getByRole('button', { name: /^Read “/ });

async function open(page: Page, title: string) {
  await card(page, title).click();
  await expect(reader(page).locator('.reader-title')).toHaveText(title);
}

async function leave(page: Page) {
  await page.keyboard.press('Escape');
  await expect(reader(page)).toHaveCount(0);
}

test.describe('Reading on the ground', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a page left is on the Desk, and the rest of the Desk stands beside the next', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece', 12);
    await seedPiece(testUser, 'Second Piece', 5);
    await seedPiece(testUser, 'Third Piece');
    await openQueue(page);

    await open(page, 'First Piece');
    await expect(spines(page)).toHaveCount(0);
    await leave(page);
    await open(page, 'Second Piece');
    await expect(spines(page).getByRole('button')).toHaveText([/First Piece/]);

    // The spine is the way to it, at its place, and this one takes its turn there.
    await spines(page)
      .getByRole('button', { name: /First Piece/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('First Piece');
    await expect(
      reader(page).locator('.reader-body p', { hasText: 'Paragraph 12 of' })
    ).toBeInViewport();
    await expect(spines(page).getByRole('button')).toHaveText([/Second Piece/]);

    // The places stay in reach, and going to one leaves the page too.
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(2);

    // Something for the empty place, which then opens.
    await page.getByRole('button', { name: 'Pick something to read' }).click();
    const find = page.getByRole('dialog', { name: 'Find something to read' });
    await expect(find.getByRole('button', { name: /First Piece/ })).toHaveCount(0);
    await find.getByRole('button', { name: /Third Piece/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');
    await expect(spines(page).getByRole('button')).toHaveCount(2);
    await leave(page);
    await expect(sheets(page)).toHaveCount(3);
  });

  test('a piece taken off the Desk, or archived, while it is open stays off', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Taken Off', 12);
    await seedPiece(testUser, 'Put Away', 12);
    await openQueue(page);
    await open(page, 'Taken Off');
    await leave(page);
    await open(page, 'Taken Off');
    await reader(page).getByRole('button', { name: /^Desk/ }).click();
    await page.getByRole('button', { name: 'Take this off the Desk' }).click();
    await page.keyboard.press('Escape');
    await leave(page);
    await open(page, 'Put Away');
    await page.keyboard.press('e');
    await expect(reader(page)).toHaveCount(0);
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(/\/home/);
    // Nothing on the Desk, so what's half read lies there: only one is.
    await expect(sheets(page)).toHaveCount(1);
    expect(
      await page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([k]) => k.startsWith('skyreader-desk:'))
          .flatMap(([, v]) => JSON.parse(v).entries)
      )
    ).toEqual([]);
  });

  test('the text keeps to the page and its notes to the ground beside it', async ({
    authedPage: page,
    testUser,
  }) => {
    const rkey = await seedPiece(testUser, 'Noted', 3);
    await seedPiece(testUser, 'Beside', 3);
    await seedItemLabel(testUser, {
      itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`,
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-noted',
            selector: { type: 'TextQuoteSelector', exact: 'Paragraph 3 of “Noted”' },
            note: 'Keep this one',
            createdAt: Date.now(),
          },
        ],
      }),
    });
    await openQueue(page);
    await open(page, 'Beside');
    await leave(page);
    await open(page, 'Noted');
    const passage = reader(page).locator('.reader-body p', { hasText: 'Paragraph 3 of' });
    for (const width of [1440, 1000]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(async () => {
        const sheet = (await page.locator('.reader-sheet').boundingBox())!;
        const text = (await passage.boundingBox())!;
        const note = (await reader(page).getByText('Keep this one').boundingBox())!;
        expect(text.x).toBeGreaterThan(sheet.x);
        expect(text.x + text.width).toBeLessThan(sheet.x + sheet.width);
        expect(note.x).toBeGreaterThan(sheet.x + sheet.width);
        const spine = spines(page).getByRole('button');
        const end = (await spine.count()) ? (await spine.first().boundingBox())!.x : width;
        expect(note.x + note.width).toBeLessThanOrEqual(end);
      }).toPass();
    }
  });

  test('turned page by page, it has the window to itself', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'In Pages', 3);
    await openQueue(page);
    await open(page, 'In Pages');
    const top = async () => (await reader(page).boundingBox())!.y;
    expect(await top()).toBeGreaterThan(50);
    await reader(page).getByRole('button', { name: 'Switch to paged view' }).click();
    await expect.poll(top).toBe(0);
    await expect(page.locator('.reader-sheet')).toHaveCount(0);
    await reader(page).getByRole('button', { name: 'Scroll', exact: true }).click();
    await expect.poll(top).toBeGreaterThan(50);
  });
});
