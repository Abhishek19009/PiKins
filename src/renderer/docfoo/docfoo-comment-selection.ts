import { docfooTextAnchor, type DocfooTextAnchor } from '../../shared/docfoo/docfoo-comments.js';

interface TextSpan { node: Text | HTMLElement; start: number; end: number; block: HTMLElement; equation: boolean; }
export interface DocfooTextSnapshot { text: string; spans: TextSpan[]; }
const excluded = 'figure,button,input,.docfoo-comment-card,.docfoo-comment-editor';
const equations = '.docfoo-math,.docfoo-math-block';

export function docfooDocumentText(root: HTMLElement): DocfooTextSnapshot {
  const spans: TextSpan[] = []; let text = '';
  for (const block of root.querySelectorAll<HTMLElement>(':scope > .docfoo-source-block')) {
    if (text) text += '\n\n';
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, { acceptNode: item => {
      const element = item instanceof Element ? item : item.parentElement;
      if (element?.closest(excluded)) return NodeFilter.FILTER_REJECT;
      if (item instanceof HTMLElement && item.matches(equations)) return NodeFilter.FILTER_ACCEPT;
      if (element?.closest(equations)) return NodeFilter.FILTER_REJECT;
      return item instanceof Text ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    } });
    while (walker.nextNode()) {
      const item = walker.currentNode as Text | HTMLElement, equation = item instanceof HTMLElement;
      const value = item instanceof Text ? item.data : item.matches('.docfoo-math-block') ? `\\[${item.dataset.docfooEquation ?? ''}\\]` : `\\(${item.dataset.docfooEquation ?? ''}\\)`;
      if (!value) continue;
      const start = text.length; text += value;
      spans.push({ node: item, start, end: text.length, block, equation });
    }
  }
  return { text, spans };
}
export function selectedDocfooText(root: HTMLElement, snapshot: DocfooTextSnapshot, revision: string): DocfooTextAnchor | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  if (range.startContainer.parentElement?.closest(excluded) || range.endContainer.parentElement?.closest(excluded)) return;
  if ([...root.querySelectorAll('figure')].some(figure => !figure.closest('.docfoo-comment-card,.docfoo-comment-editor') && range.intersectsNode(figure))) throw new Error('Select text or equations without including a figure.');
  let start: number | undefined, end: number | undefined;
  for (const span of snapshot.spans) {
    if (!range.intersectsNode(span.node)) continue;
    const from = span.node instanceof Text && span.node === range.startContainer ? range.startOffset : 0;
    const through = span.node instanceof Text && span.node === range.endContainer ? range.endOffset : span.end - span.start;
    if (through <= from) continue;
    start ??= span.start + from; end = span.start + through;
  }
  if (start === undefined || end === undefined) return;
  const quote = snapshot.text.slice(start, end);
  start += quote.length - quote.trimStart().length; end -= quote.length - quote.trimEnd().length;
  return docfooTextAnchor(snapshot.text, start, end, revision);
}
export function docfooAnchorRange(snapshot: DocfooTextSnapshot, anchor: { start: number; end: number }): { ranges: Range[]; block: HTMLElement; equations: HTMLElement[] } | undefined {
  const spans = snapshot.spans.filter(span => span.start < anchor.end && span.end > anchor.start);
  const last = spans.at(-1); if (!last) return;
  const ranges = spans.map(span => {
    const range = document.createRange();
    if (span.node instanceof Text) {
      range.setStart(span.node, Math.max(0, anchor.start - span.start)); range.setEnd(span.node, Math.min(span.node.length, anchor.end - span.start));
    } else range.selectNode(span.node);
    return range;
  });
  return { ranges, block: last.block, equations: spans.filter(span => span.equation).map(span => span.node as HTMLElement) };
}
