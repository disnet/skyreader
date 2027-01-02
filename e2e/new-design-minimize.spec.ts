import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { seedSavedArticle, type TestUser } from './seed';

/**
 * The reading page in the new desktop design: closed to its spine by the title in its
 * row, and other readers' notes kept clear of the row beside it.
 */

const TITLES = ['A Desk by the Window', 'Keeping Fewer Things', 'The Slow Web'];
const page_ = (page: Page) => page.locator('.reader-overlay:visible');
const row = (page: Page) => page.getByRole('navigation', { name: 'Beside this page' });
const spine = (page: Page, title: string) => row(page).getByRole('button', { name: title }).first();
const text = (page: Page, i: number) =>
  page.locator('.reader-overlay:visible .reader-body p', { hasText: `Essay ${i} line 0 ` });
const minimize = (page: Page) => page_(page).getByRole('button', { name: 'Minimize' });

async function seed(user: TestUser, titles: string[]) {
  const entries: object[] = [];
  for (const [i, title] of titles.entries()) {
    const url = `https://ex${i}.test/essay`;
    const rkey = await seedSavedArticle(user, {
      url,
      title,
      domain: `ex${i}.test`,
      contentType: 'article',
      content: Array.from(
        { length: 40 },
        (_, n) => `<p>Essay ${i} line ${n} is long enough to be marked and scrolled past.</p>`
      )
        .concat(`<p>See <a href="https://ex${i + 1}.test/essay">the next</a>.</p>`)
        .join(''),
      wordCount: 700,
    });
    const key = `at://${user.did}/app.skyreader.feed.saved/${rkey}`;
    entries.push({ key, title, source: `ex${i}.test`, progressKeys: [key, url] });
  }
  return entries;
}

/** Open the second on the Desk. */
async function open(page: Page, user: TestUser, titles = TITLES) {
  const entries = await seed(user, titles);
  await page.addInitScript(
    ([key, desk]) =>
      sessionStorage.getItem('put') ??
      (localStorage.setItem(key, desk), sessionStorage.setItem('put', '1')),
    [`skyreader-desk:${user.did}`, JSON.stringify({ entries, recent: [] })]
  );
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: TITLES[1] }).click({ timeout: 15_000 });
  await expect(text(page, 1)).toBeVisible({ timeout: 15_000 });
  await expect(spine(page, TITLES[0])).toBeVisible();
}

const left = async (page: Page, title: string) =>
  (await row(page).locator('.spine', { hasText: title }).boundingBox())!.x;

/** The link in the open page, beside it. */
async function openLink(page: Page) {
  await expect(async () => {
    await page_(page).getByRole('link', { name: 'the next' }).click({ timeout: 1000 });
    await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click({ timeout: 1000 });
  }).toPass();
  await expect(page_(page)).toHaveCount(2);
}

const deskTitles = (page: Page, user: TestUser) =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)!).entries.map((e: { title: string }) => e.title),
    `skyreader-desk:${user.did}`
  );

