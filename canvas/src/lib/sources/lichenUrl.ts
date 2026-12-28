/** Addresses on lichen.wiki. Apart from lichenMarkdown.ts, which is loaded only when a note is read. */

export const LICHEN_WEB = 'https://lichen.wiki';

const segment = (s: string) => encodeURIComponent(s).replace(/%3A/gi, ':');

export function wikiUrl(owner: string, wikiSlug: string): string {
  return `${LICHEN_WEB}/@${segment(owner)}/${segment(wikiSlug)}`;
}
export function noteUrl(owner: string, wikiSlug: string, slug: string): string {
  return `${wikiUrl(owner, wikiSlug)}/${segment(slug)}`;
}
