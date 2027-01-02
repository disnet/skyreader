import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { liftPage } from './phone-reader';
import { seedItemLabel, seedSavedArticle, type TestUser } from './seed';

// The phone reader's page among the others on the Desk: cards on either side of
// the small page, a picker in the empty place past the last, the strip swiped at
// full size, and a link's piece coming in beside the page it was in.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const SHOTS = process.env.DESK_SHOTS;
const NAMES = ['The First Piece', 'The Second Piece', 'The Third Piece'];
const URLS = NAMES.map((_, i) => `https://desk${i}.example/essay`);

async function seed(user: TestUser) {
  for (const [i, title] of NAMES.entries()) {
    await seedSavedArticle(user, {
      url: URLS[i],
      title,
      domain: `desk${i}.example`,
      contentType: 'article',
      content:
        `<p>It leads on to <a href="${URLS[(i + 1) % 3]}">the next one</a>.</p>` +
        Array.from(
          { length: 40 },
          (_, n) => `<p>Paragraph ${n} of ${title}, long enough to fill a phone's screen.</p>`
        ).join(''),
      wordCount: 700,
      savedAt: Date.now() - (i + 1) * 60_000,
    });
  }
}

async function open(page: Page, title: string) {
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: title }).click({ timeout: 15_000 });
  await expect(page.locator('.reader-body p').nth(39)).toBeAttached({ timeout: 15_000 });
}

/** One finger, in steps. */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  await send('touchStart', [from]);
  for (let i = 1; i <= 12; i++) {
    await send('touchMove', [
      [from[0] + ((to[0] - from[0]) * i) / 12, from[1] + ((to[1] - from[1]) * i) / 12],
    ]);
    await page.waitForTimeout(16);
  }
  await send('touchEnd', []);
  await cdp.detach();
}

const overlay = (page: Page) => page.locator('.reader-overlay');
const title = (page: Page) => overlay(page).locator('.reader-title');
const card = (page: Page, name: string) => page.getByRole('button', { name: `Open “${name}”` });
const slot = (page: Page) => page.getByRole('button', { name: 'Find something to read' });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Find something to read' });
const dots = (page: Page) => page.locator('.strip .dots i');

async function stepBack(page: Page) {
  await liftPage(page);
  await page.getByRole('button', { name: /Actions for this piece/ }).tap();
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
  await page.waitForTimeout(450);
}

/** Nothing on its way, and the page showing rather than its card. */
async function settled(page: Page) {
  await expect(page.locator('.reader-overlay.arriving')).toHaveCount(0);
  await expect(
    page.locator('.desk-cards .card:not(.slot)[style*="translate(calc(0% "]')
  ).toHaveCount(0);
  await page.waitForTimeout(450);
}
const reading = (page: Page) => expect(page.locator('.reader-overlay.posed')).toHaveCount(0);

async function choose(page: Page, name: string) {
  await stepBack(page);
  await slot(page).tap({ position: { x: 20, y: 200 } });
  await picker(page)
    .getByRole('button', { name: new RegExp(name) })
    .tap();
  await expect(title(page)).toHaveText(name);
  await settled(page);
  await reading(page);
}

test('the open piece’s own link, pasted in the picker, goes back to it', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await stepBack(page);
  await slot(page).tap({ position: { x: 20, y: 200 } });
  await picker(page).getByRole('searchbox').fill(URLS[0]);
  await picker(page).getByRole('button', { name: 'Read now' }).tap();
  await expect(picker(page)).toHaveCount(0, { timeout: 3000 });
  await reading(page);
  await expect(title(page)).toHaveText(NAMES[0]);
});

