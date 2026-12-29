import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { fromMore, readInPages } from './reader-row';
import { seedItemLabel, seedSavedArticle, type TestUser } from './seed';

/**
 * Two pages side by side (the new desktop design): a link opens beside the page
 * it's in, a wide window keeps the last two pages open, and the keys act on the
 * one the reader is in.
 */
const url = (title: string) => `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/essay`;

async function seedPiece(user: TestUser, title: string, ...linksTo: string[]) {
  const links = linksTo.map((to) => `<p>See <a href="${url(to)}">the other essay</a> on this.</p>`);
  const rkey = await seedSavedArticle(user, {
    url: url(title),
    title,
    domain: new URL(url(title)).host,
    contentType: 'article',
    content:
      links.join('') +
      Array.from(
        { length: 40 },
        (_, n) => `<p>Paragraph ${n} of “${title}”, which is an essay about reading.</p>`
      ).join(''),
    wordCount: 900,
  });
  return `at://${user.did}/app.skyreader.feed.saved/${rkey}`;
}

async function openCard(page: Page, name: string) {
  await page.goto('/saved');
  await page
    .locator('#app-scroll .bookmark-card', { hasText: name })
    .locator('.bookmark-content')
    .click();
  await expect(titles(page)).toHaveText([name]);
}

const reader = (page: Page, name: string) =>
  page
    .locator('.reader-overlay')
    .filter({ has: page.getByRole('heading', { level: 1, name, exact: true }) });
const titles = (page: Page) => page.locator('.reader-overlay .reader-title');
const spine = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Your Desk' })
    .getByRole('button', { name: new RegExp(`^${name}`) });

async function openLink(page: Page, from: string, nth = 0) {
  // A page still finding its place scrolls, which puts the menu away.
  await expect(async () => {
    await reader(page, from).locator('.reader-body a').nth(nth).click();
    await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click({ timeout: 1000 });
  }).toPass();
}

/** The two sheets don't touch, and are inside the window. */
async function apart(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const [a, b] = [...document.querySelectorAll('.reader-sheet')]
          .map((el) => el.getBoundingClientRect())
          .sort((x, y) => x.left - y.left);
        return !!b && a.left >= 0 && a.right < b.left && b.right <= innerWidth && a.width >= 520;
      })
    )
    .toBe(true);
}

