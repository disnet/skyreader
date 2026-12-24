// Draws the PNG icons from public/icons/icon-512.svg. Run it after changing that file, with the
// monorepo root's Playwright installed: node scripts/icons.mjs
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../public/icons/', import.meta.url));
const svg = readFileSync(`${dir}icon-512.svg`, 'utf8');

/** Square to the edges, for systems that cut their own shape, with the mark shrunk to survive the cut. */
const fullBleed = (scale) =>
  svg
    .replace('height="512" rx="80"', 'height="512"')
    .replace('<g id="mark"', `<g id="mark" transform="translate(256 256) scale(${scale}) translate(-269 -250)"`);

const ICONS = [
  ['icon-192.png', 192, svg],
  ['icon-512.png', 512, svg],
  // Android may cut anything outside a circle 80% across.
  ['maskable-512.png', 512, fullBleed(0.84)],
  ['apple-touch-icon.png', 180, fullBleed(0.92)],
];

const browser = await chromium.launch();
for (const [name, size, source] of ICONS) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`);
  writeFileSync(dir + name, await page.screenshot({ omitBackground: true }));
  await page.close();
}
await browser.close();
