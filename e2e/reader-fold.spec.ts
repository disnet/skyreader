import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { readInPages } from './reader-row';
import { seedSavedArticle, type TestUser } from './seed';

// The article folded down to its highlights, or to its headings, and back.

const TITLE = 'A Page That Folds';
const LINES = 60;

async function open(page: Page, user: TestUser, start = '') {
  await seedSavedArticle(user, {
    url: 'https://example.com/fold',
    title: TITLE,
    domain: 'example.com',
    contentType: 'article',
    content: `${start}${Array.from(
      { length: LINES },
      (_, i) =>
        `${i % 20 === 10 ? `<h2>Section ${i}</h2>` : ''}<p>Paragraph ${i} is long enough to be marked and scrolled past.</p>`
    ).join('')}${start ? '<ol><li id="fn1">What the note says.</li></ol>' : ''}`,
    wordCount: 700,
  });
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: TITLE }).click({ timeout: 15_000 });
  await expect(paragraph(page, LINES - 1)).toBeAttached({ timeout: 15_000 });
}

const overlay = (page: Page) => page.locator('.reader-overlay');
const paragraph = (page: Page, i: number) =>
  page.locator('.reader-body p', { hasText: new RegExp(`^Paragraph ${i} `) });
const fold = (page: Page) => page.locator('.reader-fold:not(.leaving)');
const rows = (page: Page) => fold(page).locator('.row');
const scrollTop = (page: Page) => overlay(page).evaluate((el) => el.scrollTop);

async function scrollTo(page: Page, i: number) {
  await paragraph(page, i).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(200);
}

async function mark(page: Page, i: number) {
  await scrollTo(page, i);
  await paragraph(page, i).dblclick();
  await expect(paragraph(page, i).locator('mark.highlight')).toHaveCount(1);
}

