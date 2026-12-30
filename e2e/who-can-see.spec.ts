import { expect } from '@playwright/test';
import { test } from './fixtures';
import { seedSavedArticle, seedShelfCollection } from './seed';
import type { Page } from '@playwright/test';

// Who can see what's on the Shelf: one question for Everything (the save backing)
// and for each collection (its link). shared-collections.spec.ts has what comes of
// sharing one collection. The backing is stubbed on GET /api/settings: a real one
// would make GET /api/saved read through a Semble collection this stack doesn't have.

const URI = 'at://did:plc:test/network.cosmik.collection/3everything';
const EVERYTHING = '/shelf?collection=everything';

/** What they have in other apps, and whether Everything is public. */
async function stubApps(
  page: Page,
  opts: { everything?: boolean; semble?: { uri: string; name: string }[]; allowed?: boolean } = {}
) {
  const { semble = [{ uri: URI, name: 'Reading queue' }], allowed = true } = opts;
  const state = { public: opts.everything ?? false, actions: [] as Record<string, unknown>[] };
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const json = await res.json();
    json.backing = state.public
      ? { provider: 'semble', collectionUri: URI }
      : { provider: 'skyreader' };
    json.lastSuccessfulBackingPoll = state.public ? Date.now() - 4 * 60_000 : null;
    await route.fulfill({ response: res, json });
  });
  await page.route('**/api/saved/backing', (route) => {
    const body = route.request().postDataJSON() as { action: string };
    state.actions.push(body);
    if (body.action === 'enable') state.public = true;
    if (body.action === 'disable') state.public = false;
    if (body.action === 'enable' || body.action === 'disable')
      return route.fulfill({
        json: {
          backing: state.public
            ? { provider: 'semble', collectionUri: URI }
            : { provider: 'skyreader' },
        },
      });
    const queued = state.actions.some((a) => a.action === 'copyLibrary');
    return route.fulfill({
      json: {
        copy: queued ? { pending: 12, resumesAt: null, stalled: false, paused: false } : null,
        uncopied: 0,
      },
    });
  });
  await page.route('**/api/integrations/status', (route) =>
    route.fulfill({ json: { scopeStatus: { semble: allowed, margin: allowed, bookmarks: true } } })
  );
  await page.route('**/api/integrations/semble/collections', (route) =>
    route.fulfill({ json: { collections: semble } })
  );
  await page.route('**/api/integrations/margin/collections', (route) =>
    route.fulfill({ json: { collections: [] } })
  );
  await page.route('**/api/shelf/bookmark-tags', (route) =>
    route.fulfill({ json: { tags: [{ tag: 'toread', count: 4 }], truncated: false } })
  );
  return state;
}

const chip = (page: Page) => page.getByRole('button', { name: /^Who can see it: / });
const ask = (page: Page, name = 'Everything') =>
  page.getByRole('dialog', { name: `Who can see ${name}?` });
const LOADED = { timeout: 15_000 };

