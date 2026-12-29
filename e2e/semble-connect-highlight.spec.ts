import { test, expect } from './fixtures';
import { seedSavedArticle } from './seed';

// The moment a connection occurs to a reader is often mid-passage. A
// highlight's Share offers Connect on Semble, and the dialog opens with the
// passage quoted in the note, since the connection record has no field of its
// own for it. (A fresh selection's toolbar is only steps and Highlight.)
test('connecting from a highlight quotes the passage in the note', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSavedArticle(testUser, {
    url: 'https://example.com/connect-from-a-passage',
    title: 'An Essay With a Passage',
    domain: 'example.com',
    contentType: 'article',
    content:
      '<p>The passage worth connecting says that reading adds up when it is kept.</p>' +
      '<p>A second paragraph follows it, so the first is plainly prose.</p>',
    wordCount: 30,
  });

  await page.goto('/?saved=true');
  await page.getByText('An Essay With a Passage').first().click({ timeout: 15_000 });
  const paragraph = page.locator('.reader-body p').first();
  await expect(paragraph).toBeVisible({ timeout: 15_000 });

  // Drag across the opening words, the way a reader selects.
  const box = (await paragraph.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const selected = (await page.evaluate(() => window.getSelection()?.toString() ?? '')).trim();
  expect(selected.length).toBeGreaterThan(5);

  await page.getByRole('button', { name: 'Save private highlight' }).click();
  const mark = page.locator('.reader-body mark.highlight').first();
  await expect(mark).toBeVisible();
  const quoted = (await mark.textContent())!.trim();
  // The drag rounds out to whole words, so the highlight covers at least it.
  expect(quoted.startsWith(selected.split(' ')[0])).toBe(true);

  await mark.click();
  await page.getByRole('button', { name: 'Share this passage' }).click();
  await page.getByRole('button', { name: 'Connect on Semble' }).click();

  const note = page.locator('textarea.note');
  await expect(note).toBeVisible();
  await expect(note).toHaveValue(`“${quoted}”`);
});

// Share is there so nothing is published by accident: opening it, then a stray
// Space or a held Enter, chooses nothing.
test('opening Share from a highlight leaves the next key press harmless', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSavedArticle(testUser, {
    url: 'https://example.com/share-a-passage',
    title: 'An Essay to Share From',
    domain: 'example.com',
    contentType: 'article',
    content: '<p>The passage worth keeping to yourself for now.</p>',
    wordCount: 8,
  });
  await page.goto('/?saved=true');
  await page.getByText('An Essay to Share From').first().click({ timeout: 15_000 });
  const paragraph = page.locator('.reader-body p').first();
  await expect(paragraph).toBeVisible({ timeout: 15_000 });
  await paragraph.dblclick();
  await paragraph.locator('mark.highlight').first().click();

  await page.getByRole('button', { name: 'Share this passage' }).focus();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.press('Space');
  const choices = page.getByRole('group', { name: 'Share this passage' });
  await expect(choices.getByRole('button', { name: 'Publish to Margin' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.highlight-popover').getByText('Note', { exact: true })).toBeVisible();
  await expect(page.locator('.highlight-popover').getByText('Public')).toHaveCount(0);
});
