/**
 * Note editors on the page, by their element, so one moved in the page can be
 * focused again with its cursor where it was. Kept apart from the editor
 * itself, which loads only when a note is first edited.
 */

export const editorViews = new WeakMap<Element, { focus(): void }>();

/** Focus the note editor inside `el`, keeping its cursor where it was. */
export function refocus(el: Element | null | undefined) {
  const dom = el?.matches('.ProseMirror') ? el : el?.querySelector('.ProseMirror');
  if (dom) editorViews.get(dom)?.focus();
}
