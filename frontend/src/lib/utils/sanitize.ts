import DOMPurify from 'dompurify';
import { sanitizeArticle } from '../../../../shared/reader/sanitize';
import { countWork } from './workCounters';

export { allowedIframeSrc, safeHref, safeSanitizerBase } from '../../../../shared/reader/sanitize';

export function sanitizeHtml(html: string, baseUrl?: string): string {
  if (!html) return '';
  countWork('sanitize');
  return sanitizeArticle(DOMPurify, html, baseUrl);
}
