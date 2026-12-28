import { lineAt, transcriptLines, type TranscriptLine } from '../../shared/reader/transcript';

/** A player's address as the video it plays, if it's one on YouTube. */
export function youTubeVideo(address: string): { id: string; start: number } | null {
  const { hostname, pathname, searchParams } = new URL(address);
  const id = pathname.match(/^\/embed\/([\w-]+)/)?.[1];
  if (!/(^|\.)youtube(-nocookie)?\.com$/.test(hostname) || !id || id === 'videoseries') return null;
  return { id, start: parseInt(searchParams.get('start') ?? '') || 0 };
}

interface VideoParams {
  content: HTMLElement;
  /** The line being spoken is now this one. `isWanted`: the reader asked for it. */
  onLine: (line: HTMLElement, previous: HTMLElement | null, isWanted: boolean) => void;
}

/** A YouTube video in the article and its transcript. The app plays it, above the text. */
export function createVideo({ content, onLine }: VideoParams) {
  let lines: TranscriptLine[] = [];
  let video: string | undefined;
  let current: TranscriptLine | null = null;
  let wanted = false;

  /** Finds the transcript of the article just opened. */
  function index() {
    lines = [];
    current = null;
    wanted = false;
    const videos = [...content.querySelectorAll<HTMLElement>('.media[data-video]')];
    if (!videos.length) return;
    const all = transcriptLines(content);
    // The last before it is the one it's of.
    video = videos.findLast(
      (link) =>
        all.length && link.compareDocumentPosition(all[0].line) & Node.DOCUMENT_POSITION_FOLLOWING
    )?.dataset.video;
    if (!video) return;
    lines = all;
    for (const { stamp } of lines) {
      stamp.classList.add('time');
      stamp.setAttribute('role', 'button');
      stamp.setAttribute('aria-label', `Play from ${stamp.textContent!.trim()}`);
    }
  }

  /** What a tap asks to have played. */
  function tapped(target: Element): { id: string; start: number } | null {
    const link = target.closest<HTMLElement>('.media[data-video]');
    wanted = false;
    if (link) return { id: link.dataset.video!, start: Number(link.dataset.start) };
    const stamp = target.closest('.time');
    const line = lines.find((line) => line.stamp === stamp);
    if (!line) return null;
    wanted = true;
    return { id: video!, start: line.start };
  }

  /** Null once it's no longer playing. */
  function at(playing: string | null, seconds: number) {
    const line = playing === video ? lineAt(lines, seconds) : null;
    if (line === current && !(line && wanted)) return;
    const previous = current;
    previous?.line.classList.remove('spoken');
    line?.line.classList.add('spoken');
    current = line;
    if (line) onLine(line.line, previous?.line ?? null, wanted);
    wanted = false;
  }

  return { index, tapped, at };
}
