import DOMPurify from 'dompurify';
import { sanitizeArticle } from '../../shared/reader/sanitize';
import { MARGINALIA_ATTR } from '../../shared/reader/textSelector';
import { markFootnotes } from './footnotes';
import type { ReaderCommand } from './messages';
import { youTubeVideo } from './video';

type Open = Extract<ReaderCommand, { type: 'open' }>;

/** A link in place of a player: the page loads nothing but pictures. */
function mediaLink(media: Element): HTMLElement | null {
  const src = media.getAttribute('src') ?? media.querySelector('source')?.getAttribute('src');
  if (!src || !/^https?:/.test(src)) return null;
  const link = document.createElement('a');
  link.className = 'media';
  const video = media.matches('iframe') ? youTubeVideo(src) : null;
  link.href = video ? `https://youtu.be/${video.id}` : src;
  if (video) {
    // The app plays it.
    link.dataset.video = video.id;
    link.dataset.start = String(video.start);
    link.setAttribute('role', 'button');
  }
  link.dataset.label = media.matches('audio') ? '▶ Listen' : '▶ Watch the video';
  link.setAttribute('aria-label', link.dataset.label.slice(2));
  return link;
}

function titleBlock({ title, byline }: Open): HTMLElement | null {
  if (!title) return null;
  const block = document.createElement('div');
  block.className = 'title-block';
  // Not the article's own text, so no highlight or place counts it.
  block.setAttribute(MARGINALIA_ATTR, '');
  const heading = document.createElement('div');
  heading.setAttribute('role', 'heading');
  heading.setAttribute('aria-level', '1');
  heading.textContent = title;
  block.append(heading);
  if (byline) {
    const line = document.createElement('div');
    line.className = 'byline';
    line.textContent = byline;
    block.append(line);
  }
  return block;
}

/** Has the app bring each picture, by one address: it fetches them ahead by the same one. */
function fromApp(content: DocumentFragment, pictures: string) {
  for (const img of content.querySelectorAll('img')) {
    const path = img.dataset.epubSrc;
    const sources = img.closest('picture')?.querySelectorAll('source') ?? [];
    // The first is what Skyreader keeps a copy of. A `src` can be a lazy page's placeholder.
    const url = [img.getAttribute('src'), ...[img, ...sources].map((from) => first(from.srcset))]
      .map((address) => address?.trim() ?? '')
      .find((address) => /^https?:/i.test(address));
    if (path) img.src = `${pictures}?path=${encodeURIComponent(path)}`;
    else if (url) img.src = `${pictures}?url=${encodeURIComponent(url)}`;
    img.removeAttribute('srcset');
    for (const source of sources) source.remove();
  }
}

/** A `srcset`'s first address, which runs to its first space: it may hold commas itself. */
const first = (srcset: string) => srcset.trim().split(/\s+/)[0].replace(/,$/, '');

/** The article, cleaned as the web app cleans it, so its words and paragraphs are the same. */
export function article(command: Open): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = sanitizeArticle(DOMPurify, command.html, command.url);
  const { content } = template;
  markFootnotes(content);
  // The page's own styles go by class, and none of them are the article's to use.
  for (const element of content.querySelectorAll('[class]')) element.removeAttribute('class');
  for (const element of content.querySelectorAll('#viewport, #content'))
    element.removeAttribute('id');
  for (const media of content.querySelectorAll('iframe, video, audio')) {
    const link = mediaLink(media);
    if (link) media.replaceWith(link);
    else media.remove();
  }
  if (command.pictures) fromApp(content, command.pictures);
  const title = titleBlock(command);
  if (title) content.prepend(title);
  return content;
}
