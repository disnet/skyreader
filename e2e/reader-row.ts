import type { Locator, Page } from '@playwright/test';

/** Choose `path` from a page's ⋯ menu (new desktop design), a submenu at a time. */
export async function fromMore(reader: Page | Locator, ...path: (string | RegExp)[]) {
  await reader
    .locator('.reader-header')
    .getByRole('button', { name: 'More', exact: true })
    .click({ timeout: 15_000 });
  for (const name of path) await reader.getByRole('menuitem', { name }).click();
}

/** Read in pages, from the ⋯ menu. */
export const readInPages = (reader: Page | Locator) => fromMore(reader, 'Read in pages');
