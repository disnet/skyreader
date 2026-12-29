import { test, expect } from './fixtures';
import { seedSavedArticle, seedShelfCollection } from './seed';

// Deleting a save, and getting it back: Undo in the toast, or Recently deleted in
// Settings (utils/deleteSaves.ts, library/SavedTrash).
test.describe('Undo a delete', () => {
  test('Undo brings deleted saves back, in their collection, and they stay', async ({
    authedPage: page,
    testUser,
  }) => {
    const rkeys: string[] = [];
    for (const n of [1, 2, 3]) {
      rkeys.push(
        await seedSavedArticle(testUser, {
          url: `https://example.com/undo-${n}`,
          title: `Undo Article ${n}`,
          domain: 'example.com',
        })
      );
    }
    const id = '3kkeepers0001';
    await seedShelfCollection(testUser, { id, name: 'Keepers', position: 0, items: rkeys });
    const members = () =>
      page.evaluate(async (id) => {
        const body = await (await fetch('/api/shelf/collections')).json();
        const c = body.collections.find((c: { id: string }) => c.id === id);
        return c.items.map((i: { rkey: string }) => i.rkey);
      }, id);
    const card = (n: number) => page.locator('.bookmark-card', { hasText: `Undo Article ${n}` });

    await page.goto('/saved');
    await expect(card(3)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await card(1).click();
    await card(2).click();
    page.once('dialog', (d) => void d.accept());
    await page
      .getByRole('toolbar', { name: 'Selection' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(card(1)).toHaveCount(0);
    await expect(page.getByRole('status').getByText('Deleted 2 items')).toBeVisible();
    expect(await members()).toEqual([rkeys[2]]);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(card(1)).toBeVisible();
    await expect(card(2)).toBeVisible();
    await expect(page.getByText('Put back 2 items')).toBeVisible();
    expect(await members()).toEqual(rkeys);

    await page.reload();
    await expect(card(1)).toBeVisible({ timeout: 15_000 });
  });

  test('Delete in a menu on the Shelf asks nothing, and Undo puts it back as it was', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedSavedArticle(testUser, {
      url: 'https://example.com/shelved',
      title: 'Shelved Piece',
    });
    let asked = false;
    page.on('dialog', (d) => {
      asked = true;
      void d.dismiss();
    });

    await page.goto('/saved');
    const queued = page.locator('.bookmark-card', { hasText: 'Shelved Piece' });
    await expect(queued).toBeVisible({ timeout: 15_000 });
    await queued.hover();
    await queued.getByRole('button').first().click();
    await page.getByRole('menuitem', { name: 'Done' }).click();
    await page.getByRole('status').getByRole('button', { name: 'Show' }).click();

    const card = page.locator('.shelf-card', { hasText: 'Shelved Piece' });
    await expect(card).toContainText('✓ Done');
    await card.hover();
    await card.locator('.menu-trigger').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(card).toHaveCount(0);
    const deleted = page.getByRole('status').filter({ hasText: 'Deleted' });
    await deleted.getByRole('button', { name: 'Undo' }).click();
    await expect(card).toContainText('✓ Done');
    expect(asked).toBe(false);
  });

  test('Settings lists what was deleted, to put back or delete for good', async ({
    authedPage: page,
    testUser,
  }) => {
    for (const n of [1, 2]) {
      await seedSavedArticle(testUser, {
        url: `https://example.com/later-${n}`,
        title: `Later Article ${n}`,
        domain: 'example.com',
      });
    }
    await page.goto('/saved');
    await expect(page.getByText('Later Article 2')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: /^Select all/ }).click();
    page.once('dialog', (d) => void d.accept());
    await page
      .getByRole('toolbar', { name: 'Selection' })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(page.getByText('Deleted 2 items')).toBeVisible();

    await page.goto('/settings/library#saved');
    const trash = page.locator('.trash');
    await expect(trash.getByRole('listitem')).toHaveCount(2, { timeout: 15_000 });
    await trash
      .getByRole('listitem')
      .filter({ hasText: 'Later Article 1' })
      .getByRole('button', { name: 'Put back' })
      .click();
    await expect(trash.getByRole('listitem')).toHaveCount(1);

    page.once('dialog', (d) => void d.accept());
    await trash.getByRole('button', { name: 'Delete it for good' }).click();
    await expect(trash).toHaveCount(0);

    await page.goto('/saved');
    await expect(page.getByText('Later Article 1')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Later Article 2')).toHaveCount(0);
  });
});
