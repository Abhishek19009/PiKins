import type { DocfooCollectionView, DocfooData, DocfooDocument, DocfooQuery, DocfooResult } from '../../shared/docfoo/docfoo.js';
import { DOCFOO_COMMENT_QUESTION_LIMIT, docfooCommentContext, docfooCommentIndicator, nearestDocfooGraph, resolveDocfooAnchor, type DocfooComment, type DocfooCommentIndicator, type DocfooCommentsState, type DocfooStudyDocument, type DocfooTextAnchor } from '../../shared/docfoo/docfoo-comments.js';
import { docfooDocumentText, selectedDocfooText, docfooAnchorRange, type DocfooTextSnapshot } from './docfoo-comment-selection.js';
import { DocfooCommentPopover, docfooPopupAction } from './docfoo-comment-popover.js';
import { DocfooNotesUI } from './docfoo-notes.js';
import { docfooStudyStatus } from '../../shared/docfoo/docfoo-ux.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const item = document.createElement(tag); item.className = cls; item.textContent = text; return item;
};
const busy = (comment: DocfooComment) => comment.status === 'queued' || comment.status === 'running';
const labels: Record<DocfooCommentIndicator, string> = { draft: 'Not sent', queued: 'Queued', responding: 'DocFoo is responding…', unread: 'New reply', viewed: 'Reply viewed', failed: 'Failed · send to retry', cancelled: 'Stopped · send to retry', interrupted: 'Interrupted · send to retry' };
const priorities: DocfooCommentIndicator[] = ['responding', 'queued', 'unread', 'failed', 'draft', 'interrupted', 'cancelled', 'viewed'];
const replyGlyph = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3.5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4.5 3v-3H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z"/><path d="m6.5 8.5 2.2 2.2 4.8-4.5"/></svg>';
const commentGlyph = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3.5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4.5 3v-3H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z"/><path d="M6 7h8M6 10h5"/></svg>';
type Location = NonNullable<ReturnType<typeof docfooAnchorRange>> & { start: number; end: number };
interface Marker { button: HTMLButtonElement; ids: string[]; location: Location; }