test('the empty place opens a picker; choosing puts both on the Desk, and each keeps its place', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await overlay(page).evaluate((el) => (el.scrollTop = 900));
  await page.waitForTimeout(300);
  await overlay(page).evaluate((el) => (el.scrollTop = 800));
  await expect(page.locator('.strip')).toHaveClass(/shown/);
  const at = await page.evaluate(() =>
    [...document.querySelectorAll('.reader-body p')].findIndex(
      (p) => p.getBoundingClientRect().top > 300
    )
  );
  await page.waitForTimeout(1200);
  await stepBack(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/1-empty.png` });

  // Swiped into, it opens; swiped back, it closes. The keyboard waits.
  await drag(page, [195, 400], [40, 405]);
  await expect(picker(page)).toBeVisible();
  await expect(picker(page).getByRole('searchbox')).not.toBeFocused();
  await expect(picker(page).getByRole('button', { name: /The First Piece/ })).toHaveCount(0);
  await page.waitForTimeout(450);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/2-picker.png` });
  // The page beside it only goes sideways, and Escape in the field closes it too.
  await drag(page, [20, 300], [22, 600]);
  await page.waitForTimeout(450);
  await expect(picker(page)).toBeVisible();
  await picker(page).getByRole('searchbox').press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await page.waitForTimeout(450);
  await drag(page, [195, 400], [40, 405]);
  await expect(picker(page)).toBeVisible();
  await page.waitForTimeout(450);
  await drag(page, [150, 500], [330, 505]);
  await expect(picker(page)).toHaveCount(0);
  await expect(title(page)).toHaveText(NAMES[0]);
  await page.waitForTimeout(450);

  await drag(page, [195, 400], [40, 405]);
  await picker(page).getByRole('searchbox').fill('second');
  await picker(page)
    .getByRole('button', { name: /The Second Piece/ })
    .tap();
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await reading(page);
  await expect(dots(page)).toHaveCount(2);

  // Stepped back, the first is on the left, and tapping it opens it at its place.
  await stepBack(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/3-beside.png` });
  await expect(card(page, NAMES[0])).toBeVisible();
  await page.touchscreen.tap(20, 380);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  await reading(page);
  await expect(page.locator('.reader-body p').nth(at)).toBeInViewport();
  await expect(page.locator('.reader-body p').first()).not.toBeInViewport();

  // The reader is still one level deep.
  await page.goBack();
  await expect(overlay(page)).toHaveCount(0);
});

test('swiping moves along: small when stepped back, full size on the strip', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);

  // The strip: back to the first at full size, still lifted; the swipe can start on a button.
  await drag(page, [330, 805], [60, 805]); // past the last: the picker
  await expect(picker(page)).toBeVisible();
  await page.waitForTimeout(450);
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await page.waitForTimeout(450);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await reading(page);
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  await reading(page);
  await expect(page.locator('.strip')).toHaveClass(/shown/);
  await expect(dots(page).first()).toHaveClass(/at/);

  // Nothing before the first: it only gives.
  await drag(page, [100, 805], [350, 805]);
  await page.waitForTimeout(450);
  await expect(title(page)).toHaveText(NAMES[0]);
  await reading(page);

  // Stepped back, it stays small.
  await stepBack(page);
  await drag(page, [195, 400], [40, 405]);
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
  await expect(card(page, NAMES[0])).toBeVisible();
});

test('a link opens beside its page, and Back returns to it', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await page.locator('.reader-body a').first().click();
  await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click();
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await reading(page);
  await expect(dots(page)).toHaveCount(2);
  await expect(dots(page).nth(1)).toHaveClass(/at/);

  // Swiping back to the page it came from is that same level, not another.
  await liftPage(page);
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);

  // Opened again, Back goes to it as well.
  await page.locator('.reader-body a').first().click();
  await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click();
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await page.goBack();
  await expect(title(page)).toHaveText(NAMES[0]);
  // The page was kept as it was gone on from. The link's is loose still: the next takes its place.
  const desk = () =>
    page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem(key)!).entries.map(
          (e: { title: string; loose?: boolean }) => `${e.loose ? '~' : ''}${e.title}`
        ),
      `skyreader-desk:${testUser.did}`
    );
  await expect.poll(desk).toEqual([NAMES[0], `~${NAMES[1]}`]);
  await page.goBack();
  await expect(overlay(page)).toHaveCount(0);
  await page.locator('.bookmark-title', { hasText: NAMES[2] }).click();
  await expect(title(page)).toHaveText(NAMES[2]);
  await expect.poll(desk).toEqual([`~${NAMES[2]}`, NAMES[0]]);
});

test('Back while a linked piece is being archived archives only that one', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await page.locator('.reader-body a').first().click();
  await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click();
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await stepBack(page);
  await drag(page, [195, 400], [195, 200]);
  // Still on its way up.
  await page.goBack();
  await page.waitForTimeout(1200);
  await expect(title(page)).toHaveText(NAMES[0]);
  await reading(page);
  await page.goBack();
  await expect(page.locator('.bookmark-title', { hasText: NAMES[0] })).toBeVisible();
  await expect(page.locator('.bookmark-title', { hasText: NAMES[1] })).toHaveCount(0);
});

test('a piece left another way opens at its newest place, not where a swipe left it', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  await overlay(page).evaluate((el) => (el.scrollTop = 1500));
  await page.waitForTimeout(1300);
  await page.keyboard.press('Backquote');
  await expect(title(page)).toHaveText(NAMES[1]);
  await page.waitForTimeout(500);
  // Opened from partway down the last one, it's still the plain page.
  await expect(page.locator('.strip')).not.toHaveClass(/shown/);
  await liftPage(page);
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  expect(await overlay(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(900);
});

test('a neighbour kept under an older key opens, and one that is gone is given up', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await seedSavedArticle(testUser, {
    url: 'https://feed.example/post',
    title: 'Saved From A Feed',
    domain: 'feed.example',
    contentType: 'article',
    content: '<p>From a feed.</p>'.repeat(30),
    itemGuid: 'feed-guid-1',
    savedAt: Date.now() - 600_000,
  });
  const row = (key: string, title: string) => ({ key, title, source: '', progressKeys: [key] });
  const rows = [row('feed-guid-1', 'Saved From A Feed'), row('gone-guid', 'A Gone Piece')];
  await page.addInitScript(
    ([key, desk]) => localStorage.getItem(key) ?? localStorage.setItem(key, desk),
    [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries: rows, recent: [] })] as const
  );
  await open(page, NAMES[0]);
  await liftPage(page);
  await expect(dots(page)).toHaveCount(3);

  await drag(page, [330, 805], [60, 805]);
  await expect(title(page)).toHaveText('Saved From A Feed');
  await expect(page.locator('.reader-overlay.arriving')).toHaveCount(0, { timeout: 3000 });
  await settled(page);
  await reading(page);

  await drag(page, [330, 805], [60, 805]);
  await expect(page.getByText('Article unavailable')).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(title(page)).toHaveText('Saved From A Feed');
  await reading(page);
  await expect(page.locator('.reader-overlay.arriving')).toHaveCount(0);

  // Archived with only that one after it, the reader closes as it would without a Desk.
  await stepBack(page);
  await drag(page, [195, 400], [195, 200]);
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(page.locator('.bookmark-title', { hasText: 'Saved From A Feed' })).toHaveCount(0);
  await expect(page.locator('.bookmark-title', { hasText: NAMES[0] })).toBeVisible();
});

test('archiving brings the next one in, still small, with a way back', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await choose(page, NAMES[2]);
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await stepBack(page);
  await drag(page, [195, 400], [195, 200]);
  await expect(title(page)).toHaveText(NAMES[2]);
  await settled(page);
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
  await expect(dots(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(dots(page)).toHaveCount(3);
  await expect(card(page, NAMES[1])).toBeVisible();
  await page.goBack();
  await expect(page.locator('.bookmark-title', { hasText: NAMES[1] })).toBeVisible();
});

test('a link’s page archived goes back to the page the link was in', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await page.locator('.reader-body a').first().click();
  await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click();
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await stepBack(page);
  await drag(page, [195, 400], [195, 200]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await reading(page);
  await page.goBack();
  await expect(page.locator('.bookmark-title', { hasText: NAMES[0] })).toBeVisible();
  await expect(page.locator('.bookmark-title', { hasText: NAMES[1] })).toHaveCount(0);
});

test('one only looked into goes back to its list when archived', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await page.goBack();
  await page.locator('.bookmark-title', { hasText: NAMES[2] }).click();
  await settled(page);
  await stepBack(page);
  await expect(dots(page)).toHaveCount(3);
  await drag(page, [195, 400], [195, 200]);
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.locator('.bookmark-title', { hasText: NAMES[2] })).toHaveCount(0);
  // Undone, it's loose again: the next one still takes its place.
  await page.getByRole('button', { name: 'Undo' }).click();
  const loose = () =>
    page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem(key)!).entries.flatMap(
          (e: { title: string; loose?: boolean }) => (e.loose ? [e.title] : [])
        ),
      `skyreader-desk:${testUser.did}`
    );
  await expect.poll(loose).toEqual([NAMES[2]]);
});

test('the small page has a pin, and an unpinned piece stays so along the Desk', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  const desk = () =>
    page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem(key)!).entries.map(
          (e: { title: string; loose?: boolean }) => `${e.loose ? '~' : ''}${e.title}`
        ),
      `skyreader-desk:${testUser.did}`
    );
  const pin = page.getByRole('button', { name: 'Pin', exact: true });
  const unpin = page.getByRole('button', { name: 'Pinned', exact: true });
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await expect(pin.or(unpin)).toHaveCount(0);
  await stepBack(page);
  await expect(unpin).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pinned.png` });
  await unpin.tap();
  await expect.poll(desk).toEqual([NAMES[0], `~${NAMES[1]}`]);
  await expect(pin).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/unpinned.png` });

  // A swipe that begins on it goes along the Desk, and doesn't pin.
  const at = (await pin.boundingBox())!;
  await drag(page, [at.x + 20, at.y + 20], [at.x + 200, at.y + 20]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  expect(await desk()).toEqual([NAMES[0], `~${NAMES[1]}`]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/beside.png` });

  // There's one loose place: unpinning another takes it, and says so.
  await unpin.tap();
  await expect.poll(desk).toEqual([`~${NAMES[0]}`]);
  await expect(page.getByText(`Unpinned. “${NAMES[1]}” made way for it.`)).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(desk).toEqual([`~${NAMES[0]}`, NAMES[1]]);
  await pin.tap();
  await expect.poll(desk).toEqual([NAMES[0], NAMES[1]]);

  // The next one opened takes the place of the one unpinned.
  await card(page, NAMES[1]).tap({ position: { x: 20, y: 200 } });
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await reading(page);
  await stepBack(page);
  await unpin.tap();
  await page.goBack();
  await page.locator('.bookmark-title', { hasText: NAMES[2] }).click();
  await expect.poll(desk).toEqual([`~${NAMES[2]}`, NAMES[0]]);
  await settled(page);
  await stepBack(page);
  await pin.tap();
  await expect.poll(desk).toEqual([NAMES[2], NAMES[0]]);

  // One unpinned was on the Desk: done with it, by a flick from its pin too, the next comes in.
  await unpin.tap();
  await expect(pin).toBeVisible();
  const foot = (await pin.boundingBox())!;
  await drag(page, [foot.x + 20, foot.y + 20], [foot.x + 20, foot.y - 180]);
  await expect(title(page)).toHaveText(NAMES[0]);
});

