import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { readInPages } from './reader-row';
import { liftPage } from './phone-reader';
import { seedSavedArticle, type TestUser } from './seed';
import { addToHome } from './home';

// Fullscreen paged reading is a touch surface, and the rule these tests pin down is
// that a *tap* is never a page turn: taps belong to the text (selection, links,
// highlights). Only a horizontal swipe and the bottom pager turn pages. That needs
// the real touch event path, so the context has touch and a phone-sized viewport
// (one column, many pages). Reduced motion turns pages instantly (see usePagination's
// prefers-reduced-motion rule), which keeps the coordinate math free of a
// mid-transition layout race.
test.use({ hasTouch: true, viewport: { width: 430, height: 860 }, reducedMotion: 'reduce' });

const ARTICLE_TITLE = 'A Long Paged Article';
const ARTICLE_URL = 'https://example.com/paged/long-article';

/**
 * Enough prose to guarantee many pages, with a wide link in every paragraph so a
 * tap that wrongly turned the page would visibly land on something else.
 */
function pagedBody(): string {
  const paragraphs = Array.from({ length: 60 }, (_, i) => {
    const href = `https://example.com/trap/${i}`;
    // Paragraph lengths cycle rather than repeat, so links don't land on the same
    // line of every page.
    const filler = Array.from(
      { length: (i % 5) + 1 },
      (_, j) =>
        `Sentence ${j + 1} of paragraph ${i} keeps the column flowing past the fold, ` +
        `so the article needs many pages to read on a phone-sized screen.`
    ).join(' ');
    return `<p><a href="${href}">Trap link ${i} runs the full width of the column</a> ${filler}</p>`;
  });
  return paragraphs.join('');
}

interface RecordedClick {
  tag: string;
  href: string | null;
}

declare global {
  interface Window {
    __pagedClicks?: RecordedClick[];
  }
}

/**
 * Record clicks that reach the paged column, in the capture phase — i.e. every
 * click the article would act on, including the one the browser replays after a
 * finished tap.
 */
async function recordContentClicks(page: Page) {
  await page.evaluate(() => {
    const content = document.querySelector('.paged-content');
    if (!content) throw new Error('no .paged-content to record clicks on');
    window.__pagedClicks = [];
    content.addEventListener(
      'click',
      (e) => {
        const target = e.target as HTMLElement;
        window.__pagedClicks!.push({
          tag: target.tagName,
          href: target.closest('a')?.getAttribute('href') ?? null,
        });
      },
      true
    );
  });
}

async function takeClicks(page: Page): Promise<RecordedClick[]> {
  return page.evaluate(() => {
    const clicks = window.__pagedClicks ?? [];
    window.__pagedClicks = [];
    return clicks;
  });
}

/** On a phone: step the page back, change its appearance, and return to it. */
async function inAppearance(page: Page, change: (look: Locator) => Promise<void>) {
  if (!(await page.locator('.reader-overlay.paged').count())) await liftPage(page);
  await page.getByRole('button', { name: /Actions for this piece/ }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Appearance' }).click();
  await change(page.getByRole('group', { name: 'Appearance' }));
  await page.getByRole('button', { name: 'Keep reading' }).click();
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
}

/** Switch reading modes through the control exposed at the current viewport. */
async function switchToPagedView(page: Page) {
  // The daily magazine keeps its bar and sheet.
  const sheetButton = page.getByRole('button', { name: 'Style and actions' });
  if (await sheetButton.locator('visible=true').count()) {
    await sheetButton.click({ timeout: 15_000 });
    const styleSheet = page.getByRole('dialog', { name: 'Style & Actions' });
    await expect(styleSheet).toBeVisible();
    await styleSheet.getByRole('button', { name: 'Pages', exact: true }).click();
    await styleSheet.getByRole('button', { name: 'Drag to dismiss' }).press('Enter');
    await expect(styleSheet).toBeHidden();
    return;
  }
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await inAppearance(page, async (look) => {
      await look.getByRole('button', { name: 'Pages', exact: true }).click();
    });
    return;
  }

  await readInPages(page);
}

/** Seed one long article, open its reader, and switch to paged mode. */
async function openPagedReader(page: Page, user: TestUser, content = pagedBody()) {
  await seedSavedArticle(user, {
    url: ARTICLE_URL,
    title: ARTICLE_TITLE,
    domain: 'example.com',
    contentType: 'article',
    content,
    wordCount: 1200,
  });

  await page.goto('/?saved=true');
  await page.getByText(ARTICLE_TITLE).first().click({ timeout: 15_000 });

  await switchToPagedView(page);

  const count = page.locator('.paged-count');
  await expect(count).toBeVisible({ timeout: 15_000 });
  // Wait for a stable multi-page layout before deriving any coordinates from it.
  await expect(count).toHaveText(/^Page 1 of (?!1$)\d+$/, { timeout: 15_000 });
  await settlePageTransform(page);
  await recordContentClicks(page);
}

async function pageLabel(page: Page): Promise<string> {
  return (await page.locator('.paged-count').textContent())?.trim() ?? '';
}

