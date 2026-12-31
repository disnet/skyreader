import { test, expect } from './fixtures';
import { seedSavedArticle, seedShelfCollection, type TestUser } from './seed';
import { CLUB, stubSharedWorld, TOOLS } from './shared-world';
import type { Page } from '@playwright/test';

const sharedPath = (uri: string) => `/shelf?shared=${encodeURIComponent(uri)}`;
const menu = (page: Page, name: string) => page.getByRole('button', { name: `More for ${name}` });

test.describe('Shared collections', () => {
  test('one from a link: on the Shelf privately, shown only when asked, and off again', async ({
    authedPage: page,
    testUser,
  }) => {
    const { along } = await stubSharedWorld(page, testUser.did);

    // The address from when these were rooms.
    await page.goto(`/rooms?uri=${encodeURIComponent(CLUB)}`);
    await expect(page.getByRole('heading', { name: 'Slow Reading Club' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page).toHaveURL(new RegExp(`/shelf\\?shared=${encodeURIComponent(CLUB)}$`));
    await expect(page.getByText('By M. Page', { exact: true })).toBeVisible();
    const faces = page.getByRole('button', { name: /^\d reading$/ });
    await expect(faces).toHaveAccessibleName('4 reading');
    await page.getByRole('button', { name: 'Add to my Shelf' }).click();
    await expect(page.getByRole('button', { name: 'Add to my Shelf' })).toBeHidden();
    // It's there for good, and nobody can see that.
    await page.reload();
    await expect(faces).toHaveAccessibleName('4 reading', { timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Add to my Shelf' })).toBeHidden();
    expect(along[CLUB]).not.toContain(testUser.did);

    // Showing it is asked for in the menu, and there says who will see.
    await menu(page, 'Slow Reading Club').click();
    await page.getByRole('menuitem', { name: 'Show you’re reading' }).click();
    const ask = page.getByRole('dialog', { name: 'Show you’re reading?' });
    await expect(ask).toContainText('Anyone can see your name and picture on it.');
    expect(along[CLUB]).not.toContain(testUser.did);
    await ask.getByRole('button', { name: 'Show me' }).click();
    await expect(faces).toHaveAccessibleName('5 reading');
    expect(along[CLUB]).toContain(testUser.did);

    // Or behind the faces, where it stops as well. It stays on the Shelf.
    await faces.click();
    const people = page.getByRole('dialog', { name: 'Reading' });
    await people.getByRole('button', { name: 'Stop showing me' }).click();
    await expect(people.getByRole('button', { name: 'Show me too' })).toBeVisible();
    expect(along[CLUB]).not.toContain(testUser.did);
    await people.getByRole('button', { name: 'Show me too' }).click();
    await expect(people.getByRole('button', { name: 'Stop showing me' })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('link', { name: 'Shelf', exact: true }).last().click();
    const pile = page.getByRole('list', { name: 'Collections' }).getByRole('link', {
      name: /Slow Reading Club/,
    });
    await expect(pile).toContainText('M. Page’s · 5 reading');

    await menu(page, 'Slow Reading Club').click();
    await page.getByRole('menuitem', { name: 'Take off my Shelf' }).click();
    await expect(pile).toBeHidden();
    expect(along[CLUB]).not.toContain(testUser.did);
  });

  test('a piece in one is not a save until it is saved, and Done counts', async ({
    authedPage: page,
    testUser,
  }) => {
    const { read } = await stubSharedWorld(page, testUser.did);
    await seedSavedArticle(testUser, {
      url: 'https://slowweb.example.com/against-skimming',
      title: 'What we lose when we skim',
      domain: 'slowweb.example.com',
    });
    await page.goto(sharedPath(CLUB));

    const card = (name: string) => page.locator('.shelf-card').filter({ hasText: name });
    const theirs = card('Annotation is thinking');
    await expect(theirs).toContainText('Added by M. Page · 3 read it', { timeout: 15_000 });
    await expect(theirs.getByRole('button', { name: /^Save / })).toBeVisible();
    // The one they had is theirs, and still to read.
    const own = card('What we lose when we skim');
    await expect(own).toContainText('In your Queue');
    await expect(own.getByRole('button', { name: /^Save / })).toBeHidden();

    await theirs.hover();
    await theirs.locator('.menu-trigger').click();
    await page.getByRole('menuitem', { name: 'Done' }).click();
    await expect(theirs).toContainText('✓ Done');
    await expect(theirs).toContainText('4 read it');
    expect([...read]).toEqual(['https://commonplace.example.com/annotation-thinking']);

    // Neither reading nor finishing it saved it.
    await page.goto('/shelf?collection=everything');
    await expect(card('What we lose when we skim')).toBeVisible({ timeout: 15_000 });
    await expect(card('Annotation is thinking')).toHaveCount(0);
  });

  test('reading one goes on to the next, and says how many have read it', async ({
    authedPage: page,
    testUser,
  }) => {
    await stubSharedWorld(page, testUser.did);
    await page.route('**/api/extract**', (route) =>
      route.fulfill({ json: { content: `<p>${'Words to read. '.repeat(40)}</p>`, wordCount: 120 } })
    );
    await page.goto(sharedPath(CLUB));
    await page.locator('.shelf-card .card-title').first().click({ timeout: 15_000 });
    const end = page.locator('.reader-shared');
    await expect(end).toContainText('3 people have read it in “Slow Reading Club”');
    await end.getByRole('button', { name: 'Next: What we lose when we skim' }).click();
    await expect(end).toContainText('2 people have read it');
    // Going on took the first one's place, so Back is the collection.
    await page.goBack();
    await expect(page.locator('.reader-shared')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Slow Reading Club' })).toBeVisible();
  });

  test('the Shelf has the one they are on, and those of people they follow', async ({
    authedPage: page,
    testUser,
  }) => {
    await stubSharedWorld(page, testUser.did);
    await seedShelfCollection(testUser, { id: '3sharedown001', name: 'Mine', position: 0 });
    await page.goto('/shelf');
    const piles = page.getByRole('list', { name: 'Collections' });
    // It starts pinned, so it's ahead.
    await expect(piles.locator('.pile .name')).toContainText(
      ['Everything', 'Tools for Thought', 'Mine'],
      { timeout: 15_000 }
    );
    const near = page.getByRole('list', { name: 'People you follow are reading' });
    await expect(near.getByRole('link', { name: /Slow Reading Club/ })).toContainText(
      'E. Stacks and J. Lector'
    );

    await menu(page, 'Tools for Thought').click();
    await page.getByRole('menuitem', { name: 'Unpin' }).click();
    await page.keyboard.press('Escape');
    await expect(piles.locator('.pile .name')).toContainText([
      'Everything',
      'Mine',
      'Tools for Thought',
    ]);
    await page.reload();
    await expect(piles.locator('.pile .name')).toContainText(
      ['Everything', 'Mine', 'Tools for Thought'],
      { timeout: 15_000 }
    );
  });

  test('sharing one makes it public and shows nobody on it, until its owner asks', async ({
    authedPage: page,
    testUser,
  }) => {
    const { along } = await stubSharedWorld(page, testUser.did);
    await stubOwnShared(page, testUser);

    // As it comes back from allowing Semble, to go on with it.
    const dialog = page.getByRole('dialog', { name: 'Who can see “Out walking”?' });
    await page.goto('/shelf?collection=3shareown0001&share=semble');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/collection=3shareown0001$/);

    await menu(page, 'Out walking').click();
    await page.getByRole('menuitem', { name: 'Share' }).click();
    await dialog.getByLabel('Let anyone add to it').check();
    const asked = page.waitForRequest('**/api/shelf/collections/*/link');
    await dialog.getByRole('button', { name: 'Make public' }).click();
    expect((await asked).postDataJSON()).toMatchObject({ provider: 'semble', access: 'open' });

    const seen = page.getByRole('button', { name: 'Who can see it: Anyone' });
    await expect(seen).toBeVisible();
    // What someone else added is there, theirs until it's saved.
    await expect(page.locator('.shelf-card')).toContainText(['Paths made by walking']);
    expect(along[OWN(testUser)] ?? []).toEqual([]);
    // That it's public is said once, and what goes with it is behind that.
    await expect(page.locator('.shared-head, .collection-link')).toHaveCount(0);
    await seen.click();
    await expect(dialog).toContainText('Who adds');
    await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();

    await menu(page, 'Out walking').click();
    await page.getByRole('menuitem', { name: 'Show you’re reading' }).click();
    await page
      .getByRole('dialog', { name: 'Show you’re reading?' })
      .getByRole('button', { name: 'Show me' })
      .click();
    await expect.poll(() => along[OWN(testUser)]).toEqual([testUser.did]);

    await makePrivate(page);
    await expect(seen).toBeHidden();
    await expect.poll(() => along[OWN(testUser)]).toEqual([]);
  });

  test('allowing Margin comes back to sharing on Margin', async ({
    authedPage: page,
    testUser,
  }) => {
    await stubSharedWorld(page, testUser.did);
    await stubOwnShared(page, testUser);
    await page.goto('/shelf?collection=3shareown0001&share=margin');
    const dialog = page.getByRole('dialog', { name: 'Who can see “Out walking”?' });
    await expect(dialog).toContainText('Kept in Margin', { timeout: 15_000 });
  });

  test('a list of what they are on that will not load is asked for once, and stopping still takes them off', async ({
    authedPage: page,
    testUser,
  }) => {
    const { along } = await stubSharedWorld(page, testUser.did);
    await stubOwnShared(page, testUser, true);
    along[OWN(testUser)] = [testUser.did];
    let asked = 0;
    await page.route('**/xrpc/com.atproto.repo.listRecords?*', (route) => {
      if (route.request().url().includes('readAlong')) asked++;
      return route.fulfill({ status: 500, json: {} });
    });
    await page.goto('/shelf?collection=3shareown0001');
    await menu(page, 'Out walking').click({ timeout: 15_000 });
    await expect(page.getByRole('menuitem', { name: 'Stop showing you’re reading' })).toBeVisible();
    await page.keyboard.press('Escape');
    // Long enough for a loop to show itself.
    await page.waitForTimeout(1000);
    expect(asked).toBeLessThan(10);

    await makePrivate(page);
    await expect.poll(() => along[OWN(testUser)]).toEqual([]);
  });

  test('the next piece takes the place of the one it follows, not the page beside it', async ({
    authedPage: page,
    testUser,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubSharedWorld(page, testUser.did);
    const words = `<p>${'Words to read. '.repeat(40)}</p>`;
    await page.route('**/api/extract**', (route) =>
      route.fulfill({
        json: {
          content: `<p><a href="https://example.com/beside">Beside</a></p>${words}`,
          wordCount: 120,
        },
      })
    );
    await seedSavedArticle(testUser, {
      url: 'https://example.com/beside',
      title: 'The page beside it',
      content: words,
    });
    await page.goto(sharedPath(CLUB));
    await page.locator('.shelf-card .card-title').first().click({ timeout: 15_000 });
    const titles = page.locator('.reader-overlay .reader-title');
    await expect(titles).toHaveText(['Annotation is thinking']);
    await expect(async () => {
      await page.locator('.reader-body a').first().click();
      await page.getByRole('menuitem', { name: 'Open in Skyreader' }).click({ timeout: 1000 });
    }).toPass();
    await expect(titles).toHaveText(['Annotation is thinking', 'The page beside it']);
    await page.getByRole('button', { name: /^Next: / }).click();
    await expect(titles).toHaveText(['What we lose when we skim', 'The page beside it']);
  });

  test('one linked before does not put its owner on it', async ({ authedPage: page, testUser }) => {
    const { along } = await stubSharedWorld(page, testUser.did);
    await stubOwnShared(page, testUser, true);
    // Its link opens it on their own Shelf.
    await page.goto(sharedPath(OWN(testUser)));
    await expect(page).toHaveURL(/\/shelf\?collection=3shareown0001$/, { timeout: 15_000 });
    await menu(page, 'Out walking').click();
    await expect(page.getByRole('menuitem', { name: 'Show you’re reading' })).toBeVisible();
    expect(along[OWN(testUser)] ?? []).toEqual([]);
  });

  test('adding to one, from its page', async ({ authedPage: page, testUser }) => {
    const { along, added } = await stubSharedWorld(page, testUser.did);
    along[CLUB].push(testUser.did);
    await seedSavedArticle(testUser, {
      url: 'https://example.com/for-the-club',
      title: 'For the club',
      domain: 'example.com',
    });
    await page.goto(sharedPath(CLUB));
    await page.getByRole('button', { name: 'Add an article' }).click({ timeout: 15_000 });
    await expect(page.getByPlaceholder(/Add an article/)).toBeFocused();
    await page.getByPlaceholder(/Add an article/).fill('for the club');
    await page.getByRole('option', { name: /For the club/ }).click();
    await expect(page.getByText('Added. Anyone can see it')).toBeVisible();
    await expect(page.locator('.shelf-card').filter({ hasText: 'For the club' })).toContainText(
      'Added by you'
    );
    expect(added).toHaveLength(1);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test('its page fits', async ({ authedPage: page, testUser }) => {
      await stubSharedWorld(page, testUser.did);
      for (const path of [sharedPath(CLUB), '/shelf?collection=read-along', '/shelf']) {
        await page.goto(path);
        await expect(page.locator('.pile, .shelf-card').first()).toBeVisible({ timeout: 15_000 });
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(over).toBeLessThanOrEqual(0);
      }
    });
  });

  test.describe('in the old design', () => {
    test.use({ oldDesign: true });
    test('is among the collections, and its page is the same', async ({
      authedPage: page,
      testUser,
    }) => {
      await stubSharedWorld(page, testUser.did);
      await page.goto('/shelf');
      const nav = page.getByRole('navigation', { name: 'Collections' });
      await nav.getByRole('button', { name: /Tools for Thought/ }).click({ timeout: 15_000 });
      await expect(page.getByRole('heading', { name: 'Tools for Thought' })).toBeVisible();
      await menu(page, 'Tools for Thought').click();
      await page.getByRole('menuitem', { name: 'Take off my Shelf' }).click();
      await expect(nav.getByRole('button', { name: /Tools for Thought/ })).toHaveCount(0);
    });
  });
});

const OWN = (user: TestUser) => `at://${user.did}/network.cosmik.collection/3shareown0001`;

async function makePrivate(page: Page) {
  await menu(page, 'Out walking').click();
  await page.getByRole('menuitem', { name: 'Who can see it' }).click();
  const dialog = page.getByRole('dialog', { name: 'Who can see “Out walking”?' });
  await dialog.getByText('Only you', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Make private' }).click();
}

/** A collection of theirs, and what sharing it would write over there. */
async function stubOwnShared(page: Page, user: TestUser, already = false) {
  const uri = OWN(user);
  const link = { provider: 'semble' as const, uri };
  await seedShelfCollection(user, {
    id: '3shareown0001',
    name: 'Out walking',
    position: 0,
    ...(already ? { link } : {}),
  });
  await page.route('**/api/integrations/status', (route) =>
    route.fulfill({ json: { scopeStatus: { semble: true, margin: true, bookmarks: true } } })
  );
  await page.route('**/api/shelf/collections/*/link', (route) =>
    route.fulfill({
      json:
        route.request().method() === 'DELETE'
          ? { success: true }
          : { success: true, link: { ...link, syncedAt: null }, sync: null },
    })
  );
  await page.route('**/api/shelf/collections/*/sync', (route) =>
    route.fulfill({ json: { synced: false, reason: 'gated' } })
  );
  await page.route(`**/api/rooms?uri=${encodeURIComponent(uri)}`, (route) =>
    route.fulfill({
      json: {
        uri,
        provider: 'semble',
        ownerDid: user.did,
        name: 'Out walking',
        canAdd: true,
        open: true,
        complete: true,
        items: [
          {
            url: 'https://example.org/paths',
            urlNormalized: 'https://example.org/paths',
            itemType: 'network.cosmik.card',
            title: 'Paths made by walking',
            addedBy: 'did:plc:docsshotsjl',
            readCount: 0,
            readByMe: false,
          },
        ],
      },
    })
  );
}
