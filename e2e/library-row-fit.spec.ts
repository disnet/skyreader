import { test, expect } from './fixtures';
import { seedSavedArticle } from './seed';

// The Queue's Library row (Queue | Shelf switch, Select, the view menu) once ran
// off the right edge on a phone. Pin that it fits on one line at common phone
// widths, in both views and with the longer sort word, since "Archive · Oldest"
// is the widest label the menu can show.
test.use({ hasTouch: true, oldDesign: true });

for (const width of [320, 360, 375, 390, 412, 414, 430]) {
  test(`Library row fits a ${width}px phone`, async ({ authedPage: page, testUser }) => {
    await seedSavedArticle(testUser, {
      url: 'https://example.com/fit-1',
      title: 'A saved article',
    });
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/saved');
    const trigger = page.locator('.library-intro-row .queue-controls .trigger:not(.select)');
    await expect(trigger).toBeVisible();

    const measure = () =>
      page.evaluate(() => {
        const rowEl = document.querySelector('.library-intro-row')!;
        const row = rowEl.getBoundingClientRect();
        // Its inner edge, in line with the cards below, not the outer one.
        const edge = row.right - parseFloat(getComputedStyle(rowEl).paddingRight);
        const kids = [...document.querySelectorAll('.library-intro-row *')].map(
          (el) => el.getBoundingClientRect().right
        );
        const top = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().top;
        return {
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
          overflow: Math.max(...kids) - edge,
          // The row wraps as a last resort, which 320px (the oldest iPhone SE)
          // needs; wider phones shouldn't.
          wrapped:
            window.innerWidth > 320 &&
            Math.abs(top('.library-intro-row .queue-controls') - top('.library-switch')) > 8,
        };
      });

    const check = async (label: string) => {
      const m = await measure();
      expect(m.scroll, `${label}: page scrolls sideways`).toBeLessThanOrEqual(m.inner);
      expect(m.overflow, `${label}: row content past its edge`).toBeLessThanOrEqual(0.5);
      expect(m.wrapped, `${label}: controls dropped to a second line`).toBe(false);
    };

    await check('Inbox, newest');
    await trigger.click();
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(trigger).toContainText('Archive');
    await check('Archive, newest');
    await trigger.click(); // picking Archive closed the menu
    await page.getByRole('button', { name: 'Oldest first' }).click();
    await expect(trigger).toHaveAttribute('aria-label', /oldest first/);
    await check('Archive, oldest');
  });
}
