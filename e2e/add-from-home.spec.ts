import { test, expect } from './fixtures';
import { grantCoreScopes, seedItemLabel, seedSavedArticle, seedSubscription } from './seed';
import type { Page } from '@playwright/test';

// Pasting an address: on Home, in Find (the Desk's empty place) and in the Add
// dialog, which has one field for everything.

const LINK = 'https://essays.example/on-slow-reading';
const TITLE = 'On Slow Reading';
const SHOTS = process.env.SHOTS_DIR;

/** The page a link leads to, or a site that won't be fetched. */
async function stubPage(page: Page, blocked = false) {
  await page.route('**/api/extract', (route) =>
    blocked
      ? route.fulfill({ status: 502, json: { error: 'blocked', blocked: true } })
      : route.fulfill({
          json: {
            title: TITLE,
            author: 'Ada Example',
            description: null,
            content: `<p>${'Words worth reading slowly. '.repeat(120)}</p>`,
            domain: 'essays.example',
            image: null,
            published: null,
            wordCount: 480,
          },
        })
  );
}

/** A picture for a look, when SHOTS_DIR says where. */
async function shoot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

/** ⌘V on the page itself. */
const paste = (page: Page, text: string) =>
  page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    document.body.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    );
  }, text);

const find = (page: Page) => page.getByRole('dialog', { name: 'Find something to read' });
const findField = (page: Page) => find(page).getByRole('searchbox');
const add = (page: Page) => page.getByRole('dialog', { name: 'Add to Skyreader' });
const addField = (page: Page) =>
  add(page).getByRole('textbox', { name: 'A link, a website or an @name' });
const openAdd = (page: Page) =>
  page.locator('button.add-trigger[aria-label="Add"]:visible').first().click();
const readerTitle = (page: Page) => page.locator('.reader-overlay .reader-title');

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(({ testUser }) => grantCoreScopes(testUser));