test('leaving on the way to another piece closes the reader', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await stepBack(page);
  await drag(page, [195, 400], [340, 405]);
  await page.goBack();
  await page.waitForTimeout(800);
  await expect(overlay(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/saved$/);
});

test('in Pages, the strip moves along and the text still turns', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await stepBack(page);
  await page.getByRole('button', { name: 'Appearance' }).tap();
  await page
    .getByRole('button', { name: /Pages/ })
    .or(page.getByRole('radio', { name: /Pages/ }))
    .first()
    .tap();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await reading(page);
  await expect(page.locator('.reader-overlay.paged')).toBeVisible();
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  await reading(page);
  await drag(page, [330, 400], [60, 400]);
  await page.waitForTimeout(500);
  await expect(title(page)).not.toBeInViewport();
  await expect(title(page)).toHaveText(NAMES[0]);
});

test('left near its top at full size, a piece comes back there and stays lifted', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await overlay(page).evaluate((el) => (el.scrollTop = 160));
  await page.waitForTimeout(300);
  await overlay(page).evaluate((el) => (el.scrollTop = 120));
  await expect(page.locator('.strip')).toHaveClass(/shown/);
  await drag(page, [100, 805], [350, 805]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  await drag(page, [330, 805], [60, 805]);
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);
  await page.waitForTimeout(700);
  expect(await overlay(page).evaluate((el) => el.scrollTop)).toBeCloseTo(120, -1);
  await expect(page.locator('.strip')).toHaveClass(/shown/);
});