/**
 * A page turn slides the column over a few frames. Coordinates read mid-slide
 * describe a layout that no longer exists by the time we tap, so wait for the
 * transform to hold still first.
 */
async function settlePageTransform(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const content = document.querySelector<HTMLElement>('.paged-content');
        if (!content) return resolve();
        let previous = getComputedStyle(content).transform;
        let stableFrames = 0;
        const tick = () => {
          const current = getComputedStyle(content).transform;
          stableFrames = current === previous ? stableFrames + 1 : 0;
          previous = current;
          if (stableFrames >= 5) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })
  );
}

/**
 * A point near the given horizontal edge of the viewport that is NOT over a link or
 * control on the current page — the plain reading area that used to be a page-turn
 * zone. Derived from `.paged-viewport` so it holds at any layout.
 */
async function edgePoint(page: Page, side: 'left' | 'right') {
  const point = await page.evaluate((edge) => {
    const viewport = document.querySelector('.paged-viewport');
    if (!viewport) return null;
    const rect = viewport.getBoundingClientRect();
    const x = rect.left + rect.width * (edge === 'left' ? 0.15 : 0.85);
    const interactive = 'a, button, input, textarea, select, video, audio, iframe, [role="button"]';
    for (let fraction = 0.2; fraction <= 0.8; fraction += 0.05) {
      const y = rect.top + rect.height * fraction;
      const el = document.elementFromPoint(x, y);
      if (!el || el.closest(interactive)) continue;
      return { x, y };
    }
    return null;
  }, side);
  expect(point, `found a non-interactive point in the ${side} edge zone`).not.toBeNull();
  return point!;
}

/** The widest link currently rendered on the visible page, and a point inside it. */
async function visibleLinkPoint(page: Page) {
  const found = await page.evaluate(() => {
    const viewport = document.querySelector('.paged-viewport');
    if (!viewport) return null;
    const bounds = viewport.getBoundingClientRect();
    let best: { x: number; y: number; href: string; text: string; width: number } | null = null;
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('.paged-content a[href]')) {
      for (const rect of anchor.getClientRects()) {
        // Off-page columns sit outside the viewport box (the content is translated
        // sideways), so this keeps us on the page the reader is showing.
        if (rect.left < bounds.left || rect.right > bounds.right) continue;
        if (rect.top < bounds.top || rect.bottom > bounds.bottom) continue;
        if (rect.width < 40 || rect.height < 8) continue;
        if (best && rect.width <= best.width) continue;
        best = {
          x: rect.right - 6,
          y: rect.top + rect.height / 2,
          href: anchor.getAttribute('href') ?? '',
          text: anchor.textContent?.trim() ?? '',
          width: rect.width,
        };
      }
    }
    return best;
  });
  expect(found, 'found a link on the current page').not.toBeNull();
  return found!;
}

/**
 * Drag the paged column across most of the viewport — well past the paginator's
 * commit threshold. Playwright's touchscreen only taps, so the gesture is
 * dispatched as a real touch sequence against `.paged-viewport`.
 */
async function swipe(page: Page, direction: 'left' | 'right' | 'up' | 'down') {
  await page.evaluate((dir) => {
    const viewport = document.querySelector<HTMLElement>('.paged-viewport');
    if (!viewport) throw new Error('no .paged-viewport to swipe on');
    const rect = viewport.getBoundingClientRect();
    const vertical = dir === 'up' || dir === 'down';
    const back = dir === 'right' || dir === 'down';
    const midX = rect.left + rect.width / 2;
    const midY = rect.top + rect.height / 2;
    const span = vertical ? rect.height : rect.width;
    const origin = vertical ? rect.top : rect.left;
    const from = origin + span * (back ? 0.2 : 0.8);
    const travel = span * 0.6 * (back ? 1 : -1);
    const point = (along: number) =>
      vertical ? { clientX: midX, clientY: along } : { clientX: along, clientY: midY };
    const first = point(from);
    const target = document.elementFromPoint(first.clientX, first.clientY) ?? viewport;
    const fire = (type: string, along: number) => {
      const touch = new Touch({ identifier: 1, target, ...point(along) });
      const live = type === 'touchend' ? [] : [touch];
      viewport.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: live,
          targetTouches: live,
          changedTouches: [touch],
        })
      );
    };
    fire('touchstart', from);
    for (let step = 1; step <= 6; step++) fire('touchmove', from + (travel * step) / 6);
    fire('touchend', from + travel);
  }, direction);
}

/** Give the browser room to fire a delayed compatibility click, if it fires one. */
async function settleCompatibilityClick(page: Page) {
  await page.waitForTimeout(800);
}

