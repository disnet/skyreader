import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { fromMore, readInPages } from './reader-row';
import { seedSavedArticle, seedShelfCollection, type TestUser } from './seed';

/**
 * The reading page in the new desktop design: one short row over it (Back, a list
 * of what's in it, full screen, the one thing to do with it, ⋯), the rest in ⋯ and
 * at the end of the piece.
 */

const TITLE = 'A Quieter Page';
const paragraph = (page: Page, i: number) =>
  page.locator('.reader-body p', { hasText: new RegExp(`^Paragraph ${i} `) });
const reader = (page: Page) => page.locator('.reader-overlay');
const row = (page: Page) => reader(page).locator('.reader-header');
const more = (page: Page) => row(page).getByRole('button', { name: 'More', exact: true });
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });

async function open(page: Page, user: TestUser) {
  await seedSavedArticle(user, {
    url: 'https://example.com/quiet',
    title: TITLE,
    domain: 'example.com',
    contentType: 'article',
    content: Array.from(
      { length: 40 },
      (_, i) =>
        `${i % 10 === 5 ? `<h2>Section ${i}</h2>` : ''}<p>Paragraph ${i} is long enough to be marked and scrolled past.</p>`
    ).join(''),
    wordCount: 700,
  });
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: TITLE }).click({ timeout: 15_000 });
  await expect(paragraph(page, 39)).toBeAttached({ timeout: 15_000 });
}

