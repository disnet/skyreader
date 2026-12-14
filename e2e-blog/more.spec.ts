import { test, expect } from '../e2e/fixtures';
import {
  seedFeedItems,
  seedFeedsVisit,
  seedSavedArticle,
  seedSpacesIntroUnanswered,
  seedSubscription,
  makeSupporter,
} from '../e2e/seed';
import { DAY, ESSAY, bodyHtml, clipShot, openSaved, prettifyAccount, seedEssay, shootRegion, shot } from './shared';

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop shots');
});

test('watch updates lane on Home', async ({ authedPage: page, testUser }) => {
  const { rkey } = await seedEssay(testUser);
  const now = Date.now();
  await page.route('**/api/saved/watches', (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({
      json: {
        limit: 5,
        items: [
          {
            rkey,
            watchedAt: now - 20 * DAY,
            seenAt: null,
            unseen: 3,
            latestAt: now - 3 * 60 * 60 * 1000,
            citations: false,
            events: [
              {
                kind: 'mentions',
                lane: 'bluesky',
                count: 2,
                at: now - 3 * 60 * 60 * 1000,
                detail: [
                  { handle: 'margins.example.com', displayName: 'M. Margins', note: 'This is the best case for marginalia I have read in years.' },
                  { handle: 'lector.example.com', displayName: 'J. Lector' },
                ],
              },
              {
                kind: 'mentions',
                lane: 'leaflet',
                count: 1,
                at: now - DAY,
                detail: [{ handle: 'pages.example.com', displayName: 'M. Page', note: 'Pushing back on this a little: some notes really are decoration.' }],
              },
            ],
          },
        ],
      },
    });
  });
  await prettifyAccount(page);
  await page.goto('/home');
  const lane = page.getByRole('region', { name: /Updates on what you/ });
  await expect(lane).toBeVisible({ timeout: 15_000 });
  await shootRegion(page, lane, lane, 'watch-updates-lane');
});

test('papers: other versions and Cited by', async ({ authedPage: page, testUser }) => {
  const title = 'Creative Reading: Scaffolding Reading for Transformation';
  const abs = await seedSavedArticle(testUser, {
    url: 'https://arxiv.org/abs/2612.99901',
    title,
    author: 'A. Researcher',
    domain: 'arxiv.org',
    contentType: 'article',
    content: bodyHtml(),
    wordCount: 6000,
  });
  await seedSavedArticle(testUser, {
    url: 'https://arxiv.org/pdf/2612.99901',
    title,
    author: 'A. Researcher',
    domain: 'arxiv.org',
    contentType: 'pdf',
    savedAt: Date.now() - 3 * DAY,
  });
  await page.route('**/api/papers/citations**', (route) =>
    route.fulfill({
      json: {
        doi: '10.48550/arxiv.2612.99901',
        total: 14,
        allUrl: 'https://openalex.org/works?filter=cites:W1',
        fetchedAt: Date.now(),
        works: [
          { title: 'Readers, not summaries: AI as a reading partner', authors: ['L. Ortega', 'K. Ames'], moreAuthors: 2, year: 2026, venue: 'CHI', doi: null, url: 'https://openalex.org/W2', citedBy: 31 },
          { title: 'Annotation as sensemaking in digital libraries', authors: ['P. Ruiz'], moreAuthors: 0, year: 2026, venue: 'JCDL', doi: null, url: 'https://openalex.org/W3', citedBy: 12 },
          { title: 'Slow reading interfaces', authors: ['T. Okafor', 'S. Lind', 'R. Hale'], moreAuthors: 1, year: 2026, venue: 'arXiv', doi: null, url: 'https://openalex.org/W4', citedBy: 4 },
        ],
      },
    })
  );
  await prettifyAccount(page);
  const reader = await openSaved(page, `at://${testUser.did}/app.skyreader.feed.saved/${abs}`);
  await expect(reader.getByText(/You also saved this paper/)).toBeVisible({ timeout: 15_000 });
  await clipShot(page, 'paper-other-versions', { x: 150, y: 50, width: 820, height: 200 });

  const tab = reader.getByRole('tab', { name: /Cited by/ });
  await reader.locator('.come-back').scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 300);
  await expect(tab).toBeVisible({ timeout: 15_000 });
  await tab.click();
  await page.waitForTimeout(600);
  await tab.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400);
  const head = reader.getByText('Discussion', { exact: true }).first();
  const pub = reader.locator('.come-back').first();
  const foot = reader.getByText(/See all on OpenAlex/).first();
  const [h, p2, f] = [await head.boundingBox(), await pub.boundingBox(), await foot.boundingBox()];
  await clipShot(page, 'cited-by', { x: p2!.x - 4, y: h!.y - 36, width: p2!.width + 8, height: f!.y + f!.height + 36 - (h!.y - 36) });
});