interface DragPoints {
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/**
 * Two points on the visible page that a mouse drag can select between. The rects
 * come from a Range over the prose text node (a block element's own
 * `getClientRects()` is per column fragment, not per line) and skip the link
 * every seeded paragraph opens with — pressing the mouse down on a link starts a
 * link drag instead of a selection.
 */
async function textDragPoints(page: Page): Promise<DragPoints> {
  const points = await page.evaluate(() => {
    const viewport = document.querySelector('.paged-viewport');
    if (!viewport) return null;
    const bounds = viewport.getBoundingClientRect();
    const onPage = (r: DOMRect) =>
      r.left >= bounds.left &&
      r.right <= bounds.right &&
      r.top >= bounds.top &&
      r.bottom <= bounds.bottom &&
      r.width > 60 &&
      r.height > 8;
    const plainText = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return !!el && !!el.closest('.paged-content') && !el.closest('a, button, mark.highlight');
    };
    for (const paragraph of document.querySelectorAll<HTMLElement>('.paged-content p')) {
      const prose = Array.from(paragraph.childNodes).find(
        (node): node is Text =>
          node.nodeType === Node.TEXT_NODE && (node.textContent?.trim().length ?? 0) > 100
      );
      if (!prose) continue;
      const range = document.createRange();
      range.selectNodeContents(prose);
      const lines = Array.from(range.getClientRects()).filter(onPage);
      if (lines.length < 2) continue;
      const first = lines[0];
      const last = lines[lines.length - 1];
      const from = { x: first.left + 6, y: first.top + first.height / 2 };
      // Keep the drag's end clear of the trailing edge zone: a selection focus
      // resting there is what arms the dwell auto-turn, and these tests want to
      // decide when the page turns.
      const to = {
        x: Math.max(last.left + 6, Math.min(last.right - 6, bounds.right - 60)),
        y: last.top + last.height / 2,
      };
      if (!plainText(from.x, from.y) || !plainText(to.x, to.y)) continue;
      return { from, to };
    }
    return null;
  });
  expect(points, 'found a paragraph on the current page to drag-select').not.toBeNull();
  return points!;
}

/** A point over plain prose on the visible page — no link, control or highlight. */
async function plainTextPoint(page: Page) {
  const point = await page.evaluate(() => {
    const viewport = document.querySelector('.paged-viewport');
    if (!viewport) return null;
    const bounds = viewport.getBoundingClientRect();
    for (let fx = 0.2; fx <= 0.8; fx += 0.1) {
      for (let fy = 0.2; fy <= 0.85; fy += 0.05) {
        const x = bounds.left + bounds.width * fx;
        const y = bounds.top + bounds.height * fy;
        const el = document.elementFromPoint(x, y);
        if (!el || !el.closest('.paged-content')) continue;
        if (el.closest('a, button, mark.highlight')) continue;
        return { x, y };
      }
    }
    return null;
  });
  expect(point, 'found plain prose on the current page').not.toBeNull();
  return point!;
}

/** Everything the highlight's marks currently cover, in reading order. */
async function highlightText(page: Page): Promise<string> {
  const parts = await page.locator('.paged-content mark.highlight').allTextContents();
  return parts.join('');
}

/**
 * Click a highlight to select it — through its first line box, since an inline
 * element wrapping several lines has a bounding box whose centre isn't over the
 * mark at all — and wait for its grab handles.
 */
async function selectHighlight(page: Page) {
  const point = await page
    .locator('.paged-content mark.highlight')
    .first()
    .evaluate((el) => {
      const line = el.getClientRects()[0];
      return { x: line.left + Math.min(8, line.width / 2), y: line.top + line.height / 2 };
    });
  await page.mouse.click(point.x, point.y);
}

/**
 * Drag one of the highlight's handles to `fraction` of the way along the line it
 * currently ends (or starts) on. The knob sits off the line by a fixed offset,
 * which the component subtracts back out to find the character under the finger
 * — so the drop point carries the same offset.
 */
async function dragHandle(page: Page, knob: Locator, fraction: number) {
  const box = await knob.boundingBox();
  expect(box, 'the handle is on screen').not.toBeNull();
  const grab = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };

  const line = await page
    .locator('.paged-content mark.highlight')
    .last()
    .evaluate((el) => {
      const rects = el.getClientRects();
      const last = rects[rects.length - 1];
      return { left: last.left, width: last.width, centreY: last.top + last.height / 2 };
    });

  const offsetY = grab.y - line.centreY;
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(line.left + line.width * fraction, line.centreY + offsetY, { steps: 12 });
  await page.mouse.up();
}

/** Drag-select a run of prose on the page the reader is showing. */
async function dragSelect(page: Page, points: DragPoints) {
  await page.mouse.move(points.from.x, points.from.y);
  await page.mouse.down();
  await page.mouse.move(points.to.x, points.to.y, { steps: 10 });
  await page.mouse.up();
}

interface SelectionSnapshot {
  text: string;
  focusOnPage: boolean;
}

