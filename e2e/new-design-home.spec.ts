import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { fromMore } from './reader-row';
import { seedItemLabel, seedSavedArticle, type TestUser } from './seed';

/**
 * Home in the new desktop design: the Desk's pieces lie at the top as pages, at
 * the place each was left.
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

/** Put pieces on the Desk, as an earlier visit would have. */
async function layDesk(page: Page, user: TestUser, pieces: { key: string; title: string }[]) {
  const entries = pieces.map(({ key, title }) => {
    const url = `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/essay`;
    return { key, title, source: 'x.example', progressKeys: [key, url] };
  });
  await page.addInitScript(
    ([key, stored]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, stored);
    },
    [`skyreader-desk:${user.did}`, JSON.stringify({ entries, recent: [] })]
  );
}

const desk = (page: Page) => page.getByRole('region', { name: 'Your Desk' });
const sheets = (page: Page) => desk(page).getByRole('button', { name: /^Read “/ });
const emptyPlace = (page: Page) =>
  desk(page).getByRole('button', { name: 'Find something to read' });
const continueLane = (page: Page) => page.getByRole('region', { name: 'Continue reading' });
const recentLane = (page: Page) => page.getByRole('region', { name: 'Recently saved' });
const reader = (page: Page) => page.locator('.reader-overlay');