test('push feed in the reader', async ({ authedPage: page, testUser }) => {
  await makeSupporter(testUser);
  const feedUrl = `push:${testUser.did}/weeklylookback`;
  await seedSubscription(testUser, { feedUrl, title: 'Weekly look back', sourceType: 'push' });
  await seedFeedItems(
    feedUrl,
    [
      {
        guid: 'lookback-1',
        title: 'Your week in highlights: attention, margins and rereading',
        summary: 'Three threads ran through what you marked this week.',
        content:
          '<p>Three threads ran through what you marked this week.</p><h3>Margins are the reading</h3><p>You highlighted four passages arguing that annotation is part of reading rather than a record of it, most sharply in <em>Annotation is thinking</em>.</p><h3>Rereading</h3><p>Two pieces you came back to read differently the second time. Your note: “a previous self in conversation with it.”</p><h3>A question to sit with</h3><p>If marks are traces of attention, which of this week’s would you still make on a third reading?</p>',
      },
    ],
    { title: 'Weekly look back' }
  );
  await prettifyAccount(page);
  await page.goto('/feeds');
  await page.getByText('Weekly look back').first().click({ timeout: 20_000 });
  await expect(page.getByText('Your week in highlights', { exact: false }).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Reader' }).first().click();
  await page.waitForTimeout(2000);
  await page.mouse.move(0, 400);
  await shot(page, 'push-feed');
});

test('a new account: Home leads with saving', async ({ authedPage: page, testUser }) => {
  await seedFeedsVisit(testUser, Date.now());
  await prettifyAccount(page);
  await page.goto('/home');
  await expect(page.getByRole('heading', { name: 'Save something to read' })).toBeVisible({ timeout: 15_000 });
  await shot(page, 'home-first-run');
});

test('Feeds: last visit line and Group by site, counts off', async ({ authedPage: page, testUser }) => {
  const HOUR = 60 * 60 * 1000;
  const feeds = [
    { url: 'https://commonplace.example.com/feed.xml', title: 'The Commonplace', posts: ['Annotation is thinking', 'A field guide to personal libraries', 'On keeping a commonplace book', 'Index cards, revisited'] },
    { url: 'https://slowweb.example.com/feed.xml', title: 'The Slow Web Review', posts: ['What we lose when we skim', 'Reading on paper, reading on glass'] },
    { url: 'https://typesetter.example.com/feed.xml', title: 'The Typesetter', posts: ['Measure, leading, and the comfortable line'] },
    { url: 'https://quiet.example.com/feed.xml', title: 'A Quiet Blog', posts: ['Twice a year, a long letter'] },
  ];
  let k = 0;
  for (const f of feeds) {
    await seedSubscription(testUser, { feedUrl: f.url, title: f.title });
    await seedFeedItems(
      f.url,
      f.posts.map((title, i) => ({
        guid: `${f.title}-${i}`.replace(/\W/g, ''),
        title,
        url: `${new URL(f.url).origin}/${i}`,
        summary: 'A short summary of the post, the way a feed gives it.',
        publishedAt: new Date(Date.now() - (k++ * 9 + 2) * HOUR).toISOString(),
      })),
      { title: f.title }
    );
  }
  await seedFeedsVisit(testUser, Date.now() - 30 * HOUR);
  await prettifyAccount(page);
  await page.goto('/home');
  await page.locator('.nav-row', { hasText: 'Feeds' }).first().getByRole('button', { name: 'Feeds' }).click({ timeout: 20_000 });
  await expect(page.locator('.visit-line')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'List' }).first().click();
  await page.mouse.move(0, 400);
  await clipShot(page, 'feeds-last-visit', { x: 0, y: 0, width: 1200, height: 520 });
  await page.getByRole('button', { name: 'Toggle filters' }).click();
  const menu = page.getByRole('dialog', { name: 'Filter' });
  await menu.getByRole('switch', { name: 'Group by site' }).click();
  await shot(page, 'group-by-site-menu');
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 400);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await clipShot(page, 'group-by-site', { x: 0, y: 0, width: 1200, height: 400 });
});

test('private space: ribbon and dialog', async ({ authedPage: page, testUser }) => {
  await seedSpacesIntroUnanswered(testUser);
  await seedEssay(testUser);
  let granted = false;
  await page.route('**/api/spaces/intro', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    return route.fulfill({
      json: { missing: [], lacking: granted ? [] : ['saves', 'subscriptions', 'highlights'], dismissed: false, atmosphericSync: false, backingProvider: 'skyreader' },
    });
  });
  await page.route('**/api/auth/upgrade', (route) => {
    granted = true;
    return route.fulfill({ json: { authUrl: '/home' } });
  });
  await prettifyAccount(page);
  await page.goto('/home');
  const ribbon = page.locator('.scope-upgrade-banner');
  await expect(ribbon).toBeVisible({ timeout: 15_000 });
  await shootRegion(page, ribbon, ribbon, 'private-space-ribbon', 8);
  await ribbon.getByRole('button', { name: 'Allow access' }).click();
  const d = page.getByRole('dialog', { name: 'Your private space' });
  await expect(d).toBeVisible({ timeout: 15_000 });
  await shootRegion(page, d, d, 'private-space-dialog', 16);
});

test('settings: one screen per section', async ({ authedPage: page }) => {
  await prettifyAccount(page);
  await page.goto('/settings/library');
  await page.waitForLoadState('networkidle');
  await shot(page, 'settings-library');
});
