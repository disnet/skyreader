// Strip tags and decode entities to plain text. DOMParser handles numeric
// entities (e.g. `&#8220;`) that a naive tag-strip would leave visible.
export function htmlToText(html: string): string {
  if (!html) return '';
  // Keep block boundaries from gluing words together (textContent has no
  // separators), then let DOMParser decode entities (incl. numeric like
  // `&#8220;`) that a bare tag-strip would leave visible.
  const spaced = html.replace(
    /<\/?(p|div|h[1-6]|li|ul|ol|blockquote|section|article|header|footer|tr|br)\b[^>]*>/gi,
    '$& '
  );
  try {
    const doc = new DOMParser().parseFromString(spaced, 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  } catch {
    return spaced
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
