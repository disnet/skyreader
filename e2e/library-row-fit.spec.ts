import { test, expect } from './fixtures';
import { seedSavedArticle } from './seed';

// The Queue's Library row (Queue | Shelf switch, Select, the view menu) once ran
// off the right edge on a phone. Pin that it fits at common phone widths, in
// both views, since "Archive" is the longer label.
test.use({ hasTouch: true });

for (const width of [320, 360, 375, 390]) {
  test(`Library row fits a ${width}px phone`, async ({ authedPage: page, testUser }) => {
    await seedSavedArticle(testUser, {
      url: 'https://example.com/fit-1',
      title: 'A saved article',
    });
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/saved');
    const trigger = page.locator('.library-intro-row .queue-controls .trigger:not(.select)');
    await expect(trigger).toBeVisible();

    const fits = () =>
      page.evaluate(() => {
        const row = document.querySelector('.library-intro-row')!.getBoundingClientRect();
        const kids = [...document.querySelectorAll('.library-intro-row *')].map(
          (el) => el.getBoundingClientRect().right
        );
        return {
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
          overflow: Math.max(...kids) - row.right,
        };
      });

    for (const view of ['Inbox', 'Archive']) {
      if (view === 'Archive') {
        await trigger.click();
        await page.getByRole('button', { name: 'Archive', exact: true }).click();
        await expect(trigger).toContainText('Archive');
      }
      const m = await fits();
      expect(m.scroll, `${view}: page scrolls sideways`).toBeLessThanOrEqual(m.inner);
      expect(m.overflow, `${view}: row content past its edge`).toBeLessThanOrEqual(0.5);
    }
  });
}