test.describe('Find takes links too', () => {
  test.beforeEach(async ({ authedPage: page, testUser }) => {
    await seedSavedArticle(testUser, {
      url: 'https://essays.example/already-saved',
      title: 'Already Saved',
      domain: 'essays.example',
      content: `<p>${'Words worth reading. '.repeat(40)}</p>`,
      wordCount: 120,
    });
    await stubPage(page);
    await page.goto('/home');
    await expect(page.getByText('Already Saved').first()).toBeVisible({ timeout: 15_000 });
  });

  test('Home has no paste box, and Arrange Home is at its foot', async ({ authedPage: page }) => {
    await expect(page.locator('.masthead').getByRole('textbox')).toHaveCount(0);
    await expect(page.locator('.masthead').getByRole('button')).toHaveCount(0);
    await shoot(page, 'home');
    await page.getByRole('button', { name: 'Arrange Home' }).click();
    await expect(page.getByRole('dialog', { name: 'Arrange Home' })).toBeVisible();
  });

  test('a link pasted on Home opens Find, and Read now opens it', async ({ authedPage: page }) => {
    await paste(page, LINK);
    await expect(findField(page)).toHaveValue(LINK);
    await expect(find(page).getByText(TITLE)).toBeVisible();
    await expect(find(page).getByText('Ada Example · 2 min · essays.example')).toBeVisible();
    await shoot(page, 'find-link');
    await find(page).getByRole('button', { name: 'Read now' }).click();
    await expect(readerTitle(page)).toHaveText(TITLE, { timeout: 15_000 });
    await expect(find(page)).toHaveCount(0);
  });

  test('Enter reads a pasted link; words still search', async ({ authedPage: page }) => {
    await page.getByRole('button', { name: 'Find something to read' }).click();
    await shoot(page, 'find');
    await findField(page).fill('already');
    await expect(find(page).getByRole('button', { name: /Already Saved/ })).toBeVisible();
    await expect(find(page).getByRole('button', { name: 'Read now' })).toHaveCount(0);
    await findField(page).fill(LINK);
    await expect(find(page).getByText(TITLE)).toBeVisible();
    await findField(page).press('Enter');
    await expect(readerTitle(page)).toHaveText(TITLE, { timeout: 15_000 });
  });

  test('Save to Queue saves it and says so, with a way to read it', async ({
    authedPage: page,
  }) => {
    await paste(page, LINK);
    await find(page).getByRole('button', { name: 'Save to Queue' }).click();
    await expect(page.getByText('Saved to your Queue')).toBeVisible({ timeout: 15_000 });
    await expect(find(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Read', exact: true }).click();
    await expect(readerTitle(page)).toHaveText(TITLE, { timeout: 15_000 });
  });

  test('one saved already is only opened', async ({ authedPage: page }) => {
    await paste(page, 'https://essays.example/already-saved');
    await expect(find(page).getByText(/^Already saved ·/)).toBeVisible();
    await expect(find(page).getByRole('button', { name: 'Save to Queue' })).toHaveCount(0);
    await find(page).getByRole('button', { name: 'Read now' }).click();
    await expect(readerTitle(page)).toHaveText('Already Saved', { timeout: 15_000 });
  });

  test('a site offers Follow, and still searches', async ({ authedPage: page }) => {
    await page.getByRole('button', { name: 'Find something to read' }).click();
    await findField(page).fill('essays.example');
    await expect(find(page).getByRole('button', { name: /Already Saved/ })).toBeVisible();
    await find(page).getByRole('button', { name: 'Follow' }).click();
    await expect(page.getByRole('dialog', { name: 'Follow a site' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Website or feed URL' })).toHaveValue(
      'https://essays.example'
    );
  });

  test('the extension is offered at its foot until put away', async ({ authedPage: page }) => {
    const slot = page.getByRole('button', { name: 'Find something to read' });
    await slot.click();
    await expect(find(page).getByText('Reading in another tab?')).toBeVisible();
    await expect(find(page).getByRole('link', { name: 'Add to Chrome' })).toHaveAttribute(
      'href',
      /chromewebstore/
    );
    await find(page).getByRole('button', { name: 'Don’t show this again' }).click();
    await page.reload();
    await slot.click({ timeout: 15_000 });
    await expect(findField(page)).toBeVisible();
    await expect(find(page).getByText('Reading in another tab?')).toHaveCount(0);
  });

  test('text that isn’t a link, or pasted into a field, stays where it is', async ({
    authedPage: page,
  }) => {
    await paste(page, 'just some words');
    await expect(find(page)).toHaveCount(0);
    await openAdd(page);
    await paste(page, LINK);
    await expect(find(page)).toHaveCount(0);
    await expect(addField(page)).toHaveValue('');
  });
});

test('with a feed and nothing saved, Home still has Find', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSubscription(testUser, { feedUrl: 'https://example.com/f.xml', title: 'A Feed' });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Find something to read' }).click({ timeout: 15_000 });
  await expect(findField(page)).toBeFocused();
});

test.describe('Add to Skyreader', () => {
  test('opens ready to type or paste into, and Follow from Find has the focus', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedSavedArticle(testUser, { url: 'https://example.com/a', title: 'A Save' });
    await page.goto('/home');
    await expect(page.getByText('A Save').first()).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('a');
    await expect(addField(page)).toBeFocused();
    await page.keyboard.type('example.com');
    await expect(addField(page)).toHaveValue('example.com');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Find something to read' }).click();
    await findField(page).fill('@ada.example');
    await find(page).getByRole('button', { name: 'Follow' }).click();
    const person = page.getByRole('dialog', { name: 'Follow a person' });
    await expect(person.getByRole('textbox')).toBeFocused();
  });

  test('reads one that is saved and done already', async ({ authedPage: page, testUser }) => {
    const url = 'https://essays.example/finished';
    const rkey = await seedSavedArticle(testUser, {
      url,
      title: 'Finished',
      content: '<p>All read.</p>',
    });
    await seedItemLabel(testUser, {
      itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`,
      itemType: 'saved',
      label: 'archived',
    });
    await page.goto('/saved');
    await expect(page.getByRole('heading', { name: 'Queue', level: 1 })).toBeVisible({
      timeout: 15_000,
    });
    await openAdd(page);
    await addField(page).fill(url);
    await expect(add(page).getByText(/^Already saved/)).toBeVisible({ timeout: 15_000 });
    await add(page).getByRole('button', { name: 'Read now' }).click();
    await expect(readerTitle(page)).toHaveText('Finished', { timeout: 15_000 });
  });

  test('going back while a site is looked at follows nothing', async ({ authedPage: page }) => {
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    await page.route('**/feeds/discover**', async (route) => {
      await held;
      await route.fulfill({
        json: { feeds: ['https://essays.example/f.xml'], standardSite: null },
      });
    });
    await page.goto('/home');
    await openAdd(page);
    await addField(page).fill('essays.example');
    await add(page).getByRole('button', { name: 'Follow' }).click();
    await page.getByRole('button', { name: 'Add something else' }).click();
    answer();
    await page.waitForTimeout(500);
    await expect(addField(page)).toBeVisible();
    await expect(page).toHaveURL(/\/home/);
  });

  test('a link is read, saved, or its site followed', async ({ authedPage: page }) => {
    await stubPage(page);
    await page.goto('/feeds');
    await openAdd(page);
    await shoot(page, 'add');
    await addField(page).fill(LINK);
    await expect(add(page).getByText(TITLE)).toBeVisible();
    await expect(add(page).getByRole('button', { name: 'Save to Queue' })).toBeVisible();
    await shoot(page, 'add-link');
    await add(page)
      .getByRole('button', { name: /^Follow essays\.example/ })
      .click();
    const follow = page.getByRole('dialog', { name: 'Follow a site' });
    await expect(follow.getByRole('textbox', { name: 'Website or feed URL' })).toHaveValue(LINK);
    await follow.getByRole('button', { name: 'Add something else' }).click();

    await addField(page).fill(LINK);
    await addField(page).press('Enter');
    await expect(readerTitle(page)).toHaveText(TITLE, { timeout: 15_000 });
    await expect(add(page)).toHaveCount(0);
  });

  test('words are told what an address looks like', async ({ authedPage: page }) => {
    await page.goto('/feeds');
    await openAdd(page);
    await addField(page).fill('ada');
    await expect(add(page).getByText('That isn’t an address yet.')).toBeVisible();
    await shoot(page, 'add-words');
    await add(page)
      .getByRole('button', { name: /Find people called “ada”/ })
      .click();
    await expect(
      page.getByRole('dialog', { name: 'Follow a person' }).getByRole('textbox')
    ).toHaveValue('ada');
  });

  test('the rows lead to a file, newsletters, people and OPML', async ({ authedPage: page }) => {
    await page.goto('/feeds');
    await openAdd(page);
    for (const [row, title] of [
      [/Upload a PDF or EPUB/, 'Upload a file'],
      [/Get newsletters by email/, 'Newsletters by email'],
      [/Find people to follow/, 'Follow a person'],
    ] as const) {
      await add(page).getByRole('button', { name: row }).click();
      const view = page.getByRole('dialog', { name: title });
      await expect(view).toBeVisible();
      await view.getByRole('button', { name: 'Add something else' }).click();
    }
    await add(page)
      .getByRole('button', { name: /Bring your feeds over/ })
      .click();
    await expect(add(page)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toContainText('OPML');
  });

  test('a site that can’t be fetched still saves, and says why', async ({ authedPage: page }) => {
    await stubPage(page, true);
    await page.goto('/feeds');
    await openAdd(page);
    await addField(page).fill(LINK);
    await expect(add(page).getByText(/That site blocks automated readers/)).toBeVisible();
    await shoot(page, 'add-blocked');
    await add(page).getByRole('button', { name: 'Save to Queue' }).click();
    await expect(page.getByText(/Saved the link only/)).toBeVisible({ timeout: 15_000 });
  });

  // It would use up a save and keep only the link, so the card says so first, even
  // to someone who pressed Enter before the address was looked at.
  test('a PDF on the free plan says what it needs before saving', async ({ authedPage: page }) => {
    let saves = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/saved') saves++;
    });
    await page.route('**/api/extract', (route) =>
      route.fulfill({
        status: 422,
        json: { error: 'A Supporter feature.', pdf: true, code: 'upgrade_required' },
      })
    );
    await page.goto('/feeds');
    await openAdd(page);
    await addField(page).fill('https://example.com/paper.pdf');
    await addField(page).press('Enter');
    await expect(add(page).getByText(/Reading PDFs here comes with Supporter/)).toBeVisible();
    await expect(add(page).getByRole('link', { name: 'Become a Supporter' })).toBeVisible();
    await expect(add(page).getByRole('button', { name: 'Read now' })).toHaveCount(0);
    expect(saves).toBe(0);

    await add(page).getByRole('button', { name: 'Save the link' }).click();
    const toast = page.getByText(/Saved the link only/);
    await expect(toast).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link', { name: 'Become a Supporter' }).last()).toBeVisible();
    expect(saves).toBe(1);

    // Saved already, it opens what's kept on the first press.
    await openAdd(page);
    await addField(page).fill('https://example.com/paper.pdf');
    await expect(add(page).getByText(/Already saved/)).toBeVisible();
    await add(page).getByRole('button', { name: 'Read now' }).click();
    await expect(page).toHaveURL(/\/saved/);
  });
});

test('Add and Find on a phone', async ({ authedPage, testUser }) => {
  await seedSavedArticle(testUser, { url: 'https://example.com/a', title: 'A Save' });
  await authedPage.setViewportSize({ width: 390, height: 844 });
  await authedPage.goto('/home');
  await expect(authedPage.getByText('A Save').first()).toBeVisible({ timeout: 15_000 });
  await openAdd(authedPage);
  await expect(addField(authedPage)).toBeVisible();
  await shoot(authedPage, 'phone-add');
  await add(authedPage).getByRole('button', { name: 'Close' }).click();
  await stubPage(authedPage);
  await authedPage.getByRole('button', { name: 'Find something to read' }).click();
  await findField(authedPage).fill(LINK);
  await expect(find(authedPage).getByText(TITLE)).toBeVisible();
  await shoot(authedPage, 'phone-find');
});