/** What the live selection is, and whether its focus sits on the visible page. */
async function selectionSnapshot(page: Page): Promise<SelectionSnapshot | null> {
  return page.evaluate(() => {
    const selection = window.getSelection();
    const viewport = document.querySelector('.paged-viewport');
    if (!selection || selection.isCollapsed || !selection.rangeCount || !viewport) return null;
    const bounds = viewport.getBoundingClientRect();
    const focus = document.createRange();
    focus.setStart(selection.focusNode!, selection.focusOffset);
    focus.collapse(true);
    let rect = focus.getBoundingClientRect();
    // Collapsed ranges at a text boundary often report an empty rect. Match
    // the production geometry helper by measuring the preceding character so
    // this assertion checks where the browser will draw the focus handle.
    if (!rect.width && !rect.height && selection.focusNode?.nodeType === Node.TEXT_NODE) {
      const text = selection.focusNode as Text;
      const offset = Math.max(0, Math.min(selection.focusOffset - 1, text.length - 1));
      focus.setStart(text, offset);
      focus.setEnd(text, Math.min(offset + 1, text.length));
      rect = focus.getBoundingClientRect();
    }
    return {
      text: selection.toString(),
      focusOnPage: rect.right > bounds.left && rect.left < bounds.right,
    };
  });
}

/**
 * How much dark pixel the page is actually *painting* inside `.paged-viewport`.
 * A DOM measurement can't answer this: the column flow's layout stays correct
 * even when the browser never paints it (see the far-page test below), so the
 * only honest check is to look at the pixels. The shot is decoded on a canvas in
 * the page, which keeps the test free of an image-decoding dependency.
 */
async function visibleInk(page: Page): Promise<number> {
  const shot = await page.locator('.paged-viewport').screenshot();
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context to decode the page shot with');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luminance = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (luminance < 150) ink++;
    }
    return ink;
  }, shot.toString('base64'));
}

test.describe('Paged reader interactions', () => {
  // A long article's later pages used to render blank. The layout was never
  // wrong — `will-change: transform` on the column flow promoted it to a
  // composited layer, Chrome painted that layer once with a cull rect of roughly
  // the viewport plus 4000px, and a composited transform never repaints, so every
  // column past the cull rect stayed unpainted while the pager kept counting it.
  // The article simply stopped mid-sentence a few pages in.
  test('every page of a long article actually paints', async ({ authedPage, testUser }) => {
    // Twenty screenshots, each decoded pixel by pixel, is legitimately slow — and
    // the point of the test is the *number* of pages it walks, so it buys headroom
    // rather than checking fewer of them.
    test.slow();
    await openPagedReader(authedPage, testUser);

    const flow = await authedPage.evaluate(() => {
      const content = document.querySelector('.paged-content');
      const viewport = document.querySelector('.paged-viewport');
      if (!content || !viewport) throw new Error('no paged flow to measure');
      return { overhang: content.scrollWidth - viewport.clientWidth };
    });
    // The test only means something if the flow runs past a composited layer's
    // cull rect — otherwise a promoted layer would paint every page anyway.
    expect(flow.overhang).toBeGreaterThan(4000);

    const total = Number((await pageLabel(authedPage)).match(/of (\d+)$/)?.[1]);
    expect(total).toBeGreaterThan(1);
    const firstPageInk = await visibleInk(authedPage);
    expect(firstPageInk).toBeGreaterThan(1000);

    // Walk far enough past the old cull-rect boundary to have caught it, and stop
    // before the last page, whose column is only partly filled by design.
    const lastToCheck = Math.min(total - 1, 20);
    for (let page = 2; page <= lastToCheck; page++) {
      await authedPage.getByRole('button', { name: 'Next page' }).click();
      await expect(authedPage.locator('.paged-count')).toHaveText(`Page ${page} of ${total}`);
      await settlePageTransform(authedPage);
      expect(
        await visibleInk(authedPage),
        `page ${page} of ${total} rendered blank`
      ).toBeGreaterThan(1000);
    }
  });

  test('a tap in the right reading area never turns the page', async ({ authedPage, testUser }) => {
    await openPagedReader(authedPage, testUser);
    const label = await pageLabel(authedPage);
    expect(label).toMatch(/^Page 1 of \d+$/);

    const { x, y } = await edgePoint(authedPage, 'right');
    await authedPage.touchscreen.tap(x, y);
    await settleCompatibilityClick(authedPage);

    // Nothing paged, and the tap stayed native: the article still received the
    // click, so selection and in-text controls keep working.
    expect(await pageLabel(authedPage)).toBe(label);
    expect((await takeClicks(authedPage)).length).toBeGreaterThan(0);
  });

  test('a tap in the left reading area never turns back a page', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    // Start on page 2 so a left-edge tap has a page it could wrongly turn back to.
    await authedPage.getByRole('button', { name: 'Next page' }).click();
    await expect(authedPage.locator('.paged-count')).toHaveText(/^Page 2 of \d+$/);
    await settlePageTransform(authedPage);
    await takeClicks(authedPage);

    const { x, y } = await edgePoint(authedPage, 'left');
    await authedPage.touchscreen.tap(x, y);
    await settleCompatibilityClick(authedPage);

    expect(await pageLabel(authedPage)).toMatch(/^Page 2 of \d+$/);
    expect((await takeClicks(authedPage)).length).toBeGreaterThan(0);
  });

  test('swiping turns pages in both directions', async ({ authedPage, testUser }) => {
    await openPagedReader(authedPage, testUser);
    const count = authedPage.locator('.paged-count');
    await expect(count).toHaveText(/^Page 1 of \d+$/);

    await swipe(authedPage, 'left');
    await expect(count).toHaveText(/^Page 2 of \d+$/);
    await settlePageTransform(authedPage);

    await swipe(authedPage, 'right');
    await expect(count).toHaveText(/^Page 1 of \d+$/);
  });

  test('with up-and-down swiping on, vertical swipes turn pages and sideways ones do not', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    await inAppearance(authedPage, async (look) => {
      const upAndDown = look.getByRole('button', { name: 'Swipe up & down' });
      await upAndDown.click();
      await expect(upAndDown).toHaveAttribute('aria-pressed', 'true');
    });

    const count = authedPage.locator('.paged-count');
    await expect(count).toHaveText(/^Page 1 of \d+$/);

    await swipe(authedPage, 'up');
    await expect(count).toHaveText(/^Page 2 of \d+$/);
    await settlePageTransform(authedPage);

    // Sideways is no longer a page turn.
    await swipe(authedPage, 'left');
    await settlePageTransform(authedPage);
    await expect(count).toHaveText(/^Page 2 of \d+$/);

    await swipe(authedPage, 'down');
    await expect(count).toHaveText(/^Page 1 of \d+$/);

    // The choice is saved with the other reader preferences.
    expect(
      await authedPage.evaluate(
        () => JSON.parse(localStorage.getItem('skyreader-preferences') ?? '{}').pageTurnSwipe
      )
    ).toBe('vertical');
  });

  test('tapping a link on the current page opens it', async ({ authedPage, testUser }) => {
    await openPagedReader(authedPage, testUser);
    const label = await pageLabel(authedPage);

    const link = await visibleLinkPoint(authedPage);
    await authedPage.touchscreen.tap(link.x, link.y);
    await settleCompatibilityClick(authedPage);

    expect(await pageLabel(authedPage)).toBe(label);
    expect((await takeClicks(authedPage)).map((c) => c.href)).toContain(link.href);
    // The reader answers a link tap with its own context menu rather than a
    // navigation, and titles it with the link's text.
    await expect(authedPage.locator('.link-menu')).toContainText(link.text);
  });

  // The Daily magazine embeds the same PagedView, so the gesture rules are shared —
  // this is the smoke test that the second consumer really gets them.
  test('daily magazine ignores edge taps and pages on swipe', async ({ authedPage, testUser }) => {
    for (const [i, url] of [
      'https://example.com/daily/one',
      'https://example.org/daily/two',
    ].entries()) {
      await seedSavedArticle(testUser, {
        url,
        title: `Daily Paged Story ${i + 1}`,
        domain: new URL(url).hostname,
        contentType: 'article',
        content: pagedBody(),
        wordCount: 1200,
      });
    }

    await authedPage.goto('/home');
    await addToHome(authedPage, 'Daily magazine');
    await authedPage.getByRole('button', { name: 'Generate issue' }).click({ timeout: 15_000 });
    await expect(authedPage).toHaveURL(/\/daily$/);
    await expect(authedPage.locator('.issue-article')).toHaveCount(2, { timeout: 15_000 });

    await switchToPagedView(authedPage);
    const count = authedPage.locator('.paged-count');
    await expect(count).toHaveText(/^Page 1 of (?!1$)\d+$/, { timeout: 15_000 });
    await settlePageTransform(authedPage);
    await recordContentClicks(authedPage);

    const { x, y } = await edgePoint(authedPage, 'right');
    await authedPage.touchscreen.tap(x, y);
    await settleCompatibilityClick(authedPage);
    await expect(count).toHaveText(/^Page 1 of \d+$/);

    await swipe(authedPage, 'left');
    await expect(count).toHaveText(/^Page 2 of \d+$/);
  });
});

