/**
 * A saved YouTube video's transcript and the player it belongs to, for the web app
 * (actions/video-transcript.ts) and the phone apps' reader (mobile/reader/video.ts and
 * mobile/player/). Defuddle writes a line as `<p><strong>1:23</strong> · words…</p>`, and
 * the visible time is all that survives into a save, so it's parsed back out here.
 */

export interface TranscriptLine {
  line: HTMLElement;
  stamp: HTMLElement;
  start: number;
}

export const PLAYER_ORIGINS = new Set([
  'https://www.youtube.com',
  'https://youtube.com',
  'https://www.youtube-nocookie.com',
  'https://youtube-nocookie.com',
]);

// Two lines is the least that reads as a transcript rather than a paragraph that
// happens to open with a bold time.
const MIN_LINES = 2;

const TIMESTAMP = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/;

/** `1:23` → 83, `1:02:03` → 3723; null for anything that isn't a time. */
export function parseTimestamp(text: string): number | null {
  const match = TIMESTAMP.exec(text.trim());
  if (!match) return null;
  const [, h, m, s] = match;
  return (h ? Number(h) * 3600 : 0) + Number(m) * 60 + Number(s);
}

/** Nothing but whitespace comes before `child` within `parent`. */
function hasOnlyBlankBefore(parent: Element, child: Element): boolean {
  for (let node = parent.firstChild; node && node !== child; node = node.nextSibling) {
    if (node.nodeType !== Node.TEXT_NODE || node.textContent?.trim()) return false;
  }
  return true;
}

/** The line's leading `<strong>` time, when the line is a transcript line. */
function lineStamp(p: HTMLElement): { stamp: HTMLElement; start: number } | null {
  // A highlight may wrap the time, so walk down through leading wrappers to it.
  let first: Element | null = p.firstElementChild;
  let parent: Element = p;
  while (first && first.tagName !== 'STRONG' && first.tagName !== 'B') {
    if (!hasOnlyBlankBefore(parent, first)) return null;
    parent = first;
    first = first.firstElementChild;
  }
  if (!first || !hasOnlyBlankBefore(parent, first)) return null;
  const stampText = first.textContent ?? '';
  const start = parseTimestamp(stampText);
  if (start === null) return null;
  // `<strong>1:23</strong> · words` — read through textContent so a highlight
  // wrapping the separator doesn't hide it.
  const rest = (p.textContent ?? '').trimStart().slice(stampText.trim().length);
  if (!/^\s*·/.test(rest)) return null;
  return { stamp: first as HTMLElement, start };
}

/** The transcript's lines under `root`, in order; none if there's no transcript. */
export function transcriptLines(root: ParentNode): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const p of root.querySelectorAll<HTMLElement>('p')) {
    const found = lineStamp(p);
    if (!found) continue;
    // Times only run forward; a line that goes back is something else.
    if (lines.length && found.start < lines[lines.length - 1].start) continue;
    lines.push({ line: p, ...found });
  }
  if (lines.length < MIN_LINES) return [];
  return lines;
}

/** The last line starting at or before `time`; null before the first. */
export function lineAt(lines: TranscriptLine[], time: number): TranscriptLine | null {
  let lo = 0;
  let hi = lines.length - 1;
  let found: TranscriptLine | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= time) {
      found = lines[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export interface PlayerInfo {
  currentTime?: number;
  playerState?: number;
}

// YT.PlayerState values the embed reports.
export const ENDED = 0;
export const PLAYING = 1;

// The embed answers a `listening` message once its player has booted; until then
// the handshake is repeated, as YouTube's own iframe_api does.
const HANDSHAKE_INTERVAL_MS = 250;
const HANDSHAKE_TRIES = 40;

/** The embed's postMessage API: send commands, hear back time and state. */
export class PlayerBridge {
  private origin: string | null = null;
  private queue: Array<[string, unknown[]]> = [];
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    readonly iframe: HTMLIFrameElement,
    private readonly onInfo: (info: PlayerInfo) => void
  ) {
    window.addEventListener('message', this.onMessage);
    iframe.addEventListener('load', this.handshake);
    this.handshake();
  }

  get ready(): boolean {
    return this.origin !== null;
  }

  command(func: string, args: unknown[] = []): void {
    if (this.origin) {
      this.post({ event: 'command', func, args }, this.origin);
    } else {
      // Only the latest of each command matters; replaying every tap would seek
      // through each one in turn.
      this.queue = this.queue.filter(([queued]) => queued !== func);
      this.queue.push([func, args]);
      // A lazy embed below the fold hasn't loaded at all; a command means the
      // reader wants it now.
      if (this.iframe.loading === 'lazy') this.iframe.loading = 'eager';
      this.handshake();
    }
  }

  destroy(): void {
    clearInterval(this.timer);
    window.removeEventListener('message', this.onMessage);
    this.iframe.removeEventListener('load', this.handshake);
  }

  private handshake = (): void => {
    clearInterval(this.timer);
    let tries = 0;
    const knock = () => {
      if (this.origin || ++tries > HANDSHAKE_TRIES) {
        clearInterval(this.timer);
        return;
      }
      // `*` because the frame may still be about:blank (a lazy embed not yet
      // loaded), which an exact origin would refuse with a console error. The
      // message is only a request to be told the player's state; commands go to
      // the origin the player answered from.
      this.post({ event: 'listening' }, '*');
    };
    knock();
    this.timer = setInterval(knock, HANDSHAKE_INTERVAL_MS);
  };

  private post(message: Record<string, unknown>, targetOrigin: string): void {
    this.iframe.contentWindow?.postMessage(
      JSON.stringify({ ...message, id: 1, channel: 'widget' }),
      targetOrigin
    );
  }

  private onMessage = (event: MessageEvent): void => {
    if (event.source !== this.iframe.contentWindow || !PLAYER_ORIGINS.has(event.origin)) return;
    let data: { event?: string; info?: PlayerInfo } | null = null;
    try {
      data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;

    if (!this.origin) {
      this.origin = event.origin;
      clearInterval(this.timer);
      for (const [func, args] of this.queue.splice(0)) this.command(func, args);
    }
    if (data.info && typeof data.info === 'object') this.onInfo(data.info);
  };
}