export class DocfooCommentsUI {
  private disposed = false;
  private document?: DocfooStudyDocument;
  private queries = new Map<string, DocfooQuery>();
  private readonly snapshot: DocfooTextSnapshot;
  private locations = new Map<string, Location>();
  private markers = new Map<number, Marker>();
  private markerLayer = node('div', 'docfoo-highlight-markers');
  private geometryFrame = 0;
  private resizeObserver: ResizeObserver;
  private selected?: DocfooTextAnchor;
  private editor?: HTMLElement;
  private editorAnchor?: DocfooTextAnchor;
  private working = false;
  private concurrency: 1 | 3 = 1;
  private collections: DocfooCollectionView[] = [];
  private collectionsLoading = true;
  private collection = node('select', 'input');
  private collectionSignature = '';
  private mode?: 'list' | 'thread' | 'edit' | 'annotations';
  private activeId?: string;
  private relatedIds: string[] = [];
  private popupSignature = '';
  private readRequests = new Set<string>();
  private popover: DocfooCommentPopover;
  private notes: DocfooNotesUI;
  private list = node('button', 'secondary', 'Comments (0)');
  private sendButton = node('button', 'primary', 'Send comments');
  private stop = node('button', 'secondary', 'Stop comments');
  private floating = node('button', 'primary docfoo-selection-comment', 'Add comment');
  private selectionActions = node('div', 'docfoo-selection-actions');
  private status = node('span', 'docfoo-study-status', 'Loading study tools…');
  private info = node('details', 'docfoo-study-info');
  private infoSummary = node('summary');
  private context = node('p', 'docfoo-study-context');
  private infoOutside = (event: PointerEvent) => { if (this.info.open && event.target instanceof Node && !this.info.contains(event.target)) this.info.open = false; };
  private infoKey = (event: KeyboardEvent) => {
    if (!this.info.open || event.key !== 'Escape' || document.querySelector('#app-confirmation,.docfoo-study-popover:not([hidden]),.docfoo-note-image-viewer')) return;
    event.preventDefault(); event.stopImmediatePropagation(); this.info.open = false; this.infoSummary.focus({ preventScroll: true });
  };
  private error = node('p', 'docfoo-error docfoo-study-error');
  private selectionListener = () => this.selectionChanged();
  private readerClick = (event: MouseEvent) => {
    if (this.editor || this.notes.isEditing || event.target instanceof Element && event.target.closest('a,button,input,textarea') || !window.getSelection()?.isCollapsed) return;
    const ids = this.hit(event.clientX, event.clientY), notes = this.notes.hit(event.clientX, event.clientY);
    if (ids.length || notes.length) {
      event.preventDefault();
      if (ids.length && notes.length) this.openAnnotations(ids, notes);
      else if (notes.length) this.notes.openThread(notes[0]!, notes);
      else this.openThread(ids[0]!, ids);
    }
  };
  private readerMove = (event: PointerEvent) => {
    if (event.buttons || this.editor || this.notes.isEditing) return;
    this.options.reader.classList.toggle('docfoo-over-highlight', this.hit(event.clientX, event.clientY).length > 0 || this.notes.hit(event.clientX, event.clientY).length > 0);
  };
  private hideFloating = () => { this.selectionActions.hidden = this.floating.hidden = true; if (this.notes) this.notes.selectionButton.hidden = true; };
  private readerScroll = () => { this.hideFloating(); this.queueGeometry(); if (this.selected) requestAnimationFrame(() => this.selectionChanged()); };
  private resizeListener = () => { this.hideFloating(); this.queueGeometry(); };
  constructor(private options: {
    toolbar: HTMLElement; rendered: HTMLElement; reader: HTMLElement; source: DocfooDocument;
    send: (action: string, payload?: unknown) => Promise<unknown>;
    answer: (queryId: string, result: DocfooResult, scope: string) => HTMLElement;
  }) {
    this.snapshot = docfooDocumentText(options.rendered);
    this.popover = new DocfooCommentPopover(() => {
      this.mode = undefined; this.activeId = undefined; this.relatedIds = []; this.editor = undefined; this.editorAnchor = undefined; this.selected = undefined; this.popupSignature = '';
      this.paint(); this.controls();
    });
    this.popover.selector.onchange = () => this.openThread(this.popover.selector.value, this.relatedIds, false);
    this.list.id = 'docfoo-comments-list'; this.sendButton.id = 'docfoo-send-comments'; this.stop.id = 'docfoo-stop-comments';
    for (const button of [this.list, this.sendButton, this.stop, this.floating]) button.type = 'button';
    this.list.setAttribute('aria-haspopup', 'dialog'); this.list.setAttribute('aria-controls', this.popover.element.id);
    this.status.setAttribute('role', 'status'); this.status.setAttribute('aria-live', 'polite'); this.error.setAttribute('role', 'alert');
    this.info.id = 'docfoo-study-info'; this.infoSummary.title = 'Document study information'; this.infoSummary.setAttribute('aria-label', this.infoSummary.title); this.infoSummary.setAttribute('aria-controls', 'docfoo-study-info-content');
    this.infoSummary.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg>';
    const infoBody = node('div', 'docfoo-study-info-content'); infoBody.id = 'docfoo-study-info-content'; infoBody.tabIndex = 0; infoBody.setAttribute('role', 'region'); infoBody.setAttribute('aria-label', 'Document study information and help');
    infoBody.append(this.context, node('p', '', 'Select text to add a comment or personal note. Click a highlight to open its comments or notes. O toggles the outline; F toggles window-fill. Ctrl + mouse wheel changes text size without resizing figures.'));
    this.info.append(this.infoSummary, infoBody);
    this.collection.id = 'docfoo-study-collection'; this.collection.setAttribute('aria-label', 'Graph for document study queries');
    this.collection.title = 'Used only for this document’s study comments; normal chat is unchanged.';
    this.collection.onchange = () => void this.perform('docfoo:comments-scope', { scope: this.collection.value === 'auto' ? null : JSON.parse(this.collection.value) });
    const field = node('label', 'docfoo-study-collection'); field.append(node('span', '', 'Query graph'), this.collection);
    this.notes = new DocfooNotesUI({ reader: options.reader, rendered: options.rendered, source: options.source, snapshot: this.snapshot, send: options.send,
      beforeOpen: () => { if (this.editor || this.working) return false; this.selected = undefined; this.popover.close(false); this.hideFloating(); return true; },
      blocked: () => !!this.editor || this.working,
      changed: () => { if (!this.disposed) { this.paint(); this.controls(); } },
      geometry: () => this.queueGeometry(), commentAt: start => [...this.locations.values()].some(location => location.start === start),
    });
    const annotations = node('div', 'docfoo-study-annotation-group'); annotations.setAttribute('role', 'group'); annotations.setAttribute('aria-label', 'Document annotations'); annotations.append(this.list, this.notes.toolbar);
    const sending = node('div', 'docfoo-study-send-controls'); sending.append(this.sendButton, this.info, this.stop);
    const controls = node('div', 'docfoo-study-controls'); controls.append(field, annotations, this.status, sending);
    const summary = node('div', 'docfoo-study-summary'); summary.append(this.error, this.notes.error); options.toolbar.append(controls, summary);
    this.selectionActions.setAttribute('role', 'group'); this.selectionActions.setAttribute('aria-label', 'Annotate selected text'); this.selectionActions.append(this.floating, this.notes.selectionButton);
    this.hideFloating(); document.body.append(this.selectionActions); options.reader.append(this.markerLayer);
    this.floating.onmousedown = event => event.preventDefault();
    this.floating.onclick = () => { if (this.selected) this.edit(this.selected); };
    this.list.onclick = () => this.mode === 'list' && this.popover.isOpen ? this.popover.close() : this.openList();
    this.sendButton.onclick = () => void this.perform('docfoo:comments-send'); this.stop.onclick = () => void this.perform('docfoo:comments-stop');
    document.addEventListener('selectionchange', this.selectionListener); document.addEventListener('visibilitychange', this.resizeListener); options.reader.addEventListener('scroll', this.readerScroll);
    document.addEventListener('pointerdown', this.infoOutside, true); document.addEventListener('keydown', this.infoKey, true);
    options.reader.addEventListener('click', this.readerClick); options.reader.addEventListener('pointermove', this.readerMove); window.addEventListener('resize', this.resizeListener);
    this.resizeObserver = new ResizeObserver(() => this.queueGeometry()); this.resizeObserver.observe(options.rendered); this.resizeObserver.observe(options.reader);
    this.controls(); void this.perform('docfoo:comments').then(() => this.loadCollections());
  }
  setFontSize(value: number): void {
    this.popover.element.style.setProperty('--docfoo-source-font', `${value}px`);
    this.notes.setFontSize(value); this.popover.position();
  }
  private async loadCollections(): Promise<void> {
    try {
      const state = await this.options.send('docfoo:comments-collections', { documentId: this.options.source.studyId });
      if (!this.disposed) this.apply(state as DocfooCommentsState);
    } catch (error) { if (!this.disposed) this.error.textContent = error instanceof Error ? error.message : String(error); }
    finally { this.collectionsLoading = false; if (!this.disposed) this.controls(); }
  }
  refresh(data: DocfooData, concurrency: 1 | 3 = 1, collections?: DocfooCollectionView[]): void {
    const document = data.studyDocuments?.find(item => item.id === this.options.source.studyId);
    if (document) { const ids = new Set(document.comments.map(comment => comment.queryId)); this.apply({ document, queries: data.queries.filter(query => ids.has(query.id)), concurrency, collections: data.library === document.library && collections ? collections.filter(item => item.searchable) : this.collections }); }
  }
  private apply(state: DocfooCommentsState): void {
    if (this.disposed) return;
    this.document = state.document; this.concurrency = state.concurrency; this.collections = state.collections; this.queries = new Map(state.queries.map(query => [query.id, query]));
    this.paint(); this.renderPopup(); this.controls();
  }
  private async perform(action: string, payload?: object): Promise<boolean> {
    this.working = true; this.error.textContent = ''; this.controls();
    try {
      const result = await this.options.send(action, { documentId: this.options.source.studyId, ...payload });
      if (!this.disposed && result && typeof result === 'object' && 'document' in result) this.apply(result as DocfooCommentsState);
      return true;
    } catch (error) { if (!this.disposed) this.error.textContent = error instanceof Error ? error.message : String(error); return false; }
    finally { this.working = false; if (!this.disposed) this.controls(); }
  }
  private controls(): void {
    const comments = this.document?.comments ?? [], sending = comments.some(busy), pending = comments.filter(comment => comment.status !== 'done' && !busy(comment)).length, editing = !!this.editor || this.notes.isEditing;
    this.notes.select(this.selected);
    this.floating.disabled = !this.document || !this.selected || editing || this.working;
    this.floating.title = 'Add a comment to the selected text';
    this.list.disabled = !comments.length || editing || this.working; this.list.textContent = `Comments (${comments.length})`;
    this.list.setAttribute('aria-expanded', String(this.mode === 'list' && this.popover.isOpen));
    this.sendButton.disabled = !this.document || sending || !pending || editing || this.working;
    this.sendButton.textContent = pending ? `Send comments (${pending})` : 'Send comments'; this.stop.hidden = !sending; this.stop.disabled = this.working;
    const active = comments.find(comment => comment.id === this.activeId);
    for (const button of this.popover.element.querySelectorAll<HTMLButtonElement>('[data-comment-action=edit],[data-comment-action=delete]')) button.disabled = !active || busy(active) || this.working || !!this.editor;
    this.collection.disabled = !this.document || this.collectionsLoading || sending || this.working || editing;
    let warning: string | undefined;
    if (this.document) {
      const selected = this.document.selectedScope, nearest = nearestDocfooGraph(this.document.file, this.collections.filter(item => item.searchable && !item.needsPreparation).map(item => item.scope));
      const name = (scope: string) => this.collections.find(item => item.scope === scope)?.name ?? (scope || 'All documents');
      const signature = JSON.stringify([this.collections, selected, nearest, this.collectionsLoading]);
      if (signature !== this.collectionSignature) {
        this.collectionSignature = signature;
        this.collection.replaceChildren(new Option(`Automatic · ${nearest === null ? this.collectionsLoading ? 'loading…' : 'no prepared parent' : name(nearest)}`, 'auto'));
        for (const item of this.collections) {
          const option = new Option(`${item.name}${item.needsPreparation ? ' · needs preparation' : ''}`, JSON.stringify(item.scope));
          option.disabled = !item.searchable || item.needsPreparation; this.collection.add(option);
        }
        if (selected !== undefined && !this.collections.some(item => item.scope === selected)) {
          const option = new Option(`${name(selected)} · unavailable`, JSON.stringify(selected)); option.disabled = true; this.collection.add(option);
        }
      }
      this.collection.value = selected === undefined ? 'auto' : JSON.stringify(selected);
      const graph = selected === undefined ? nearest === null ? 'No prepared parent graph' : `Automatic graph: ${name(nearest)}` : `Selected graph: ${name(selected)}`;
      const effective = sending ? this.document.concurrency ?? this.concurrency : this.concurrency;
      const mode = effective === 3 ? 'Up to 3 queries at once' : this.concurrency === 3 ? 'Sequential compatibility check for this batch' : 'Sequential queries (update managed DocFoo for 3 at once)';
      const context = `${graph} · ${mode}`; if (this.context.textContent !== context) this.context.textContent = context;
      if (!this.collectionsLoading) {
        const chosen = selected === undefined ? undefined : this.collections.find(item => item.scope === selected);
        if (selected === undefined && nearest === null) warning = 'No prepared parent graph';
        else if (selected !== undefined && (!chosen?.searchable || chosen.needsPreparation)) warning = chosen?.needsPreparation ? 'Selected graph needs preparation' : 'Selected graph unavailable';
      }
    }
    const status = docfooStudyStatus({ loading: !this.document || this.collectionsLoading, working: this.working, running: comments.filter(comment => comment.status === 'running').length,
      queued: comments.filter(comment => comment.status === 'queued').length, failed: comments.filter(comment => comment.status === 'failed').length, warning });
    this.status.hidden = !status.text; this.status.dataset.kind = status.kind;
    if (this.status.textContent !== status.text) this.status.textContent = status.text;
  }
  private visibleRect(location: Location): DOMRect | undefined {
    const reader = this.options.reader.getBoundingClientRect();
    return location.ranges.flatMap(range => [...range.getClientRects()]).find(rect => rect.width && rect.height && rect.bottom >= reader.top && rect.top <= reader.bottom);
  }
  private anchor(id?: string): DOMRect | undefined { return id && this.locations.has(id) ? this.visibleRect(this.locations.get(id)!) : this.list.getBoundingClientRect(); }
  private queueGeometry(): void {
    if (this.disposed) return;
    if (document.hidden) { this.positionMarkers(); this.popover.position(); return; }
    if (this.geometryFrame) return;
    this.geometryFrame = requestAnimationFrame(() => { this.geometryFrame = 0; if (!this.disposed) { this.positionMarkers(); this.popover.position(); } });
  }
  private positionMarkers(): void {
    const reader = this.options.reader.getBoundingClientRect();
    for (const marker of this.markers.values()) {
      let rect: DOMRect | undefined;
      for (const range of marker.location.ranges) { rect = [...range.getClientRects()].find(item => item.width > 0 && item.height > 0); if (rect) break; }
      marker.button.hidden = !rect || rect.bottom < reader.top || rect.top > reader.bottom || rect.right < reader.left || rect.left > reader.right;
      if (rect) { marker.button.style.left = `${Math.max(reader.left + 1, rect.left - 7)}px`; marker.button.style.top = `${Math.max(reader.top + 1, rect.top - 9)}px`; }
    }
    this.notes.position();
  }
  private hit(x: number, y: number): string[] {
    const caret = document.caretRangeFromPoint(x, y);
    return [...this.locations].filter(([, location]) => location.ranges.some(range => (!caret || range.isPointInRange(caret.startContainer, caret.startOffset))
      && [...range.getClientRects()].some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom))).map(([id]) => id);
  }
  private paint(): void {
    if (this.disposed || !this.document) return;
    this.locations.clear(); const ranges: Range[] = [], equations = new Set<HTMLElement>(), groups = new Map<number, { comments: DocfooComment[]; location: Location }>();
    for (const comment of this.document.comments) {
      const resolved = resolveDocfooAnchor(this.snapshot.text, this.options.source.revision!, comment.anchor), range = resolved ? docfooAnchorRange(this.snapshot, resolved) : undefined;
      if (!resolved || !range) continue;
      const location = { ...range, ...resolved }; this.locations.set(comment.id, location); ranges.push(...range.ranges);
      for (const equation of range.equations) equations.add(equation);
      const group = groups.get(resolved.start); if (group) group.comments.push(comment); else groups.set(resolved.start, { comments: [comment], location });
    }
    if (this.editorAnchor) {
      const resolved = resolveDocfooAnchor(this.snapshot.text, this.options.source.revision!, this.editorAnchor), location = resolved ? docfooAnchorRange(this.snapshot, resolved) : undefined;
      if (location) { ranges.push(...location.ranges); for (const equation of location.equations) equations.add(equation); }
    }
    for (const [start, marker] of this.markers) if (!groups.has(start)) { marker.button.remove(); this.markers.delete(start); }
    for (const [start, group] of groups) {
      let marker = this.markers.get(start);
      if (!marker) {
        const button = node('button', 'docfoo-highlight-marker'); button.type = 'button'; button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-controls', this.popover.element.id);
        marker = { button, ids: [], location: group.location }; this.markers.set(start, marker); this.markerLayer.append(button);
        button.onclick = event => { event.stopPropagation(); const current = this.markers.get(start)!; window.getSelection()?.removeAllRanges(); this.openThread(current.ids[0]!, current.ids); };
      }
      marker.ids = group.comments.map(comment => comment.id); marker.location = group.location; marker.button.dataset.commentIds = marker.ids.join(',');
      const states = group.comments.map(docfooCommentIndicator), indicator = priorities.find(state => states.includes(state))!;
      if (marker.button.dataset.indicator !== indicator || marker.button.dataset.count !== String(group.comments.length)) {
        marker.button.dataset.indicator = indicator; marker.button.dataset.count = String(group.comments.length);
        marker.button.innerHTML = indicator === 'responding' ? '<span class="docfoo-indicator-dots" aria-hidden="true"><i></i><i></i><i></i></span>' : ['failed', 'interrupted'].includes(indicator) ? '<span aria-hidden="true">!</span>' : indicator === 'queued' ? '<span aria-hidden="true">…</span>' : ['unread', 'viewed'].includes(indicator) ? replyGlyph : commentGlyph;
        if (group.comments.length > 1) marker.button.append(node('span', 'docfoo-marker-count', String(group.comments.length)));
      }
      marker.button.title = `${labels[indicator]} · ${group.comments.map(comment => comment.question).join(' / ')}`;
      marker.button.setAttribute('aria-label', `${group.comments.length} comment${group.comments.length === 1 ? '' : 's'} · ${labels[indicator]}. Open comments.`);
      marker.button.setAttribute('aria-expanded', String(this.mode === 'thread' && !!this.activeId && marker.ids.includes(this.activeId)));
    }
    for (const equation of this.options.rendered.querySelectorAll<HTMLElement>('.docfoo-math,.docfoo-math-block')) equation.classList.toggle('docfoo-equation-highlight', equations.has(equation));
    CSS.highlights.set('docfoo-study', new Highlight(...ranges)); this.queueGeometry();
  }
  private selectionChanged(): void {
    if (this.disposed || this.editor || this.notes.isEditing) { this.hideFloating(); return; }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) { this.selected = undefined; this.hideFloating(); this.controls(); return; }
    try { this.selected = selectedDocfooText(this.options.rendered, this.snapshot, this.options.source.revision!); }
    catch (error) { this.selected = undefined; this.error.textContent = error instanceof Error ? error.message : String(error); }
    this.controls();
    if (!this.selected || this.floating.disabled) { this.hideFloating(); return; }
    const location = docfooAnchorRange(this.snapshot, this.selected), rect = location ? this.visibleRect({ ...location, start: this.selected.start, end: this.selected.end }) : undefined;
    if (!rect) { this.hideFloating(); return; }
    const reader = this.options.reader.getBoundingClientRect(); this.selectionActions.hidden = this.floating.hidden = this.notes.selectionButton.hidden = false;
    const width = this.selectionActions.offsetWidth, height = this.selectionActions.offsetHeight;
    this.selectionActions.style.left = `${Math.max(8, reader.left + 4, Math.min(window.innerWidth - width - 8, reader.right - width - 4, rect.right - width))}px`;
    this.selectionActions.style.top = `${Math.max(8, reader.top + 4, Math.min(window.innerHeight - height - 8, reader.bottom - height - 4, rect.bottom + 6))}px`;
  }
  private openList(): void {
    if (this.editor || this.working || !this.document || !this.notes.close()) return;
    this.mode = 'list'; this.activeId = undefined; this.popupSignature = ''; this.hideFloating(); this.renderPopup();
    this.popover.open(() => this.list.getBoundingClientRect(), this.list); this.controls();
  }
  private openThread(id: string, ids?: string[], focus = true): void {
    if (this.disposed || this.editor || !this.document?.comments.some(comment => comment.id === id) || !this.notes.close()) return;
    const location = this.locations.get(id);
    this.relatedIds = ids ?? (location ? [...this.locations].filter(([, item]) => item.start <= location.start && item.end > location.start).map(([key]) => key) : [id]);
    if (!this.relatedIds.includes(id)) this.relatedIds.unshift(id);
    this.mode = 'thread'; this.activeId = id; this.popupSignature = ''; this.hideFloating(); this.renderPopup();
    const marker = [...this.markers.values()].find(marker => marker.ids.includes(id) && !marker.button.hidden);
    this.popover.open(() => this.anchor(this.activeId), marker?.button ?? this.options.reader, focus); this.controls(); this.acknowledge();
  }
  private openAnnotations(comments: string[], notes: string[]): void {
    if (this.editor || this.working || !this.notes.close()) return;
    this.mode = 'annotations'; this.activeId = comments[0]; this.hideFloating();
    this.popover.heading.textContent = 'Notes & comments'; this.popover.actions.replaceChildren(); this.popover.actions.hidden = false; this.popover.footer.hidden = true; this.popover.selector.hidden = true;
    const list = node('div', 'docfoo-comment-list');
    for (const id of notes) {
      const note = this.notes.entries.find(note => note.id === id); if (!note) continue;
      const button = node('button', 'docfoo-comment-list-item'); button.type = 'button'; button.dataset.noteId = id;
      button.append(node('span', 'docfoo-comment-list-label', 'Note'), node('span', '', note.text || 'Image note'));
      button.onclick = () => this.notes.openThread(id, notes); list.append(button);
    }
    for (const id of comments) {
      const comment = this.document?.comments.find(comment => comment.id === id); if (!comment) continue;
      const button = node('button', 'docfoo-comment-list-item'); button.type = 'button'; button.dataset.commentId = id;
      button.append(node('span', 'docfoo-comment-list-label', `Comment · ${labels[docfooCommentIndicator(comment)]}`), node('span', '', comment.question));
      button.onclick = () => this.openThread(id, comments); list.append(button);
    }
    this.popover.body.replaceChildren(list); this.popover.open(() => this.anchor(this.activeId), this.options.reader); this.controls();
  }
  private renderPopup(): void {
    if (this.disposed || !this.document || !this.mode || this.mode === 'edit' || this.mode === 'annotations') return;
    if (this.mode === 'list') {
      this.popover.heading.textContent = 'Comments'; this.popover.actions.replaceChildren(); this.popover.actions.hidden = false; this.popover.footer.hidden = true; this.popover.selector.hidden = true;
      const signature = JSON.stringify(this.document.comments.map(comment => [comment.id, comment.question, docfooCommentIndicator(comment), this.locations.has(comment.id)]));
      if (this.popupSignature === signature) return; this.popupSignature = signature;
      const list = node('div', 'docfoo-comment-list');
      for (const [index, comment] of this.document.comments.entries()) {
        const button = node('button', 'docfoo-comment-list-item'); button.type = 'button'; button.dataset.commentId = comment.id;
        button.append(node('span', 'docfoo-comment-list-label', `Comment ${index + 1} · ${labels[docfooCommentIndicator(comment)]}${this.locations.has(comment.id) ? '' : ' · Unattached'}`), node('span', '', comment.question));
        button.onclick = () => {
          const location = this.locations.get(comment.id), rect = location?.ranges[0]?.getBoundingClientRect(), reader = this.options.reader.getBoundingClientRect();
          if (rect) this.options.reader.scrollTo({ top: this.options.reader.scrollTop + rect.top - reader.top - reader.height / 3, behavior: 'instant' });
          this.positionMarkers(); this.openThread(comment.id);
        }; list.append(button);
      }
      this.popover.body.replaceChildren(list); return;
    }
    const comment = this.document.comments.find(comment => comment.id === this.activeId);
    if (!comment) { this.popover.close(); return; }
    this.popover.heading.textContent = `Comment ${this.document.comments.indexOf(comment) + 1}`;
    this.popover.footer.hidden = true; this.popover.element.dataset.indicator = docfooCommentIndicator(comment);
    const related = this.document.comments.filter(comment => this.relatedIds.includes(comment.id)); this.popover.selector.hidden = related.length < 2;
    const picker = JSON.stringify(related.map(comment => [comment.id, comment.question, docfooCommentIndicator(comment)]));
    if (this.popover.selector.dataset.signature !== picker) {
      this.popover.selector.replaceChildren(...related.map(comment => new Option(`${labels[docfooCommentIndicator(comment)]} · ${comment.question.slice(0, 90)}`, comment.id)));
      this.popover.selector.dataset.signature = picker;
    }
    this.popover.selector.value = comment.id;
    const query = comment.queryId ? this.queries.get(comment.queryId) : undefined, attached = this.locations.has(comment.id);
    const signature = JSON.stringify([comment.id, comment.question, comment.status, comment.error, query?.id, query?.completedAt, attached]);
    if (this.popupSignature !== signature) {
      const scroll = this.popover.body.querySelector<HTMLElement>('.docfoo-comment-thread')?.dataset.commentId === comment.id ? this.popover.body.scrollTop : 0, box = node('div', 'docfoo-comment-thread'); box.dataset.commentId = comment.id; box.dataset.status = comment.status;
      const edit = docfooPopupAction('edit', 'Edit comment'), remove = docfooPopupAction('delete', 'Delete comment');
      edit.dataset.commentAction = 'edit'; remove.dataset.commentAction = 'delete';
      edit.onclick = () => this.edit(comment.anchor, comment);
      remove.onclick = () => {
        if (box.querySelector('.docfoo-comment-delete-confirm')) return;
        const confirmation = node('div', 'docfoo-comment-delete-confirm'), message = node('p', '', 'Delete this highlight, question, and saved reply?');
        confirmation.setAttribute('role', 'alertdialog'); confirmation.setAttribute('aria-label', 'Delete study comment?');
        const cancel = node('button', 'secondary', 'Cancel'), accept = node('button', 'danger', 'Delete comment'), buttons = node('div', 'button-row');
        cancel.type = accept.type = 'button'; cancel.dataset.commentAction = 'cancel-delete'; accept.dataset.commentAction = 'delete';
        cancel.onclick = () => { confirmation.remove(); this.popover.actions.hidden = false; remove.focus({ preventScroll: true }); };
        accept.onclick = async () => {
          cancel.disabled = true;
          if (await this.perform('docfoo:comment-delete', { commentId: comment.id })) this.popover.close();
          else { cancel.disabled = false; cancel.focus({ preventScroll: true }); }
        };
        buttons.append(cancel, accept); confirmation.append(message, buttons); this.popover.actions.hidden = true; box.prepend(confirmation); cancel.focus({ preventScroll: true });
      };
      this.popover.actions.replaceChildren(edit, remove); this.popover.actions.hidden = false; box.append(node('p', 'docfoo-comment-question', comment.question));
      if (!attached) box.append(node('p', 'docfoo-unattached-notice', 'Unattached: this passage no longer matches the source reliably. Your question and reply are still saved.'));
      const quote = node('details', 'docfoo-comment-selected-text'); quote.append(node('summary', '', 'Selected passage'), node('blockquote', 'docfoo-comment-quote', comment.anchor.text)); box.append(quote);
      if (query?.result && comment.status === 'done') {
        const reply = node('div', 'docfoo-comment-reply'); reply.append(node('h4', '', 'DocFoo reply'), this.options.answer(query.id, query.result, query.scope)); box.append(reply);
      } else if (comment.error || comment.status !== 'draft') box.append(node('p', comment.error ? 'docfoo-error' : 'hint', comment.error ?? labels[docfooCommentIndicator(comment)]));
      this.popover.body.replaceChildren(box); this.popover.body.scrollTop = scroll; this.popupSignature = signature;
    }
    this.acknowledge();
  }
  private acknowledge(): void {
    if (!this.popover.isOpen || this.mode !== 'thread') return;
    const comment = this.document?.comments.find(comment => comment.id === this.activeId);
    if (!comment || docfooCommentIndicator(comment) !== 'unread' || !comment.queryId || !this.queries.get(comment.queryId)?.result) return;
    const key = `${comment.id}:${comment.queryId}`; if (this.readRequests.has(key)) return; this.readRequests.add(key);
    void this.options.send('docfoo:comment-read', { documentId: this.options.source.studyId, commentId: comment.id }).then(state => this.apply(state as DocfooCommentsState)).catch(error => {
      this.readRequests.delete(key); if (!this.disposed) this.error.textContent = error instanceof Error ? error.message : String(error);
    });
  }
  private edit(anchor: DocfooTextAnchor, comment?: DocfooComment): void {
    if (this.editor || this.working || comment && busy(comment) || !this.notes.close()) return;
    this.hideFloating(); this.mode = 'edit'; this.activeId = comment?.id; this.popupSignature = '';
    const editor = node('section', 'docfoo-comment-editor'), input = node('textarea', 'input');
    input.id = 'docfoo-comment-question'; input.rows = 4; input.maxLength = DOCFOO_COMMENT_QUESTION_LIMIT; input.value = comment?.question ?? ''; input.placeholder = 'Write a comment…'; input.setAttribute('aria-label', 'Comment');
    const actions = node('div', 'button-row'), save = node('button', 'primary', comment ? 'Save changes' : 'Save comment'), cancel = node('button', 'secondary', 'Cancel');
    save.type = cancel.type = 'button'; save.dataset.commentAction = 'save'; cancel.dataset.commentAction = 'cancel';
    if (comment?.status === 'done') save.title = 'Saving a changed question clears its previous reply and makes it ready to send again.';
    const update = () => { save.disabled = !input.value.trim() || input.value.trim() === comment?.question; }; input.oninput = update; update();
    cancel.onclick = () => { if (comment) { this.editor = undefined; this.editorAnchor = undefined; this.paint(); this.openThread(comment.id); } else this.popover.close(); };
    save.onclick = async () => {
      input.disabled = save.disabled = cancel.disabled = true;
      const before = new Set(this.document?.comments.map(comment => comment.id)), value = comment ? { id: comment.id, question: input.value } : { anchor, question: input.value, context: docfooCommentContext(this.snapshot.text, anchor.start, anchor.end) };
      const saved = await this.perform('docfoo:comment-save', { comment: value });
      if (this.disposed || this.editor !== editor || !this.popover.isOpen) return;
      if (saved) {
        const id = comment?.id ?? this.document?.comments.find(comment => !before.has(comment.id))?.id;
        this.editor = undefined; this.editorAnchor = undefined; this.selected = undefined; this.paint(); if (id) this.openThread(id); else this.popover.close();
      } else { input.disabled = cancel.disabled = false; update(); input.focus(); }
    };
    editor.onkeydown = event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!save.disabled) save.click(); } };
    actions.append(save, cancel); editor.append(input); this.editor = editor; this.editorAnchor = anchor;
    this.popover.actions.replaceChildren(); this.popover.actions.hidden = false; this.popover.footer.replaceChildren(actions); this.popover.footer.hidden = false;
    this.popover.heading.textContent = comment ? 'Edit comment' : 'New comment'; this.popover.selector.hidden = true; this.popover.body.replaceChildren(editor); this.popover.body.scrollTop = 0;
    const resolved = resolveDocfooAnchor(this.snapshot.text, this.options.source.revision!, anchor), location = resolved ? docfooAnchorRange(this.snapshot, resolved) : undefined;
    const captured = location && resolved ? { ...location, ...resolved } : undefined;
    this.popover.open(() => captured ? this.visibleRect(captured) : this.list.getBoundingClientRect(), this.options.reader, false);
    window.getSelection()?.removeAllRanges(); this.paint(); this.controls(); input.focus({ preventScroll: true });
  }
  dispose(): void {
    this.disposed = true; if (this.geometryFrame) cancelAnimationFrame(this.geometryFrame); this.resizeObserver.disconnect(); this.popover.dispose(); this.notes.dispose();
    document.removeEventListener('selectionchange', this.selectionListener); document.removeEventListener('visibilitychange', this.resizeListener); this.options.reader.removeEventListener('scroll', this.readerScroll);
    document.removeEventListener('pointerdown', this.infoOutside, true); document.removeEventListener('keydown', this.infoKey, true);
    this.options.reader.removeEventListener('click', this.readerClick); this.options.reader.removeEventListener('pointermove', this.readerMove); window.removeEventListener('resize', this.resizeListener);
    this.options.reader.classList.remove('docfoo-over-highlight'); this.markerLayer.remove(); this.selectionActions.remove(); CSS.highlights.delete('docfoo-study');
    for (const equation of this.options.rendered.querySelectorAll('.docfoo-equation-highlight')) equation.classList.remove('docfoo-equation-highlight');
  }
}
