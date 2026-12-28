/**
 * One icon and colour per kind of thing, shared by the library's rows and
 * the cards on the canvas, so a kind looks the same in both. `color` is for
 * the icon and its label, `tint` for a soft background behind the icon.
 */

import type { IconName } from '../components/Icon.svelte';

export type KindStyle = { icon: IconName; color: string; tint: string };

export const KIND_STYLE = {
  highlight: { icon: 'highlight', color: '#a86d12', tint: '#fdf1d3' },
  save: { icon: 'skyreader', color: '#4650c4', tint: '#e8eaff' },
  semble: { icon: 'semble', color: '#8a3fc4', tint: '#f4e7ff' },
  bookmark: { icon: 'bookmark', color: '#1f6f8b', tint: '#def0f6' },
  article: { icon: 'article', color: '#357a4c', tint: '#e2f3e7' },
  popfeed: { icon: 'popfeed', color: '#a36500', tint: '#fff0d4' },
  like: { icon: 'heart', color: '#cc3d62', tint: '#ffe5ed' },
  bluesky: { icon: 'bluesky', color: '#0f7ae5', tint: '#e0efff' },
  event: { icon: 'calendar', color: '#0d8585', tint: '#dbf3f1' },
  book: { icon: 'book', color: '#9a4f2c', tint: '#f7e8de' },
  tangled: { icon: 'tangled', color: '#52606d', tint: '#eaedf1' },
  skyboard: { icon: 'skyboard', color: '#5c6b1e', tint: '#eff3da' },
  lichen: { icon: 'lichen', color: '#2f7f6b', tint: '#dcf1ea' },
  link: { icon: 'link', color: '#6f7787', tint: '#f1f2f5' },
} satisfies Record<string, KindStyle>;

export type StyledKind = keyof typeof KIND_STYLE;
