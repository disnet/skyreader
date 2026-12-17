/**
 * A record of a kind epsilon has no card for: a best guess at its title and
 * text from the field names most lexicons use, so it reads as more than JSON.
 */

const TITLE_FIELDS = ['title', 'name', 'displayName', 'subject', 'label'];
const TEXT_FIELDS = ['text', 'description', 'body', 'summary', 'content', 'note', 'comment'];

export interface RecordGlance {
  title?: string;
  text?: string;
  url?: string;
}

const str = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export function recordGlance(value: Record<string, unknown>): RecordGlance {
  const out: RecordGlance = {};
  for (const k of TITLE_FIELDS) if ((out.title = str(value[k], 200))) break;
  for (const k of TEXT_FIELDS) if ((out.text = str(value[k], 1000))) break;
  for (const k of ['url', 'uri', 'href', 'link']) {
    const v = str(value[k], 2048);
    if (v && /^https?:\/\//i.test(v)) {
      out.url = v;
      break;
    }
  }
  return out;
}

/** A record's page on pdsls.dev, the general atproto record browser. */
export function recordBrowserUrl(uri: string): string {
  return `https://pdsls.dev/${uri}`;
}