// The complaint this answers is "I get stuck on the page": a selection can't reach
// text that hasn't been turned to yet. Turning the page has to carry the selection
// with it — and it has to do that with the page-turn *animation running*, which is
// the default. Measured against the sliding page, one frame into a 340ms turn the
// old text is still on screen and the bridge decides there's nothing to do, so the
// motion setting is load-bearing for this test.
test.describe('Selection across page turns', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('a page turn carries a live selection onto the new page', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    await dragSelect(authedPage, await textDragPoints(authedPage));

    const before = await selectionSnapshot(authedPage);
    expect(before, 'drag-selected some prose').not.toBeNull();
    expect(before!.text.length).toBeGreaterThan(10);
    expect(before!.focusOnPage).toBe(true);

    // The keyboard turn is the affordance that always works mid-selection —
    // clicking the pager would take focus and collapse the selection first.
    await authedPage.keyboard.press('ArrowRight');
    await expect(authedPage.locator('.paged-count')).toHaveText(/^Page 2 of \d+$/);
    await settlePageTransform(authedPage);

    const after = await selectionSnapshot(authedPage);
    expect(after, 'the selection survived the turn').not.toBeNull();
    // It grew forward across the page boundary...
    expect(after!.text.startsWith(before!.text)).toBe(true);
    expect(after!.text.length).toBeGreaterThan(before!.text.length);
    // ...and its end is back on screen, where the reader can keep dragging it.
    expect(after!.focusOnPage).toBe(true);
  });
});