test.describe('Two pages side by side', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a link opens beside its page, and each has its own keys and place', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await expect(titles(page)).toHaveText(['Source Piece', 'Linked Piece']);
    await apart(page);

    // The one just opened has the keys.
    await expect(reader(page, 'Linked Piece')).toBeFocused();
    const scrolled = (name: string) => reader(page, name).evaluate((el) => el.scrollTop);
    // Not to its end, which would finish it and keep it off the Desk.
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrolled('Linked Piece')).toBeGreaterThan(300);
    expect(await scrolled('Source Piece')).toBe(0);

    // ` goes to the other, and back.
    await page.keyboard.press('`');
    await expect(reader(page, 'Source Piece')).toBeFocused();
    await page.keyboard.press('t');
    await expect(reader(page, 'Source Piece').locator('.tag-menu')).toBeVisible();
    await expect(reader(page, 'Linked Piece').locator('.tag-menu')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('`');
    await expect(reader(page, 'Linked Piece')).toBeFocused();

    // Back closes the one opened last; the other goes back to the middle.
    await page.goBack();
    await expect(titles(page)).toHaveText(['Source Piece']);
    await expect(spine(page, 'Linked Piece')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveCount(0);
  });

  test('the text keeps its place as the page makes room', async ({
    authedPage: page,
    testUser,
  }) => {
    const long = Array.from(
      { length: 60 },
      (_, n) => `<p>Line ${n}: ${'words that wrap differently in a narrower page. '.repeat(6)}</p>`
    );
    long.splice(30, 0, `<p id="here">Here is <a href="${url('Linked Piece')}">a link</a>.</p>`);
    await seedSavedArticle(testUser, {
      url: url('Long Piece'),
      title: 'Long Piece',
      content: long.join(''),
      wordCount: 3000,
    });
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Long Piece');
    const link = reader(page, 'Long Piece').getByRole('link', { name: 'a link' });
    await link.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const y = async () => (await link.boundingBox())!.y;
    const before = await y();
    await openLink(page, 'Long Piece');
    await apart(page);
    // Within the paragraph at the top of the page, which wraps to more lines.
    await expect.poll(async () => Math.abs((await y()) - before)).toBeLessThan(450);
    await page.goBack();
    await expect(titles(page)).toHaveText(['Long Piece']);
    await expect.poll(async () => Math.abs((await y()) - before)).toBeLessThan(60);
  });

  test('Escape closes the page the reader is in, the older one too', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);

    await reader(page, 'Source Piece').getByText('Paragraph 3 of').click();
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['Linked Piece']);
    await expect(page).toHaveURL(/read=/);
    const open = page.url();
    await expect(spine(page, 'Source Piece')).toBeVisible();

    // What's left is one page over the Queue, and reopens as itself.
    await page.reload();
    await expect(titles(page)).toHaveText(['Linked Piece']);
    expect(page.url()).toBe(open);
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/saved$/);
  });

  test('a highlight goes on the page it was made in', async ({ authedPage: page, testUser }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);

    await reader(page, 'Source Piece').getByText('Paragraph 2 of').dblclick();
    await expect(reader(page, 'Source Piece').locator('mark.highlight')).toHaveCount(1);
    await expect(reader(page, 'Linked Piece').locator('mark.highlight')).toHaveCount(0);
    // The highlights fold opens in that page alone.
    await page.keyboard.press('H');
    await expect(reader(page, 'Source Piece').locator('.reader-fold')).toBeVisible();
    await expect(reader(page, 'Linked Piece').locator('.reader-fold')).toHaveCount(0);
  });

  test('notes go under the text when there are two pages', async ({
    authedPage: page,
    testUser,
  }) => {
    const key = await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await seedItemLabel(testUser, {
      itemKey: key,
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'h1',
            selector: { type: 'TextQuoteSelector', exact: 'Paragraph 1 of' },
            createdAt: Date.now(),
            note: 'Ask Ana about this.',
          },
        ],
      }),
    });
    await openCard(page, 'Source Piece');
    const note = reader(page, 'Source Piece').getByText('Ask Ana about this.');
    const inside = async () => {
      const [n, sheet] = [
        await note.boundingBox(),
        await page.locator('.reader-sheet').first().boundingBox(),
      ];
      return !!n && !!sheet && n.x + n.width <= sheet.x + sheet.width;
    };
    await expect(note).toBeVisible();
    expect(await inside()).toBe(false);
    await openLink(page, 'Source Piece');
    await apart(page);
    await expect(note).toBeHidden();
    await reader(page, 'Source Piece').getByRole('button', { name: 'Note', exact: true }).click();
    await expect(note).toBeVisible();
    await expect.poll(inside).toBe(true);
  });

  test('a link in the older page opens in place of the other', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece', 'Third Piece');
    await seedPiece(testUser, 'Linked Piece', 'Source Piece');
    await seedPiece(testUser, 'Third Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);
    // A link to the page that's open already goes to it.
    await openLink(page, 'Linked Piece');
    await expect(reader(page, 'Source Piece')).toBeFocused();
    await expect(titles(page)).toHaveText(['Source Piece', 'Linked Piece']);
    await openLink(page, 'Source Piece', 1);
    await expect(titles(page)).toHaveText(['Source Piece', 'Third Piece']);
    await page.goBack();
    await expect(titles(page)).toHaveText(['Source Piece']);
  });

  test('narrower than two pages, the last one opened is the one that shows', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);
    await page.setViewportSize({ width: 1090, height: 900 });
    await expect(titles(page)).toHaveText(['Linked Piece']);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(titles(page)).toHaveText(['Source Piece', 'Linked Piece']);
    await page.setViewportSize({ width: 1090, height: 900 });
    await expect(titles(page)).toHaveText(['Linked Piece']);
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['Source Piece']);
  });

  test('what is chosen from the list takes the place of both', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await seedPiece(testUser, 'Third Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Queue' })
      .click();
    await apart(page);
    const list = page.getByRole('region', { name: /beside your page$/ });
    await list.getByRole('button', { name: /^Third Piece/ }).click();
    await expect(titles(page)).toHaveText(['Third Piece']);
    // The page gone on from was kept; the link's was loose, and made way.
    await expect(spine(page, 'Source Piece')).toBeVisible();
    await expect(page.locator('[data-spine]')).toHaveCount(1);
  });

  test('three deep: a link finds its place, and closing the older page brings back the one before', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece', 'Second Piece');
    await seedPiece(testUser, 'Second Piece', 'Third Piece', 'First Piece');
    await seedPiece(testUser, 'Third Piece');
    await openCard(page, 'First Piece');
    await openLink(page, 'First Piece');
    await apart(page);
    await openLink(page, 'Second Piece');
    await expect(titles(page)).toHaveText(['Second Piece', 'Third Piece']);

    // A link back to the page beneath opens it here, beside this one.
    await openLink(page, 'Second Piece', 1);
    await expect(titles(page)).toHaveText(['Second Piece', 'First Piece']);

    await reader(page, 'Second Piece').getByText('Paragraph 3 of').click();
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['First Piece']);
    // The page left has the keys.
    await expect(reader(page, 'First Piece')).toBeFocused();
  });

  test('closing the older of three gives the keys to the page that is left', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece', 'Second Piece');
    await seedPiece(testUser, 'Second Piece', 'Third Piece');
    await seedPiece(testUser, 'Third Piece');
    await openCard(page, 'First Piece');
    await openLink(page, 'First Piece');
    await apart(page);
    await openLink(page, 'Second Piece');
    await expect(titles(page)).toHaveText(['Second Piece', 'Third Piece']);
    await reader(page, 'Second Piece').getByText('Paragraph 3 of').click();
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['First Piece', 'Third Piece']);
    await expect(reader(page, 'Third Piece')).toBeFocused();
    // ` goes to the other page, not to the one just closed.
    await page.keyboard.press('`');
    await expect(reader(page, 'First Piece')).toBeFocused();
    await expect(titles(page)).toHaveText(['First Piece', 'Third Piece']);
  });

  test('Forward has nothing to bring back once the older page is closed', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);
    await page.keyboard.press('`');
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['Linked Piece']);
    await page.evaluate(() => history.forward());
    await page.waitForTimeout(500);
    await expect(titles(page)).toHaveText(['Linked Piece']);
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveCount(0);
  });

  test('left for a place and come back to, each page closes with one Escape', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Home' })
      .click();
    await expect(titles(page)).toHaveCount(0);
    await page.goBack();
    await expect(titles(page)).toHaveText(['Linked Piece']);
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['Source Piece']);
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/saved$/);
  });

  test('turned page by page, the page the reader is in has the window', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);
    await readInPages(reader(page, 'Source Piece'));
    await expect(titles(page)).toHaveText(['Source Piece']);
    await fromMore(reader(page, 'Source Piece'), 'Read by scrolling');
    await expect(titles(page)).toHaveText(['Source Piece', 'Linked Piece']);
  });

  test('a highlight chosen in one page does not take Escape from the other', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Source Piece', 'Linked Piece');
    await seedPiece(testUser, 'Linked Piece');
    await openCard(page, 'Source Piece');
    await openLink(page, 'Source Piece');
    await apart(page);
    await reader(page, 'Source Piece').getByText('Paragraph 2 of').dblclick();
    await reader(page, 'Source Piece').locator('mark.highlight').click();
    await page.keyboard.press('`');
    await expect(reader(page, 'Linked Piece')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveText(['Source Piece']);
  });
});

