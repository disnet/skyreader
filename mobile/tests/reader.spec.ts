import { expect, test } from '@playwright/test';
import { App, PAGES, SCROLL, WALDEN, WALKING } from './app';

let app: App;
test.beforeEach(async ({ page }) => {
  app = await App.start(page);
});
test.afterEach(() => expect(app.errors).toEqual([]));

for (const [name, settings] of [
  ['scrolling', SCROLL],
  ['pages', PAGES],
] as const) {
  test.describe(name, () => {
    test('highlights a selection, and draws it again on reopening', async ({ page }) => {
      await app.open(WALKING, settings);
      const made = await app.highlight('absolute Freedom and Wildness');
      expect(made.selector.exact).toBe('absolute Freedom and Wildness');
      await expect(page.locator('mark')).toHaveText('absolute Freedom and Wildness');
      expect(app.last('selecting')!.active).toBe(false);
      await expect(page.locator('.handle-preview')).toHaveCount(0);

      await app.open(WALKING, settings, { highlights: [made] });
      await expect(page.locator('mark')).toHaveText('absolute Freedom and Wildness');
    });

    test('a highlight is tapped, noted and removed', async ({ page }) => {
      await app.open(WALKING, settings);
      const made = await app.highlight('absolute Freedom and Wildness');
      await app.send({ type: 'setNote', id: made.id, note: 'The whole essay' });
      await expect(page.locator('.note-marker')).toHaveCount(1);

      await page.locator('mark').first().tap();
      expect((await app.next('highlightTapped')).id).toBe(made.id);
      await expect(page.locator('.handle.end')).toBeVisible();
      // Tapping the text lets go of it.
      await page.locator('#content h1').tap();
      await expect.poll(() => app.last('highlightTapped')!.id).toBeNull();
      await expect(page.locator('.handle.end')).toBeHidden();

      const text = await page.locator('#content').textContent();
      await app.send({ type: 'removeHighlight', id: made.id });
      await expect(page.locator('mark, .note-marker')).toHaveCount(0);
      expect(await page.locator('#content').textContent()).toBe(text);
    });

    test('says where in the whole text its highlights are', async () => {
      await app.open(WALKING, settings);
      await app.send({ type: 'marks' });
      expect((await app.next('marks')).at).toEqual([]);
      const made = await app.highlight('absolute Freedom and Wildness');
      await app.open(WALKING, settings, { highlights: [made] });
      await app.send({ type: 'marks' });
      const [start] = (await app.next('marks')).at;
      expect(start).toBeGreaterThan(0);
      expect(start).toBeLessThan(0.02);
      // From wherever the text has got to.
      await app.send({ type: 'goTo', fraction: 0.5 });
      await expect.poll(() => app.last('place')!.fraction).toBeGreaterThan(0.4);
      app.clear();
      await app.send({ type: 'marks' });
      expect((await app.next('marks')).at[0]).toBeCloseTo(start, 2);
    });

    test('folds down to its highlights and headings, and goes to one', async ({ page }) => {
      const filler = '<p>Enough text to be counted, and to take some room.</p>'.repeat(30);
      const html = `<h2>One</h2><p>Start here, and carry on.</p>${filler}<h2>Two</h2><p>An end.</p>${filler}`;
      const quote = (exact: string, id = exact) => ({
        id,
        createdAt: 1,
        selector: { type: 'TextQuoteSelector' as const, exact },
      });
      // Kept in the order they were made.
      const highlights = [quote('An end'), quote('Start here, and'), quote('here', 'inner')];
      await app.open(html, settings, { highlights, title: 'Title' });
      app.clear();
      await app.send({ type: 'outline' });
      const outline = await app.next('outline');
      expect(outline.highlights.map((h) => h.id)).toEqual(['Start here, and', 'inner', 'An end']);
      const [start, inner, end] = outline.highlights;
      expect(start.before).toEqual(['One']);
      expect(inner.before).toEqual([]);
      expect(end.before[0]).toBe('carry on.');
      expect(end.before).toHaveLength(32);
      expect(end.before.at(-1)).toBe('Two');
      expect(outline.after, 'not the full stop').toHaveLength(30);
      expect(
        outline.headings.map(({ text, highlights, isHere }) => [text, highlights, isHere])
      ).toEqual([
        ['One', 2, true],
        ['Two', 1, false],
      ]);
      const height = await page.evaluate(() => innerHeight);
      expect(start.y).toBeGreaterThan(0);
      expect(start.y).toBeLessThan(height / 2);
      expect(end.y).toBeGreaterThanOrEqual(height);

      app.clear();
      await app.send({ type: 'show', highlight: 'An end', y: 300 });
      const shown = await app.next('shown');
      expect(shown.highlights).toHaveLength(3);
      // A page scrolls by whole pixels in WebKit.
      if (settings === SCROLL) expect(Math.abs(shown.highlights[2] - 300)).toBeLessThan(1);
      else expect(shown.highlights[2]).toBeLessThan(height);
      expect(shown.headings[0]).toBeLessThan(0);
      await expect(page.locator('mark', { hasText: 'An end' })).toBeInViewport();
      await expect.poll(() => app.last('place')?.place.paragraph).toBeGreaterThan(20);

      app.clear();
      await app.send({ type: 'show', heading: 0, y: 0 });
      expect((await app.next('shown')).headings[0]).toBeGreaterThan(-1);
    });

    test('folds away only what no highlight has', async () => {
      const quote = (exact: string) => ({
        id: exact,
        createdAt: 1,
        selector: { type: 'TextQuoteSelector' as const, exact },
      });
      const html =
        '<p>one two three four five six seven</p><ol><li>First</li><li>Second thing.</li><li>Third</li></ol>';
      for (const order of [
        ['three four five six', 'two three four'],
        ['two three four', 'three four five six'],
      ]) {
        app.clear();
        const highlights = [...order, 'Second thing'].map(quote);
        await app.open(html, settings, { highlights, title: 'Title' });
        await app.send({ type: 'outline' });
        const outline = await app.next('outline');
        expect(outline.highlights.map((h) => h.id)).toEqual([
          'two three four',
          'three four five six',
          'Second thing',
        ]);
        expect(outline.highlights[1].before).toEqual([]);
        expect(outline.highlights[2].before[0]).toBe('seven');
        expect(outline.after, 'nor what’s left of its own list item').toEqual(['3. Third']);
      }
    });

    test('a tap on the text says so, unless it was for something', async ({ page }) => {
      await app.open(WALKING, settings);
      const made = await app.highlight('absolute Freedom and Wildness');
      const taps = () => app.all('touched').filter((e) => !e.drag).length;
      const title = page.locator('#content [role=heading], #content h1').first();

      await page.locator('mark').first().tap();
      expect((await app.next('highlightTapped')).id).toBe(made.id);
      // Letting go of the highlight is all this one does.
      await title.tap();
      await expect.poll(() => app.last('highlightTapped')!.id).toBeNull();
      await page.waitForTimeout(400);
      // And a double tap highlights.
      const p = page.locator('#content p').first();
      await p.tap({ position: { x: 60, y: 10 } });
      await p.tap({ position: { x: 60, y: 10 } });
      await expect.poll(() => app.all('highlightSaved').length).toBe(2);
      // Longer than a click iOS makes up after a double tap is ignored for.
      await page.waitForTimeout(800);
      expect(taps()).toBe(0);

      await title.tap();
      await expect.poll(taps).toBe(1);
      await page.touchscreen.tap(4, 300);
      await expect.poll(taps).toBe(2);

      await app.open('<p>Short.</p>', settings);
      await page.touchscreen.tap(200, 500);
      await expect.poll(taps).toBe(1);
    });

    test('a passage just chosen can grow, and come back to what it was', async ({ page }) => {
      await app.open(WALKING, settings);
      await app.press('absolute Freedom');
      const made = (await app.next('highlightSaved')).highlight;
      expect(app.last('highlightTapped')!.id).toBe(made.id);
      await expect(page.locator('.handle.end')).toBeVisible();
      const said = () => app.last('highlightAt');
      await expect.poll(() => said()?.box).toBeTruthy();
      const { box } = said()!;
      const mark = (await page.locator('mark').first().boundingBox())!;
      expect(box!.y).toBeCloseTo(mark.y, 0);

      const exact = () => app.last('highlightSaved')!.highlight.selector.exact;
      expect(said()!.grow).toBe('sentence');
      await app.send({ type: 'growHighlight' });
      expect(exact()).toMatch(/^I wish to speak a word.*member of society\.$/s);
      await expect.poll(() => said()!.grow).toBe('paragraph');
      await app.send({ type: 'growHighlight' });
      expect(exact()).toBe((await page.locator('#content p').first().textContent())!.trim());
      await expect.poll(() => said()!.grow).toBe('word');
      await app.send({ type: 'growHighlight' });
      expect(exact()).toBe('absolute Freedom');
      expect(new Set(app.all('highlightSaved').map((e) => e.highlight.id))).toEqual(
        new Set([made.id])
      );

      // One made before is as it is.
      await app.send({ type: 'deselect' });
      app.clear();
      await page.locator('mark').first().tap();
      await expect.poll(() => said()?.box).toBeTruthy();
      expect(said()!.grow).toBeNull();
    });

    test('a touch that is cut short, or on no words, chooses nothing', async ({ page }) => {
      await app.open(WALKING, settings);
      await app.press('absolute Freedom', 'touchcancel');
      expect(app.last('selecting')!.active).toBe(false);
      await expect(page.locator('mark, .handle-preview')).toHaveCount(0);

      await app.open('<p>Short.</p>', settings);
      const { x, y } = (await page.locator('#content p').boundingBox())!;
      await app.touch('touchstart', x + 200, y + 10);
      await page.waitForTimeout(600);
      await app.touch('touchend', x + 200, y + 10);
      expect(app.all('selecting')).toHaveLength(0);
    });

    test('moving on from a highlight lets go of it', async () => {
      await app.open(WALKING, settings);
      await app.press('absolute Freedom');
      await expect.poll(() => app.last('highlightAt')?.box).toBeTruthy();
      await app.send({ type: 'goTo', fraction: 0.5 });
      await expect.poll(() => app.last('highlightTapped')?.id).toBeNull();
    });

    test('the text opened again drops what was being chosen', async ({ page }) => {
      await app.open(WALKING, settings);
      await app.press('absolute Freedom', null);
      await app.open(WALKING, settings);
      await app.touch('touchend', 100, 100);
      await app.press('Freedom');
      await app.next('highlightSaved');
      expect(app.all('highlightSaved')).toHaveLength(1);
      expect(app.last('highlightSaved')!.highlight.selector.exact).toBe('Freedom');
      await app.open(WALKING, settings);
      await expect(page.locator('.handle.end')).toBeHidden();
      await page.locator('#content h1').tap();
      await app.next('touched');
    });

    test('a handle touched and not moved changes nothing', async ({ page }) => {
      await app.open(WALKING, settings);
      await app.press('Freedom');
      await app.next('highlightSaved');
      await expect(page.locator('.handle.end')).toBeVisible();
      const handle = (await page.locator('.handle.end').boundingBox())!;
      await page.mouse.move(handle.x + 1, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => app.last('highlightAt')?.box).toBeTruthy();
      expect(app.all('highlightSaved')).toHaveLength(1);
    });

    test('holding a highlight is a tap on it', async () => {
      await app.open(WALKING, settings);
      const made = await app.highlight('Freedom');
      app.clear();
      const mark = (await app.page.locator('mark').first().boundingBox())!;
      await app.touch('touchstart', mark.x + 10, mark.y + 10);
      expect((await app.next('highlightTapped')).id).toBe(made.id);
      await app.touch('touchend', mark.x + 10, mark.y + 10);
      expect(app.all('selecting')).toHaveLength(0);
    });

    test('a drag says so once, and not while choosing a passage', async () => {
      await app.open(WALKING, settings);
      await app.swipe(-160, 0);
      expect(app.all('touched')).toEqual([{ type: 'touched', drag: true }]);
      await app.open(WALKING, settings);
      await app.press('Freedom and');
      expect(app.all('touched')).toHaveLength(0);
    });

    test('dragging a handle moves the end of a highlight, to whole words', async ({ page }) => {
      await app.open(WALKING, settings);
      const made = await app.highlight('wish');
      await page.locator('mark').tap();
      const handle = (await page.locator('.handle.end').boundingBox())!;
      await page.mouse.move(handle.x + 1, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + 60, handle.y + handle.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect.poll(() => app.all('highlightSaved').length).toBe(2);
      const moved = app.last('highlightSaved')!.highlight;
      expect(moved.id).toBe(made.id);
      expect(moved.selector.exact).toMatch(/^wish to speak/);
      await expect(page.locator('mark')).toHaveText(moved.selector.exact);

      // Dragged off the side of the page, it stops at the end of its line.
      const end = (await page.locator('.handle.end').boundingBox())!;
      await page.mouse.move(end.x + 1, end.y + end.height / 2);
      await page.mouse.down();
      await page.mouse.move(388, end.y + end.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect.poll(() => app.all('highlightSaved').length).toBe(3);
      expect(app.last('highlightSaved')!.highlight.selector.exact.length).toBeLessThan(60);
    });

    test('a double tap highlights the paragraph, and another takes it off', async ({ page }) => {
      await app.open(WALKING, settings);
      const p = page.locator('#content p').first();
      const doubleTap = async () => {
        // Clear of the last pair, so its first tap can't complete one.
        await page.waitForTimeout(350);
        await p.tap({ position: { x: 60, y: 10 } });
        await p.tap({ position: { x: 60, y: 10 } });
      };
      await doubleTap();
      const saved = await app.next('highlightSaved');
      expect(saved.highlight.selector.exact).toBe(await p.textContent());
      await expect(page.locator('mark')).toHaveCount(1);
      await doubleTap();
      expect((await app.next('highlightRemoved')).id).toBe(saved.highlight.id);
      await expect(page.locator('mark')).toHaveCount(0);
    });

    test('keeps the place across type sizes and a reopening', async () => {
      await app.open(WALKING, settings);
      app.clear();
      await app.send({ type: 'goTo', fraction: 0.5 });
      const { place } = await app.next('place');
      await expect.poll(() => app.last('place')!.place.paragraph).toBeGreaterThan(10);
      await app.page.waitForTimeout(300);
      const settled = app.last('place')!.place;
      const words = await app.firstWords();
      expect(place.total).toBe(settled.total);

      await app.send({ type: 'settings', settings: { ...settings, fontSize: 26 } });
      await app.page.waitForTimeout(300);
      await app.send({ type: 'settings', settings });
      await app.page.waitForTimeout(300);
      expect(await app.firstWords()).toBe(words);

      await app.open(WALKING, settings, { place: settled });
      expect(await app.firstWords()).toBe(words);
    });

    test('keeps the place as a font of its own arrives', async ({ page }) => {
      await app.open(WALKING, settings, { place: { paragraph: 20, offset: 0, total: 0 } });
      const words = await app.firstWords();
      await app.send({ type: 'settings', settings: { ...settings, font: 'literata' } });
      await expect
        .poll(() => page.evaluate(() => [...document.fonts].some((f) => f.status === 'loaded')))
        .toBe(true);
      await page.waitForTimeout(300);
      const asItCame = app.last('place')!;
      await app.send({ type: 'settings', settings });
      await page.waitForTimeout(300);
      expect(await app.firstWords()).toBe(words);
      // Measured again in it, not left as the font that stood in for it had it.
      app.clear();
      await app.send({ type: 'settings', settings: { ...settings, font: 'literata' } });
      await page.waitForTimeout(300);
      expect(app.last('place')?.pages).toBe(asItCame.pages);
    });
  });
}

test('a swipe turns the page; a short, vertical or interrupted one does not', async () => {
  await app.open(WALKING, PAGES);
  expect(app.last('place')!.page).toBe(1);
  await app.swipe(-200);
  await expect.poll(() => app.last('place')!.page).toBe(2);
  await app.page.waitForTimeout(400);
  const words = await app.firstWords();
  app.clear();
  await app.swipe(200, 0, 'touchcancel');
  await app.swipe(20, 200);
  await app.page.waitForTimeout(400);
  // The reader hasn't moved, and what cut it short may be the page closing.
  expect(app.all('place')).toEqual([]);
  expect(await app.firstWords()).toBe(words);
  await app.swipe(200);
  await expect.poll(() => app.last('place')!.page).toBe(1);
});

test('a passage carries on over a page turn', async ({ page }) => {
  await app.open(WALKING, PAGES);
  await app.press('absolute Freedom', null);
  // Drag to the page's last corner and leave it there.
  const { width, height } = page.viewportSize()!;
  await app.touch('touchmove', width - 24, height - 40);
  await expect.poll(() => app.last('place')!.page).toBe(2);
  // Once, however long it stays.
  await page.waitForTimeout(900);
  expect(app.last('place')!.page).toBe(2);
  await app.touch('touchend', width - 24, height - 40);
  const { highlight } = await app.next('highlightSaved');
  expect(highlight.selector.exact.length).toBeGreaterThan(200);
  // To the new page's first word, not down to the finger.
  const first = await app.firstWords();
  expect(first.startsWith(highlight.selector.exact.split(/\s+/).at(-1)!)).toBe(true);
});

test('dragged to the corner of the last page, a passage stays as it is', async ({ page }) => {
  await app.open('<p>Hold these words and go on.</p>', PAGES);
  expect(app.last('place')!.atEnd).toBe(true);
  await app.press('these', null);
  const { width, height } = page.viewportSize()!;
  await app.touch('touchmove', width - 24, height - 40);
  await page.waitForTimeout(700);
  await app.touch('touchend', width - 24, height - 40);
  const { highlight } = await app.next('highlightSaved');
  expect(highlight.selector.exact).toMatch(/^these words/);
});

test('a passage ends with a whole emoji', async () => {
  await app.open('<p>Such fun \u{1F600} yes</p>', SCROLL);
  await app.press('fun \u{1F600}');
  const { highlight } = await app.next('highlightSaved');
  expect(highlight.selector.exact).toBe('fun \u{1F600}');
});

test('a word held at the end of a line does not turn the page', async ({ page }) => {
  await app.open(WALKING, PAGES);
  await app.press('civil', null);
  await page.waitForTimeout(800);
  expect(app.last('place')!.page).toBe(1);
});

test('a passage dragged to the bottom scrolls the text', async ({ page }) => {
  await app.open(WALKING, SCROLL);
  await app.press('absolute Freedom', null);
  await app.touch('touchmove', 200, page.viewportSize()!.height - 10);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
  await app.touch('touchend', 200, page.viewportSize()!.height - 10);
  const { highlight } = await app.next('highlightSaved');
  expect(highlight.selector.exact.length).toBeGreaterThan(400);
});

test('text scrolls through the top of the screen, but is read below it', async ({ page }) => {
  const at = async () => (await page.locator('#content').boundingBox())!.y;
  await app.open(WALKING, SCROLL, { top: 60 });
  expect(await at()).toBe(76);
  await page.evaluate(() => scrollTo(0, 8000));
  await page.waitForTimeout(400);
  const { place } = app.last('place')!;
  await app.open(WALKING, SCROLL, { place, top: 60 });
  expect(app.last('place')!.place).toEqual(place);
  await app.open(WALKING, PAGES, { top: 60 });
  expect(await at()).toBe(72);
});

test('a link says what it is and where', async ({ page }) => {
  await app.open('<p>See <a href="https://example.com/a">the  other essay</a>.</p>', SCROLL);
  await page.locator('#content a').tap();
  const link = await app.next('linkTapped');
  const box = (await page.locator('#content a').boundingBox())!;
  expect(link).toEqual({
    type: 'linkTapped',
    url: 'https://example.com/a',
    text: 'the other essay',
    box: { x: box.x, y: box.y, width: box.width, height: box.height },
  });
});

test('the swipe that goes back never turns a page, wherever it ends', async () => {
  await app.open(WALKING, PAGES);
  await app.swipe(-200);
  await expect.poll(() => app.last('place')!.page).toBe(2);
  const before = app.last('place');
  for (const dx of [200, -200]) {
    await app.swipe(dx, 0, 'touchend', 0.01);
    expect(app.last('place')).toEqual(before);
  }
});

test('a swipe from the edge of the screen turns the page', async () => {
  await app.open(WALKING, PAGES);
  await app.swipe(-200, 0, 'touchend', 0.98);
  await expect.poll(() => app.last('place')!.page).toBe(2);
});

test('no page of a book moves when it is laid out again', async ({ page }) => {
  await app.open(WALDEN, PAGES);
  const { pages } = app.last('place')!;
  // The front matter and the contents, which have no paragraphs, and a run of verse.
  for (const number of [2, 3, 4, 5, 6, 50, 127, 128, 129, 130, 400, pages!]) {
    await app.send({ type: 'goTo', fraction: (number - 1) / (pages! - 1) });
    await expect.poll(() => app.last('place')!.page).toBe(number);
    // Any change to the text is measured again.
    await page.evaluate(async () => {
      document.getElementById('content')!.append(document.createComment(''));
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(app.last('place')!.page).toBe(number);
    const { place } = app.last('place')!;
    if (number > 6) continue;
    await app.open(WALDEN, PAGES, { place });
    expect(app.last('place')!.page).toBe(number);
  }
});

test('a tall table runs over pages, none of it lost', async ({ page }) => {
  const rows = Array.from({ length: 60 }, (_, i) => `<tr><td>Row ${i}</td></tr>`).join('');
  await app.open(`<table>${rows}</table>`, PAGES);
  expect(app.last('place')!.pages).toBeGreaterThan(2);
  await app.send({ type: 'goTo', fraction: 1 });
  await expect(page.getByText('Row 59')).toBeInViewport();
});

test('scrolling back to the top is noted, and so is a scroll cut short', async ({ page }) => {
  await app.open(WALKING, SCROLL);
  await page.evaluate(() => scrollTo(0, 8000));
  await expect.poll(() => app.last('place')!.place.paragraph).toBeGreaterThan(5);
  await page.evaluate(() => scrollTo(0, 0));
  await expect.poll(() => app.last('place')!.place.paragraph).toBe(0);
  await page.evaluate(async () => {
    scrollTo(0, 8000);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await app.send({ type: 'settings', settings: PAGES });
  await expect.poll(() => app.last('place')!.page).toBeGreaterThan(5);
});

test('changing to scrolling while a book is still opening shows it', async ({ page }) => {
  await page.evaluate(
    ([html, PAGES, SCROLL]) => {
      window.skyreaderReceive!({ type: 'open', html, highlights: [], settings: PAGES });
      window.skyreaderReceive!({ type: 'settings', settings: SCROLL });
    },
    [WALDEN, PAGES, SCROLL] as const
  );
  await app.next('opened');
  await expect(page.locator('h1')).toBeVisible();
});

test('a double tap on a highlight with a note keeps it', async ({ page }) => {
  await app.open(WALKING, SCROLL);
  const p = page.locator('#content p').first();
  await p.tap({ position: { x: 60, y: 10 } });
  await p.tap({ position: { x: 60, y: 10 } });
  const { highlight } = await app.next('highlightSaved');
  await app.send({ type: 'setNote', id: highlight.id, note: 'Keep' });
  await page.waitForTimeout(350);
  await p.tap({ position: { x: 60, y: 10 } });
  await p.tap({ position: { x: 60, y: 10 } });
  expect((await app.next('highlightTapped')).id).toBe(highlight.id);
  await expect(page.locator('mark')).not.toHaveCount(0);
});

test('switching between scrolling and pages keeps the place', async () => {
  await app.open(WALKING, SCROLL);
  await app.send({ type: 'goTo', fraction: 0.4 });
  await expect.poll(() => app.last('place')!.place.paragraph).toBeGreaterThan(10);
  const before = app.last('place')!.place;
  app.clear();
  await app.send({ type: 'settings', settings: PAGES });
  await expect.poll(() => app.last('place')?.pages).toBeGreaterThan(10);
  await app.page.waitForTimeout(300);
  const seen = await app.page.evaluate(() => {
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2)!;
    return Array.from(document.querySelectorAll('p,h1,h2')).indexOf(el.closest('p,h1,h2')!);
  });
  expect(Math.abs(seen - before.paragraph)).toBeLessThanOrEqual(3);
});

test('overlapping highlights all come back', async ({ page }) => {
  await app.open(WALKING, SCROLL);
  const outer = await app.highlight('a word for Nature, for absolute Freedom and Wildness');
  const html = await page.locator('#content').textContent();
  const inner = {
    ...outer,
    id: 'inner',
    selector: { type: 'TextQuoteSelector' as const, exact: 'for absolute Freedom' },
  };
  await app.open(WALKING, SCROLL, { highlights: [outer, inner] });
  await expect(page.locator('mark[data-highlight-id="inner"]')).toHaveText('for absolute Freedom');
  expect(await page.locator('#content').textContent()).toBe(html);
});

test('nothing in an article runs or navigates the page', async ({ page }) => {
  await app.open(
    `<p>Some text to read <a href="https://example.com/x">out</a> and <a href="javascript:window.ran=1">js</a></p>
     <img src="data:," onerror="window.ran = 1"><p style="position:fixed">styled</p>
     <iframe src="https://example.com/frame"></iframe>`,
    SCROLL
  );
  await page.locator('a').first().tap();
  expect((await app.next('linkTapped')).url).toBe('https://example.com/x');
  await page.locator('a').nth(1).tap();
  await page.waitForTimeout(100);
  expect(app.all('linkTapped')).toHaveLength(1);
  expect(await page.evaluate(() => (window as any).ran)).toBeUndefined();
  expect(page.url()).toBe('https://reader.test/');
  await expect(page.locator('p').nth(1)).toHaveCSS('position', 'static');
});

test('an article is cleaned: no styles or classes of its own, addresses made whole', async ({
  page,
}) => {
  const pictures: string[] = [];
  await page.route('**/*.png', (route) => {
    pictures.push(route.request().url());
    return route.abort();
  });
  await app.open(
    `<style>#content { display: none }</style>
     <p class="handles shown">Some text to read, <a href="/more">and more</a></p>
     <img src="a.png"><img src="http://old.example/b.png"><img data-epub-src="c.png">
     <iframe src="https://www.youtube.com/embed/abc123"></iframe>
     <iframe src="https://example.com/frame"></iframe>
     <video src="/film.mp4"></video>`,
    SCROLL,
    { url: 'https://example.com/a/post' }
  );
  await expect(page.locator('#content p')).toBeVisible();
  expect(await page.locator('#content p').getAttribute('class')).toBeNull();
  await expect
    .poll(() => pictures.toSorted())
    .toEqual(['https://example.com/a/a.png', 'https://old.example/b.png']);
  const linkTo = async (n: number) => {
    app.clear();
    await page.locator('#content a').nth(n).tap();
    return (await app.next('linkTapped')).url;
  };
  await expect(page.locator('#content a')).toHaveCount(3);
  expect(await linkTo(0)).toBe('https://example.com/more');
  expect(await linkTo(2)).toBe('https://example.com/film.mp4');
});

test('an app that keeps pictures is asked for each by one address', async ({ page }) => {
  await app.open(
    `<p>Words</p><img src="a.png" srcset="b.png 2x"><img data-epub-src="im/c d.png"><img src="data:,">
     <picture><source srcset="/e.webp"><img srcset="/f.png 1x, /g.png 2x"></picture>
     <picture><source srcset="/h.webp"><img src="data:,"></picture>`,
    SCROLL,
    { url: 'https://example.com/a/post', pictures: 'https://pictures.test/x' }
  );
  const sources = await page
    .locator('#content img')
    .evaluateAll((all) => all.map((img) => img.getAttribute('src')));
  expect(sources).toEqual([
    `https://pictures.test/x?url=${encodeURIComponent('https://example.com/a/a.png')}`,
    'https://pictures.test/x?path=im%2Fc%20d.png',
    'data:,',
    `https://pictures.test/x?url=${encodeURIComponent('https://example.com/f.png')}`,
    `https://pictures.test/x?url=${encodeURIComponent('https://example.com/h.webp')}`,
  ]);
  await expect(page.locator('#content source, #content [srcset]')).toHaveCount(0);
});

for (const [name, settings] of [
  ['scrolling', SCROLL],
  ['pages', PAGES],
] as const) {
  test(`the title above an article is no part of its text, ${name}`, async ({ page }) => {
    await app.open(WALKING, settings);
    const { place } = app.last('place')!;
    const { selector } = await app.highlight('absolute Freedom and Wildness');
    const titled = { title: 'Walking & <b>more</b>', byline: 'Henry David Thoreau' };
    await app.open(WALKING, settings, titled);
    await expect(page.getByRole('heading', { name: 'Walking & <b>more</b>' })).toBeVisible();
    expect(app.last('place')!.place).toEqual(place);
    const made = await app.highlight('absolute Freedom and Wildness');
    expect(made.selector).toEqual(selector);
  });
}

test('a picture arriving late leaves an article at its top', async ({ page }) => {
  let arrive!: () => void;
  const waiting = new Promise<void>((resolve) => (arrive = resolve));
  await page.route('**/lead.svg', async (route) => {
    await waiting;
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"/>',
    });
  });
  await app.open(`<img src="https://example.com/lead.svg">${WALKING}`, SCROLL, {
    title: 'Walking',
  });
  arrive();
  await expect
    .poll(() => page.locator('#content img').evaluate((img) => (img as HTMLImageElement).height))
    .toBe(400);
  await app.send({ type: 'settings', settings: { ...SCROLL, fontSize: 22 } });
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('a picture arriving late leaves a highlight where it was shown', async ({ page }) => {
  let arrive!: () => void;
  const waiting = new Promise<void>((resolve) => (arrive = resolve));
  await page.route('**/late.svg', async (route) => {
    await waiting;
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="900"/>',
    });
  });
  // As in WebKit, which doesn't hold the text itself.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('overflow-anchor', 'none');
  });
  const filler = '<p>Enough text to be counted as a paragraph.</p>'.repeat(40);
  await app.open(
    `<img src="https://example.com/late.svg">${filler}<p>The passage.</p>${filler}`,
    SCROLL,
    {
      highlights: [
        {
          id: 'one',
          createdAt: 1,
          selector: { type: 'TextQuoteSelector', exact: 'The passage.' },
        },
      ],
    }
  );
  await app.send({ type: 'outline' });
  await app.send({ type: 'show', highlight: 'one', y: 300 });
  const top = () =>
    page.locator('mark').evaluate((mark) => Math.abs(mark.getClientRects()[0].top - 300));
  expect(await top()).toBeLessThan(1);
  arrive();
  await expect
    .poll(() => page.locator('#content img').evaluate((img) => (img as HTMLImageElement).height))
    .toBeGreaterThan(400);
  await expect.poll(top).toBeLessThan(1);
});

test('a highlight’s context never holds half an emoji', async () => {
  const face = '\u{1F600}';
  await app.open(`<p>${face.repeat(80)}a passage.${face.repeat(80)}</p>`, SCROLL);
  const { selector } = await app.highlight('a passage');
  expect(selector.prefix! + selector.suffix!).not.toMatch(/\p{Surrogate}/u);
});

const FILLER = '<p>Enough text to be counted as a paragraph.</p>'.repeat(60);

for (const [name, settings] of [
  ['scrolling', SCROLL],
  ['pages', PAGES],
] as const) {
  test(`a footnote opens beside its marker, ${name}`, async ({ page }) => {
    const card = page.getByRole('dialog');
    for (const href of ['#fn1', 'https://example.com/post#fn1']) {
      await app.open(
        `<p>A claim made here<sup id="ref1"><a href="${href}">1</a></sup>, and <a href="#later">more</a></p>${FILLER}
         <h2 id="later">Later</h2><ol><li id="fn1"><p>The note itself, with <a href="https://example.org/x">a source</a>
         and <a href="#fn2">2</a>. <a href="#ref1" class="footnote-backref">Up</a></p></li><li id="fn2">Another note.</li></ol>`,
        settings,
        { url: 'https://example.com/post' }
      );
      const before = app.last('place')!;
      app.clear();
      const marker = page.locator('#content sup a');
      await marker.tap();
      await expect(card).toContainText('The note itself');
      await expect(card).not.toContainText('Up');
      expect((await app.next('footnote')).shown).toBe(true);
      const [at, box] = [(await marker.boundingBox())!, (await card.boundingBox())!];
      expect(box.y).toBeGreaterThanOrEqual(at.y + at.height - 1);
      expect(box.y).toBeLessThan(at.y + at.height + 20);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);

      // A link in it is the app's, and one to another note opens that in its place.
      await card.getByRole('link', { name: 'a source' }).tap();
      expect((await app.next('linkTapped')).url).toBe('https://example.org/x');
      await card.locator('a', { hasText: '2' }).tap();
      await expect(card).toContainText('Another note.');

      // A tap beside it does nothing else.
      await page.locator('#content p').nth(2).tap();
      await expect(card).toHaveCount(0);
      await page.waitForTimeout(400);
      expect(app.all('touched')).toHaveLength(0);
      expect(app.last('footnote')!.shown).toBe(false);
      expect(app.last('place')?.place ?? before.place).toEqual(before.place);

      // Nor does a second one on its marker.
      await marker.tap();
      await expect(card).toBeVisible();
      await marker.tap();
      await expect(card).toHaveCount(0);
    }
  });

  test(`a footnote goes when the reader moves on, ${name}`, async ({ page }) => {
    await app.open(
      `<p>A claim<a href="#fn1">1</a></p>${FILLER}<p id="fn1">The note itself.</p>`,
      settings
    );
    await page.locator('#content a').tap();
    await expect(page.getByRole('dialog')).toBeVisible();
    if (settings === PAGES) await app.swipe(-250);
    else await page.evaluate(() => scrollBy(0, 200));
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test(`a long footnote stays on the screen, ${name}`, async ({ page }) => {
    const words = 'words upon words '.repeat(150);
    await app.open(
      `${'<p>Enough text to be a paragraph.</p>'.repeat(5)}<p>A claim<a href="#fn1">1</a></p>${FILLER}<p id="fn1">${words}</p>`,
      settings,
      { top: 40 }
    );
    await page.locator('#content a').tap();
    const box = (await page.getByRole('dialog').boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(40);
    expect(box.y + box.height).toBeLessThanOrEqual(660);
    expect(await page.getByRole('dialog').evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(
      true
    );
  });

  test(`a time in a transcript plays from there, and the text keeps up, ${name}`, async ({
    page,
  }) => {
    const lines = Array.from({ length: 60 }, (_, i) => {
      const time = `${Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, '0')}`;
      return `<p><strong><span>${time}</span></strong> · Something said at ${time} or so.</p>`;
    }).join('');
    await app.open(
      `<iframe src="https://www.youtube.com/embed/abc123?start=5"></iframe><p>About the video.</p>
       <h2>Transcript</h2>${lines}`,
      settings
    );
    await page.locator('#content .media').tap();
    expect(await app.next('videoTapped')).toMatchObject({ id: 'abc123', start: 5 });
    app.clear();
    await page.getByRole('button', { name: 'Play from 0:20' }).tap();
    expect(await app.next('videoTapped')).toMatchObject({ id: 'abc123', start: 20 });
    // Making room for the player.
    await app.send({ type: 'settings', settings, top: 260 });
    const spoken = page.locator('#content .spoken');
    const at = (seconds: number, id: string | null = 'abc123') =>
      app.send({ type: 'videoAt', id, seconds });
    await at(20);
    await expect(spoken).toContainText('Something said at 0:20');
    for (let seconds = 30; seconds <= 110; seconds += 10) {
      await at(seconds);
      // As it takes to scroll there, or turn the page.
      await page.waitForTimeout(400);
    }
    await expect(spoken).toContainText('Something said at 1:50');
    await expect(spoken).toBeInViewport();
    expect((await spoken.boundingBox())!.y).toBeGreaterThanOrEqual(260);

    // Not while a finger is on it.
    const words = await app.firstWords();
    await app.touch('touchstart', 200, 500);
    await at(400);
    await page.waitForTimeout(400);
    expect(await app.firstWords()).toBe(words);
    await app.touch('touchend', 200, 500);

    // Nor once the reader has gone elsewhere, nor for another video.
    await app.send({ type: 'goTo', fraction: 0 });
    await page.waitForTimeout(500);
    await at(300);
    await page.waitForTimeout(500);
    await expect(spoken).not.toBeInViewport();
    await at(20, 'other');
    await expect(spoken).toHaveCount(0);
  });
}

test('a footnote has room on a phone on its side, under a video', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await app.open(
    `<p>Enough text to be a paragraph.</p><p>A claim<a href="#fn1">1</a></p>${FILLER}<p id="fn1">${'words upon words '.repeat(150)}</p>`,
    SCROLL,
    { top: 200 }
  );
  await page.locator('#content a').tap();
  const box = (await page.getByRole('dialog').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(200);
  expect(box.y + box.height).toBeLessThanOrEqual(390);
});

test('a link to a place in the article goes there, and says where from', async ({ page }) => {
  await app.open(`<p>See <a href="#later">Later</a></p>${FILLER}<h2 id="later">Later</h2>`, SCROLL);
  app.clear();
  await page.locator('#content a').tap();
  await expect(page.locator('#later')).toBeInViewport();
  const { from } = await app.next('leapt');
  expect(from.paragraph).toBe(0);
  expect(app.last('place')!.place.paragraph).toBeGreaterThan(40);
  expect(app.all('footnote')).toHaveLength(0);
});

test('a tapped picture is offered, but not an icon or one that leads somewhere', async ({
  page,
}) => {
  const svg = (size: number) =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"/>`)}`;
  await app.open(
    `<p>Words to read <img alt="icon" src="${svg(20)}"></p><img alt="A map" src="${svg(200)}">
     <a href="https://example.com/map.png"><img alt="Its file" src="${svg(200)}"></a>
     <a href="https://example.com/map"><img alt="Its page" src="${svg(200)}"></a>`,
    SCROLL
  );
  const tap = async (alt: string) => {
    app.clear();
    await page.getByAltText(alt).tap();
    await page.waitForTimeout(400);
    return app.events.map((e) => e.type).filter((type) => type !== 'place');
  };
  expect(await tap('icon')).toEqual(['touched']);
  expect(await tap('A map')).toEqual(['pictureTapped']);
  const picture = app.last('pictureTapped')!;
  expect(picture).toMatchObject({ src: svg(200), alt: 'A map' });
  expect(picture.box.width).toBe(200);
  expect(picture.whole).toBeUndefined();
  expect(await tap('Its file')).toEqual(['pictureTapped']);
  expect(app.last('pictureTapped')!.whole).toBe('https://example.com/map.png');
  expect(await tap('Its page')).toEqual(['linkTapped']);
});

test('a highlight over several blocks keeps its lines', async ({ page }) => {
  await app.open('<p>First of two.</p><ul><li>An item</li><li>Another</li></ul>', SCROLL);
  await app.press('First', null);
  const last = (await page.getByText('Another').boundingBox())!;
  await app.touch('touchmove', last.x + 10, last.y + 10);
  await app.touch('touchend', last.x + 10, last.y + 10);
  expect((await app.next('highlightSaved')).highlight.passage).toBe(
    'First of two.\n• An item\n• Another'
  );
});

test('says the text as it’s to be read aloud, letter for letter', async ({ page }) => {
  await app.open(
    `<h2>A heading</h2>
    <p>A claim<sup><a href="#fn1">[1]</a></sup> made
    here, <a href="#fn1">as noted</a>.</p>
    <ul><li>First<br>line<ul><li>Inner</li></ul>After</li></ul><hr><p>* * *</p>
    <p><ruby>漢字<rt>かんじ</rt></ruby>。</p>
    <p id="fn1">The note itself. <a href="#fnref1">↩</a></p>`,
    SCROLL,
    { url: 'https://example.com/post', title: 'Title' }
  );
  await app.send({ type: 'speech' });
  const { passages } = await app.next('speech');
  expect(passages.map(({ text }) => text.replace(/ +/g, ' ').trim())).toEqual([
    'A heading',
    'A claim made here, as noted.',
    'First',
    'line',
    'Inner',
    'After',
    '漢字 。',
    'The note itself.',
  ]);
  // As long as the article's own, so that a distance in one is the same in the other.
  const claim = await page.locator('#content p').first().textContent();
  expect(passages[1].text).toHaveLength(claim!.length);
});

test('leaves a transcript’s times out of what’s read aloud', async () => {
  await app.open(
    `<iframe src="https://www.youtube.com/embed/abc123"></iframe>
    <p><strong>0:00</strong> · Hello.</p><p><strong>0:05</strong> · Again at <strong>5:00</strong>.</p>`,
    SCROLL
  );
  await app.send({ type: 'speech' });
  const { passages } = await app.next('speech');
  expect(passages.map(({ text }) => text.trim())).toEqual(['· Hello.', '· Again at 5:00.']);
});

for (const [name, settings] of [
  ['scrolling', SCROLL],
  ['pages', PAGES],
] as const) {
  test(`goes along with the voice, unless the reader has moved away: ${name}`, async () => {
    await app.open(WALKING, settings);
    await app.send({ type: 'speech' });
    const { passages, total } = await app.next('speech');
    const follow = (n: number, atEnd = false) => {
      const { paragraph, offset } = passages[n];
      return app.send({ type: 'follow', place: { paragraph, offset, total }, atEnd });
    };
    const isShown = (n: number) =>
      expect(
        app.page.getByText(passages[n].text.replace(/\s+/g, ' ').trim().slice(0, 25)).first()
      ).toBeInViewport({ timeout: 3000 });
    const start = app.last('place')!.fraction;
    await follow(0);
    expect(app.last('place')!.fraction).toBe(start);
    await follow(20);
    await expect.poll(() => app.last('place')!.place.paragraph).toBeGreaterThan(10);
    await isShown(20);

    // Looking further on, they're left there until the voice is there too.
    // It goes on meanwhile.
    const swipe = app.swipe(settings === PAGES ? -200 : 0, settings === PAGES ? 0 : -200);
    await follow(20);
    await swipe;
    if (settings === SCROLL) await app.page.evaluate(() => scrollBy(0, innerHeight));
    await app.page.waitForTimeout(400);
    const words = await app.firstWords();
    await follow(20);
    await follow(60);
    await app.page.waitForTimeout(400);
    expect(await app.firstWords()).toBe(words);
    const { place } = app.last('place')!;
    await app.send({ type: 'follow', place, atEnd: false });

    // Not from under a finger that's choosing a passage, nor from its controls.
    const word = passages[21].text.trim();
    await follow(20);
    await isShown(20);
    await app.page.waitForTimeout(400);
    await app.press(word.slice(0, 12), null);
    await follow(0);
    await isShown(20);
    await app.touch('touchend', 0, 0);
    await follow(0);
    await isShown(20);
    await app.send({ type: 'deselect' });
    await follow(0);
    await isShown(0);
    await follow(passages.length - 1, true);
    await expect.poll(() => app.last('place')!.fraction).toBeGreaterThan(0.99);
  });
}

test('a whole book opens at a place deep in it, and every page has its text', async () => {
  await app.open(WALDEN, PAGES);
  const { pages } = app.last('place')!;
  expect(pages).toBeGreaterThan(400);
  // Chrome once painted nothing past the first few thousand pixels of a long flow.
  for (const fraction of [0.33, 0.66, 0.95]) {
    await app.send({ type: 'goTo', fraction });
    await expect.poll(() => app.last('place')!.fraction).toBeCloseTo(fraction, 1);
    expect((await app.firstWords()).length).toBeGreaterThan(20);
  }
  const at = app.last('place')!;
  const words = await app.firstWords();
  await app.open(WALDEN, PAGES, { place: at.place });
  expect(app.last('place')!.page).toBe(at.page);
  expect(await app.firstWords()).toBe(words);
});

test('a contents entry goes to its chapter', async ({ page }) => {
  await app.open(WALDEN, PAGES);
  await page.evaluate(() => document.querySelector<HTMLElement>('a[href="#chap05"]')!.click());
  await expect.poll(() => app.last('place')!.page).toBeGreaterThan(50);
  await page.waitForTimeout(400);
  await expect(page.locator('h2', { hasText: 'Sounds' })).toBeInViewport();
});