/**
 * Record where the column flow is drawn on every frame while `action` runs and
 * the turn it starts settles: the transform's x and y offsets, frame by frame.
 */
async function recordTurn(page: Page, action: () => Promise<void>) {
  await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>('.paged-content');
    const w = window as unknown as {
      __turnFrames: Array<{ x: number; y: number }>;
      __turnStop: boolean;
    };
    w.__turnFrames = [];
    w.__turnStop = false;
    const tick = () => {
      if (!content || w.__turnStop) return;
      const m = new DOMMatrix(getComputedStyle(content).transform);
      w.__turnFrames.push({ x: m.m41, y: m.m42 });
      requestAnimationFrame(tick);
    };
    tick();
  });
  await action();
  await settlePageTransform(page);
  return page.evaluate(() => {
    const w = window as unknown as {
      __turnFrames: Array<{ x: number; y: number }>;
      __turnStop: boolean;
    };
    w.__turnStop = true;
    return w.__turnFrames;
  });
}

// The turn's motion follows the swipe's axis. The rest of the file turns without
// motion, so these opt back in.
test.describe('Page-turn motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('a sideways swipe slides the page sideways', async ({ authedPage, testUser }) => {
    await openPagedReader(authedPage, testUser);
    const frames = await recordTurn(authedPage, () => swipe(authedPage, 'left'));
    await expect(authedPage.locator('.paged-count')).toHaveText(/^Page 2 of \d+$/);
    const fromX = frames[0].x;
    const toX = frames[frames.length - 1].x;
    expect(frames.every((f) => f.y === 0)).toBe(true);
    // It glides through the space between the two pages.
    expect(frames.some((f) => f.x < fromX - 1 && f.x > toX + 1)).toBe(true);
  });

  test('with up-and-down swiping on, a turn moves up and down', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    await inAppearance(authedPage, (look) =>
      look.getByRole('button', { name: 'Swipe up & down' }).click()
    );
    const count = authedPage.locator('.paged-count');

    // Forward: the page rises off and the next rises in. The flow only ever sits
    // at the old page or the new one, never sliding sideways between them.
    let frames = await recordTurn(authedPage, () => swipe(authedPage, 'up'));
    await expect(count).toHaveText(/^Page 2 of \d+$/);
    const firstX = frames[0].x;
    const secondX = frames[frames.length - 1].x;
    expect(secondX).toBeLessThan(firstX);
    expect(frames.some((f) => f.y < 0)).toBe(true);
    expect(
      frames.every((f) => Math.abs(f.x - firstX) < 1 || Math.abs(f.x - secondX) < 1),
      'no frame between the two pages'
    ).toBe(true);
    expect(frames[frames.length - 1].y).toBe(0);

    // Back: the same, downward.
    frames = await recordTurn(authedPage, () => swipe(authedPage, 'down'));
    await expect(count).toHaveText(/^Page 1 of \d+$/);
    expect(frames.some((f) => f.y > 0)).toBe(true);
    expect(
      frames.every((f) => Math.abs(f.x - firstX) < 1 || Math.abs(f.x - secondX) < 1),
      'no frame between the two pages'
    ).toBe(true);
    expect(frames[frames.length - 1]).toEqual({ x: firstX, y: 0 });
    // And it ends fully drawn, with no fade left behind.
    expect(
      await authedPage.locator('.paged-content').evaluate((el) => (el as HTMLElement).style.opacity)
    ).toBe('');
  });
});

