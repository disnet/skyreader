import { test, expect } from '../e2e/fixtures';
import { seedItemLabel, seedSavedArticle } from '../e2e/seed';
import { clipShot, dragSelect, BODY, DAY, ESSAY, bodyHtml, openSaved, prettifyAccount, quote, seedEssay, shootRegion, shot } from './shared';

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop shots');
});

async function seedHighlights(testUser: Parameters<typeof seedItemLabel>[0], uri: string) {
  const t = Date.now() - 2 * DAY;
  await seedItemLabel(testUser, {
    itemKey: uri,
    itemType: 'saved',
    label: 'highlights',
    props: JSON.stringify({
      highlights: [
        quote('A note in the margin is not decoration on top of reading', t, {
          note: 'The core claim. Margins as the reading, not about it.',
        }),
        quote('Every mark is a small decision about what matters', t + 1000),
        quote('you are reviewing a previous self in conversation with it', t + 2000, {
          note: 'Rereading as a conversation with yourself.',
        }),
        quote('proximity breeds collisions, and collisions are where the thinking happens', t + 3000),
      ],
    }),
  });
}

test('highlights panel', async ({ authedPage: page, testUser }) => {
  const { uri } = await seedEssay(testUser);
  await seedHighlights(testUser, uri);
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  const btn = reader.getByRole('button', { name: /Highlights · 4/ }).first();
  await expect(btn).toBeVisible({ timeout: 15_000 });
  await btn.click();
  const panel = reader.getByRole('dialog', { name: 'Highlights' });
  await expect(panel).toBeVisible();
  await clipShot(page, 'highlights-panel', { x: 0, y: 0, width: 1000, height: 560 });
  // Tick two rows to show the actions for several.
  const boxes = panel.getByRole('checkbox');
  if ((await boxes.count()) >= 2) {
    await boxes.nth(0).check();
    await boxes.nth(2).check();
    await clipShot(page, 'highlights-panel-selected', { x: 0, y: 0, width: 1000, height: 560 });
  }
});

test('selection steps', async ({ authedPage: page, testUser }) => {
  const { uri } = await seedEssay(testUser);
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  const p = reader.locator('.reader-body p').nth(1);
  await p.scrollIntoViewIfNeeded();
  await dragSelect(page, p, 'small decision');
  const steps = page.locator('.selection-steps');
  await expect(steps).toBeVisible({ timeout: 10_000 });
  await steps.getByRole('button', { name: 'Sentence' }).click();
  await page.waitForTimeout(300);
  await shootRegion(page, reader.locator('.reader-body p').nth(0), reader.locator('.reader-body p').nth(2), 'selection-steps', 30);
});

test('footnote beside its marker', async ({ authedPage: page, testUser }) => {
  const paras = [...BODY];
  paras[1] = paras[1].replace(
    'the decisions are the understanding.',
    'the decisions are the understanding.<sup id="fnref1"><a href="#fn1">1</a></sup>'
  );
  const content =
    bodyHtml(paras) +
    '<hr><ol class="footnotes"><li id="fn1"><p>Montaigne said much the same of his own essays: the book made him as much as he made it. <a href="#fnref1">↩</a></p></li></ol>';
  const { uri } = await seedEssay(testUser, { content });
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  const marker = reader.locator('.reader-body sup a').first();
  await marker.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -200));
  await marker.click();
  await page.waitForTimeout(500);
  await clipShot(page, 'footnote', { x: 200, y: 160, width: 1000, height: 420 });
});

test('the desk', async ({ authedPage: page, testUser }) => {
  const pieces = [
    { title: 'Annotation is thinking', domain: 'commonplace.example.com' },
    { title: 'What we lose when we skim', domain: 'slowweb.example.com' },
    { title: 'A field guide to personal libraries', domain: 'stacks.example.com' },
  ];
  for (const [i, p] of pieces.entries()) {
    await seedSavedArticle(testUser, {
      url: `https://${p.domain}/essay`,
      title: p.title,
      domain: p.domain,
      author: 'E. Stacks',
      contentType: 'article',
      content: bodyHtml(),
      wordCount: 420,
      savedAt: Date.now() - (i + 1) * 60_000,
    });
  }
  await prettifyAccount(page);
  await page.goto('/saved');
  const reader = page.locator('.reader-overlay');
  const deskButton = reader.locator('.reader-header').getByRole('button', { name: /^Desk/ });
  const panel = reader.getByRole('dialog', { name: 'Desk' });
  for (const p of pieces) {
    await page.locator('.bookmark-title', { hasText: p.title }).click({ timeout: 15_000 });
    await expect(reader.locator('.reader-title')).toHaveText(p.title, { timeout: 15_000 });
    await deskButton.click();
    await panel.getByRole('button', { name: 'Put this on the Desk' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
  }
  await page.locator('.bookmark-title', { hasText: pieces[0].title }).click();
  await expect(reader.locator('.reader-title')).toHaveText(pieces[0].title, { timeout: 15_000 });
  await deskButton.click();
  await expect(panel).toBeVisible();
  await clipShot(page, 'desk', { x: 0, y: 0, width: 900, height: 460 });
});

test('share menu with Ask, and several highlights to Bluesky', async ({ authedPage: page, testUser }) => {
  const { uri } = await seedEssay(testUser);
  await seedHighlights(testUser, uri);
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  await reader.locator('.reader-header').getByRole('button', { name: /^Share/ }).click();
  const menu = page.getByRole('menu').last();
  await expect(menu).toBeVisible();
  await clipShot(page, 'share-menu', { x: 500, y: 0, width: 700, height: 380 });
  await menu.getByRole('menuitem', { name: /Ask another agent/ }).click();
  await clipShot(page, 'ask-another-agent', { x: 500, y: 0, width: 700, height: 560 });
  await openSaved(page, uri);
  await reader.locator('.reader-header').getByRole('button', { name: /^Share/ }).click();
  await page.getByRole('menuitem', { name: 'Post to Bluesky' }).click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(800);
  const add = dialog.getByText('Add quotes from your highlights');
  if (await add.count()) await add.click();
  await page.waitForTimeout(400);
  const boxes = dialog.getByRole('checkbox');
  const n = await boxes.count();
  for (let i = 0; i < Math.min(3, n); i++) await boxes.nth(i).check();
  await page.waitForTimeout(1500);
  await clipShot(page, 'bluesky-multi-quote', { x: 320, y: 110, width: 560, height: 640 });
});

test('highlight popover: download as image', async ({ authedPage: page, testUser }) => {
  const { uri } = await seedEssay(testUser);
  await seedHighlights(testUser, uri);
  await prettifyAccount(page);
  const reader = await openSaved(page, uri);
  await reader.locator('mark.highlight', { hasText: 'previous self' }).first().click();
  await expect(page.getByRole('button', { name: 'Download as image' })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Download as image' }).hover();
  await page.waitForTimeout(600);
  await clipShot(page, 'highlight-popover', { x: 230, y: 370, width: 1000, height: 330 });
});
