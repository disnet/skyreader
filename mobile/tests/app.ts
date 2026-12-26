import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { ReaderCommand, ReaderEvent, ReaderSettings } from '../reader/messages';

const built = (name: string) =>
  readFileSync(new URL(`../dist/reader/${name}`, import.meta.url), 'utf8');

export const WALKING = built('walking.html');
export const WALDEN = built('walden.html');

export const SCROLL: ReaderSettings = { layout: 'scroll', font: 'serif', fontSize: 18 };
export const PAGES: ReaderSettings = { ...SCROLL, layout: 'pages' };

type Event<T extends ReaderEvent['type']> = Extract<ReaderEvent, { type: T }>;

/** Stands in for the phone app: loads the page and keeps what it reports. */
export class App {
  events: ReaderEvent[] = [];
  errors: string[] = [];

  constructor(readonly page: Page) {}

  static async start(page: Page): Promise<App> {
    const app = new App(page);
    page.on('pageerror', (e) => app.errors.push(e.message));
    await page.exposeFunction('__post', (json: string) => app.events.push(JSON.parse(json)));
    await page.addInitScript(() => {
      window.readerApp = { post: (json) => (window as any).__post(json) };
    });
    // A real address, since `setContent` runs no init scripts of its own.
    await page.route('https://reader.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: built('reader.html') })
    );
    await page.goto('https://reader.test/');
    await app.next('ready');
    return app;
  }

  all<T extends ReaderEvent['type']>(type: T): Event<T>[] {
    return this.events.filter((e): e is Event<T> => e.type === type);
  }

  last<T extends ReaderEvent['type']>(type: T): Event<T> | undefined {
    return this.all(type).at(-1);
  }

  /** The next event of a kind, counting from the last `clear`. */
  async next<T extends ReaderEvent['type']>(type: T): Promise<Event<T>> {
    await expect.poll(() => this.last(type), { message: `a "${type}" event` }).toBeTruthy();
    return this.last(type)!;
  }

  clear() {
    this.events = [];
  }

  async send(command: ReaderCommand) {
    await this.page.evaluate((c) => window.skyreaderReceive!(c), command);
  }

  async open(html: string, settings: ReaderSettings, rest: Partial<ReaderCommand> = {}) {
    this.clear();
    await this.send({ type: 'open', html, highlights: [], settings, ...rest } as ReaderCommand);
    await this.next('opened');
    await this.next('place');
  }

  /** Hold the first word of `text` where it first is, and drag to its last. */
  async press(text: string, end: 'touchend' | 'touchcancel' | null = 'touchend') {
    const [from, to] = await this.page.evaluate((text) => {
      const walker = document.createTreeWalker(
        document.getElementById('content')!,
        NodeFilter.SHOW_TEXT
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node as Text).data.indexOf(text);
        if (at < 0) continue;
        return [at + 1, at + text.length - 1].map((offset) => {
          const range = document.createRange();
          range.setStart(node, offset - 1);
          range.setEnd(node, offset);
          const box = range.getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });
      }
      throw new Error(`No "${text}"`);
    }, text);
    await this.touch('touchstart', from.x, from.y);
    await expect.poll(() => this.last('selecting')?.active).toBe(true);
    await this.touch('touchmove', to.x, to.y);
    if (end) await this.touch(end, to.x, to.y);
  }

  async touch(type: string, x: number, y: number) {
    await this.page.evaluate(
      ({ type, x, y }) => {
        // A touch goes to where it began, all the way.
        const at = window as { touched?: Element };
        if (type === 'touchstart') at.touched = document.elementFromPoint(x, y)!;
        // WebKit won't construct real ones; the page reads only these.
        const touch = { clientX: x, clientY: y };
        const lifted = type === 'touchend' || type === 'touchcancel';
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { touches: lifted ? [] : [touch], changedTouches: [touch] });
        at.touched!.dispatchEvent(event);
      },
      { type, x, y }
    );
  }

  /** Highlight `text`, and let go of the highlight. */
  async highlight(text: string) {
    const before = this.all('highlightSaved').length;
    await this.press(text);
    await expect.poll(() => this.all('highlightSaved').length).toBe(before + 1);
    await this.send({ type: 'deselect' });
    return this.last('highlightSaved')!.highlight;
  }

  /** A one-finger drag. `end` is how the touch finishes. */
  async swipe(dx: number, dy = 0, end: 'touchend' | 'touchcancel' = 'touchend', from = 0.5) {
    await this.page.evaluate(
      async ({ dx, dy, end, from }) => {
        const x = innerWidth * from;
        const y = innerHeight / 2;
        const target = document.elementFromPoint(x, y)!;
        const fire = (type: string, share: number) => {
          // WebKit won't construct real ones; the page reads only these.
          const touch = { clientX: x + dx * share, clientY: y + dy * share };
          const lifted = type === 'touchend' || type === 'touchcancel';
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.assign(event, { touches: lifted ? [] : [touch], changedTouches: [touch] });
          target.dispatchEvent(event);
        };
        fire('touchstart', 0);
        for (let i = 1; i <= 6; i++) {
          await new Promise((r) => requestAnimationFrame(r));
          fire('touchmove', i / 6);
        }
        fire(end, 1);
      },
      { dx, dy, end, from }
    );
  }

  /** The words at the top left of the screen. */
  async firstWords(): Promise<string> {
    return this.page.evaluate(() => {
      const walker = document.createTreeWalker(
        document.getElementById('content')!,
        NodeFilter.SHOW_TEXT
      );
      const range = document.createRange();
      let words = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node as Text;
        range.selectNodeContents(text);
        const box = range.getBoundingClientRect();
        if (box.right <= 0 || box.bottom <= 2 || !text.data.trim()) continue;
        for (let i = 0; i < text.length && words.length < 30; i++) {
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          const r = range.getBoundingClientRect();
          if (r.width && r.left >= 0 && r.right <= innerWidth && r.bottom > 2)
            words += text.data[i];
        }
        if (words.length >= 30) break;
      }
      return words.replace(/\s+/g, ' ').trim();
    });
  }
}
