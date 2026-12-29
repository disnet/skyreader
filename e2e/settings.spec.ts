import { test, expect } from './fixtures';
import { PHONE } from './ios-zoom';

test.describe('Settings', () => {
  test('displays user info', async ({ authedPage, testUser }) => {
    await authedPage.goto('/settings/account');
    // Handle appears in both sidebar and settings page; use the main content area
    await expect(authedPage.getByRole('main').getByText('@' + testUser.handle)).toBeVisible({
      timeout: 10_000,
    });
    await expect(authedPage.getByRole('main').getByText(testUser.did)).toBeVisible();
  });

  test('displays plan info', async ({ authedPage }) => {
    await authedPage.goto('/settings/account');
    await expect(authedPage.locator('.plan-name')).toHaveText('Free', {
      timeout: 10_000,
    });
    await expect(authedPage.getByText('Feed subscriptions')).toBeVisible();
  });

  test('deletes the account after a typed confirmation', async ({ authedPage }) => {
    await authedPage.goto('/settings/account');
    await expect(authedPage.getByRole('heading', { name: 'Danger zone' })).toBeVisible();
    await authedPage.getByRole('button', { name: 'Delete account' }).click();
    const dialog = authedPage.getByRole('dialog', { name: 'Delete your account?' });
    const confirm = dialog.getByRole('button', { name: 'Delete account' });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('textbox').fill('DELETE');
    await confirm.click();

    // Signed out, home, and the session is gone on the server too.
    await expect(authedPage).toHaveURL('/', { timeout: 10_000 });
    await expect(authedPage.getByText('is being deleted')).toBeVisible();
    expect((await authedPage.request.get('/api/auth/me')).status()).toBe(401);
    expect(await authedPage.evaluate(() => localStorage.getItem('skyreader-auth'))).toBeNull();
  });

  test('a copy of the saves downloads from Notes & references too', async ({ authedPage }) => {
    await authedPage.goto('/settings/notes-apps');
    const download = authedPage.waitForEvent('download');
    await authedPage.getByRole('button', { name: 'Export Markdown' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.md$/);
  });

  test('font option buttons work', async ({ authedPage }) => {
    await authedPage.goto('/settings/reading');
    await expect(authedPage.locator('.font-option').first()).toBeVisible({
      timeout: 10_000,
    });

    // Click "Serif" option
    const serifButton = authedPage.locator('.font-option', { hasText: 'Serif' }).first();
    await serifButton.click();
    await expect(serifButton).toHaveClass(/selected/);
  });

  test('font size stepper works', async ({ authedPage }) => {
    await authedPage.goto('/settings/reading');
    const readout = authedPage.locator('.size-readout');
    await expect(readout).toBeVisible({ timeout: 10_000 });

    // Read the current px value (readout renders e.g. "18px").
    const currentSize = async () =>
      parseInt(((await readout.textContent()) ?? '').replace(/[^0-9]/g, ''), 10);
    const before = await currentSize();

    // Bumping the size up increases the number by one step (2px).
    await authedPage.getByRole('button', { name: 'Increase font size' }).click();
    await expect(readout).toHaveText(`${before + 2}px`);
  });

  test('community highlights are enabled by default and can be turned off', async ({
    authedPage,
  }) => {
    await authedPage.goto('/settings/library');
    const toggle = authedPage.getByRole('checkbox', { name: 'Show community highlights' });

    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();

    await authedPage.reload();
    await expect(toggle).not.toBeChecked();
  });

  test('migrates the former implicit community highlights default to on', async ({
    authedPage,
  }) => {
    await authedPage.goto('/settings/library');
    await authedPage.evaluate(() => {
      localStorage.setItem(
        'skyreader-preferences',
        JSON.stringify({ communityHighlights: false, articleFont: 'serif' })
      );
    });
    await authedPage.reload();

    await expect(
      authedPage.getByRole('checkbox', { name: 'Show community highlights' })
    ).toBeChecked();
  });

  test('logout shows confirm dialog', async ({ authedPage }) => {
    await authedPage.goto('/settings/account');

    // Dismiss the confirm dialog so the user stays on the page
    authedPage.on('dialog', (dialog) => dialog.dismiss());

    const logoutButton = authedPage.getByRole('button', { name: 'Log Out' });
    await expect(logoutButton).toBeVisible({ timeout: 10_000 });
    await logoutButton.click();

    // User should still be on settings page after dismissing
    await expect(authedPage).toHaveURL(/\/settings/);
  });
});

test.describe('Settings sections', () => {
  test('each section is its own screen, beside the list on a wide screen', async ({
    authedPage,
  }) => {
    await authedPage.goto('/settings');
    const nav = authedPage.getByRole('navigation', { name: 'Settings sections' });
    // Nothing named: the first section is open beside the list.
    await expect(authedPage.getByRole('heading', { name: 'Account', level: 2 })).toBeVisible({
      timeout: 10_000,
    });
    await nav.getByRole('link', { name: /^Reading/ }).click();
    await expect(authedPage).toHaveURL(/\/settings\/reading$/);
    await expect(authedPage.getByRole('heading', { name: 'Reading', level: 2 })).toBeVisible();
    await expect(authedPage.getByRole('heading', { name: 'Account', level: 2 })).toHaveCount(0);
  });

  test('an old anchor link opens its section', async ({ authedPage }) => {
    await authedPage.goto('/settings#newsletters');
    await expect(authedPage).toHaveURL(/\/settings\/newsletters$/);
    await authedPage.goto('/settings#subscriptions');
    await expect(authedPage).toHaveURL(/\/settings\/library#subscriptions$/);
    await expect(authedPage.locator('#subscriptions')).toBeInViewport();
    await authedPage.goto('/settings#highlights');
    await expect(authedPage).toHaveURL(/\/settings\/library#highlights$/);
    await expect(authedPage.locator('#highlights')).toBeInViewport();
    // A panel that moved sections follows its anchor.
    await authedPage.goto('/settings/reading#highlights');
    await expect(authedPage).toHaveURL(/\/settings\/library#highlights$/);
    await expect(authedPage.locator('#highlights')).toBeInViewport();
    await authedPage.goto('/settings/library#saved');
    await expect(authedPage.locator('#saved')).toBeInViewport();
  });

  test.describe('on a phone', () => {
    test.use(PHONE);

    test('the list opens a section, and the section leads back', async ({ authedPage }) => {
      await authedPage.goto('/settings');
      const nav = authedPage.getByRole('navigation', { name: 'Settings sections' });
      await expect(nav).toBeVisible({ timeout: 10_000 });
      await expect(authedPage.getByRole('heading', { level: 2 })).toHaveCount(0);

      await nav.getByRole('link', { name: /^Reading/ }).click();
      await expect(authedPage).toHaveURL(/\/settings\/reading$/);
      await expect(authedPage.getByRole('heading', { name: 'Reading', level: 2 })).toBeVisible();
      await expect(nav).toBeHidden();

      await authedPage.getByRole('main').getByRole('link', { name: 'Settings' }).click();
      await expect(authedPage).toHaveURL(/\/settings$/);
      await expect(nav).toBeVisible();
    });
  });
});
