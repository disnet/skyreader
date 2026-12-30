import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { fromMore } from './reader-row';
import { seedSavedArticle, type TestUser } from './seed';

/** A message hangs from the place it's about (Toast.svelte). */
const save = (user: TestUser, title: string) =>
  seedSavedArticle(user, {
    url: `https://toast.example/${title.toLowerCase()}`,
    title,
    domain: 'toast.example',
    contentType: 'article',
    content: '<p>An essay about reading on the web.</p>'.repeat(60),
    wordCount: 900,
  });

const toast = (page: Page) => page.locator('.toast');
const card = (page: Page, title: string) => page.locator('.bookmark-card', { hasText: title });
const place = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Places' }).getByRole('link', { name });

async function choose(page: Page, title: string, item: string) {
  await card(page, title).hover();
  await card(page, title).getByRole('button').first().click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** Its point is at the middle of the place, on the side the bar is. */
async function pointsAt(page: Page, name: string, side: 'under' | 'over') {
  await expect
    .poll(async () => {
      const [nib, link, box] = await Promise.all([
        page.locator('.toast .nib').boundingBox(),
        place(page, name).boundingBox(),
        toast(page).boundingBox(),
      ]);
      if (!nib || !link || !box) return 'nothing there';
      const off = Math.abs(nib.x + nib.width / 2 - (link.x + link.width / 2));
      const gap = side === 'under' ? box.y - (link.y + link.height) : link.y - (box.y + box.height);
      return off < 2 && gap > 0 && gap < 24 ? 'there' : `off by ${off}, ${gap} away`;
    })
    .toBe('there');
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Done hangs from the Shelf, Deleted from the Queue', async ({
    authedPage: page,
    testUser,
  }) => {
    await save(testUser, 'Owls');
    await save(testUser, 'Moss');
    await page.goto('/saved');
    await choose(page, 'Owls', 'Done');
    await expect(toast(page)).toContainText("Done. It's on your Shelf");
    await pointsAt(page, 'Shelf', 'under');
    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect(card(page, 'Owls')).toBeVisible();
    await expect(toast(page)).toHaveCount(0);

    await choose(page, 'Moss', 'Delete');
    await expect(toast(page)).toContainText('Deleted');
    await pointsAt(page, 'Queue', 'under');
  });

  test('it leaves the bar for the corner when a page opens, off the page’s own buttons', async ({
    authedPage: page,
    testUser,
  }) => {
    await save(testUser, 'Owls');
    await save(testUser, 'Moss');
    await page.goto('/saved');
    await choose(page, 'Moss', 'Delete');
    await pointsAt(page, 'Queue', 'under');
    await card(page, 'Owls').locator('.bookmark-content').click();
    await expect
      .poll(async () => {
        const box = await toast(page).boundingBox();
        return box && [Math.round(1440 - box.x - box.width), box.y > 800];
      })
      .toEqual([12, true]);
    await expect(page.locator('.toast .nib')).toHaveCount(0);
    await fromMore(page, 'Share');
    await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('it stands on the bar at the bottom', async ({ authedPage: page, testUser }) => {
    await save(testUser, 'Owls');
    await save(testUser, 'Moss');
    await page.goto('/saved');
    // Every width it's drawn at: it mustn't open squeezed and grow.
    await page.evaluate(() => {
      const seen = ((window as unknown as { widths: Set<number> }).widths = new Set());
      const look = () => {
        const el = document.querySelector<HTMLElement>('.toast');
        if (el) seen.add(el.offsetWidth);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await choose(page, 'Owls', 'Done');
    await expect(toast(page)).toContainText("Done. It's on your Shelf");
    await pointsAt(page, 'Shelf', 'over');
    expect(
      await page.evaluate(() => (window as unknown as { widths: Set<number> }).widths.size)
    ).toBe(1);
    const box = (await toast(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});
