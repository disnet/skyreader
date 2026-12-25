import { articleTextWalker } from './textSelector';

/** Wrap only the text nodes intersecting a range, preserving the article's element tree. */
export function wrapTextRange(
  range: Range,
  container: HTMLElement,
  createMark: () => HTMLElement
): HTMLElement[] {
  // Only the part of the article the range is in, which for most is one paragraph.
  const within = range.commonAncestorContainer;
  const walker = articleTextWalker(container.contains(within) ? within : container);
  const nodes: Text[] = [];
  // A walker never visits its own root.
  let node = within.nodeType === Node.TEXT_NODE ? within : walker.nextNode();
  while (node) {
    if (range.intersectsNode(node)) nodes.push(node as Text);
    node = walker.nextNode();
  }

  const marks: HTMLElement[] = [];
  for (const textNode of nodes) {
    const part = document.createRange();
    part.setStart(textNode, textNode === range.startContainer ? range.startOffset : 0);
    part.setEnd(
      textNode,
      textNode === range.endContainer ? range.endOffset : (textNode.textContent?.length ?? 0)
    );
    if (!part.toString()) continue;
    const mark = createMark();
    try {
      part.surroundContents(mark);
      marks.push(mark);
    } catch {
      // Decorations are best-effort; never mutate broader article structure.
    }
  }
  return marks;
}
