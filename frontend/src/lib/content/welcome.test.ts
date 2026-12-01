import { describe, expect, it } from 'vitest';
import { WELCOME_FEEDBACK_URL, welcomeArticle, welcomeFromMarkdown } from './welcome';

describe('the welcome tour', () => {
  const article = welcomeArticle();
  const content = article.content ?? '';

  it('is the docs page, without its frontmatter or editor notes', () => {
    expect(article.title).toBe('Welcome to Skyreader');
    expect(content).not.toContain('---');
    expect(content).not.toContain('<!--');
    expect(content).not.toContain('description:');
    expect(content.startsWith('<p>')).toBe(true);
    expect(content).toContain('<h2>');
    expect(article.wordCount).toBeGreaterThan(200);
  });

  // The reader sends this one link straight to the in-app board, so the page must
  // link it exactly as the app names it.
  it('links Feedback at the url the reader sends to the board', () => {
    expect(content).toContain(`<a href="${WELCOME_FEEDBACK_URL}">Feedback</a>`);
  });

  it('unquotes a quoted title', () => {
    expect(welcomeFromMarkdown("---\ntitle: 'Welcome: a tour'\n---\nHi").title).toBe(
      'Welcome: a tour'
    );
  });

  it('reads a page with no frontmatter as all body', () => {
    expect(welcomeFromMarkdown('Hello <!-- note --> there')).toEqual({
      title: 'Welcome to Skyreader',
      html: '<p>Hello  there</p>',
    });
  });
});
