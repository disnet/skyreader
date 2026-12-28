import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PLAYER = readFileSync(new URL('../dist/player/player.html', import.meta.url), 'utf8');

// As much of YouTube's player as answers: it says where it is when told to go somewhere.
const YOUTUBE = `<script>
  let to;
  const say = (info) => to.postMessage(JSON.stringify({ event: 'infoDelivery', info }), '*');
  addEventListener('message', (e) => {
    const { event, func, args } = JSON.parse(e.data);
    to = e.source;
    if (event === 'listening') say({ playerState: 1, currentTime: 90.2 });
    if (func === 'seekTo') {
      say({ currentTime: 91 });
      say({ currentTime: args[0] + 0.1 });
    }
    if (func === 'playVideo') say({ playerState: 0 });
  });
</script>`;

async function open(page: Page, answer: string | null) {
  const heard: (number | null)[] = [];
  const asked: { url: string; referer?: string }[] = [];
  await page.exposeFunction('__post', (seconds: number | null) => heard.push(seconds));
  await page.addInitScript(() => {
    window.playerApp = { post: ({ seconds }) => (window as any).__post(seconds) };
  });
  await page.route('https://app.example/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: PLAYER })
  );
  await page.route('https://www.youtube-nocookie.com/**', (route) => {
    asked.push({ url: route.request().url(), referer: route.request().headers().referer });
    return answer ? route.fulfill({ contentType: 'text/html', body: answer }) : route.abort();
  });
  await page.goto('https://app.example/?v=abc123&start=90');
  return { heard, asked };
}

test('plays the video it is asked for, and says where it is', async ({ page }) => {
  const { heard, asked } = await open(page, YOUTUBE);
  await expect.poll(() => heard).toEqual([90]);
  const url = new URL(asked[0].url);
  expect(url.pathname).toBe('/embed/abc123');
  expect(url.searchParams.get('start')).toBe('90');
  expect(url.searchParams.get('origin')).toBe('https://app.example');
  // YouTube plays nothing for a page that doesn't say who it is.
  expect(asked[0].referer).toBe('https://app.example/');

  await page.evaluate(() => window.skyreaderSeek!(300));
  // Not where it still was for a moment, and nothing once it's over.
  await expect.poll(() => heard).toEqual([90, 300, null]);
});

test('says so when YouTube can’t be reached, and tries again when asked', async ({ page }) => {
  await page.clock.install();
  const { asked } = await open(page, null);
  await expect.poll(() => asked.length).toBe(1);
  await expect(page.getByText('Couldn’t reach YouTube.')).toBeHidden();
  await page.clock.runFor(11_000);
  await expect(page.getByText('Couldn’t reach YouTube.')).toBeVisible();
  await page.evaluate(() => window.skyreaderSeek!(20));
  await expect.poll(() => asked.length).toBe(2);
  expect(new URL(asked[1].url).searchParams.get('start')).toBe('20');
});