// The app rereads its settings when it likes; a stub still fetching them as a test
// ends would fail it.
test.afterEach(({ authedPage: page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('Everything', () => {
  test('is private until it is made public, and private again', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedSavedArticle(testUser, { url: 'https://example.com/walks', title: 'On walks' });
    await seedShelfCollection(testUser, { id: '3whocansee01', name: 'Papers', position: 0 });
    const state = await stubApps(page);
    await page.goto(EVERYTHING);

    await expect(chip(page)).toHaveText('Only you', LOADED);
    await chip(page).click();
    const dialog = ask(page);
    await expect(dialog).toContainText('those in your Queue too');
    await expect(dialog.getByRole('radio', { name: 'Only you' })).toBeChecked();
    await dialog.getByText('Anyone', { exact: true }).click();
    await expect(dialog).toContainText('Links to 1 article, and to each one you save from now on');
    await expect(dialog).toContainText('Your highlights and notes');
    await expect(dialog).toContainText('Kept in Semble, an app for collecting links.');
    await expect(dialog).toContainText('no 30 days to get it back');
    // It can't be a tag, or be added to by others.
    await expect(dialog.getByText('Let anyone add to it')).toHaveCount(0);
    expect(state.actions).toEqual([]);

    await dialog.getByRole('button', { name: 'Make public' }).click();
    await expect(dialog).toBeHidden();
    await expect(chip(page)).toHaveText('Anyone');
    expect(state.actions.slice(0, 2).map((a) => a.action)).toEqual(['enable', 'copyLibrary']);
    expect(state.actions[0]).toMatchObject({ provider: 'semble' });
    await expect(page.locator('.everything-public')).toContainText(
      'On Semble · Reading queue. Copying 12 saves in.'
    );
    await expect(page.getByRole('button', { name: 'Copy link' }).first()).toBeVisible();

    await chip(page).click();
    await dialog.getByText('Only you', { exact: true }).click();
    await expect(dialog).toContainText('The collection on Semble stays public until you delete it');
    await dialog.getByRole('button', { name: 'Make private' }).click();
    await expect(chip(page)).toHaveText('Only you');
    await expect(page.locator('.everything-public')).toHaveCount(0);
    expect(state.actions.at(-1)).toMatchObject({ action: 'disable' });
  });

  test('says where it is kept, and Share asks with Anyone chosen', async ({ authedPage: page }) => {
    await stubApps(page, { everything: true });
    await page.goto(EVERYTHING);
    await expect(page.locator('.everything-public')).toContainText(
      'On Semble · Reading queue. Synced 4m ago.',
      LOADED
    );
    await expect(page.getByRole('link', { name: 'Who’s reading along' })).toBeVisible();

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await stubApps(page);
    await page.reload();
    await page.getByRole('button', { name: 'Share', exact: true }).click(LOADED);
    await expect(ask(page).getByRole('radio', { name: 'Anyone' })).toBeChecked();
  });

  test('allowing an app comes back to where it was, once', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedShelfCollection(testUser, { id: '3whocansee02', name: 'Papers', position: 1 });
    await stubApps(page, { allowed: false });
    await page.goto(`${EVERYTHING}&share=margin`);
    const dialog = ask(page);
    await expect(dialog).toContainText('Kept in Margin, an app for notes on web pages', LOADED);
    await expect(dialog.getByRole('button', { name: 'Allow Margin' })).toBeVisible();
    await expect(page).toHaveURL(/\/shelf\?collection=everything$/);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.locator('.up').click();
    await page.getByRole('link', { name: /^Papers/ }).click();
    await page.locator('.up').click();
    await page.getByRole('link', { name: /^Everything/ }).click();
    await expect(chip(page)).toBeVisible();
    await expect(dialog).toBeHidden();
  });

  test('names what is public, and never says private before it is known', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedShelfCollection(testUser, {
      id: '3whocansee03',
      name: 'Shared one',
      position: 0,
      link: { provider: 'semble', uri: `at://${testUser.did}/network.cosmik.collection/3one` },
    });
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    await stubApps(page);
    await page.route('**/api/settings', async (route) => {
      await asked;
      await route.fallback();
    });
    await page.goto(EVERYTHING);
    await expect(page.getByRole('heading', { name: 'Everything' })).toBeVisible(LOADED);
    await expect(chip(page)).toHaveCount(0);
    answer();
    await expect(chip(page)).toHaveText('Only you, except 1 collection');
    await chip(page).click();
    await expect(ask(page)).toContainText('Except “Shared one”, which you’ve made public.');
  });

  test('searching for where to keep it publishes nothing', async ({ authedPage: page }) => {
    const semble = Array.from({ length: 10 }, (_, i) => ({
      uri: `at://did:plc:test/network.cosmik.collection/3c${i}`,
      name: `Kept ${i}`,
    }));
    const state = await stubApps(page, { semble });
    await page.goto(`${EVERYTHING}&share=pick`);
    const dialog = ask(page);
    const search = dialog.getByRole('searchbox', { name: 'Search yours' });
    await search.fill('Kept 7', LOADED);
    await expect(dialog.getByRole('radio', { name: 'Kept 7' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'Kept 3' })).toHaveCount(0);
    // What the button would act on is still there to see.
    await expect(dialog.getByRole('radio', { name: /^New collection on Semble/ })).toBeChecked();
    await search.press('Enter');
    await page.waitForTimeout(300);
    await expect(dialog).toBeVisible();
    expect(state.actions).toEqual([]);
  });

  test('goes by what the server has, when its answer is an error', async ({ authedPage: page }) => {
    const state = await stubApps(page);
    await page.route('**/api/saved/backing', (route) => {
      if (route.request().postDataJSON().action !== 'enable') return route.fallback();
      state.public = true;
      return route.fulfill({ status: 502, json: { error: 'Upstream' } });
    });
    await page.goto(`${EVERYTHING}&share=anyone`);
    await ask(page).getByRole('button', { name: 'Make public' }).click(LOADED);
    await expect(ask(page)).toBeHidden();
    await expect(chip(page)).toHaveText('Anyone');
  });

  test('never says private when the collections did not come', async ({ authedPage: page }) => {
    await stubApps(page);
    await page.route('**/api/shelf/collections', (route) =>
      route.fulfill({ status: 500, json: { error: 'no' } })
    );
    const answered = page.waitForResponse('**/api/shelf/collections');
    await page.goto(EVERYTHING);
    await expect(page.getByRole('heading', { name: 'Everything' })).toBeVisible(LOADED);
    await answered;
    await page.waitForTimeout(500);
    await expect(chip(page)).toHaveCount(0);
  });

  test('making it public says so when the server refuses', async ({ authedPage: page }) => {
    await stubApps(page);
    await page.route('**/api/saved/backing', (route) =>
      route.fulfill({ status: 500, json: { error: 'Semble is not answering' } })
    );
    await page.goto(`${EVERYTHING}&share=anyone`);
    await ask(page).getByRole('button', { name: 'Make public' }).click(LOADED);
    await expect(ask(page).getByRole('alert')).toHaveText('Semble is not answering');
    await expect(chip(page)).toHaveText('Only you');
  });
});