test.describe('minimizing the page', () => {
  test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

  test('its title closes it to a spine in its place, and that opens it again', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const before = await left(page, TITLES[0]);
    await minimize(page).click();
    await expect(page_(page)).toHaveCount(0);
    await expect(row(page).locator('.spine .title')).toHaveText(TITLES);
    await expect(spine(page, TITLES[1])).toBeFocused();
    expect(await left(page, TITLES[0])).toBe(before);

    // The reader's keys have nothing to act on.
    await page.keyboard.press('e');
    await page.keyboard.press('Enter');
    await expect(page_(page)).toHaveCount(1);
    await expect(page_(page)).toBeFocused();

    // From the keyboard, partway down: it opens there again.
    await page_(page).evaluate((el) => el.scrollTo(0, 600));
    await page.keyboard.press('-');
    await expect(page_(page)).toHaveCount(0);
    await expect(page.locator('.reader-sheet')).toBeHidden();
    await spine(page, TITLES[1]).click();
    await expect(page_(page)).toHaveCount(1);
    expect(await page_(page).evaluate((el) => el.scrollTop)).toBe(600);

    await page.keyboard.press('-');
    await spine(page, TITLES[2]).click();
    await expect(text(page, 2)).toBeVisible();
    await expect(page_(page)).toBeFocused();
    await expect(row(page).locator('.spine .title')).toHaveText([TITLES[0], TITLES[1]]);

    // Escape from the row leaves everything where it is.
    await minimize(page).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.reader-overlay')).toHaveCount(0);
    expect(await deskTitles(page, testUser)).toEqual(TITLES);
  });

  test('Escape goes to what is open over the row, then leaves past every piece', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    // A link's page, then another in its place: Back would go to the first.
    await openLink(page);
    await spine(page, TITLES[0]).click();
    await expect(text(page, 0)).toBeVisible();
    await expect(page_(page)).toHaveCount(1);
    await minimize(page).click();
    await expect(page_(page)).toHaveCount(0);

    await page.keyboard.press('?');
    await expect(page.locator('.modal-backdrop')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-backdrop')).toHaveCount(0);
    await expect(spine(page, TITLES[0])).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(row(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/saved$/);
  });

  test('one gone on from is open when it is gone back to', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await minimize(page).click();
    await spine(page, TITLES[2]).click();
    await expect(text(page, 2)).toBeVisible();
    await spine(page, TITLES[1]).click();
    await expect(text(page, 1)).toBeVisible();
    await expect(page_(page)).toBeFocused();
  });

  test('a double-click closes it, and leaves the row alone', async ({
    authedPage: page,
    testUser,
  }) => {
    const titles = [...TITLES, 'A Closed Library'];
    await open(page, testUser, titles);
    await spine(page, titles[0]).click();
    await expect(text(page, 0)).toBeVisible();
    // Where the last piece's × comes to stand.
    const at = (await minimize(page).boundingBox())!;
    const x = (await page.locator('.reader-sheet').boundingBox())!.x + 3 * 58 + 23;
    expect(x).toBeGreaterThan(at.x);
    await page.mouse.dblclick(x, at.y + 8, { delay: 60 });
    await expect(page_(page)).toHaveCount(0);
    await expect(row(page).locator('.spine .title')).toHaveText(titles);
    await expect(spine(page, titles[0])).toBeFocused();
    expect(await deskTitles(page, testUser)).toEqual(titles);
  });

  test('the older of two, closed with no room for both, goes on to any piece', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await openLink(page);
    await page.keyboard.press('`');
    await page.setViewportSize({ width: 1050, height: 900 });
    await expect(page_(page)).toHaveCount(1);
    await expect(text(page, 1)).toBeVisible();
    await page.keyboard.press('-');
    await expect(page_(page)).toHaveCount(0);
    // The one it was beside.
    await spine(page, TITLES[2]).click();
    await expect(text(page, 2)).toBeVisible();
    await page.keyboard.press('-');
    await expect(page_(page)).toHaveCount(0);
    await spine(page, TITLES[0]).click();
    await expect(text(page, 0)).toBeVisible();
  });

  test('one taken off while closed goes back on when it is opened again', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await minimize(page).click();
    await row(page)
      .getByRole('button', { name: `Unpin “${TITLES[1]}”` })
      .click();
    await page.getByRole('button', { name: 'Find something to read' }).last().click();
    await page
      .getByRole('dialog', { name: 'Find something' })
      .getByRole('button', { name: TITLES[1] })
      .click();
    await expect(text(page, 1)).toBeVisible();
    await page_(page).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.reader-overlay')).toHaveCount(0);
    expect((await deskTitles(page, testUser)).sort()).toEqual([...TITLES].sort());
  });

  test('a drag by the title moves it, without closing it', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const at = (await minimize(page).boundingBox())!;
    await page.mouse.move(at.x + 40, at.y + 10);
    await page.mouse.down();
    await page.mouse.move(at.x + 20, at.y + 10);
    await page.mouse.move(at.x - 200, at.y + 10, { steps: 4 });
    await page.mouse.up();
    await expect(page_(page)).toHaveCount(1);
    await minimize(page).click();
    await expect(row(page).locator('.spine .title')).toHaveText([TITLES[1], TITLES[0], TITLES[2]]);
  });

  test('pieces taken off one by one leave the reader with the last', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await minimize(page).click();
    for (const title of [TITLES[1], TITLES[0]]) {
      await row(page)
        .getByRole('button', { name: `Unpin “${title}”` })
        .click();
      await expect(row(page).locator('.spine', { hasText: title })).toHaveCount(0);
    }
    await expect(spine(page, TITLES[2])).toBeFocused();
    await row(page)
      .getByRole('button', { name: `Unpin “${TITLES[2]}”` })
      .click();
    await expect(page.locator('.reader-overlay')).toHaveCount(0);
    await expect(page).toHaveURL(/\/saved$/);
    expect(await deskTitles(page, testUser)).toEqual([]);
  });

  test('of two pages, the other stays open', async ({ authedPage: page, testUser }) => {
    await page.setViewportSize({ width: 1800, height: 900 });
    await open(page, testUser);
    await spine(page, TITLES[2]).click();
    await expect(page_(page)).toHaveCount(2);
    await page_(page)
      .filter({ hasText: 'Essay 1 line 0 ' })
      .getByRole('button', { name: 'Minimize' })
      .click();
    await expect(page_(page)).toHaveCount(1);
    await expect(text(page, 2)).toBeVisible();
    await expect(row(page).locator('.spine .title')).toHaveText([TITLES[0], TITLES[1]]);

    // One opened from the row alone stands alone.
    await minimize(page).click();
    await expect(page_(page)).toHaveCount(0);
    await spine(page, TITLES[0]).click();
    await expect(text(page, 0)).toBeVisible();
    await expect(page_(page)).toHaveCount(1);
  });
});

