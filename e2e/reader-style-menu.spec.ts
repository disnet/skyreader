import { test, expect } from './fixtures';
import { liftPage } from './phone-reader';
import { seedSavedArticle } from './seed';

// On a phone the text's fonts and size are under the page. On desktop they're at the
// top of its ⋯ menu (new-design-reader-row.spec.ts).

const TITLE = 'A Piece To Restyle';
const body = Array.from(
  { length: 8 },
  (_, i) => `<p>Paragraph ${i + 1}. Enough words to give the reader something to set.</p>`
).join('');

test.describe('Reader Style menu', () => {
  test('on a phone Appearance is under the page, and its arrows move the font', async ({
    authedPage: page,
    testUser,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedSavedArticle(testUser, {
      url: 'https://example.com/style-sheet',
      title: TITLE,
      domain: 'example.com',
      contentType: 'article',
      content: body,
      wordCount: 400,
    });
    await page.goto('/?saved=true');
    await page.getByText(TITLE).first().click({ timeout: 15_000 });

    await liftPage(page);
    await page.getByRole('button', { name: /Actions for this piece/ }).click();
    await page.getByRole('button', { name: 'Appearance' }).click();
    const fonts = page.getByRole('radiogroup', { name: 'Font' });
    await expect(fonts).toBeVisible();
    await fonts.getByRole('radio', { checked: true }).focus();
    await fonts.getByRole('radio', { name: /Serif/ }).click();
    await page.keyboard.press('ArrowRight');
    await expect(fonts.getByRole('radio', { name: /Literata/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });
});
