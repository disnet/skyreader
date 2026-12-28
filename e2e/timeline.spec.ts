import { test, expect } from './fixtures';
import { seedSubscription, seedFeedItems, seedItemLabel, cleanupFeedItems } from './seed';

/**
 * The D1-served timeline: a refresh is ONE request that already carries read
 * state, instead of a per-feed batch fan-out against the Fly proxy.
 */
test.describe('Timeline refresh', () => {
  const FEED_URL = 'https://example.com/timeline-feed.xml';
  const FEED_TITLE = 'Timeline Feed';

  test.afterEach(async () => {
    await cleanupFeedItems(FEED_URL);
  });

  test('renders archived items from a single timeline request, with read state', async ({
    authedPage,
    testUser,
  }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [
        { guid: 'timeline-item-1', title: 'Archived Article One' },
        { guid: 'timeline-item-2', title: 'Archived Article Two' },
      ],
      { title: FEED_TITLE, siteUrl: 'https://example.com' }
    );
    // Read on another device: the timeline join must stamp it inline.
    await seedItemLabel(testUser, {
      itemKey: 'timeline-item-1',
      itemType: 'article',
      label: 'read',
    });

    const timelineRequests: string[] = [];
    const batchRequests: string[] = [];
    authedPage.on('request', (request) => {
      const url = request.url();
      if (url.includes('/api/v2/timeline')) timelineRequests.push(url);
      if (url.includes('/api/v2/feeds/batch')) batchRequests.push(url);
    });

    const timelineResponsePromise = authedPage.waitForResponse((response) =>
      response.url().includes('/api/v2/timeline')
    );
    await authedPage.reload();
    const timelineResponse = await timelineResponsePromise;
    expect(timelineResponse.ok()).toBe(true);
    const timelineBody = (await timelineResponse.json()) as {
      items: Array<{ title?: string }>;
    };
    expect(timelineBody.items.map((item) => item.title)).toEqual(
      expect.arrayContaining(['Archived Article One', 'Archived Article Two'])
    );

    // Both articles land in IndexedDB. Assert the durable client merge directly:
    // a read article may be hidden by the reader's current filter, which made the
    // old visibility assertion depend on incidental UI state.
    await expect
      .poll(async () => {
        return authedPage.evaluate(async () => {
          const request = indexedDB.open('skyreader');
          const database: IDBDatabase = await new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const store = database.transaction('articles', 'readonly').objectStore('articles');
          const all: Array<{ title: string }> = await new Promise((resolve, reject) => {
            const req = store.getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          return all.map((row) => row.title);
        });
      })
      .toEqual(expect.arrayContaining(['Archived Article One', 'Archived Article Two']));

    // The refresh is a single timeline call (at most one extra drain page), and
    // the legacy per-feed fan-out never runs — the point of the architecture.
    expect(timelineRequests.length).toBeGreaterThanOrEqual(1);
    expect(timelineRequests.length).toBeLessThanOrEqual(2);
    expect(batchRequests.length).toBe(0);

    // Read state arrived with the articles (no separate read fetch).
    const readGuids = await authedPage.evaluate(async () => {
      const request = indexedDB.open('skyreader');
      const database: IDBDatabase = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const store = database.transaction('itemLabels', 'readonly').objectStore('itemLabels');
      const all: Array<{ itemKey: string; label: string }> = await new Promise(
        (resolve, reject) => {
          const req = store.getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }
      );
      return all.filter((row) => row.label === 'read').map((row) => row.itemKey);
    });
    expect(readGuids).toContain('timeline-item-1');
    expect(readGuids).not.toContain('timeline-item-2');
  });

  test('reader extracts a truncated article on open and reuses it on reopen', async ({
    authedPage,
    testUser,
  }) => {
    const articleUrl = 'https://example.com/truncated-reader';
    const description = 'Short RSS description while the full article loads.';
    const extractedText = 'Full extracted article text that was absent from the feed archive.';
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [
        {
          guid: 'truncated-reader-item',
          title: 'Truncated Reader Article',
          url: articleUrl,
          summary: description,
          contentTruncated: true,
        },
      ],
      { title: FEED_TITLE, siteUrl: 'https://example.com' }
    );

    let extractCalls = 0;
    await authedPage.route('**/api/extract', async (route) => {
      extractCalls += 1;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Truncated Reader Article',
          author: null,
          description,
          content: `<p>${extractedText}</p>`,
          domain: 'example.com',
          image: null,
          published: null,
          wordCount: 12,
        }),
      });
    });

    await authedPage.goto('/feeds');
    const card = authedPage.locator('.article-item-anchor', {
      has: authedPage.getByText('Truncated Reader Article', { exact: true }),
    });
    await expect(card).toBeVisible({ timeout: 15_000 });

    // Select and open the reader with the keyboard — no card expansion, so the
    // reader's own on-open extract is what fires. (Expanding first would have
    // ArticleCard fetch it and reduce the reader's call to a cache hit, which
    // is the second half of this test, not the first.)
    await authedPage.keyboard.press('j');
    await expect(card.locator('.article-item.highlighted')).toBeVisible();
    await authedPage.keyboard.press('f');
    await expect(authedPage.locator('.reader-overlay .reader-body')).toContainText(extractedText);
    expect(extractCalls).toBe(1);

    // Reopening through the card — which expands, firing ArticleCard's own
    // truncated-article fetch — still serves the session-cached extract.
    await authedPage.keyboard.press('Escape');
    await expect(authedPage.locator('.reader-overlay')).toHaveCount(0);
    await card.locator('button.article-header').click();
    await card.getByRole('button', { name: 'Reader', exact: true }).click();
    await expect(authedPage.locator('.reader-overlay .reader-body')).toContainText(extractedText);
    expect(extractCalls).toBe(1);
  });

  test('j/k step paragraphs in the full-screen reader, not the list behind it', async ({
    authedPage,
    testUser,
  }) => {
    const body = Array.from(
      { length: 30 },
      (_, i) => `<p>Paragraph ${i} of a long article that has to scroll in the reader.</p>`
    ).join('');
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [
        { guid: 'jk-item-1', title: 'Paragraph Stepping Article', content: body },
        { guid: 'jk-item-2', title: 'The Article Below It', content: body },
      ],
      { title: FEED_TITLE, siteUrl: 'https://example.com' }
    );

    await authedPage.goto('/feeds');
    const card = authedPage.locator('.article-item-anchor', {
      has: authedPage.getByText('Paragraph Stepping Article', { exact: true }),
    });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await authedPage.keyboard.press('j');
    await expect(card.locator('.article-item.highlighted')).toBeVisible();
    await authedPage.keyboard.press('f');
    const overlay = authedPage.locator('.reader-overlay');
    await expect(overlay.locator('.reader-body')).toContainText('Paragraph 29');

    const scrollTop = () => overlay.evaluate((el) => el.scrollTop);
    const start = await scrollTop();
    // Press inside the poll: the reader finds its paragraphs a beat after the
    // body renders, and a press before then has nothing to step to. Steps only
    // scroll once the paragraph leaves the view, so it takes a screenful of them.
    await expect
      .poll(
        async () => {
          await authedPage.keyboard.press('j');
          return scrollTop();
        },
        { intervals: [150], timeout: 10_000 }
      )
      .toBeGreaterThan(start + 100);
    // Steps scroll smoothly: let the last one land before measuring from it.
    let last = -1;
    await expect
      .poll(async () => {
        const prev = last;
        last = await scrollTop();
        return last === prev;
      })
      .toBe(true);
    const down = last;
    await expect
      .poll(async () => {
        await authedPage.keyboard.press('k');
        return scrollTop();
      })
      .toBeLessThan(down);

    // List keys stand down while the reader covers the list: `f` used to stack
    // a second reader. It's the reader's own now: full screen, and Escape leaves
    // that before the reader.
    await authedPage.keyboard.press('f');
    await expect(authedPage.locator('body')).toHaveClass(/reader-full/);
    await expect(overlay).toHaveCount(1);
    await authedPage.keyboard.press('Escape');
    await expect(authedPage.locator('body')).not.toHaveClass(/reader-full/);
    await expect(overlay).toBeVisible();

    // The keys belonged to the reader: the list's selection never moved.
    await authedPage.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
    await expect(card.locator('.article-item.highlighted')).toBeVisible();
  });

  test('stepping through quotes and nested lists never scrolls backward', async ({
    authedPage,
    testUser,
  }) => {
    const para = (i: number) => `<p>Paragraph ${i} of an article with quotes and lists in it.</p>`;
    const body = [
      ...Array.from({ length: 6 }, (_, i) => para(i)),
      '<blockquote>',
      ...Array.from(
        { length: 4 },
        (_, i) => `<p>Quoted line ${i} that is long enough to read.</p>`
      ),
      '</blockquote>',
      '<ul><li>A parent item that is long enough to read<ul>',
      ...Array.from(
        { length: 4 },
        (_, i) => `<li>Nested item ${i} that is long enough to read</li>`
      ),
      '</ul></li></ul>',
      ...Array.from({ length: 10 }, (_, i) => para(i + 6)),
    ].join('');
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [{ guid: 'nested-item', title: 'Nested Blocks', content: body }],
      {
        title: FEED_TITLE,
        siteUrl: 'https://example.com',
      }
    );

    await authedPage.goto('/feeds');
    await expect(authedPage.getByText('Nested Blocks', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await authedPage.keyboard.press('j');
    await expect(authedPage.locator('.article-item.highlighted')).toBeVisible();
    await authedPage.keyboard.press('f');
    const overlay = authedPage.locator('.reader-overlay');
    await expect(overlay.locator('.reader-body')).toContainText('Paragraph 15');
    // Paragraph detection tags the blocks; steps before then have nothing to step to.
    await expect(overlay.locator('.reader-body [data-para-index]').first()).toBeAttached();

    const scrollTop = () => overlay.evaluate((el) => el.scrollTop);
    // Settled: three equal reads 150ms apart, so a smooth scroll that starts late
    // isn't mistaken for one that finished.
    async function settled() {
      const reads: number[] = [];
      await expect
        .poll(
          async () => {
            reads.push(await scrollTop());
            const last3 = reads.slice(-3);
            return last3.length === 3 && last3.every((r) => r === last3[0]);
          },
          { intervals: [150] }
        )
        .toBe(true);
      return reads[reads.length - 1];
    }
    const start = await settled();
    let previous = start;
    for (let i = 0; i < 18; i++) {
      await authedPage.keyboard.press('j');
      const now = await settled();
      expect(now, `step ${i} scrolled backward`).toBeGreaterThanOrEqual(previous);
      previous = now;
    }
    expect(previous).toBeGreaterThan(start);
  });
});