test.describe('Home as the Desk', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the Desk is what was opened, the newest first and loose, and nothing else', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Half Read One', 12);
    await seedPiece(testUser, 'Half Read Two', 20);
    await page.goto('/home');

    // Nothing on it: what's half read elsewhere isn't there, nor in a lane of its own.
    const name = desk(page).getByRole('heading', { name: 'The Desk' });
    const seen = async () => (await name.boundingBox())!.height > 1;
    await expect(name).toBeVisible();
    expect(await seen()).toBe(true);
    // No greeting: the page's name is for screen readers.
    const home = page.getByRole('heading', { level: 1, name: 'Home' });
    expect((await home.locator('..').locator('..').boundingBox())!.height).toBe(1);
    await expect(emptyPlace(page)).toBeVisible();
    await expect(recentLane(page).getByRole('button', { name: /Half Read One/ })).toBeVisible();
    await expect(sheets(page)).toHaveCount(0);
    await expect(page.getByText('Continue reading')).toHaveCount(0);

    // Opened and gone back from, it's there, at its place.
    const openFromLane = async (title: string) => {
      await recentLane(page)
        .getByRole('button', { name: new RegExp(title) })
        .click();
      await expect(reader(page).locator('.reader-title')).toHaveText(title);
      await page.goBack();
      await expect(reader(page)).toHaveCount(0);
    };
    await openFromLane('Half Read One');
    const sheet = desk(page).getByRole('button', { name: 'Read “Half Read One”' });
    await expect(sheet).toContainText('Paragraph 12 of', { timeout: 15_000 });
    await expect(sheet).not.toContainText('Paragraph 11 of');

    // Kept, the next goes in front of it; one there already stays where it is.
    await desk(page).getByRole('button', { name: 'Pin “Half Read One” to the Desk' }).click();
    await openFromLane('Half Read Two');
    const names = [/Half Read Two/, /Half Read One/];
    for (const [i, name] of names.entries()) {
      await expect(sheets(page).nth(i)).toHaveAccessibleName(name);
    }
    await sheet.click();
    await expect(
      reader(page).locator('.reader-body p', { hasText: 'Paragraph 12 of' })
    ).toBeInViewport();
    await page.goBack();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page).first()).toHaveAccessibleName(/Half Read Two/);
    // With pages there, its name is for screen readers.
    await expect(name).toHaveCount(1);
    expect(await seen()).toBe(false);

    // Still there on the next start, and when it's left again. Taken off, it's gone.
    await page.reload();
    await expect(sheet).toContainText('Paragraph 12 of', { timeout: 15_000 });
    await desk(page).getByRole('button', { name: 'Take “Half Read Two” off the Desk' }).click();
    await expect(sheets(page)).toHaveCount(1);
    await sheet.click();
    await reader(page).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(1);
    await desk(page).getByRole('button', { name: 'Take “Half Read One” off the Desk' }).click();
    await expect(sheets(page)).toHaveCount(0);
    await expect(emptyPlace(page)).toBeInViewport();
  });

  test('a page has its highlights, and where the rest are down its edge', async ({
    authedPage: page,
    testUser,
  }) => {
    const title = 'Marked Up';
    const key = await seedPiece(testUser, title, 20);
    const quote = (n: number) => `Paragraph ${n} of “${title}”`;
    await seedItemLabel(testUser, {
      itemKey: key,
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [2, 21, 38].map((n) => ({
          id: `h${n}`,
          selector: { type: 'TextQuoteSelector', exact: quote(n) },
          createdAt: Date.now(),
        })),
      }),
    });
    await layDesk(page, testUser, [{ key, title }]);
    await page.goto('/home');

    const sheet = sheets(page).first();
    const mark = sheet.locator('mark', { hasText: quote(21) });
    await expect(mark).toBeVisible({ timeout: 15_000 });
    const ticks = sheet.locator('.marks i');
    await expect(ticks).toHaveCount(3);
    const box = (await sheet.boundingBox())!;
    const places = (await ticks.all()).map(
      async (tick) => ((await tick.boundingBox())!.y - box.y) / box.height
    );
    const [near, middle, far] = await Promise.all(places);
    expect(near).toBeLessThan(0.15);
    expect(middle).toBeGreaterThan(0.4);
    expect(middle).toBeLessThan(0.65);
    expect(far).toBeGreaterThan(0.85);

    // One taken off while reading is gone from the page too.
    await sheet.click();
    await reader(page)
      .locator('mark.highlight', { hasText: quote(21) })
      .click();
    await page.getByRole('button', { name: 'Remove highlight' }).click();
    await page.goBack();
    await expect(reader(page)).toHaveCount(0);
    await expect(ticks).toHaveCount(2);
    await expect(mark).toHaveCount(0);
  });

  test('marks from an earlier reading are as faint, or as hidden, as in the reader', async ({
    authedPage: page,
    testUser,
  }) => {
    const title = 'Read Again';
    const key = await seedPiece(testUser, title, 1);
    const day = 86_400_000;
    const now = Date.now();
    const label = (name: string, props: object) =>
      seedItemLabel(testUser, {
        itemKey: key,
        itemType: 'saved',
        label: name,
        props: JSON.stringify(props),
      });
    await label('readings', {
      readings: [{ startedAt: now - 200 * day }, { startedAt: now - day }],
    });
    await label('highlights', {
      highlights: [
        { n: 2, createdAt: now - 200 * day },
        { n: 3, createdAt: now - 1000 },
      ].map(({ n, createdAt }) => ({
        id: `h${n}`,
        selector: { type: 'TextQuoteSelector', exact: `Paragraph ${n} of` },
        createdAt,
      })),
    });
    await layDesk(page, testUser, [{ key, title }]);
    await page.goto('/home');
    const marks = sheets(page).first().locator('mark');
    await expect(marks).toHaveCount(2, { timeout: 15_000 });
    await expect(marks.first()).toHaveAttribute('data-reading', 'earlier');

    await page.evaluate(() => localStorage.setItem('skyreader-earlier-marks', 'hide'));
    await page.reload();
    await expect(marks).toHaveText(['Paragraph 3 of'], { timeout: 15_000 });
  });

  test('an archived piece no longer lies there', async ({ authedPage: page, testUser }) => {
    const title = 'Read To The End';
    const key = await seedPiece(testUser, title, 12);
    await layDesk(page, testUser, [{ key, title }]);
    await page.goto('/home');
    const sheet = desk(page).getByRole('button', { name: 'Read “Read To The End”' });
    // Its text is there, so its save is.
    await expect(sheet).toContainText('Paragraph 12 of');
    await sheet.click();
    await expect(reader(page)).toBeVisible();
    await page.keyboard.press('e');
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(0);
  });

  test('a deleted piece leaves the Desk with its save', async ({ authedPage: page, testUser }) => {
    const title = 'Not Wanted';
    const key = await seedPiece(testUser, title, 12);
    await layDesk(page, testUser, [{ key, title }]);
    await page.goto('/home');
    const sheet = desk(page).getByRole('button', { name: 'Read “Not Wanted”' });
    // Its text is there, so its save is.
    await expect(sheet).toContainText('Paragraph 12 of');
    await sheet.click();
    await expect(reader(page)).toBeVisible();
    await fromMore(page, 'More', 'Delete');
    await page.getByRole('menuitem', { name: 'Confirm delete?' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(0);

    // Deleted from the Queue, too.
    const other = 'Nor This';
    await seedPiece(testUser, other);
    await page.goto('/home');
    await recentLane(page)
      .getByRole('button', { name: /Nor This/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText(other);
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Home' })
      .click();
    await expect(sheets(page)).toHaveCount(1);
    await page.goto('/saved');
    const card = page.locator('.bookmark-title', { hasText: other });
    await expect(card).toBeVisible();
    page.on('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: /^Select all/ }).click();
    await page
      .getByRole('toolbar', { name: 'Selection' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(card).toHaveCount(0);
    const stored = () =>
      page.evaluate(
        (k) => JSON.parse(localStorage.getItem(k)!).entries,
        `skyreader-desk:${testUser.did}`
      );
    await expect.poll(stored).toEqual([]);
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

  test('what does not fit is closed to spines, which get thinner and then scroll', async ({
    authedPage: page,
    testUser,
  }) => {
    const pieces = [];
    for (let n = 1; n <= 9; n++) {
      const title = `Piece ${n}`;
      pieces.push({ key: await seedPiece(testUser, title), title });
    }
    await layDesk(page, testUser, pieces);
    await page.goto('/home');
    const closed = desk(page).getByRole('list', { name: 'Closed on your Desk' });
    const spines = closed.getByRole('listitem');
    const width = async (n: number) => (await spines.nth(n).boundingBox())!.width;
    const clear = desk(page).getByRole('button', { name: 'Clear the closed ones' });
    await expect(sheets(page)).toHaveCount(2);
    await expect(spines).toHaveCount(7);
    expect(await width(0)).toBe(46);
    await expect(spines.last()).toBeInViewport({ ratio: 1 });
    await expect(emptyPlace(page)).toBeInViewport({ ratio: 1 });
    await expect(clear).toHaveCount(0);
    await emptyPlace(page).click();
    await expect(page.getByRole('dialog', { name: 'Find something to read' })).toBeInViewport({
      ratio: 1,
    });
    await page.keyboard.press('Escape');

    // One opens from where it stands, and is there when it's left.
    await closed.getByRole('button', { name: /^Piece 8/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Piece 8');
    await page.goBack();
    await expect(reader(page)).toHaveCount(0);
    await expect(spines.nth(5)).toContainText('Piece 8');
    await closed.getByRole('button', { name: 'Take “Piece 5” off the Desk' }).click();
    await expect(sheets(page)).toHaveCount(3);
    await expect(spines).toHaveCount(5);
    await expect(closed.getByRole('button', { name: 'Take “Piece 6” off the Desk' })).toBeFocused();

    // Narrower, they're thinner; then they scroll.
    await page.setViewportSize({ width: 1060, height: 900 });
    await expect.poll(() => width(0)).toBeLessThan(46);
    await expect(sheets(page)).toHaveCount(2);
    await expect(spines.last()).toBeInViewport({ ratio: 1 });
    await expect(clear).toHaveCount(0);
    const top = async () => (await sheets(page).first().boundingBox())!.y;
    const before = await top();
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect(clear).toBeVisible();
    // Or a second press on a spine's × would open the piece.
    expect(await top()).toBe(before);
    await expect(emptyPlace(page)).toBeInViewport({ ratio: 1 });

    // One out of sight there is in sight once it has been read.
    await expect(spines.nth(5)).toContainText('Piece 9');
    await expect(spines.nth(5)).not.toBeInViewport();
    await recentLane(page)
      .getByRole('button', { name: /Piece 9/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Piece 9');
    await page.goBack();
    await expect(reader(page)).toHaveCount(0);
    await expect(spines.nth(5)).toBeInViewport({ ratio: 1 });

    await clear.press('Enter');
    await expect(closed).toHaveCount(0);
    await expect(emptyPlace(page)).toBeFocused();
    await expect(sheets(page)).toHaveCount(2);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(spines).toHaveCount(6);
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
      // Home's own name isn't seen, and nothing lies on its Desk.
      const heading =
        path === '/home'
          ? desk(page).getByRole('heading', { name: 'The Desk' })
          : page.locator('#app-scroll h1').first();
      const pane = page.locator('#app-scroll');
      expect((await pane.boundingBox())!.y).toBe(0);
      if (path === '/home') await expect(heading).toBeInViewport();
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
    await page.goto('/settings/reading');
    await page.getByRole('checkbox', { name: 'Use the new design' }).click();
    await page.goto('/home');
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