test('moving back to a piece finds the page just as its card showed it', async ({
  authedPage: page,
  testUser,
}) => {
  await seed(testUser);
  await open(page, NAMES[0]);
  await choose(page, NAMES[1]);
  await stepBack(page);
  // Left between two paragraphs, with no saved place that says so.
  await drag(page, [195, 400], [340, 405]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  await page.getByRole('button', { name: 'Keep reading' }).tap();
  await reading(page);
  await overlay(page).evaluate((el) => (el.scrollTop = 613));
  await page.waitForTimeout(900);
  await stepBack(page);
  const place = await overlay(page).evaluate((el) => el.scrollTop);
  await drag(page, [195, 400], [40, 405]);
  await expect(title(page)).toHaveText(NAMES[1]);
  await settled(page);

  // Frame by frame on the way back: once it shows, the page is only ever small.
  await page.evaluate(() => {
    const widths: number[] = ((window as unknown as { widths: number[] }).widths = []);
    const look = () => {
      const el = document.querySelector('.reader-overlay');
      if (el && getComputedStyle(el).opacity === '1') widths.push(el.getBoundingClientRect().width);
      requestAnimationFrame(look);
    };
    look();
  });
  await drag(page, [195, 400], [340, 405]);
  await expect(title(page)).toHaveText(NAMES[0]);
  await settled(page);
  const widths = await page.evaluate(() => (window as unknown as { widths: number[] }).widths);
  expect(Math.max(...widths)).toBeLessThan(260);
  expect(await overlay(page).evaluate((el) => el.scrollTop)).toBeCloseTo(place, -1);
});

/** Every kind of thing whose room a card has to know, `n` times over. */
const formatted = (name: string) =>
  Array.from(
    { length: 12 },
    (_, n) =>
      `<h2>Part ${n} of ${name}, with a heading</h2>` +
      `<p>Paragraph ${n} has <strong>strong words</strong>, <em>quiet ones</em> and <a href="https://x.example/${n}">a link</a> in it, and runs on for a few lines on a phone.</p>` +
      `<blockquote><p>Somebody else's words, number ${n}, set in from the edge of the page.</p></blockquote>` +
      `<ol><li>The first of a numbered list, in part ${n}.</li><li>The second of the numbered list, in part ${n}.</li></ol>` +
      `<pre><code>const part = ${n}; // code, as it was written</code></pre>`
  ).join('');

test('a card shows its page as it’s formatted, and nothing moves as the page takes over', async ({
  authedPage: page,
  testUser,
}) => {
  const ONE = 'A Formatted Piece With A Title Of Two Lines';
  const TWO = 'Another Formatted Piece';
  const THREE = 'A Piece Not Started';
  const rows = [];
  for (const [i, name] of [ONE, TWO, THREE].entries()) {
    const url = `https://formatted${i}.example/essay`;
    const rkey = await seedSavedArticle(testUser, {
      url,
      title: name,
      domain: `formatted${i}.example`,
      contentType: 'article',
      // An embed keeps its room, whatever is in it.
      content:
        (i === 2 ? '<iframe src="https://www.youtube.com/embed/x"></iframe>' : '') +
        formatted(name),
      wordCount: 700,
    });
    if (i === 2) {
      await seedItemLabel(testUser, {
        itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`,
        itemType: 'saved',
        label: 'tagged',
        props: JSON.stringify({ tags: ['one', 'two'] }),
      });
    }
    if (i === 1) {
      await seedItemLabel(testUser, {
        itemKey: url,
        itemType: 'saved',
        label: 'readProgress',
        props: JSON.stringify({ paragraphIndex: 25, totalParagraphs: 72, lastReadAt: Date.now() }),
      });
    }
    const key = `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`;
    rows.push({ key, title: name, source: '', progressKeys: [key, url] });
  }
  // On the Desk from before, so two of them haven't been open here.
  await page.addInitScript(
    ([key, desk]) => localStorage.getItem(key) ?? localStorage.setItem(key, desk),
    [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries: rows, recent: [] })] as const
  );

  // Where each block on the middle of the screen is, in the card or in the page.
  // `onceUnder`: in the frame the page of that name comes to its place under the card.
  // The card fades from then, so asking after would be too late on a slow machine.
  const blocks = async (root: string, onceUnder?: string) => {
    const measured = await page.waitForFunction(
      ({ root, onceUnder }) => {
        const under = document.querySelector(
          '.reader-overlay.covered:not(.arriving) .reader-title'
        );
        if (onceUnder && under?.textContent !== onceUnder) return null;
        const found: Record<string, number[]> = {};
        const where = [...document.querySelectorAll(root)].find(
          (el) => Math.abs(el.getBoundingClientRect().left) < 30
        );
        for (const el of where?.querySelectorAll('.reader-title, h2, p, li, pre, strong') ?? []) {
          const { top, bottom, left, width } = el.getBoundingClientRect();
          if (bottom < 0 || top > innerHeight) continue;
          found[`${el.tagName} ${el.textContent!.trim()}`] = [top, left, width];
        }
        return found;
      },
      { root, onceUnder },
      { polling: 'raf' }
    );
    return (await measured.jsonValue())!;
  };
  /** Along by the strip, comparing the card in the middle with the page under it. */
  const along = async (from: number, to: number, name: string) => {
    const swiped = drag(page, [from, 805], [to, 805]);
    const card = await blocks('.desk-cards .card:not(.slot)', name);
    await swiped;
    await settled(page);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/formatted-${name}.png` });
    const shown = await blocks('.reader-overlay');
    expect(Object.keys(shown).length).toBeGreaterThan(5);
    expect(Object.keys(card)).toEqual(expect.arrayContaining(Object.keys(shown)));
    for (const [block, at] of Object.entries(shown)) {
      for (const [i, px] of at.entries()) {
        expect(Math.abs(card[block][i] - px), `${block}: ${card[block]} then ${at}`).toBeLessThan(
          2
        );
      }
    }
  };

  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: ONE }).click({ timeout: 15_000 });
  await liftPage(page);
  await page.waitForTimeout(1500);
  // Never open here: one left partway, one not started.
  await along(330, 60, TWO);
  await page.waitForTimeout(500);
  await along(330, 60, THREE);
  // Left a moment ago, partway through a paragraph.
  await overlay(page).evaluate((el) => (el.scrollTop = 1333));
  await page.waitForTimeout(300);
  await overlay(page).evaluate((el) => (el.scrollTop = 1234));
  await page.waitForTimeout(700);
  await along(100, 350, TWO);
  await along(330, 60, THREE);
});
