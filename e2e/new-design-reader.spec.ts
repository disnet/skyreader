import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { fromMore, readInPages } from './reader-row';
import {
  enableSearchFor,
  enableSearchSwitch,
  seedItemLabel,
  seedSavedArticle,
  type TestUser,
} from './seed';

/**
 * Reading in the new desktop design: the page lies on the ground under the
 * places bar, its notes beside it, the rest of the Desk as spines. A page opened
 * is on the Desk, loose: the next one opened takes its place, unless it's kept.
 */
async function seedPiece(user: TestUser, title: string, at?: number) {
  const url = `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/essay`;
  const rkey = await seedSavedArticle(user, {
    url,
    title,
    domain: new URL(url).host,
    contentType: 'article',
    content: Array.from(
      { length: 40 },
      (_, n) => `<p>Paragraph ${n} of “${title}”, an essay about reading on the web.</p>`
    ).join(''),
    wordCount: 900,
  });
  if (at === undefined) return rkey;
  await seedItemLabel(user, {
    itemKey: url,
    itemType: 'saved',
    label: 'readProgress',
    props: JSON.stringify({ paragraphIndex: at, totalParagraphs: 40, lastReadAt: Date.now() }),
  });
  return rkey;
}

async function openQueue(page: Page) {
  await page.goto('/saved');
}

const reader = (page: Page) => page.locator('.reader-overlay');
const card = (page: Page, title: string) =>
  page.locator('#app-scroll .bookmark-card', { hasText: title }).locator('.bookmark-content');
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const spines = (page: Page) => page.getByRole('navigation', { name: 'Beside this page' });
const sheets = (page: Page) =>
  page
    .getByRole('region', { name: "What you're reading" })
    .getByRole('button', { name: /^Read “/ });

async function open(page: Page, title: string) {
  await card(page, title).click();
  await expect(reader(page).locator('.reader-title')).toHaveText(title);
}

const keep = async (page: Page) => {
  await reader(page).getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(reader(page).getByRole('button', { name: 'Pinned', exact: true })).toBeVisible();
};
/** The Desk as it's stored: each piece's title, with a ~ for the loose one. */
const stored = (page: Page, user: TestUser) =>
  page.evaluate(
    (key) =>
      JSON.parse(localStorage.getItem(key) ?? '{"entries":[]}').entries.map(
        (e: { title: string; loose?: boolean }) => `${e.loose ? '~' : ''}${e.title}`
      ),
    `skyreader-desk:${user.did}`
  );

/** Go back with the page still open, which leaves it on the Desk. */
async function leave(page: Page) {
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
}