test.describe('Adjusting a highlight', () => {
  test('dragging a grab handle re-bounds the highlight in place', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    const marks = authedPage.locator('.paged-content mark.highlight');

    await dragSelect(authedPage, await textDragPoints(authedPage));
    await authedPage.getByRole('button', { name: 'Save private highlight' }).click();
    await expect(marks).toHaveCount(1);
    const originalId = await marks.first().getAttribute('data-highlight-id');
    const originalText = await highlightText(authedPage);

    // Selecting the highlight is what raises its handles. The mark is clicked
    // through its first line box: an inline element wrapping several lines has a
    // bounding box whose centre isn't over the mark at all.
    await selectHighlight(authedPage);
    const endKnob = authedPage.getByRole('button', { name: 'Adjust where the highlight ends' });
    await expect(endKnob).toBeVisible();
    await expect(
      authedPage.getByRole('button', { name: 'Adjust where the highlight starts' })
    ).toBeVisible();

    // Pull the end handle back into the highlight's own last line: the passage
    // keeps its id, its place and everything hanging off it, and only shrinks.
    await dragHandle(authedPage, endKnob, 0.4);
    // The write is async — the marks are re-drawn once it has landed.
    await expect.poll(() => highlightText(authedPage)).not.toBe(originalText);
    await expect(marks).toHaveCount(1);
    expect(await marks.first().getAttribute('data-highlight-id')).toBe(originalId);
    const adjustedText = await highlightText(authedPage);
    expect(adjustedText.length).toBeGreaterThan(0);
    expect(adjustedText.length).toBeLessThan(originalText.length);
    expect(originalText.startsWith(adjustedText)).toBe(true);

    // The handles belong to the highlight, not to a mode: clicking away puts
    // them down, and the next selection is a new highlight rather than a
    // re-binding of the old one.
    const elsewhere = await plainTextPoint(authedPage);
    await authedPage.mouse.click(elsewhere.x, elsewhere.y);
    await expect(endKnob).toBeHidden();

    await authedPage.getByRole('button', { name: 'Next page' }).click();
    await expect(authedPage.locator('.paged-count')).toHaveText(/^Page 2 of \d+$/);
    await settlePageTransform(authedPage);
    await dragSelect(authedPage, await textDragPoints(authedPage));
    await authedPage.getByRole('button', { name: 'Save private highlight' }).click();

    await expect(marks).toHaveCount(2);
    const ids = await marks.evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLElement).dataset.highlightId)
    );
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(originalId);
  });

  // A knob hangs off its line, so a mouse on the words is well past where it took
  // the knob. The end has to land on the word pointed at, not a line further on.
  test('a handle dropped on a word with the mouse lands on that word', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    const marks = authedPage.locator('.paged-content mark.highlight');
    await dragSelect(authedPage, await textDragPoints(authedPage));
    await authedPage.getByRole('button', { name: 'Save private highlight' }).click();
    await expect(marks).toHaveCount(1);

    for (const side of ['starts', 'ends'] as const) {
      const before = await highlightText(authedPage);
      await selectHighlight(authedPage);
      const knob = authedPage.getByRole('button', { name: `Adjust where the highlight ${side}` });
      await expect(knob).toBeVisible();
      const box = (await knob.boundingBox())!;
      // A word one line in from the knob's own.
      const target = await marks.first().evaluate((el, side) => {
        const tops = new Map(
          Array.from(el.getClientRects(), (rect) => [Math.round(rect.top), rect] as const)
        );
        const lines = [...tops.values()].filter((rect) => rect.width > 100);
        const line = lines.at(side === 'starts' ? 1 : -2)!;
        const caret = document.caretPositionFromPoint(
          line.left + line.width / 2,
          line.top + line.height / 2
        )!;
        const text = caret.offsetNode.textContent!;
        const word = document.createRange();
        word.setStart(caret.offsetNode, text.lastIndexOf(' ', caret.offset - 1) + 1);
        word.setEnd(caret.offsetNode, text.indexOf(' ', caret.offset));
        const rect = word.getBoundingClientRect();
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          lines: lines.length,
          word: word.toString(),
        };
      }, side);
      expect(target.lines, 'the highlight is long enough to lose a line').toBeGreaterThan(1);

      await authedPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await authedPage.mouse.down();
      await authedPage.mouse.move(target.x, target.y, { steps: 12 });
      await authedPage.mouse.up();

      await expect.poll(() => highlightText(authedPage)).not.toBe(before);
      const after = await highlightText(authedPage);
      const words = after.trim().split(/\s+/);
      expect(side === 'starts' ? words[0] : words.at(-1)).toBe(target.word);
      const plain = await plainTextPoint(authedPage);
      await authedPage.mouse.click(plain.x, plain.y);
      await expect(knob).toBeHidden();
    }
  });

  test('a handle dragged away and back again changes nothing', async ({ authedPage, testUser }) => {
    await openPagedReader(authedPage, testUser);
    const marks = authedPage.locator('.paged-content mark.highlight');
    await dragSelect(authedPage, await textDragPoints(authedPage));
    await authedPage.getByRole('button', { name: 'Save private highlight' }).click();
    await expect(marks).toHaveCount(1);
    const original = await highlightText(authedPage);
    await selectHighlight(authedPage);
    const knob = authedPage.getByRole('button', { name: 'Adjust where the highlight ends' });
    await expect(knob).toBeVisible();

    // Out to another line and back to where it was taken: nothing has changed.
    const box = (await knob.boundingBox())!;
    const grab = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await authedPage.mouse.move(grab.x, grab.y);
    await authedPage.mouse.down();
    await authedPage.mouse.move(grab.x, grab.y - 60, { steps: 6 });
    const preview = authedPage.locator('.highlight-handles .preview');
    await expect(preview.first()).toBeVisible();
    await authedPage.mouse.move(grab.x, grab.y, { steps: 6 });
    await authedPage.mouse.up();
    await expect(preview).toHaveCount(0);
    await expect(knob).toBeVisible();
    expect(await highlightText(authedPage)).toBe(original);
  });

  // Scrolled, not paged: there the arrow keys turn the page.
  test('a handle still takes the mouse after the arrow keys', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedSavedArticle(testUser, {
      url: ARTICLE_URL,
      title: ARTICLE_TITLE,
      domain: 'example.com',
      contentType: 'article',
      content: '<p>The passage worth keeping says that reading adds up when it is kept.</p>',
      wordCount: 14,
    });
    await page.goto('/?saved=true');
    await page.getByText(ARTICLE_TITLE).first().click({ timeout: 15_000 });
    const paragraph = page.locator('.reader-body p').first();
    await expect(paragraph).toBeVisible({ timeout: 15_000 });
    const text = (await paragraph.boundingBox())!;
    const firstLine = text.y + 14;
    await dragSelect(page, {
      from: { x: text.x + 2, y: firstLine },
      to: { x: text.x + text.width * 0.4, y: firstLine },
    });
    await page.getByRole('button', { name: 'Save private highlight' }).click();
    await page.locator('.reader-body mark.highlight').first().click();
    const knob = page.getByRole('button', { name: 'Adjust where the highlight ends' });
    await knob.press('ArrowRight');
    const preview = page.locator('.highlight-handles .preview');
    await expect(preview.first()).toBeVisible();

    const box = (await knob.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 60, y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await knob.boundingBox())?.x).toBeLessThan(box.x - 20);
  });

  // Hybrid machines (a touchscreen laptop) fire both event families, and one
  // stray tap is enough to arm the touch selection path for the rest of the
  // session. That path realises a highlight the moment a selection collapses —
  // which is also how every mouse press begins — so a handle drag after a tap
  // must not leave a second, overlapping highlight behind it.
  test('a stray tap earlier in the session does not split an adjustment in two', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    const marks = authedPage.locator('.paged-content mark.highlight');

    const tapped = await plainTextPoint(authedPage);
    await authedPage.touchscreen.tap(tapped.x, tapped.y);
    await settleCompatibilityClick(authedPage);

    await dragSelect(authedPage, await textDragPoints(authedPage));
    await authedPage.getByRole('button', { name: 'Save private highlight' }).click();
    await expect(marks).toHaveCount(1);
    const originalId = await marks.first().getAttribute('data-highlight-id');

    const originalText = await highlightText(authedPage);
    await selectHighlight(authedPage);
    await dragHandle(
      authedPage,
      authedPage.getByRole('button', { name: 'Adjust where the highlight ends' }),
      0.4
    );

    await expect.poll(() => highlightText(authedPage)).not.toBe(originalText);
    await expect(marks).toHaveCount(1);
    expect(await marks.first().getAttribute('data-highlight-id')).toBe(originalId);
  });
});

