import { test, expect } from './fixtures';
import { seedSavedArticle, seedShelfCollection } from './seed';

// Home's "Show more" stays one quiet line however many lanes wait under it (a
// few names and a count), and opens them a few at a time.

const SHOTS = process.env.SHOTS_DIR;

const NAMES = [
  'Participatory Action Research',
  'The Open Web',
  'The Craft',
  'Tools for Thought',
  'How We Read Now',
  'Classics',
  'SF',
  'Research',
  'atproto',
  'AI Safety',
  'Gaming Essays',
  'Articles I keep thinking about',
  'p(doom)',
  'the AI of it all',
  'Security?',
  'Thinking about thinking',
];

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 393, height: 852 },
]) {
  // Dark only adds screenshots, so it runs only when they're wanted.
  for (const scheme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const)) {
    test(`a long Show more stays compact (${viewport.name}, ${scheme})`, async ({
      authedPage,
      testUser,
    }) => {
      await authedPage.setViewportSize(viewport);
      await authedPage.emulateMedia({ colorScheme: scheme });
      const rkey = await seedSavedArticle(testUser, {
        url: 'https://example.com/kept',
        title: 'A Kept Piece',
      });
      const ids = NAMES.map((_, i) => `3showmore${String(i).padStart(4, '0')}`);
      for (const [i, name] of NAMES.entries()) {
        await seedShelfCollection(testUser, { id: ids[i], name, position: i, items: [rkey] });
      }
      // Every collection taken off Home, as a reader with many would.
      await authedPage.evaluate(
        (hidden) => {
          const prefs = JSON.parse(localStorage.getItem('skyreader-preferences') ?? '{}');
          prefs.homeLayout = { order: [], hidden, shown: [] };
          localStorage.setItem('skyreader-preferences', JSON.stringify(prefs));
        },
        ids.map((id) => `collection:${id}`)
      );
      await authedPage.goto('/home');

      const more = authedPage.getByRole('region', { name: 'More for Home' });
      const toggle = more.getByRole('button', { name: /^Show more/ });
      await expect(toggle).toBeVisible({ timeout: 15_000 });
      await expect(toggle).toContainText(/, and \d+ more$/);
      await expect(toggle).not.toContainText('Thinking about thinking');
      await toggle.scrollIntoViewIfNeeded();
      if (SHOTS)
        await authedPage.screenshot({
          path: `${SHOTS}/collapsed-${viewport.name}-${scheme}.png`,
        });

      await toggle.click();
      const adds = more.getByRole('button', { name: /^Add .* to Home$/ });
      await expect(adds).toHaveCount(6);
      const next = more.getByRole('button', { name: /^Show 6 more/ });
      await next.scrollIntoViewIfNeeded();
      if (SHOTS)
        await authedPage.screenshot({
          path: `${SHOTS}/expanded-${viewport.name}-${scheme}.png`,
        });
      await next.click();
      await expect(adds).toHaveCount(12);
      // Focus lands on the first lane opened, not wherever the button was.
      await expect(adds.nth(6)).toBeFocused();
      // Adding one pulls the next into its place rather than shrinking the batch.
      await more.getByRole('button', { name: 'Add The Open Web to Home' }).click();
      await expect(adds).toHaveCount(12);

      // Closing and reopening starts over at the first few.
      await more.getByRole('button', { name: /^Show less/ }).click();
      await toggle.click();
      await expect(adds).toHaveCount(6);
    });
  }
}
