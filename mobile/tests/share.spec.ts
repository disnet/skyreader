import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('the page being shared is read as it stands', async ({ page }) => {
  await page.route('https://example.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<title>Bark</title><meta name="citation_doi" content="10.1234/bark">
        <article><h1>Bark</h1><p>Only on the server.</p></article>`,
    })
  );
  await page.goto('https://example.com/bark');
  const words = 'Bark grows over a wound from its edges, year after year. '.repeat(20);
  await page.evaluate((text) => (document.querySelector('p')!.textContent = text), words);
  await page.addScriptTag({ content: await readFile('dist/share/page.js', 'utf8') });
  const shared = await page.evaluate(
    () =>
      new Promise<Record<string, unknown>>((completionFunction) =>
        (window as any).ExtensionPreprocessingJS.run({ completionFunction })
      )
  );
  expect(shared).toMatchObject({ url: 'https://example.com/bark', title: 'Bark' });
  expect(shared.doi).toBe('10.1234/bark');
  expect(shared.content).toContain('year after year');
  expect(shared.wordCount).toBeGreaterThan(100);
  expect(Object.values(shared)).not.toContain(null);
});