test.describe('the short row over a page', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('holds five controls, and its one action follows the piece', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const names = await row(page)
      .getByRole('button')
      .evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()));
    expect(names).toEqual(['Back', 'Contents', 'Full screen', 'Archive', 'More']);

    await row(page).getByRole('button', { name: 'Archive' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(page.locator('.bookmark-title', { hasText: TITLE })).toHaveCount(0);
  });

  test('⋯ sets the type, and Escape backs out of it a step at a time', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await more(page).click();
    const menu = reader(page).getByRole('menu');
    const fonts = reader(page).getByRole('radiogroup', { name: 'Font' });
    await fonts.getByRole('radio', { name: /Literata/ }).click();
    await page.keyboard.press('ArrowRight');
    await expect(fonts.getByRole('radio', { name: /Mono/ })).toBeChecked();
    const size = reader(page).locator('.share-menu').locator('[aria-live="polite"]');
    const before = Number(await size.textContent());
    await reader(page).getByLabel('Larger text').click();
    await expect(size).toHaveText(String(before + 2));

    await menu.getByRole('menuitem', { name: 'Share', exact: true }).click();
    await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
    await expect(fonts).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu.getByRole('menuitem', { name: 'Share', exact: true })).toBeFocused();
    // The reader's own keys leave the open menu alone.
    await page.keyboard.press('e');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more(page)).toBeFocused();
    await expect(reader(page)).toBeVisible();
  });

  test('⋯ files it in a collection, tags it, and brings up the Desk', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedShelfCollection(testUser, { id: '3readerrow0001', name: 'Field notes', position: 0 });
    await open(page, testUser);
    await fromMore(page, 'Shelf and collections');
    const panel = page.getByRole('dialog', { name: 'Save to Library' });
    const added = page.waitForResponse(
      (r) => r.url().includes('/items') && r.request().method() === 'POST'
    );
    await panel.getByRole('checkbox', { name: /Field notes/ }).check();
    expect((await added).status()).toBe(200);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();

    await fromMore(page, 'Tag');
    await page.getByRole('button', { name: /add new tag/ }).click();
    await page.getByPlaceholder('Tag name...').fill('quiet');
    await page.keyboard.press('Enter');
    await expect(page.getByPlaceholder('Tag name...')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await more(page).click();
    await expect(page.getByRole('menuitem', { name: /^Tag/ })).toContainText('quiet');
    await page.getByRole('menuitem', { name: 'Desk' }).click();
    const desk = page.getByRole('dialog', { name: 'Desk' });
    await expect(desk).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(desk).toHaveCount(0);
    await expect(reader(page)).toBeVisible();
  });

  test('the list finds a section or a highlight, or folds the page to them', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await paragraph(page, 12).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await paragraph(page, 12).dblclick();
    await expect(paragraph(page, 12).locator('mark.highlight')).toHaveCount(1);

    const list = row(page).getByRole('button', { name: 'Contents and highlights' });
    const inside = page.getByRole('dialog', { name: 'Contents and highlights' });
    await list.click();
    await inside.getByRole('button', { name: 'Section 35' }).click();
    await expect(inside).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Section 35' })).toBeInViewport();

    await list.click();
    await inside.getByRole('button', { name: 'Show only these' }).first().click();
    await expect(inside).toHaveCount(0);
    const fold = page.locator('.reader-fold:not(.leaving)');
    await expect(fold.getByRole('button', { name: /Section 15/ })).toBeVisible();
    // The same button is the way back to the text.
    await list.click();
    await expect(page.locator('.reader-fold')).toHaveCount(0);
  });

  test('the end of the piece has what the row leaves out', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const end = reader(page).getByRole('group', { name: 'Done reading' });
    await end.scrollIntoViewIfNeeded();
    await expect(end.getByRole('button', { name: /Come back to this/ })).toBeVisible();
    await end.getByRole('button', { name: 'Share' }).click();
    await expect(page.getByRole('menuitem', { name: 'Share to your linkblog' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(reader(page)).toBeVisible();
    await end.getByRole('button', { name: 'Archive' }).click();
    await expect(reader(page)).toHaveCount(0);
  });

  test('in pages, Share at the end opens by its button, and ⋯ keeps its arrows', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await readInPages(page);
    const count = page.locator('.paged-count');
    await expect(count).toHaveText(/^Page 1 of/);
    await more(page).click();
    const fonts = reader(page).getByRole('radiogroup', { name: 'Font' });
    await fonts.getByRole('radio', { name: /Sans/ }).click();
    await page.keyboard.press('ArrowRight');
    await expect(fonts.getByRole('radio', { name: /Serif/ })).toBeChecked();
    await expect(count).toHaveText(/^Page 1 of/);
    await page.keyboard.press('Escape');

    const share = reader(page)
      .getByRole('group', { name: 'Done reading' })
      .getByRole('button', { name: 'Share' });
    await expect(async () => {
      await page.keyboard.press('j');
      await expect(share).toBeInViewport({ timeout: 300 });
    }).toPass();
    await page.waitForTimeout(400);
    await share.click();
    await expect(page.getByRole('menuitem', { name: 'Share to your linkblog' })).toBeInViewport({
      ratio: 1,
    });
  });

  test('Escape puts ⋯ away wherever focus has got to', async ({ authedPage: page, testUser }) => {
    await open(page, testUser);
    await more(page).click();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press('Escape');
    await expect(reader(page).getByRole('menu')).toHaveCount(0);
    await expect(more(page)).toBeFocused();
    await expect(reader(page)).toBeVisible();
  });

  test('full screen left before the browser gets there is left, and so is a narrow window', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    const native = () => page.evaluate(() => !!document.fullscreenElement);
    // A real key press first: a page may only ask after one.
    await page.keyboard.press('f');
    await expect.poll(native).toBe(true);
    await page.keyboard.press('f');
    await expect.poll(native).toBe(false);
    await page.evaluate(() => {
      const press = () =>
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      press();
      press();
    });
    await page.waitForTimeout(800);
    expect(await native()).toBe(false);
    await expect(places(page)).toBeVisible();

    // Refused, it's still the whole window. (A window in the browser's own full
    // screen can't be resized from a test.)
    await page.evaluate(() => {
      document.documentElement.requestFullscreen = () => Promise.reject(new Error('refused'));
    });
    await page.keyboard.press('f');
    await expect(page.locator('body')).toHaveClass(/reader-full/);
    await expect(places(page)).toBeHidden();
    await page.setViewportSize({ width: 600, height: 800 });
    await expect(page.locator('body')).not.toHaveClass(/reader-full/);
  });

  test('full screen is just the page, and Escape leaves it before the page', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await expect(places(page)).toBeVisible();
    await page.keyboard.press('f');
    const full = row(page).getByRole('button', { name: 'Full screen' });
    await expect(full).toHaveAttribute('aria-pressed', 'true');
    await expect(places(page)).toBeHidden();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    // In the middle of the window, and as tall as it.
    const sheet = page.locator('.reader-sheet');
    await expect
      .poll(async () => {
        const box = (await sheet.boundingBox())!;
        return Math.abs(box.x + box.width / 2 - 720);
      })
      .toBeLessThan(2);

    // The menus still come up over it.
    await more(page).click();
    await expect(page.getByRole('menuitem', { name: 'Read in pages' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(places(page)).toBeHidden();

    await page.keyboard.press('Escape');
    await expect(places(page)).toBeVisible();
    await expect(reader(page)).toBeVisible();
    await expect(full).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);

    // Going back from full screen leaves both.
    await full.click();
    await expect(places(page)).toBeHidden();
    await row(page).getByRole('button', { name: 'Back' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(places(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  });

  test('full screen works in pages too', async ({ authedPage: page, testUser }) => {
    await open(page, testUser);
    await readInPages(page);
    await expect(page.locator('.paged-count')).toHaveText(/^Page 1 of/);
    await page.keyboard.press('f');
    await expect(places(page)).toBeHidden();
    await page.keyboard.press('j');
    await expect(page.locator('.paged-count')).toHaveText(/^Page 2 of/);
    await page.keyboard.press('f');
    await expect(places(page)).toBeVisible();
  });
});

test.describe('in the old design', () => {
  test.use({ viewport: { width: 1440, height: 900 }, oldDesign: true });

  test('the bar is as it was', async ({ authedPage: page, testUser }) => {
    await open(page, testUser);
    await expect(row(page).getByTitle('Font and text size')).toBeVisible();
    await expect(row(page).getByTitle('Switch to paged view')).toBeVisible();
    await expect(row(page).getByRole('button', { name: 'Full screen' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Done reading' })).toHaveCount(0);
    await page.keyboard.press('f');
    await expect(page.locator('body')).not.toHaveClass(/reader-full/);
  });
});