test.describe('other readers’ notes', () => {
  test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

  test.beforeEach(async ({ authedPage: page }) => {
    await page.route('**/api/v2/margin-highlights', (route) =>
      route.fulfill({
        json: {
          capped: false,
          notes: [
            { exact: 'Essay 1 line 3 is long', note: 'Someone else said this' },
            { exact: 'Essay 1 line 6 is long', note: null },
          ].map(({ exact, note }, n) => ({
            did: `did:plc:reader${n}`,
            handle: `reader${n}.test`,
            displayName: `Reader ${n}`,
            avatar: null,
            createdAt: '2026-10-01T00:00:00Z',
            motivation: 'highlighting',
            note,
            selector: { type: 'TextQuoteSelector', exact, prefix: '', suffix: '' },
          })),
        },
      })
    );
  });

  test('stand clear of the row, with yours, or on the left when nothing is there', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const note = page.locator('.community-note');
    await expect(note).toContainText('Someone else said this');
    const sheet = async () => (await page.locator('.reader-sheet').boundingBox())!;
    const side = async () => {
      const [at, paper] = [await note.boundingBox(), await sheet()];
      if (!at) return 'nowhere';
      if (at.x >= paper.x + paper.width) return 'right';
      return at.x + at.width <= paper.x ? 'left' : 'over the page';
    };
    await expect.poll(side).toBe('right');
    // The one with no note keeps its bracket at the left, on the paper.
    const bare = page.getByRole('button', { name: 'Highlighted by Reader 1' });
    expect((await bare.boundingBox())!.x).toBeGreaterThan((await sheet()).x);

    // Your own note on the same passage comes first, and theirs moves down for it.
    const line = page.locator('.reader-body p', { hasText: /line 3 / });
    await line.dblclick();
    const add = page.getByRole('button', { name: 'Add a note' });
    await add.click({ position: { x: 4, y: 10 } });
    await page.keyboard.type('Mine');
    await page.keyboard.press('Escape');
    const mine = page.locator('.rail-slot[data-note]');
    await expect(mine).toContainText('Mine');
    await expect
      .poll(async () => {
        const [a, b] = [(await mine.boundingBox())!, (await note.boundingBox())!];
        return b.y - (a.y + a.height);
      })
      .toBeGreaterThan(8);

    // Full screen has the ground to itself.
    await page.setViewportSize({ width: 1700, height: 900 });
    await page.keyboard.press('f');
    await expect.poll(side).toBe('left');
  });
});