// A selection that keeps going across page turns can now outgrow what a
// TextQuoteSelector carries (5 000 characters). The selector would still be
// well-formed — just for a shorter quote than the reader made — so the only
// honest answer is to refuse it and say so.
test.describe('A selection past the selector length cap', () => {
  test('is refused rather than saved a few thousand characters short', async ({
    authedPage,
    testUser,
  }) => {
    await openPagedReader(authedPage, testUser);
    const marks = authedPage.locator('.paged-content mark.highlight');

    const points = await textDragPoints(authedPage);
    await authedPage.mouse.move(points.from.x, points.from.y);
    await authedPage.mouse.down();
    await authedPage.mouse.move(points.to.x, points.to.y, { steps: 5 });
    // Run the live selection out to the end of the article — the reach the
    // bridge gives a drag, compressed into one step because dragging page by
    // page to the same place would only be slower.
    const selected = await authedPage.evaluate(() => {
      const selection = window.getSelection();
      const paragraphs = document.querySelectorAll('.paged-content p');
      const end = paragraphs[paragraphs.length - 1]?.lastChild;
      if (!selection || !end) return 0;
      selection.extend(end, end.textContent?.length ?? 0);
      return selection.toString().length;
    });
    expect(selected).toBeGreaterThan(5000);
    await authedPage.mouse.up();

    await expect(authedPage.getByText('Selection too long to highlight')).toBeVisible();
    await expect(authedPage.getByRole('button', { name: 'Save private highlight' })).toHaveCount(0);
    await expect(marks).toHaveCount(0);
  });
});

test.describe('Pictures in paged mode', () => {
  // Paged mode used to load every picture the moment it opened (lazy loading
  // can't see pages translated out of the viewport). Now pictures load in
  // reading order, a couple of pages ahead of the reader.
  test('a picture far ahead waits until the reader nears it', async ({ authedPage, testUser }) => {
    // A 1×1 PNG, served for every picture so no request leaves the test.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    );
    const requested: string[] = [];
    await authedPage.route('https://images.example.test/**', (route) => {
      requested.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    });

    const paragraphs = pagedBody().split('</p>').filter(Boolean);
    const picture = (name: string) =>
      `<p><img src="https://images.example.test/${name}.png" alt="${name}" width="40" height="40"></p>`;
    const content = [picture('near'), ...paragraphs.map((p) => `${p}</p>`), picture('far')].join(
      ''
    );
    await openPagedReader(authedPage, testUser, content);

    await expect.poll(() => requested).toContain('/near.png');
    const total = Number((await pageLabel(authedPage)).match(/of (\d+)$/)?.[1]);
    expect(total).toBeGreaterThan(5);
    expect(requested).not.toContain('/far.png');

    // Turn to within reach of the last page; the far picture loads before it.
    for (let page = 1; page < total - 2; page++) {
      await authedPage.keyboard.press('ArrowRight');
    }
    await expect.poll(() => requested).toContain('/far.png');
  });
});