test.describe('A collection', () => {
  test('is private while its articles are not, when Everything is public', async ({
    authedPage: page,
    testUser,
  }) => {
    const rkey = await seedSavedArticle(testUser, {
      url: 'https://example.com/in-papers',
      title: 'In papers',
    });
    await seedShelfCollection(testUser, {
      id: '3whocansee04',
      name: 'Papers',
      position: 0,
      items: [rkey],
    });
    await stubApps(page, { everything: true });
    await page.goto('/shelf?collection=3whocansee04');
    await expect(chip(page)).toHaveText('Articles public', LOADED);
    await chip(page).click();
    const dialog = ask(page, '“Papers”');
    await expect(dialog).toContainText('its 1 article is public, because Everything is.');
    await dialog.getByRole('button', { name: 'Change that' }).click();
    await expect(ask(page).getByRole('radio', { name: 'Anyone' })).toBeChecked();
    await page.keyboard.press('Escape');

    const card = page.locator('.shelf-card').filter({ hasText: 'In papers' });
    await card.hover();
    await card.locator('.menu-trigger').click();
    await page
      .getByRole('menuitem', { name: /collection/ })
      .first()
      .click();
    await expect(page.getByRole('dialog', { name: 'Add to collection' })).toContainText(
      'Public in Everything'
    );
  });

  test('says its articles stay public when it goes private and Everything is not', async ({
    authedPage: page,
    testUser,
  }) => {
    const rkey = await seedSavedArticle(testUser, {
      url: 'https://example.com/both',
      title: 'In both',
    });
    await seedShelfCollection(testUser, {
      id: '3whocansee09',
      name: 'Papers',
      position: 0,
      items: [rkey],
      link: { provider: 'semble', uri: `at://${testUser.did}/network.cosmik.collection/3papers` },
    });
    await stubApps(page, { everything: true });
    await page.route('**/api/shelf/collections/3whocansee09/link', (route) =>
      route.fulfill({ json: { success: true } })
    );
    await page.goto('/shelf?collection=3whocansee09');
    await expect(chip(page)).toHaveText('Anyone', LOADED);
    await chip(page).click();
    const dialog = ask(page, '“Papers”');
    await dialog.getByText('Only you', { exact: true }).click();
    await expect(dialog).toContainText('its articles are still public, because Everything is.');
    await dialog.getByRole('button', { name: 'Make private' }).click();
    await expect(page.getByText('Its articles are still public in Everything')).toBeVisible();
    await expect(chip(page)).toHaveText('Articles public');
  });

  test('can be kept in one they have, or under a tag', async ({ authedPage: page, testUser }) => {
    await seedShelfCollection(testUser, { id: '3whocansee05', name: 'Papers', position: 0 });
    await stubApps(page);
    const sent: Record<string, unknown>[] = [];
    await page.route('**/api/shelf/collections/*/link', (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      return route.fulfill({
        json: {
          success: true,
          link: { provider: 'bookmarks', uri: 'tag:toread', tag: 'toread', syncedAt: null },
          sync: null,
        },
      });
    });
    await page.route('**/api/shelf/collections/*/sync', (route) =>
      route.fulfill({ json: { synced: false, reason: 'gated' } })
    );
    await page.goto('/shelf?collection=3whocansee05&share=anyone');
    const dialog = ask(page, '“Papers”');
    await expect(dialog).toContainText('People see that you’re reading along', LOADED);
    await expect(dialog.getByText('Let anyone add to it')).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep it somewhere else' }).click();

    await dialog.getByRole('radio', { name: 'Reading queue' }).check();
    await expect(dialog).toContainText('what’s in one goes to the other');
    await expect(dialog.getByText('Let anyone add to it')).toHaveCount(0);

    // A tag has to be one before it can be made public.
    await dialog.getByRole('textbox', { name: 'New tag name' }).focus();
    await expect(dialog.getByRole('button', { name: 'Make public' })).toBeDisabled();
    await dialog.getByRole('radio', { name: /^toread/ }).check();
    await dialog.getByRole('button', { name: 'Make public' }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ provider: 'bookmarks', tag: 'toread' });
    await expect(chip(page)).toHaveText('Anyone');
    await expect(page.locator('.collection-link')).toContainText(
      'Public in your bookmarks tagged “toread”'
    );
  });

  test('from another app comes in as one of theirs', async ({ authedPage: page }) => {
    await stubApps(page);
    await page.route('**/api/shelf/collections/*/link', (route) =>
      route.fulfill({
        json: {
          success: true,
          link: { provider: 'semble', uri: URI, syncedAt: null },
          sync: null,
        },
      })
    );
    await page.goto('/shelf');
    await page.getByRole('button', { name: 'Bring one in from another app' }).click(LOADED);
    const dialog = page.getByRole('dialog', { name: 'Bring in a collection' });
    await expect(dialog.getByRole('button', { name: 'Bring it in' })).toBeDisabled();
    await dialog.getByRole('radio', { name: 'Reading queue' }).check();
    await dialog.getByRole('button', { name: 'Bring it in' }).click();
    await expect(page.getByRole('heading', { name: 'Reading queue' })).toBeVisible();
    await expect(chip(page)).toHaveText('Anyone');
  });
});

