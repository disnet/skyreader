import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { fromMore } from './reader-row';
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
  const rkey = await seedSavedArticle(user, {
    url,
    title,
    domain: new URL(url).host,
    contentType: 'article',
    content: paragraphs(title),
    wordCount: 900,
  });
  const key = `at://${user.did}/app.skyreader.feed.saved/${rkey}`;
  if (at === undefined) return key;
  await seedItemLabel(user, {
    itemKey: url,
    itemType: 'saved',
    label: 'readProgress',
    props: JSON.stringify({ paragraphIndex: at, totalParagraphs: 40, lastReadAt: Date.now() }),
  });
  return key;
}

const desk = (page: Page) => page.getByRole('region', { name: 'Your Desk' });
const sheets = (page: Page) => desk(page).getByRole('button', { name: /^Read “/ });
const clear = (page: Page) => desk(page).getByRole('heading', { name: 'Your Desk is clear' });
const continueLane = (page: Page) => page.getByRole('region', { name: 'Continue reading' });
const recentLane = (page: Page) => page.getByRole('region', { name: 'Recently saved' });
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
    await page.goto('/home');

    const sheet = desk(page).getByRole('button', { name: 'Read “Half Read One”' });
    await expect(sheet).toContainText('Paragraph 12 of', { timeout: 15_000 });
    await expect(sheet).not.toContainText('Paragraph 11 of');
    await expect(sheets(page)).toHaveCount(2);
    // Not twice on one page.
    await expect(continueLane(page)).toHaveCount(0);

    // It opens where the page showed it.
    await sheet.click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Half Read One');
    await expect(
      reader(page).locator('.reader-body p', { hasText: 'Paragraph 12 of' })
    ).toBeInViewport();

    // Going back with it open leaves it on the Desk, alone. The other is with the rest of what's saved.
    await page.goBack();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(1);
    await expect(clear(page)).toHaveCount(0);
    await expect(continueLane(page)).toHaveCount(0);
    await expect(recentLane(page).getByRole('button', { name: /Half Read Two/ })).toBeVisible();

    // Still there on the next start, and it can be taken off.
    await page.reload();
    await expect(sheet).toContainText('Paragraph 12 of', { timeout: 15_000 });
    await desk(page).getByRole('button', { name: 'Take “Half Read One” off the Desk' }).click();
    await expect(sheets(page)).toHaveCount(2);
    // What's half read is back, but not as the Desk.
    await expect(clear(page)).toBeVisible();
    await expect(desk(page).getByRole('heading', { name: 'Continue reading' })).toBeVisible();

    // A piece closed is off the Desk too.
    await sheet.click();
    await reader(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(clear(page)).toBeInViewport();
  });

  test('a finished or archived piece no longer lies there', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Read To The End', 12);
    await page.goto('/home');
    await desk(page).getByRole('button', { name: 'Read “Read To The End”' }).click();
    await fromMore(page, /^Desk/);
    await page.getByRole('button', { name: 'Put this on the Desk' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(0);
  });

  test('a deleted piece leaves the Desk with its save', async ({ authedPage: page, testUser }) => {
    await seedPiece(testUser, 'Not Wanted', 12);
    await page.goto('/home');
    await desk(page).getByRole('button', { name: 'Read “Not Wanted”' }).click();
    await fromMore(page, /^Desk/);
    await page.getByRole('button', { name: 'Put this on the Desk' }).click();
    await page.keyboard.press('Escape');
    await fromMore(page, 'More', 'Delete');
    await page.getByRole('menuitem', { name: 'Confirm delete?' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(0);
  });

  test('a piece this device cannot find says so each time, and closing still works', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Half Read One', 12);
    await page.addInitScript((did) => {
      const entry = (key: string) => ({ key, title: key, source: 'x', progressKeys: [key] });
      localStorage.setItem(
        `skyreader-desk:${did}`,
        JSON.stringify({ entries: [entry('gone'), entry('also-gone')], recent: [] })
      );
    }, testUser.did);
    await page.goto('/home');
    const gone = desk(page).getByRole('button', { name: 'Read “gone”' });
    await gone.click();
    await expect(page.getByText('Article unavailable')).toBeVisible();
    await gone.click();
    await expect(page).toHaveURL(/\/home$/);
    await recentLane(page)
      .getByRole('button', { name: /Half Read One/ })
      .click();
    await expect(reader(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reader(page)).toHaveCount(0);
  });

  test('a full Desk can be moved along with a mouse', async ({ authedPage: page, testUser }) => {
    for (let n = 1; n <= 6; n++) await seedPiece(testUser, `Piece ${n}`, 5 + n);
    await page.goto('/home');
    await expect(sheets(page)).toHaveCount(6);
    await desk(page).hover();
    await desk(page).getByRole('button', { name: 'Scroll Your Desk right' }).click();
    await expect(desk(page).getByRole('listitem').last()).toBeInViewport({ ratio: 0.9 });
  });

  test('the piece just left is in sight, wherever it stands on the Desk', async ({
    authedPage: page,
    testUser,
  }) => {
    const entries = [];
    for (let n = 1; n <= 6; n++) {
      const key = await seedPiece(testUser, `Piece ${n}`);
      entries.push({ key, title: `Piece ${n}`, source: 'x.example', progressKeys: [key] });
    }
    await page.addInitScript(
      ([key, stored]) => localStorage.setItem(key, stored),
      [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries, recent: [] })]
    );
    await page.goto('/home');
    await expect(sheets(page)).toHaveCount(6);
    await expect(sheets(page).last()).not.toBeInViewport();
    await sheets(page).nth(1).click();
    await page
      .getByRole('navigation', { name: 'Your Desk' })
      .getByRole('button', { name: /^Piece 6/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Piece 6');
    await page.goBack();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page).last()).toHaveAccessibleName(/Piece 6/);
    await expect(sheets(page).last()).toBeInViewport({ ratio: 0.95 });
  });

  test('a piece closed with the row scrolled along lands beside a clear Desk', async ({
    authedPage: page,
    testUser,
  }) => {
    for (let n = 1; n <= 6; n++) await seedPiece(testUser, `Piece ${n}`, 5 + n);
    await page.goto('/home');
    await expect(sheets(page)).toHaveCount(6);
    const last = sheets(page).last();
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(reader(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reader(page)).toHaveCount(0);
    await expect(clear(page)).toBeInViewport();
    await expect(desk(page).getByRole('list', { name: 'Continue reading' })).toBeInViewport();
  });

  test('the page scrolls away under the bar, which stays in reach', async ({
    authedPage: page,
    testUser,
  }) => {
    for (let n = 1; n <= 8; n++) await seedPiece(testUser, `Piece ${n}`);
    await page.setViewportSize({ width: 1440, height: 560 });
    for (const path of ['/home', '/saved', '/settings/reading']) {
      await page.goto(path);
      const places = page.getByRole('navigation', { name: 'Places' });
      await expect(places).toBeVisible();
      const heading = page.locator('#app-scroll h1').first();
      const pane = page.locator('#app-scroll');
      expect((await pane.boundingBox())!.y).toBe(0);
      await expect
        .poll(() => pane.evaluate((el) => (el.scrollTop = 200) && el.scrollTop))
        .toBeGreaterThan(80);
      await expect(places).toBeInViewport({ ratio: 1 });
      // Home may still have been filling in, too short to scroll this far.
      if (path === '/home') {
        await expect(async () => {
          await pane.evaluate((el) => (el.scrollTop = 200));
          await expect(heading).not.toBeInViewport({ timeout: 300 });
        }).toPass({ timeout: 10_000 });
      }
      // What shows beside the bar can be pressed: the bar takes only its own.
      const hit = await page.evaluate(
        () => !!document.elementFromPoint(300, 30)?.closest('#app-scroll')
      );
      expect(hit).toBe(true);
    }
  });

  test('old highlights at a width to read, with their notes, beside what is back again', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Marked Up');
    await seedPiece(testUser, 'Wanted Back');
    const day = 24 * 60 * 60 * 1000;
    const highlight = (id: string, exact: string, ago: number, reviewIntent?: string) => ({
      id,
      reviewIntent,
      createdAt: Date.now() - ago * day,
      selector: { type: 'TextQuoteSelector', exact },
      // One seen before the other, so which comes first is known.
      lastReviewedAt: Date.now() - ago * day,
    });
    await seedItemLabel(testUser, {
      itemKey: 'https://marked-up.example/essay',
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          highlight('one', 'The older passage', 40),
          highlight('two', 'The newer', 20, 'soon'),
          highlight('three', 'The last', 5),
        ],
      }),
    });
    await seedItemLabel(testUser, {
      itemKey: 'https://wanted-back.example/essay',
      itemType: 'saved',
      label: 'resurface',
      props: JSON.stringify({ at: Date.now() - day, setAt: Date.now() - 60 * day }),
    });
    await page.goto('/home');
    const from = page.getByRole('region', { name: 'From your highlights' });
    const back = page.getByRole('region', { name: 'Back again' });
    await expect(from.getByText('The newer')).toBeVisible({ timeout: 15_000 });
    expect((await back.boundingBox())!.y).toBe((await from.boundingBox())!.y);

    // As many as fit beside it, at a width to read.
    const cards = from.getByRole('group');
    await expect(cards).toHaveCount(2);
    const [first, second] = [cards.nth(0), cards.nth(1)];
    await expect(second).toContainText('The older passage');

    await first.getByRole('button', { name: 'Write a note' }).click();
    await page.getByRole('textbox', { name: /note/i }).fill('Still true.');
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(first.getByText('Still true.')).toBeVisible();

    const another = first.getByRole('button', { name: 'Another' });
    await another.click();
    await expect(first).toContainText('The last');
    await expect(another).toBeFocused();
    await expect(second).toContainText('The older passage');
    await second.getByRole('button', { name: 'Another' }).click();
    await expect(second).toContainText('The newer');
    // All of them, though that one is set to come back soon.
    await first.getByRole('button', { name: 'Another' }).click();
    await expect(first).toContainText('The older passage');
    await from.getByRole('button', { name: /The older passage/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Marked Up');
    await page.keyboard.press('Escape');

    await back.getByRole('button', { name: /Wanted Back/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Wanted Back');
    await page.keyboard.press('Escape');
    await expect(back).toHaveCount(0);

    // With nothing back, the room goes to another passage; with less of it, fewer.
    await expect(cards).toHaveCount(3);
    await expect(from.getByRole('button', { name: 'Another' })).toHaveCount(0);
    await page.setViewportSize({ width: 960, height: 900 });
    await expect(cards).toHaveCount(2);
    await expect(another).toBeVisible();
    await page.setViewportSize({ width: 1920, height: 900 });
    await expect(cards).toHaveCount(3);
    expect((await cards.first().boundingBox())!.width).toBeLessThanOrEqual(576);
  });

  test('the page behind doesn’t show beside the bar while reading', async ({
    authedPage: page,
    testUser,
  }) => {
    for (let n = 1; n <= 12; n++) await seedPiece(testUser, `Piece ${n}`);
    await page.setViewportSize({ width: 1440, height: 500 });
    await page.goto('/saved');
    await expect(page.getByText('Piece 12').first()).toBeVisible();
    await page.locator('#app-scroll').evaluate((el) => (el.scrollTop = 200));
    await page.locator('.bookmark-card', { hasText: 'Piece 5' }).first().click();
    await expect(reader(page)).toBeVisible();
    expect(
      await page.evaluate(() => !!document.elementFromPoint(300, 30)?.closest('.bookmark-card'))
    ).toBe(false);
  });

  test('a first paint is only by the design that shows it', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Half Read One', 12);
    await page.goto('/home');
    const kept = () =>
      page.evaluate(() =>
        Object.entries(localStorage)
          .find(([k]) => k.startsWith('skyreader-home-snapshot:'))
          ?.at(1)
      );
    await expect.poll(kept).toContain('"newDesign":true');
    await page.setViewportSize({ width: 420, height: 900 });
    await expect.poll(kept).not.toContain('"newDesign":true');
  });

  test.describe('in the old design', () => {
    test.use({ oldDesign: true });

    test('its Continue reading lane stays', async ({ authedPage: page, testUser }) => {
      await seedPiece(testUser, 'Half Read One', 12);
      await page.goto('/home');
      await expect(continueLane(page).getByText('Half Read One')).toBeVisible({ timeout: 15_000 });
      await expect(sheets(page)).toHaveCount(0);
    });

    test('the switcher still opens from the keyboard', async ({ authedPage: page }) => {
      await page.goto('/home');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.keyboard.press('g');
      await expect(page.getByPlaceholder('Quick switch...')).toBeFocused();
    });
  });
});
