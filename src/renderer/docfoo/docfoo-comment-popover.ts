const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const item = document.createElement(tag); item.className = cls; item.textContent = text; return item;
};

const actionPaths = {
  edit: 'm15 5 4 4M4 20l4-1L20 7l-4-4L4 15Z',
  delete: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  attach: 'm21 11-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8-8',
  close: 'm6 6 12 12M18 6 6 18',
};
export function docfooPopupAction(kind: keyof typeof actionPaths, label: string): HTMLButtonElement {
  const button = node('button', 'head-icon docfoo-popup-action'); button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
  button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${actionPaths[kind]}"/></svg>`;
  return button;
}

export class DocfooCommentPopover {
  readonly element = node('section', 'docfoo-study-popover');
  readonly heading = node('h3');
  readonly selector = node('select', 'input docfoo-comment-picker');
  readonly actions = node('div', 'docfoo-popup-actions');
  readonly body = node('div', 'docfoo-comment-popup-body');
  readonly footer = node('div', 'docfoo-popup-footer');
  private anchor?: () => DOMRect | undefined;
  private returnFocus?: HTMLElement;
  private observer: ResizeObserver;
  private outside = (event: PointerEvent) => {
    if (!this.element.hidden && event.target instanceof Node && !this.element.contains(event.target)
      && !(event.target instanceof Element && event.target.closest('.docfoo-highlight-marker,.docfoo-note-marker,#docfoo-comments-list,#docfoo-notes-list,.docfoo-selection-actions,.docfoo-note-image-viewer')))
      this.close(false);
  };
  private key = (event: KeyboardEvent) => {
    if (this.element.hidden || document.getElementById('app-confirmation')) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation();
      if (this.options.escape?.()) return;
      const cancel = this.body.querySelector<HTMLButtonElement>('[data-comment-action=cancel-delete],[data-note-action=cancel-delete],[data-note-action=keep-editing]');
      if (cancel) { if (!cancel.disabled) cancel.click(); } else this.close();
    }
  };
  private scroll = (event: Event) => { if (!(event.target instanceof Node) || !this.element.contains(event.target)) this.position(); };
  private resize = () => this.position();
  constructor(private closed: () => void, private options: { kind?: 'note'; beforeClose?: () => boolean; escape?: () => boolean } = {}) {
    const kind = options.kind ?? 'comment';
    const header = node('div', 'docfoo-comment-popup-header'), close = docfooPopupAction('close', kind === 'note' ? 'Close personal note popup' : 'Close study comment popup');
    this.element.classList.toggle('docfoo-note-popover', kind === 'note');
    this.element.id = `docfoo-${kind}-popup-${crypto.randomUUID()}`; this.heading.id = `${this.element.id}-title`;
    this.element.setAttribute('role', 'dialog'); this.element.setAttribute('aria-label', kind === 'note' ? 'Personal note' : 'Study comment'); this.element.setAttribute('aria-labelledby', this.heading.id);
    this.element.tabIndex = -1; this.element.hidden = true;
    close.type = 'button'; if (kind === 'note') close.dataset.noteAction = 'close'; else close.dataset.commentAction = 'close';
    close.onclick = () => this.close();
    header.append(this.heading, this.actions, close);
    this.selector.setAttribute('aria-label', kind === 'note' ? 'Notes on this highlighted passage' : 'Questions on this highlighted passage'); this.selector.hidden = true;
    this.footer.hidden = true;
    this.element.append(header, this.selector, this.body, this.footer); document.body.append(this.element);
    document.addEventListener('pointerdown', this.outside, true); document.addEventListener('keydown', this.key, true);
    document.addEventListener('scroll', this.scroll, true); window.addEventListener('resize', this.resize);
    this.observer = new ResizeObserver(() => this.position()); this.observer.observe(this.element);
  }
  get isOpen(): boolean { return !this.element.hidden; }
  open(anchor: () => DOMRect | undefined, returnFocus?: HTMLElement, focus = true): void {
    this.anchor = anchor; this.returnFocus = returnFocus; this.element.hidden = false; this.position();
    if (focus && this.isOpen) this.element.focus({ preventScroll: true });
  }
  position(): void {
    if (!this.isOpen) return;
    const rect = this.anchor?.();
    if (!rect) { this.close(false); return; }
    const margin = 12, width = Math.min(540, window.innerWidth - margin * 2);
    const below = window.innerHeight - rect.bottom - margin - 8, above = rect.top - margin - 8;
    const maxHeight = Math.min(580, window.innerHeight - margin * 2, Math.max(180, below, above));
    this.element.style.width = `${width}px`; this.element.style.maxHeight = `${maxHeight}px`;
    const height = Math.min(this.element.scrollHeight, maxHeight);
    this.element.style.left = `${Math.max(margin, Math.min(window.innerWidth - width - margin, rect.left))}px`;
    this.element.style.top = `${Math.max(margin, Math.min(window.innerHeight - height - margin, below >= height || below >= above ? rect.bottom + 8 : rect.top - height - 8))}px`;
  }
  close(focus = true): boolean {
    if (!this.isOpen) return true;
    if (this.options.beforeClose && !this.options.beforeClose()) return false;
    this.element.hidden = true; this.actions.replaceChildren(); this.actions.hidden = false; this.footer.hidden = true; this.footer.replaceChildren(); this.closed();
    if (focus && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
    return true;
  }
  dispose(): void {
    this.observer.disconnect(); document.removeEventListener('pointerdown', this.outside, true); document.removeEventListener('keydown', this.key, true);
    document.removeEventListener('scroll', this.scroll, true); window.removeEventListener('resize', this.resize); this.element.remove();
  }
}