test.describe('On a wide window', () => {
  test.use({ viewport: { width: 1920, height: 1000 } });

  test('the last two pages opened stay open', async ({ authedPage: page, testUser }) => {
    for (const t of ['First Piece', 'Second Piece', 'Third Piece']) await seedPiece(testUser, t);
    await openCard(page, 'First Piece');
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Queue' })
      .click();
    const list = page.getByRole('region', { name: /beside your page$/ });
    await list.getByRole('button', { name: /^Second Piece/ }).click();
    await expect(titles(page)).toHaveText(['First Piece', 'Second Piece']);
    await apart(page);
    // The one just opened is in front.
    const left = async (name: string) => (await reader(page, name).boundingBox())!.x;
    expect(await left('Second Piece')).toBeLessThan(await left('First Piece'));

    // Dragged by its top row, it changes places with the other.
    const sheets = page.locator('.reader-sheet');
    const box = (await sheets.last().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 24);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 100, box.y + 24, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(async () => (await left('Second Piece')) > (await left('First Piece')))
      .toBe(true);
    await apart(page);
    await list.getByRole('button', { name: /^Third Piece/ }).click();
    await expect(titles(page)).toHaveText(['Second Piece', 'Third Piece']);
    // Moving it kept the second. The first made way.
    await expect(spine(page, 'First Piece')).toHaveCount(0);

    // One that's open already is gone to, not opened twice.
    await list.getByRole('button', { name: /^Second Piece/ }).click();
    await expect(reader(page, 'Second Piece')).toBeFocused();
    await expect(titles(page)).toHaveText(['Second Piece', 'Third Piece']);

    // Two presses of Back and it's closed, however many were opened.
    await page.goBack();
    await expect(titles(page)).toHaveText(['Second Piece']);
    await page.goBack();
    await expect(titles(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/saved$/);
  });

  test('the pieces keep one order, whichever two are open', async ({
    authedPage: page,
    testUser,
  }) => {
    const pieces = ['First Piece', 'Second Piece', 'Third Piece', 'Fourth Piece'];
    const entries = [];
    for (const title of pieces) {
      const key = await seedPiece(testUser, title);
      entries.push({ key, title, source: 'example.com', progressKeys: [key, url(title)] });
    }
    await page.addInitScript(
      ([key, desk]) => localStorage.setItem(key, desk),
      [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries, recent: [] })]
    );
    await openCard(page, 'First Piece');
    // Left to right, a page in brackets.
    const row = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.reader-overlay .reader-title, [data-spine] .title')]
          .map((el) => {
            const name = el.textContent!.trim().replace(' Piece', '');
            return {
              x: el.getBoundingClientRect().x,
              name: el.matches('.title') ? name : `[${name}]`,
            };
          })
          .sort((a, b) => a.x - b.x)
          .map((p) => p.name)
          .join(' ')
      );
    await expect.poll(row).toBe('[First] Second Third Fourth');
    await spine(page, 'Fourth Piece').click();
    await expect.poll(row).toBe('[First] Second Third [Fourth]');
    await spine(page, 'Second Piece').click();
    await expect.poll(row).toBe('First [Second] Third [Fourth]');
    await spine(page, 'Third Piece').click();
    await expect.poll(row).toBe('First [Second] [Third] Fourth');
    await spine(page, 'First Piece').click();
    await expect.poll(row).toBe('[First] Second [Third] Fourth');

    // Closed one at a time, each to its spine.
    await reader(page, 'Third Piece').getByRole('button', { name: 'Back', exact: true }).click();
    await expect.poll(row).toBe('[First] Second Third Fourth');

    // Taken off and opened again, it's a new one: not back where it stood.
    await page.getByRole('button', { name: 'Take “Third Piece” off the Desk' }).click();
    await reader(page, 'First Piece').getByRole('button', { name: 'Back', exact: true }).click();
    await expect(titles(page)).toHaveCount(0);
    await page.locator('.bookmark-title', { hasText: 'Third Piece' }).click();
    await expect.poll(row).toBe('[Third] First Second Fourth');
  });

  test('of two looked through from a list, the one left last lies on the Desk', async ({
    authedPage: page,
    testUser,
  }) => {
    for (const t of ['First Piece', 'Second Piece']) await seedPiece(testUser, t);
    const desk = () =>
      page.evaluate(
        (key) =>
          JSON.parse(localStorage.getItem(key)!).entries.map(
            (e: { title: string; loose?: boolean }) => `${e.loose ? '~' : ''}${e.title}`
          ),
        `skyreader-desk:${testUser.did}`
      );
    await openCard(page, 'First Piece');
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Queue' })
      .click();
    const list = page.getByRole('region', { name: /beside your page$/ });
    await list.getByRole('button', { name: /^Second Piece/ }).click();
    await expect(titles(page)).toHaveText(['First Piece', 'Second Piece']);
    await expect.poll(desk).toEqual(['~Second Piece']);
    await reader(page, 'First Piece').getByText('Paragraph 3 of').click();
    await expect.poll(desk).toEqual(['~First Piece']);
    // Keeping one leaves the place to the other.
    await reader(page, 'First Piece').getByRole('button', { name: 'Pin', exact: true }).click();
    await reader(page, 'Second Piece').getByText('Paragraph 3 of').click();
    await expect.poll(desk).toEqual(['~Second Piece', 'First Piece']);
    // Letting it go puts the other out, until that one's gone to again.
    await reader(page, 'First Piece').getByRole('button', { name: 'Pinned', exact: true }).click();
    await expect.poll(desk).toEqual(['~First Piece']);
    await reader(page, 'Second Piece').getByText('Paragraph 5 of').click();
    await expect.poll(desk).toEqual(['~Second Piece']);
  });

  test('a Desk piece that is gone leaves the open page open', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece');
    await page.addInitScript((did) => {
      const gone = { key: 'https://gone.example/a', title: 'Gone Piece', source: 'gone.example' };
      localStorage.setItem(
        `skyreader-desk:${did}`,
        JSON.stringify({ entries: [{ ...gone, progressKeys: [gone.key] }], recent: [] })
      );
    }, testUser.did);
    await openCard(page, 'First Piece');
    await spine(page, 'Gone Piece').click();
    await expect(page.getByText('Article unavailable')).toBeVisible();
    await expect(titles(page)).toHaveText(['First Piece']);
    await expect(page).toHaveURL(/read=at/);
    await page.keyboard.press('Escape');
    await expect(titles(page)).toHaveCount(0);
  });
});
