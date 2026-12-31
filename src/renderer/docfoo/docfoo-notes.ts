import type { DocfooDocument } from '../../shared/docfoo/docfoo.js';
import type { DocfooTextAnchor } from '../../shared/docfoo/docfoo-comments.js';
import { resolveDocfooAnchor } from '../../shared/docfoo/docfoo-comments.js';
import { DOCFOO_NOTE_TEXT_LIMIT, resolveDocfooNote, type DocfooNote, type DocfooNotesState } from '../../shared/docfoo/docfoo-notes.js';
import { docfooAnchorRange, type DocfooTextSnapshot } from './docfoo-comment-selection.js';
import { DocfooCommentPopover, docfooPopupAction } from './docfoo-comment-popover.js';
import { DocfooNoteImages } from './docfoo-note-images.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const item = document.createElement(tag); item.className = cls; item.textContent = text; return item; };
type Location = NonNullable<ReturnType<typeof docfooAnchorRange>> & { start: number; end: number };
const noteGlyph = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 2.5h12v10l-5 5H4Z"/><path d="M11 17.5v-5h5M7 6h6M7 9h6"/></svg>';

export class DocfooNotesUI {
  readonly toolbar = node('div', 'docfoo-study-annotation-group docfoo-note-controls');
  readonly selectionButton = node('button', 'secondary docfoo-selection-note', 'Add note');
  readonly error = node('p', 'docfoo-error docfoo-study-error docfoo-note-error');
  private list = node('button', 'secondary', 'Notes (0)');
  private records: DocfooNote[] = [];
  private loaded = false;
  private working = false;
  private disposed = false;
  private loadEpoch = 0;
  private selected?: DocfooTextAnchor;
  private editor?: { element: HTMLElement; input: HTMLTextAreaElement; baseline: string; images: DocfooNoteImages; anchor?: DocfooTextAnchor };
  private images?: DocfooNoteImages;
  private locations = new Map<string, Location>();
  private markerLayer = node('div', 'docfoo-highlight-markers docfoo-note-markers');
  private markers = new Map<number, { button: HTMLButtonElement; ids: string[]; location: Location }>();
  private mode?: 'list' | 'thread' | 'edit';
  private activeId?: string;
  private relatedIds: string[] = [];
  private popover: DocfooCommentPopover;
  private get footer(): HTMLElement { return this.popover.footer; }
  private ignoreClose = false;
  private discard?: () => void;
  private modal?: HTMLElement;
  private viewerClose = (event: Event) => {
    if (!this.editor && !this.working) return;
    if (this.working) { event.preventDefault(); return; }
    if (!this.dirty) return;
    event.preventDefault();
    const resume = (event as CustomEvent<{ resume: () => void }>).detail?.resume;
    this.confirmDiscard(() => { this.closeWithoutPrompt(false); resume?.(); });
  };
  constructor(private options: {
    reader: HTMLElement; rendered: HTMLElement; source: DocfooDocument; snapshot: DocfooTextSnapshot;
    send: (action: string, payload?: unknown) => Promise<unknown>;
    beforeOpen: () => boolean; blocked: () => boolean; changed: () => void;
    geometry: () => void; commentAt: (start: number) => boolean;
  }) {
    this.popover = new DocfooCommentPopover(() => {
      this.editor?.images.dispose(); this.images?.dispose(); this.editor = undefined; this.images = undefined;
      this.mode = undefined; this.activeId = undefined; this.relatedIds = []; this.discard = undefined;
      this.paint(); this.controls(); this.options.changed();
    }, { kind: 'note', beforeClose: () => {
      if (this.ignoreClose) return true;
      if (this.working) return false;
      if (!this.dirty) return true;
      this.confirmDiscard(() => this.closeWithoutPrompt()); return false;
    }, escape: () => this.editor?.images.closePreview() || this.images?.closePreview() || false });
    this.list.id = 'docfoo-notes-list';
    for (const button of [this.list, this.selectionButton]) button.type = 'button';
    this.list.setAttribute('aria-haspopup', 'dialog'); this.list.setAttribute('aria-controls', this.popover.element.id);
    this.error.setAttribute('role', 'alert');
    this.selectionButton.onmousedown = event => event.preventDefault();
    this.selectionButton.onclick = () => { if (this.selected) this.edit(this.selected); };
    this.list.onclick = () => { if (this.mode === 'list' && this.popover.isOpen) this.popover.close(); else this.openList(); };
    this.popover.selector.onchange = () => this.openThread(this.popover.selector.value, this.relatedIds, false);
    this.toolbar.setAttribute('role', 'group'); this.toolbar.setAttribute('aria-label', 'Personal notes'); this.toolbar.append(this.list);
    this.modal = options.reader.closest<HTMLElement>('#modal') ?? undefined;
    this.modal?.addEventListener('app:dialog-before-close', this.viewerClose);
    options.reader.append(this.markerLayer); this.controls(); void this.reload();
  }
  get entries(): readonly DocfooNote[] { return this.records; }
  get isEditing(): boolean { return !!this.editor || this.working; }
  private get dirty(): boolean { return !!this.editor && (this.editor.input.value !== this.editor.baseline || this.editor.images.dirty); }
  select(anchor?: DocfooTextAnchor): void { this.selected = anchor; this.controls(); }
  setFontSize(value: number): void { this.popover.element.style.setProperty('--docfoo-source-font', `${value}px`); this.popover.position(); }
  close(): boolean { return this.popover.close(false); }
  private closeWithoutPrompt(focus = true): void { this.ignoreClose = true; try { this.popover.close(focus); } finally { this.ignoreClose = false; } }
  private setError(message: string): void {
    this.error.textContent = message;
    for (const target of this.popover.body.querySelectorAll('[data-note-error]')) target.textContent = message;
  }
  private async reload(): Promise<void> {
    const epoch = ++this.loadEpoch;
    try {
      const state = await this.options.send('docfoo:notes', { documentId: this.options.source.studyId }) as DocfooNotesState;
      if (this.disposed || epoch !== this.loadEpoch) return;
      this.records = state.notes; this.loaded = true; this.setError(''); this.paint();
      if (this.mode === 'list') this.renderList(); this.controls(); this.options.changed();
    } catch (error) { if (!this.disposed && epoch === this.loadEpoch) { this.setError(error instanceof Error ? error.message : String(error)); this.controls(); } }
  }
  private controls(): void {
    const blocked = this.options.blocked();
    this.selectionButton.disabled = !this.loaded || !this.selected || !!this.editor || this.working || blocked;
    this.selectionButton.title = 'Add a note to the selected text';
    for (const button of this.popover.actions.querySelectorAll<HTMLButtonElement>('[data-note-action=edit],[data-note-action=delete]')) button.disabled = this.working || blocked;
    this.list.disabled = !!this.editor || this.working || blocked;
    this.list.textContent = `Notes (${this.records.length})`; this.list.title = 'Personal notes in the document’s native notes.json';
    this.list.setAttribute('aria-expanded', String(this.mode === 'list' && this.popover.isOpen));
  }
  private visibleRect(location: Location): DOMRect | undefined {
    const reader = this.options.reader.getBoundingClientRect();
    return location.ranges.flatMap(range => [...range.getClientRects()]).find(rect => rect.width && rect.height && rect.bottom >= reader.top && rect.top <= reader.bottom);
  }
  private anchor(id?: string): DOMRect { const location = id ? this.locations.get(id) : undefined; return location && this.visibleRect(location) || this.list.getBoundingClientRect(); }
  position(): void {
    const reader = this.options.reader.getBoundingClientRect();
    for (const [start, marker] of this.markers) {
      const rect = marker.location.ranges.flatMap(range => [...range.getClientRects()]).find(rect => rect.width > 0 && rect.height > 0);
      marker.button.hidden = !rect || rect.bottom < reader.top || rect.top > reader.bottom || rect.right < reader.left || rect.left > reader.right;
      if (rect) {
        marker.button.style.left = `${Math.max(reader.left + 1, Math.min(reader.right - 19, rect.left + (this.options.commentAt(start) ? 13 : -7)))}px`;
        marker.button.style.top = `${Math.max(reader.top + 1, rect.top - 9)}px`;
      }
    }
    this.popover.position();
  }
  hit(x: number, y: number): string[] {
    const caret = document.caretRangeFromPoint(x, y);
    return [...this.locations].filter(([, location]) => location.ranges.some(range => (!caret || range.isPointInRange(caret.startContainer, caret.startOffset)) && [...range.getClientRects()].some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom))).map(([id]) => id);
  }
  private paint(): void {
    if (this.disposed) return;
    this.locations.clear(); const ranges: Range[] = [], equations = new Set<HTMLElement>(), groups = new Map<number, { ids: string[]; location: Location }>();
    for (const note of this.records) {
      const resolved = resolveDocfooNote(this.options.snapshot.text, this.options.source.revision!, note), range = resolved ? docfooAnchorRange(this.options.snapshot, resolved) : undefined;
      if (!range || !resolved) continue;
      const location = { ...range, ...resolved }; this.locations.set(note.id, location); ranges.push(...range.ranges);
      for (const equation of range.equations) equations.add(equation);
      const group = groups.get(resolved.start); if (group) group.ids.push(note.id); else groups.set(resolved.start, { ids: [note.id], location });
    }
    if (this.editor?.anchor) {
      const resolved = resolveDocfooAnchor(this.options.snapshot.text, this.options.source.revision!, this.editor.anchor), location = resolved ? docfooAnchorRange(this.options.snapshot, resolved) : undefined;
      if (location) { ranges.push(...location.ranges); for (const equation of location.equations) equations.add(equation); }
    }
    for (const [start, marker] of this.markers) if (!groups.has(start)) { marker.button.remove(); this.markers.delete(start); }
    for (const [start, group] of groups) {
      let marker = this.markers.get(start);
      if (!marker) {
        const button = node('button', 'docfoo-highlight-marker docfoo-note-marker'); button.type = 'button'; button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-controls', this.popover.element.id);
        marker = { button, ...group }; this.markers.set(start, marker); this.markerLayer.append(button);
        button.onclick = event => { event.stopPropagation(); const current = this.markers.get(start)!; window.getSelection()?.removeAllRanges(); this.openThread(current.ids[0]!, current.ids); };
      }
      marker.ids = group.ids; marker.location = group.location; marker.button.dataset.noteIds = group.ids.join(',');
      marker.button.innerHTML = noteGlyph;
      if (group.ids.length > 1) marker.button.append(node('span', 'docfoo-marker-count', String(group.ids.length)));
      marker.button.title = `Personal note · ${group.ids.map(id => this.records.find(note => note.id === id)?.text || 'Image note').join(' / ')}`;
      marker.button.setAttribute('aria-label', `${group.ids.length} personal note${group.ids.length === 1 ? '' : 's'}. Open notes.`);
      marker.button.setAttribute('aria-expanded', String(this.mode === 'thread' && !!this.activeId && group.ids.includes(this.activeId)));
    }
    for (const equation of this.options.rendered.querySelectorAll<HTMLElement>('.docfoo-math,.docfoo-math-block')) equation.classList.toggle('docfoo-equation-note', equations.has(equation));
    CSS.highlights.set('docfoo-notes', new Highlight(...ranges)); this.options.geometry();
  }
  private openList(): void {
    if (this.editor || this.working || !this.options.beforeOpen()) return;
    this.mode = 'list'; this.activeId = undefined; this.setError(''); this.renderList();
    this.popover.open(() => this.list.getBoundingClientRect(), this.list); this.controls(); void this.reload();
  }
  private renderList(): void {
    this.images?.dispose(); this.images = undefined; this.footer.hidden = true;
    this.popover.heading.textContent = 'Notes'; this.popover.actions.replaceChildren(); this.popover.actions.hidden = false; this.popover.selector.hidden = true;
    const list = node('div', 'docfoo-comment-list docfoo-note-list');
    if (!this.records.length) list.append(node('p', 'hint', this.loaded ? 'No notes yet. Select a passage and choose Add note to leave yourself a reminder.' : 'Loading native notes…'));
    for (const [index, note] of this.records.entries()) {
      const button = node('button', 'docfoo-comment-list-item docfoo-note-list-item'); button.type = 'button'; button.dataset.noteId = note.id;
      const placement = !note.originalText.trim() ? ' · Document note' : this.locations.has(note.id) ? '' : ' · Unattached';
      button.append(node('span', 'docfoo-comment-list-label', `Note ${index + 1}${placement}${note.images.length ? ` · ${note.images.length} image${note.images.length === 1 ? '' : 's'}` : ''}`), node('span', 'docfoo-note-preview', note.text || 'Image note'));
      button.onclick = () => {
        const location = this.locations.get(note.id), rect = location?.ranges[0]?.getBoundingClientRect(), reader = this.options.reader.getBoundingClientRect();
        if (rect) this.options.reader.scrollTo({ top: this.options.reader.scrollTop + rect.top - reader.top - reader.height / 3, behavior: 'instant' });
        this.openThread(note.id);
      }; list.append(button);
    }
    this.popover.body.replaceChildren(list);
  }
  openThread(id: string, ids?: string[], focus = true): void {
    if (this.editor || this.working || !this.options.beforeOpen()) return;
    const note = this.records.find(note => note.id === id); if (!note) return;
    const location = this.locations.get(id);
    this.relatedIds = ids ?? (location ? [...this.locations].filter(([, item]) => item.start <= location.start && item.end > location.start).map(([key]) => key) : [id]);
    this.mode = 'thread'; this.activeId = id; this.setError(''); this.renderThread(note);
    const marker = [...this.markers.values()].find(marker => marker.ids.includes(id) && !marker.button.hidden);
    this.popover.open(() => this.anchor(this.activeId), marker?.button ?? this.list, focus); this.paint(); this.controls();
  }
  private renderThread(note: DocfooNote): void {
    this.images?.dispose(); this.footer.hidden = true;
    this.popover.heading.textContent = `Note ${this.records.indexOf(note) + 1}`;
    const related = this.records.filter(note => this.relatedIds.includes(note.id));
    this.popover.selector.hidden = related.length < 2; this.popover.selector.replaceChildren(...related.map(note => new Option(note.text.slice(0, 90) || 'Image note', note.id))); this.popover.selector.value = note.id;
    const box = node('section', 'docfoo-note-thread'); box.dataset.noteId = note.id;
    const edit = docfooPopupAction('edit', 'Edit note'), remove = docfooPopupAction('delete', 'Delete note');
    edit.dataset.noteAction = 'edit'; remove.dataset.noteAction = 'delete';
    edit.onclick = () => this.edit(note.textAnchor, note);
    remove.onclick = () => this.confirmDelete(note, box, remove);
    this.popover.actions.replaceChildren(edit, remove); this.popover.actions.hidden = false; box.append(node('p', 'docfoo-note-text', note.text));
    if (note.originalText.trim() && !this.locations.has(note.id)) box.append(node('p', 'docfoo-unattached-notice', 'Unattached: this passage no longer matches the source reliably. Your note and images are still saved.'));
    if (note.originalText) {
      const quote = node('details', 'docfoo-comment-selected-text'); quote.append(node('summary', '', 'Selected passage'), node('blockquote', 'docfoo-comment-quote', note.originalText)); box.append(quote);
    }
    this.images = new DocfooNoteImages({ documentId: this.options.source.studyId!, note, send: this.options.send, changed: () => {}, error: message => this.setError(message) });
    const feedback = node('p', 'docfoo-error'); feedback.dataset.noteError = ''; feedback.setAttribute('role', 'alert');
    box.append(this.images.element, feedback); this.popover.body.replaceChildren(box); this.popover.body.scrollTop = 0;
  }
  private confirmDelete(note: DocfooNote, box: HTMLElement, returnFocus: HTMLElement): void {
    if (box.querySelector('.docfoo-note-delete-confirm')) return;
    this.images?.closePreview();
    const confirmation = node('div', 'docfoo-comment-delete-confirm docfoo-note-delete-confirm'), buttons = node('div', 'button-row'), cancel = node('button', 'secondary', 'Cancel'), accept = node('button', 'danger', 'Delete note');
    confirmation.setAttribute('role', 'alertdialog'); confirmation.setAttribute('aria-label', 'Delete personal note?'); cancel.type = accept.type = 'button'; cancel.dataset.noteAction = 'cancel-delete'; accept.dataset.noteAction = 'delete';
    cancel.onclick = () => { confirmation.remove(); this.popover.actions.hidden = false; returnFocus.focus({ preventScroll: true }); };
    accept.onclick = async () => {
      this.working = true; accept.disabled = cancel.disabled = true; this.controls(); this.options.changed(); this.setError(''); ++this.loadEpoch;
      try {
        const state = await this.options.send('docfoo:note-delete', { documentId: this.options.source.studyId, noteId: note.id, version: note.version }) as DocfooNotesState;
        if (this.disposed) return;
        this.records = state.notes; this.working = false; this.paint(); this.closeWithoutPrompt();
      } catch (error) { if (!this.disposed) { this.setError(error instanceof Error ? error.message : String(error)); accept.disabled = cancel.disabled = false; } }
      finally { this.working = false; if (!this.disposed) { this.controls(); this.options.changed(); } }
    };
    confirmation.append(node('p', '', 'Delete this personal note and its highlight? Unshared PiKins image copies are removed; other notes and comments are unchanged.')); buttons.append(cancel, accept); confirmation.append(buttons); this.popover.actions.hidden = true; box.prepend(confirmation); cancel.focus({ preventScroll: true });
  }
  private edit(anchor?: DocfooTextAnchor, note?: DocfooNote): void {
    if (this.editor || this.working || !this.loaded || !note && !anchor || !this.options.beforeOpen()) return;
    this.images?.dispose(); this.images = undefined; this.mode = 'edit'; this.activeId = note?.id; this.setError('');
    const editor = node('section', 'docfoo-note-editor'), input = node('textarea', 'input');
    input.id = 'docfoo-note-text'; input.rows = 4; input.maxLength = DOCFOO_NOTE_TEXT_LIMIT; input.value = note?.text ?? ''; input.placeholder = 'Write a note…'; input.setAttribute('aria-label', 'Note');
    const save = node('button', 'primary', note ? 'Save changes' : 'Save note'), cancel = node('button', 'secondary', 'Cancel'), actions = node('div', 'button-row');
    save.type = cancel.type = 'button'; save.dataset.noteAction = 'save'; cancel.dataset.noteAction = 'cancel';
    const images = new DocfooNoteImages({ documentId: this.options.source.studyId!, note, editable: true, send: this.options.send, changed: () => update(), error: message => this.setError(message) });
    const update = () => {
      save.disabled = this.working || images.busy || input.value.length > DOCFOO_NOTE_TEXT_LIMIT || !input.value.trim() && !images.count || !!note && !this.dirty;
      cancel.disabled = this.working; images.disable(this.working);
    };
    input.oninput = () => { editor.querySelector('.docfoo-note-discard-confirm')?.remove(); this.discard = undefined; update(); };
    cancel.onclick = () => { if (this.dirty) this.confirmDiscard(() => this.closeWithoutPrompt()); else this.popover.close(); };
    save.onclick = async () => {
      this.working = true; ++this.loadEpoch; input.disabled = true; update(); this.controls(); this.options.changed(); this.setError('');
      const before = new Set(this.records.map(note => note.id));
      const sourceLine = anchor ? Number(this.options.snapshot.spans.find(span => span.start <= anchor.start && span.end > anchor.start)?.block.dataset.lineStart) : undefined;
      try {
        const state = await this.options.send('docfoo:note-save', { documentId: this.options.source.studyId, note: { ...(note ? { id: note.id, version: note.version } : { anchor, sourceLine }), text: input.value, imagePaths: images.paths, files: images.files } }) as DocfooNotesState;
        if (this.disposed) return;
        this.records = state.notes; const saved = note?.id ?? this.records.find(note => !before.has(note.id))?.id;
        images.dispose(); this.editor = undefined; this.working = false; this.selected = undefined; this.paint();
        if (saved) this.openThread(saved); else this.closeWithoutPrompt();
      } catch (error) { if (!this.disposed) { this.setError(error instanceof Error ? error.message : String(error)); input.disabled = false; input.focus({ preventScroll: true }); } }
      finally { this.working = false; if (!this.disposed) { update(); this.controls(); this.options.changed(); } }
    };
    editor.onkeydown = event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!save.disabled) save.click(); } };
    images.bindEditor(editor);
    const feedback = node('p', 'docfoo-error'); feedback.dataset.noteError = ''; feedback.setAttribute('role', 'alert');
    actions.append(save, cancel); editor.append(input, images.element, feedback);
    this.footer.replaceChildren(actions); this.footer.hidden = false;
    this.popover.actions.replaceChildren(images.attach); this.popover.actions.hidden = false;
    this.editor = { element: editor, input, baseline: note?.text ?? '', images, anchor: note ? note.textAnchor : anchor };
    this.popover.heading.textContent = note ? 'Edit note' : 'New note'; this.popover.selector.hidden = true; this.popover.body.replaceChildren(editor); this.popover.body.scrollTop = 0;
    const resolved = anchor ? resolveDocfooAnchor(this.options.snapshot.text, this.options.source.revision!, anchor) : undefined, range = resolved ? docfooAnchorRange(this.options.snapshot, resolved) : undefined;
    const captured = range && resolved ? { ...range, ...resolved } : undefined;
    this.popover.open(() => captured && this.visibleRect(captured) || this.list.getBoundingClientRect(), this.options.reader, false);
    window.getSelection()?.removeAllRanges(); this.paint(); this.controls(); this.options.changed(); update(); input.focus({ preventScroll: true });
  }
  private confirmDiscard(accept: () => void): void {
    if (!this.editor || this.working) return;
    this.editor.images.closePreview();
    this.discard = accept;
    const existing = this.editor.element.querySelector<HTMLElement>('.docfoo-note-discard-confirm');
    if (existing) { existing.querySelector<HTMLButtonElement>('[data-note-action=keep-editing]')?.focus({ preventScroll: true }); return; }
    const box = node('div', 'docfoo-comment-delete-confirm docfoo-note-discard-confirm'), buttons = node('div', 'button-row'), keep = node('button', 'secondary', 'Keep editing'), discard = node('button', 'danger', 'Discard changes');
    box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-label', 'Discard unsaved note changes?'); keep.type = discard.type = 'button'; keep.dataset.noteAction = 'keep-editing'; discard.dataset.noteAction = 'discard';
    keep.onclick = () => { box.remove(); this.discard = undefined; this.editor?.input.focus({ preventScroll: true }); };
    discard.onclick = () => { const action = this.discard; this.discard = undefined; action?.(); };
    buttons.append(keep, discard); box.append(node('p', '', 'This note has unsaved changes. Discard them?'), buttons); this.editor.element.prepend(box); this.popover.body.scrollTop = 0; keep.focus({ preventScroll: true });
  }
  dispose(): void {
    this.disposed = true; ++this.loadEpoch; this.editor?.images.dispose(); this.images?.dispose(); this.popover.dispose(); this.markerLayer.remove();
    this.modal?.removeEventListener('app:dialog-before-close', this.viewerClose); CSS.highlights.delete('docfoo-notes');
    for (const equation of this.options.rendered.querySelectorAll('.docfoo-equation-note')) equation.classList.remove('docfoo-equation-note');
  }
}