test.describe('Elsewhere', () => {
  test('the Queue has nothing of it, and Settings asks on the Shelf', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedSavedArticle(testUser, { url: 'https://example.com/queued', title: 'Queued' });
    await stubApps(page);
    await page.goto('/saved');
    await expect(page.getByText('Queued')).toBeVisible(LOADED);
    await expect(page.getByText(/Semble/)).toHaveCount(0);
    await expect(chip(page)).toHaveCount(0);

    await page.goto('/settings#saved');
    const panel = page.locator('#saved');
    await expect(panel).toContainText('Only you.');
    await panel.getByRole('link', { name: 'Change on the Shelf' }).click();
    await expect(ask(page).getByRole('radio', { name: 'Only you' })).toBeChecked();
  });

  for (const everything of [true, false]) {
    test(`a save ${everything ? 'says it is public while Everything is' : 'says nothing of who sees it while private'}`, async ({
      authedPage: page,
    }) => {
      await stubApps(page, { everything });
      await page.route('**/api/extract**', (route) =>
        route.fulfill({
          json: { title: 'A page', content: `<p>${'Words. '.repeat(60)}</p>`, wordCount: 60 },
        })
      );
      const post = (rkey: string) => ({
        rkey,
        uri: `at://x/app.skyreader.feed.saved/${rkey}`,
        url: 'https://example.com/a-page',
        savedAt: new Date().toISOString(),
      });
      await page.route('**/api/saved', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({ json: post(route.request().postDataJSON().rkey) })
          : route.fallback()
      );
      await page.goto('/save?url=https%3A%2F%2Fexample.com%2Fa-page');
      await expect(page.getByText('Saved to Skyreader')).toBeVisible(LOADED);
      const line = page.getByText('Public, as Everything on your Shelf is.');
      if (everything) await expect(line).toBeVisible();
      else await expect(line).toHaveCount(0);
    });
  }

  test.describe('in the old design', () => {
    test.use({ oldDesign: true });
    test('Everything asks the same', async ({ authedPage: page }) => {
      await stubApps(page);
      await page.goto(`${EVERYTHING}&share`);
      await expect(ask(page).getByRole('radio', { name: 'Only you' })).toBeChecked(LOADED);
      await page.keyboard.press('Escape');
      await expect(chip(page)).toHaveText('Only you');
    });
  });
});