test.describe('on the desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('folds to the highlights and comes back to the same place', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    for (const i of [2, 25, 50]) await mark(page, i);
    await scrollTo(page, 40);
    const place = await scrollTop(page);

    await page.keyboard.press('Shift+H');
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).first()).toContainText('Paragraph 2 ');
    const creases = fold(page).locator('.crease-line');
    await expect(creases).toHaveCount(4);
    await expect(creases.nth(2)).toContainText('Section 50');
    await expect(creases.filter({ hasText: 'You are here' })).toHaveCount(1);
    await expect(creases.nth(2)).toContainText('You are here');

    await creases.nth(1).click();
    // From an opened crease, on to the highlight after it.
    await page.keyboard.press('j');
    await expect(rows(page).nth(1)).toBeFocused();
    await expect(fold(page).getByText('Paragraph 12 is long enough')).toBeVisible();

    // Scrolling the folded page isn't reading, and doesn't move the place.
    await overlay(page).evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await expect(page.locator('.reader-fold')).toHaveCount(0);
    expect(await scrollTop(page)).toBe(place);
    await expect(overlay(page)).toBeVisible();
  });

  test('a highlight chosen there is shown in the text, level with where it was', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    for (const i of [2, 25, 50]) await mark(page, i);
    await page.getByRole('button', { name: 'Contents and highlights' }).click();
    const inside = page.getByRole('dialog', { name: 'Contents and highlights' });
    await inside.getByRole('button', { name: 'Show only these' }).last().click();
    const row = rows(page).nth(1).locator('.quote');
    await page.waitForTimeout(600);
    const before = (await row.boundingBox())!.y;
    await row.click();
    await expect(page.locator('.reader-fold')).toHaveCount(0);
    const after = (await paragraph(page, 25).boundingBox())!.y;
    expect(Math.abs(after - before)).toBeLessThan(4);
  });

  test('the keyboard moves, writes a note, selects, and Escape backs out a step at a time', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    for (const i of [2, 3, 4]) await mark(page, i);
    await page.keyboard.press('Shift+H');
    // One of them has focus already, so the keys work at once.
    await expect(fold(page).locator('.row:focus')).toHaveCount(1);
    await rows(page).nth(2).focus();
    await page.keyboard.press('k');
    await expect(rows(page).nth(1)).toBeFocused();

    await page.keyboard.press('n');
    await page.keyboard.type('next, exactly');
    await page.keyboard.press('Escape');
    await expect(rows(page).nth(1)).toContainText('next, exactly');
    await expect(rows(page).nth(1)).toBeFocused();

    await page.keyboard.press('x');
    const tools = page.getByRole('toolbar', { name: 'Folded page' });
    await expect(tools).toContainText('1 selected');
    // A range, by the mouse.
    await rows(page)
      .nth(0)
      .getByRole('checkbox')
      .click({ modifiers: ['Shift'] });
    await expect(tools).toContainText('2 selected');
    await expect(rows(page).nth(0).getByRole('checkbox')).toBeChecked();
    await expect(rows(page).nth(1).getByRole('checkbox')).toBeChecked();
    await tools.getByRole('button', { name: 'Remove' }).click();
    await expect(rows(page)).toHaveCount(1);
    // Focus goes to what's left, so the keys carry on from there.
    await expect(rows(page).nth(0)).toBeFocused();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(rows(page)).toHaveCount(3);

    await rows(page).nth(0).getByRole('checkbox').click();
    await page.keyboard.press('Escape');
    await expect(tools).toContainText('3 highlights · 1 note');
    await page.keyboard.press('Escape');
    await expect(page.locator('.reader-fold')).toHaveCount(0);
    await expect(overlay(page)).toBeVisible();
  });

  test('a footnote in an opened crease shows its note', async ({ authedPage: page, testUser }) => {
    await open(page, testUser, '<p>With a note<sup><a href="#fn1">1</a></sup> on it.</p>');
    await mark(page, 5);
    await page.keyboard.press('Shift+H');
    await fold(page).locator('.crease-line').first().click();
    await fold(page).locator('.crease-text a').click();
    await expect(page.getByText('What the note says.').first()).toBeVisible();
    await expect(page.locator('.link-menu')).toHaveCount(0);
  });

  test('folds to the contents, and a section opens the text there', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    await mark(page, 35);
    await page.keyboard.press('c');
    const section = fold(page).getByRole('button', { name: /Section 30/ });
    await expect(section).toHaveAttribute('aria-current', 'location');
    await expect(section).toContainText('1 highlight');
    await fold(page)
      .getByRole('button', { name: /Section 10/ })
      .click();
    await expect(page.locator('.reader-fold')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Section 10' })).toBeInViewport();
    // In pages there's nothing to fold: the list, as before.
    await readInPages(page);
    await page.keyboard.press('c');
    await expect(page.locator('.reader-toc-panel')).toBeVisible();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the strip folds the page, selects, and goes back to the text', async ({
    authedPage: page,
    testUser,
  }) => {
    await open(page, testUser);
    for (const i of [2, 5, 9]) {
      await scrollTo(page, i);
      await paragraph(page, i).dblclick();
      await expect(paragraph(page, i).locator('mark.highlight')).toHaveCount(1);
    }
    await overlay(page).evaluate((el) => (el.scrollTop = 200));
    await page.waitForTimeout(100);
    await overlay(page).evaluate((el) => (el.scrollTop = 120));
    const place = await scrollTop(page);
    await page.locator('.strip').getByRole('button', { name: '3 highlights' }).tap();
    await expect(rows(page)).toHaveCount(3);

    await page.getByRole('button', { name: 'Select', exact: true }).tap();
    await rows(page).nth(1).locator('.quote').tap();
    await expect(page.getByRole('toolbar', { name: 'Folded page' })).toContainText('1 selected');
    await expect(page.getByRole('button', { name: 'Done' })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: 'Done' }).tap();

    // Back goes to the text, not out of the reader.
    await page.locator('.lift-top').getByRole('button', { name: 'Back' }).tap();
    await expect(page.locator('.reader-fold')).toHaveCount(0);
    expect(await scrollTop(page)).toBe(place);
  });
});