test.describe('Reading on the ground', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a page left is on the Desk, and the rest of the Desk stands beside the next', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece', 12);
    await seedPiece(testUser, 'Second Piece', 5);
    await seedPiece(testUser, 'Third Piece');
    await openQueue(page);

    await open(page, 'First Piece');
    await expect(spines(page)).toHaveCount(0);
    await keep(page);
    await leave(page);
    await open(page, 'Second Piece');
    await expect(spines(page).locator('[data-spine]')).toHaveText([/First Piece/]);

    // The spine is the way to it, at its place, and this one takes its turn there.
    await spines(page)
      .getByRole('button', { name: /^First Piece/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('First Piece');
    await expect(reader(page)).toBeFocused();
    await expect(
      reader(page).locator('.reader-body p', { hasText: 'Paragraph 12 of' })
    ).toBeInViewport();
    await expect(spines(page).locator('[data-spine]')).toHaveText([/Second Piece/]);

    // The places stay in reach, and going to one leaves the page too.
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(2);

    // Something for the empty place, which then opens.
    await page.getByRole('button', { name: 'Find something to read' }).click();
    const find = page.getByRole('dialog', { name: 'Find something to read' });
    await expect(find.getByRole('button', { name: /^First Piece/ })).toHaveCount(0);
    await find.getByRole('button', { name: /Third Piece/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');
    await expect(spines(page).locator('[data-spine]')).toHaveCount(2);
    await leave(page);
    await expect(sheets(page)).toHaveCount(3);
    // Where the empty place was.
    await expect(sheets(page).last()).toHaveAccessibleName(/Third Piece/);
  });

  test('a piece unpinned in its own list lies loose, and one archived while open is gone', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Let Go', 12);
    await seedPiece(testUser, 'Put Away', 12);
    await openQueue(page);
    await open(page, 'Let Go');
    await keep(page);
    await leave(page);
    await open(page, 'Let Go');
    await fromMore(page, /^Pinned pieces/);
    await page.getByRole('button', { name: 'Unpin this' }).click();
    await page.keyboard.press('Escape');
    await leave(page);
    expect(await stored(page, testUser)).toEqual(['~Let Go']);
    await open(page, 'Put Away');
    await page.keyboard.press('e');
    await expect(reader(page)).toHaveCount(0);
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(/\/home/);
    await expect(sheets(page)).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([k]) => k.startsWith('skyreader-desk:'))
          .flatMap(([, v]) => JSON.parse(v).entries)
      )
    ).toEqual([]);
  });

  test('the text keeps to the page and its notes to the ground beside it', async ({
    authedPage: page,
    testUser,
  }) => {
    const rkey = await seedPiece(testUser, 'Noted', 3);
    await seedPiece(testUser, 'Beside', 3);
    await seedItemLabel(testUser, {
      itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`,
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-noted',
            selector: { type: 'TextQuoteSelector', exact: 'Paragraph 3 of “Noted”' },
            note: 'Keep this one',
            createdAt: Date.now(),
          },
        ],
      }),
    });
    await openQueue(page);
    await open(page, 'Beside');
    await leave(page);
    await open(page, 'Noted');
    const passage = reader(page).locator('.reader-body p', { hasText: 'Paragraph 3 of' });
    for (const width of [1440, 1000]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(async () => {
        const sheet = (await page.locator('.reader-sheet').boundingBox())!;
        const text = (await passage.boundingBox())!;
        const note = (await reader(page).getByText('Keep this one').boundingBox())!;
        expect(text.x).toBeGreaterThan(sheet.x);
        expect(text.x + text.width).toBeLessThan(sheet.x + sheet.width);
        expect(note.x).toBeGreaterThan(sheet.x + sheet.width);
        expect(note.x + note.width).toBeLessThanOrEqual(width);
        for (const spine of await spines(page).locator('[data-spine]').all()) {
          const { x, width: thick } = (await spine.boundingBox())!;
          expect(x + thick <= sheet.x || x >= note.x + note.width).toBe(true);
        }
      }).toPass();
    }
  });

  test('the page grows from its card to where it lies, and goes back to it', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Grown Piece');
    await openQueue(page);
    await card(page, 'Grown Piece').waitFor();
    // Where each animated page is headed, and the copies laid over the window.
    await page.evaluate(() => {
      const seen = ((window as never as { seen: unknown[] }).seen = []) as unknown[];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, timing) {
        const last = Array.isArray(frames) ? frames.at(-1) : null;
        if (this.matches('.reader-sheet')) {
          const grow = { sheet: parseFloat(String(last?.top)), landed: false };
          seen.push(grow);
          const motion = animate.call(this, frames, timing);
          motion.finished.then(
            () => (grow.landed = true),
            () => {}
          );
          return motion;
        }
        if (this.parentElement === document.body)
          seen.push({
            copy: this.textContent,
            width: this.querySelector('.reader-body p')?.getBoundingClientRect().width,
          });
        return animate.call(this, frames, timing);
      };
    });
    const seen = () =>
      page.evaluate(
        () =>
          (
            window as never as {
              seen: { sheet?: number; landed?: boolean; copy?: string; width?: number }[];
            }
          ).seen
      );
    await open(page, 'Grown Piece');
    const top = await page
      .locator('.shell-places')
      .evaluate((el) => el.getBoundingClientRect().bottom);
    const landed = (await seen()).find((s) => s.sheet !== undefined);
    expect(landed?.sheet).toBeGreaterThanOrEqual(top);
    // All the way, with nothing else moving the page.
    await expect
      .poll(async () => (await seen()).filter((s) => s.sheet !== undefined).map((s) => s.landed))
      .toEqual([true]);
    const before = (await seen()).length;
    const width = await reader(page)
      .locator('.reader-body p')
      .first()
      .evaluate((el) => el.getBoundingClientRect().width);
    await leave(page);
    await expect
      .poll(async () => {
        const back = (await seen()).slice(before).find((s) => s.copy?.includes('Paragraph 0'));
        return back?.width && Math.round(back.width);
      })
      .toBe(Math.round(width));
  });

  test('each piece keeps its place in the row: one closes to a spine as the next opens', async ({
    authedPage: page,
    testUser,
  }) => {
    const titles = ['First Piece', 'Second Piece', 'Third Piece'];
    for (const title of titles) await seedPiece(testUser, title);
    await openQueue(page);
    for (const title of titles) {
      await open(page, title);
      if (title === 'Third Piece') break;
      await keep(page);
      await leave(page);
    }
    // Left to right: the open page among the spines.
    const row = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.reader-sheet, [data-spine]')]
          .map((el) => ({
            x: el.getBoundingClientRect().x,
            name: el.matches('.reader-sheet') ? 'page' : el.querySelector('.title')?.textContent,
          }))
          .sort((a, b) => a.x - b.x)
          .map((p) => p.name)
      );
    await expect.poll(row).toEqual(['page', 'Second Piece', 'First Piece']);

    const width = async () => (await page.locator('.reader-sheet').boundingBox())!.width;
    await expect.poll(width).toBe(736);

    // Where the closing spine and the opening page set out from.
    await page.evaluate(() => {
      const seen = ((window as never as { seen: unknown[] }).seen = []) as unknown[];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, timing) {
        const first = Array.isArray(frames) ? frames[0] : null;
        if (first?.width && this.matches('.reader-sheet, [data-spine]')) {
          seen.push([this.textContent?.trim() ? 'spine' : 'page', parseFloat(String(first.width))]);
        }
        return animate.call(this, frames, timing);
      };
    });
    await spines(page)
      .getByRole('button', { name: /^Second Piece/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Second Piece');
    await expect.poll(row).toEqual(['Third Piece', 'page', 'First Piece']);
    expect(await page.evaluate(() => (window as never as { seen: unknown[] }).seen)).toEqual([
      ['spine', 736],
      ['page', 46],
    ]);
    // Nothing of the page that closed is left over it.
    await expect(page.locator('[data-page-copy]')).toHaveCount(0);

    await spines(page)
      .getByRole('button', { name: /^First Piece/ })
      .click();
    await expect.poll(row).toEqual(['Third Piece', 'Second Piece', 'page']);

    // And once the reader is closed and opened again.
    await leave(page);
    await open(page, 'Second Piece');
    await expect.poll(row).toEqual(['Third Piece', 'page', 'First Piece']);
  });

  test('pieces are dragged into the order wanted, which the Desk keeps', async ({
    authedPage: page,
    testUser,
  }) => {
    const titles = ['First Piece', 'Second Piece', 'Third Piece'];
    for (const title of titles) await seedPiece(testUser, title);
    await openQueue(page);
    for (const title of titles) {
      await open(page, title);
      if (title === 'Third Piece') break;
      await keep(page);
      await leave(page);
    }
    const row = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.reader-sheet, [data-spine]')]
          .map((el) => ({
            x: el.getBoundingClientRect().x,
            name: el.querySelector('.title')?.textContent?.replace(' Piece', '') ?? 'page',
          }))
          .sort((a, b) => a.x - b.x)
          .map((p) => p.name)
          .join(' ')
      );
    const middle = async (of: ReturnType<typeof reader>) => {
      const box = (await of.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const spineOf = (title: string) => spines(page).locator('[data-spine]', { hasText: title });
    const drag = async (from: { x: number; y: number }, by: number) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + by, from.y, { steps: 12 });
    };
    await expect.poll(row).toBe('page Second First');

    // Past the page, then let go: it stays there, and nothing was opened.
    await drag(await middle(spineOf('First')), -800);
    await page.mouse.up();
    await expect.poll(row).toBe('First page Second');
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');

    // Escape puts it back, and leaves the page open.
    await drag(await middle(spineOf('Second')), -1080);
    await expect.poll(row).not.toBe('First page Second');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(row).toBe('First page Second');
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');

    // The page goes by its own top row, and a spine by the keys.
    const sheet = (await page.locator('.reader-sheet').boundingBox())!;
    await drag({ x: sheet.x + sheet.width / 2, y: sheet.y + 24 }, 420);
    await page.mouse.up();
    await expect.poll(row).toBe('First Second page');
    const second = spines(page).getByRole('button', { name: /^Second Piece/ });
    await second.focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(row).toBe('Second First page');
    await expect(second).toBeFocused();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(row).toBe('First page Second');

    // A press that doesn't move still opens it, and Home has the same order.
    await second.click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Second Piece');
    await expect.poll(row).toBe('First Third page');
    await places(page).getByRole('link', { name: 'Home' }).click();
    for (const [i, title] of ['First', 'Third', 'Second'].entries()) {
      await expect(sheets(page).nth(i)).toHaveAccessibleName(new RegExp(title));
    }
    await page.reload();
    await expect(sheets(page).first()).toHaveAccessibleName(/First/);
  });

  test('Back leaves a piece on the Desk, and the empty spine opens another', async ({
    authedPage: page,
    testUser,
  }) => {
    for (const title of ['First Piece', 'Second Piece', 'Third Piece']) {
      await seedPiece(testUser, title);
    }
    await openQueue(page);
    await open(page, 'First Piece');
    await keep(page);
    await reader(page).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(reader(page)).toHaveCount(0);
    await open(page, 'Second Piece');
    const all = spines(page).locator('[data-spine]');
    await expect(all).toHaveText([/First Piece/]);

    const empty = page.getByRole('button', { name: 'Find something to read' });
    const find = page.getByRole('dialog', { name: 'Find something to read' });
    await empty.click();
    await expect(find.getByRole('searchbox')).toBeFocused();
    // Neither the open page nor what's on the Desk is offered.
    await expect(find.getByRole('button', { name: /Piece/ })).toHaveText([/Third Piece/]);
    // Its keys are its own: Archive is "e", and Escape closes the page.
    await find.getByRole('button', { name: /Third Piece/ }).focus();
    await page.keyboard.press('e');
    await page.keyboard.press('Escape');
    await expect(find).toHaveCount(0);
    await expect(empty).toBeFocused();
    await expect(reader(page).locator('.reader-title')).toHaveText('Second Piece');

    // Nor does the article hear them once Enter has let the field go, or from the outline.
    await empty.click();
    await find.getByRole('searchbox').fill('Third');
    await page.keyboard.press('Enter');
    await page.keyboard.press('e');
    await page.keyboard.press('Escape');
    await expect(find).toHaveCount(0);
    await empty.click();
    await expect(find.getByRole('searchbox')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(empty).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(find).toHaveCount(0);
    await expect(reader(page).locator('.reader-title')).toHaveText('Second Piece');

    await empty.click();
    await reader(page).locator('.reader-title').click();
    await expect(find).toHaveCount(0);
    await empty.click();
    await find.getByRole('button', { name: /Third Piece/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');
    await expect(find).toHaveCount(0);
    await expect(all).toHaveText([/Second Piece/, /First Piece/]);
    await reader(page).getByRole('button', { name: 'Back', exact: true }).click();
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(sheets(page)).toHaveCount(3);
    await expect(sheets(page).last()).toHaveAccessibleName(/Third Piece/);
  });

  test('the empty spine puts even an archived piece on the Desk', async ({
    authedPage: page,
    testUser,
  }) => {
    const entries = [];
    for (let n = 1; n <= 4; n++) {
      const title = `Piece ${n}`;
      const key = `at://${testUser.did}/app.skyreader.feed.saved/${await seedPiece(testUser, title)}`;
      entries.push({ key, title, source: 'x.example', progressKeys: [key] });
    }
    await seedPiece(testUser, 'Put Away');
    await seedPiece(testUser, 'Open One');
    await seedItemLabel(testUser, {
      itemKey: 'https://put-away.example/essay',
      itemType: 'saved',
      label: 'archived',
    });
    await page.addInitScript(
      ([key, desk]) => localStorage.setItem(key, desk),
      [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries, recent: [] })]
    );
    await openQueue(page);
    await open(page, 'Open One');
    const empty = page.getByRole('button', { name: 'Find something to read' });
    await empty.click();
    const find = page.getByRole('dialog', { name: 'Find something to read' });
    await find.getByRole('searchbox').fill('Put Away');
    await find.getByRole('button', { name: /^Put Away/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Put Away');
    const all = spines(page).locator('[data-spine]');
    await expect(all).toHaveText([/Open One/, /Piece 1/, /Piece 2/, /Piece 3/, /Piece 4/]);
    // Moved on from, it's still there, read already or not.
    await spines(page)
      .getByRole('button', { name: /^Piece 1/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Piece 1');
    await expect(all).toHaveText([/Open One/, /Piece 2/, /Piece 3/, /Piece 4/, /Put Away/]);
  });

  test('what is opened comes in at the left, and what does not fit is before the empty spine', async ({
    authedPage: page,
    testUser,
  }) => {
    await page.setViewportSize({ width: 1114, height: 800 });
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf'];
    const entries = [];
    for (const title of names) {
      const key = `at://${testUser.did}/app.skyreader.feed.saved/${await seedPiece(testUser, title)}`;
      entries.push({ key, title, source: 'x.example', progressKeys: [key] });
    }
    await seedPiece(testUser, 'New One');
    await page.addInitScript(
      ([key, desk]) => localStorage.getItem(key) ?? localStorage.setItem(key, desk),
      [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries, recent: [] })]
    );
    await openQueue(page);
    await open(page, 'New One');
    const all = spines(page).locator('[data-spine]');
    const empty = page.getByRole('button', { name: 'Find something to read' });
    const more = page.getByRole('button', { name: 'more pinned' });
    const list = page.getByRole('dialog', { name: 'More beside this page' });
    const x = async (el: Locator) => (await el.boundingBox())!.x;
    await expect(all).toHaveText([/Alpha/, /Bravo/]);
    await expect(more).toHaveAccessibleName('5 more pinned');
    await expect
      .poll(async () => (await x(page.locator('.reader-sheet'))) < (await x(all.first())))
      .toBe(true);
    await expect.poll(async () => (await x(all.last())) < (await x(more))).toBe(true);
    await expect.poll(async () => (await x(more)) < (await x(empty))).toBe(true);

    // Escape is the list's while it's open. One taken off there leaves it open.
    await more.click();
    await expect(list.getByRole('listitem')).toHaveCount(5);
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(more).toBeFocused();
    await more.click();
    await list.getByRole('button', { name: 'Unpin “Charlie”' }).click();
    await expect(list.getByRole('listitem')).toHaveCount(4);

    // Chosen there, it opens after the ones in sight, which stay where they are.
    await list.getByRole('button', { name: /^Echo/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Echo');
    await expect(all).toHaveText([/New One/, /Alpha/]);
    await expect(more).toHaveAccessibleName('4 more pinned');
    await expect
      .poll(async () => (await x(all.last())) < (await x(page.locator('.reader-sheet'))))
      .toBe(true);

    await more.click();
    await list.getByRole('button', { name: 'Unpin these' }).click();
    await expect(page.getByText('Unpinned 4 pieces')).toBeVisible();
    await expect(more).toHaveCount(0);
    await expect(all).toHaveText([/New One/, /Alpha/]);
    await expect(reader(page)).toBeFocused();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(more).toHaveAccessibleName('4 more pinned');

    // One moved along: what's in sight is still the first of the row for the next page.
    await all
      .last()
      .getByRole('button', { name: /^Alpha/ })
      .focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(all).toHaveText([/Alpha/, /New One/]);
    await more.click();
    await list.getByRole('button', { name: /^Golf/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Golf');
    await expect(all).toHaveText([/Alpha/, /New One/]);

    // Taken off and picked again, it goes past the rest, where the empty spine was.
    await spines(page).getByRole('button', { name: 'Unpin “New One”' }).click();
    await expect(all).toHaveText([/Alpha/, /Bravo/]);
    await empty.click();
    await page
      .getByRole('dialog', { name: 'Find something to read' })
      .getByRole('button', { name: /^New One/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('New One');
    await expect
      .poll(async () => (await x(all.last())) < (await x(page.locator('.reader-sheet'))))
      .toBe(true);
  });

  test('a piece stays on the Desk however it was left, finished or archived already', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Read Through', 39);
    await seedPiece(testUser, 'From The Archive');
    await seedItemLabel(testUser, {
      itemKey: 'https://from-the-archive.example/essay',
      itemType: 'saved',
      label: 'archived',
    });
    await openQueue(page);
    await open(page, 'Read Through');
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(sheets(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Find something to read' }).click();
    const find = page.getByRole('dialog', { name: 'Find something to read' });
    await find.getByRole('searchbox').fill('Archive');
    await find.getByRole('button', { name: /From The Archive/ }).click();
    await expect(reader(page).locator('.reader-title')).toHaveText('From The Archive');
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(sheets(page)).toHaveCount(2);
    await page.reload();
    await expect(sheets(page).first()).toHaveAccessibleName(/Read Through/);
    await expect(sheets(page).last()).toHaveAccessibleName(/From The Archive/);
  });

  test('in a narrow window, a drag goes past one piece at a time, however fast', async ({
    authedPage: page,
    testUser,
  }) => {
    await page.setViewportSize({ width: 1114, height: 800 });
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
    const entries = [];
    for (const title of names) {
      const key = `at://${testUser.did}/app.skyreader.feed.saved/${await seedPiece(testUser, title)}`;
      entries.push({ key, title, source: 'x.example', progressKeys: [key] });
    }
    await page.addInitScript(
      ([key, desk]) => localStorage.setItem(key, desk),
      [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries, recent: [] })]
    );
    await openQueue(page);
    await open(page, 'Charlie');
    const all = spines(page).locator('[data-spine]');
    await expect(all).toHaveText([/Alpha/, /Bravo/]);
    const order = () =>
      page.evaluate(
        (key) =>
          JSON.parse(localStorage.getItem(key)!)
            .entries.map((e: { title: string }) => e.title[0])
            .join(''),
        `skyreader-desk:${testUser.did}`
      );
    await expect(page.locator('.reader-sheet')).toBeVisible();
    await page.waitForTimeout(700);
    const at = (await all.last().boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + 300];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 6, y);
    // One quick move past the page, then small ones: the same spines are drawn throughout.
    for (const by of [440, 441, 440, 444, 441]) {
      await page.mouse.move(x + by, y);
      await expect(all).toHaveText([/Alpha/, /Bravo/]);
    }
    await page.mouse.up();
    await expect.poll(order).toBe('ACBDEF');

    // The page, dragged slowly past one, doesn't go on past those out of sight.
    await page.waitForTimeout(700);
    const sheet = (await page.locator('.reader-sheet').boundingBox())!;
    const [px, py] = [sheet.x + sheet.width / 2, sheet.y + 24];
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.mouse.move(px + 250, py, { steps: 25 });
    await page.mouse.up();
    await expect.poll(order).toBe('ABCDEF');
  });

  test('a piece is taken off from its spine, and leaving the page leaves it there', async ({
    authedPage: page,
    testUser,
  }) => {
    const titles = ['First Piece', 'Second Piece', 'Third Piece'];
    for (const title of titles) await seedPiece(testUser, title);
    await openQueue(page);
    for (const title of titles) {
      await open(page, title);
      if (title === 'Third Piece') break;
      await keep(page);
      await leave(page);
    }
    const all = spines(page).locator('[data-spine]');
    await expect(all).toHaveText([/Second Piece/, /First Piece/]);
    await spines(page).getByRole('button', { name: 'Unpin “Second Piece”' }).click();
    await expect(all).toHaveText([/First Piece/]);
    // The page is still open, and has the keys.
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');
    await expect(reader(page)).toBeFocused();

    // Escape is Back.
    await page.keyboard.press('Escape');
    await expect(reader(page)).toHaveCount(0);
    await places(page).getByRole('link', { name: 'Home' }).click();
    await expect(sheets(page)).toHaveCount(2);
    expect(await stored(page, testUser)).toEqual(['~Third Piece', 'First Piece']);
  });

  test('one lies loose until the next is opened, or it is kept', async ({
    authedPage: page,
    testUser,
  }) => {
    const titles = ['First Piece', 'Second Piece', 'Third Piece', 'Fourth Piece'];
    for (const title of titles) await seedPiece(testUser, title);
    const desk = () => stored(page, testUser);
    await openQueue(page);
    await open(page, 'First Piece');
    await expect.poll(desk).toEqual(['~First Piece']);
    await leave(page);
    await open(page, 'Second Piece');
    await expect.poll(desk).toEqual(['~Second Piece']);

    // Kept on Home, where it isn't set straight; the next comes in before it.
    await places(page).getByRole('link', { name: 'Home' }).click();
    const home = page.getByRole('region', { name: "What you're reading" });
    await expect(home.locator('li.loose')).toHaveCount(1);
    await home.getByRole('button', { name: 'Pin “Second Piece”' }).click();
    await expect(home.locator('li.loose')).toHaveCount(0);
    await openQueue(page);
    await open(page, 'Third Piece');
    await expect.poll(desk).toEqual(['~Third Piece', 'Second Piece']);

    // Going to one there and back to the list leaves the loose one loose...
    await leave(page);
    await open(page, 'Second Piece');
    await expect(spines(page).locator('.loose')).toHaveText([/Third Piece/]);
    await expect.poll(desk).toEqual(['~Third Piece', 'Second Piece']);
    // ...and going on from it keeps it.
    await spines(page)
      .getByRole('button', { name: /^Third Piece/ })
      .click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Third Piece');
    await expect.poll(desk).toEqual(['~Third Piece', 'Second Piece']);
    await spines(page)
      .getByRole('button', { name: /^Second Piece/ })
      .click();
    await expect.poll(desk).toEqual(['Third Piece', 'Second Piece']);

    // So does minimizing it. Let go of, it makes way again.
    await leave(page);
    await open(page, 'Fourth Piece');
    await page.keyboard.press('-');
    await expect.poll(desk).toEqual(['Fourth Piece', 'Third Piece', 'Second Piece']);
    await spines(page)
      .getByRole('button', { name: /^Fourth Piece/ })
      .click();
    await reader(page).getByRole('button', { name: 'Pinned', exact: true }).click();
    await expect.poll(desk).toEqual(['~Fourth Piece', 'Third Piece', 'Second Piece']);
    await leave(page);
    await open(page, 'First Piece');
    await expect.poll(desk).toEqual(['~First Piece', 'Third Piece', 'Second Piece']);
    await page.reload();
    await expect(reader(page).locator('.reader-title')).toHaveText('First Piece');
    expect(await desk()).toEqual(['~First Piece', 'Third Piece', 'Second Piece']);

    // What's kept in one tab isn't written over by another.
    const other = await page.context().newPage();
    await openQueue(other);
    await reader(page).getByRole('button', { name: 'Pin', exact: true }).click();
    await open(other, 'Fourth Piece');
    await expect
      .poll(desk)
      .toEqual(['~Fourth Piece', 'First Piece', 'Third Piece', 'Second Piece']);
  });

  test('Escape puts a highlight’s menu away before the page, and held it closes one thing', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece');
    await openQueue(page);
    await open(page, 'First Piece');
    const paragraph = reader(page).locator('.reader-body p').nth(2);
    await paragraph.dblclick();
    await paragraph.locator('mark.highlight').first().click();
    const menu = page.locator('.highlight-popover');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(reader(page)).toBeVisible();

    // Then the highlight is let go, then full screen, then the page.
    await page.keyboard.press('Escape');
    await expect(reader(page)).toBeVisible();
    await page.keyboard.press('f');
    await expect(places(page)).toBeHidden();
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await expect(places(page)).toBeVisible();
    await expect(reader(page)).toBeVisible();
    await page.keyboard.up('Escape');
    await page.keyboard.press('Escape');
    await expect(reader(page)).toHaveCount(0);
  });

  test('scrolled down, nothing of the row it had is left at the top', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece');
    await openQueue(page);
    await open(page, 'First Piece');
    const header = reader(page).locator('.reader-header');
    await page.mouse.move(600, 500);
    await expect(async () => {
      await page.mouse.wheel(0, 200);
      await expect(header).toHaveClass(/hidden/, { timeout: 300 });
    }).toPass();
    const over = () =>
      header.evaluate(
        (el) =>
          el.closest('.reader-overlay')!.getBoundingClientRect().top -
          el.getBoundingClientRect().bottom
      );
    await expect.poll(over).toBeGreaterThanOrEqual(1);
  });

  test('the bar works over a page: Escape puts away what it opened, and Search goes back to the results', async ({
    authedPage: page,
    testUser,
  }) => {
    await enableSearchSwitch();
    await enableSearchFor(testUser);
    await seedPiece(testUser, 'Barred Piece');
    await openQueue(page);
    await open(page, 'Barred Piece');
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.locator('.notif-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.notif-panel')).toHaveCount(0);
    await expect(reader(page)).toBeVisible();

    const search = places(page).getByRole('button', { name: 'Search' });
    await search.click();
    const field = page.getByTestId('search-input');
    await field.fill('Paragraph');
    await page.locator('.hit-open').first().click();
    await expect(reader(page).locator('.reader-title')).toHaveText('Barred Piece');
    await search.click();
    await expect(reader(page)).toHaveCount(0);
    await expect(field).toBeFocused();
  });

  test('turned page by page, it has the window to itself', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'In Pages', 3);
    await openQueue(page);
    await open(page, 'In Pages');
    const top = async () => (await reader(page).boundingBox())!.y;
    expect(await top()).toBeGreaterThan(50);
    await readInPages(page);
    await expect.poll(top).toBe(0);
    await expect(page.locator('.reader-sheet')).toHaveCount(0);
    await fromMore(page, 'Read by scrolling');
    await expect.poll(top).toBeGreaterThan(50);
  });
});
