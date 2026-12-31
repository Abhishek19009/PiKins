import { attachmentPayload, filesFromTransfer } from '../media/attachments.js';
import { imageAttachment, type AttachmentFileData } from '../../shared/media/attachments.js';
import { docfooPopupAction } from './docfoo-comment-popover.js';
import { DOCFOO_NOTE_IMAGE_LIMIT, DOCFOO_NOTE_IMAGE_MAX_BYTES, DOCFOO_NOTE_TOTAL_IMAGE_BYTES, type DocfooNote, type DocfooNoteImage } from '../../shared/docfoo/docfoo-notes.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const item = document.createElement(tag); item.className = cls; item.textContent = text; return item; };
interface Item { image: DocfooNoteImage; file?: AttachmentFileData; url?: string; }

export class DocfooNoteImages {
  readonly element = node('div', 'docfoo-note-images');
  readonly picker = node('input');
  private grid = node('div', 'docfoo-note-image-grid');
  readonly attach = docfooPopupAction('attach', 'Attach note images');
  private items: Item[];
  private importing = false;
  private disposed = false;
  private preview?: HTMLElement;
  private previewFocus?: HTMLElement;
  private baseline: string;
  constructor(private options: {
    documentId: string; note?: DocfooNote; editable?: boolean;
    send: (action: string, payload?: unknown) => Promise<unknown>;
    changed: () => void; error: (message: string) => void;
  }) {
    this.items = (options.note?.images ?? []).map(image => ({ image }));
    this.baseline = JSON.stringify(this.items.map(item => item.image.path));
    this.element.setAttribute('aria-label', 'Note images'); this.element.append(this.grid);
    this.picker.type = 'file'; this.picker.accept = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp'; this.picker.multiple = true; this.picker.hidden = true;
    this.picker.setAttribute('aria-label', 'Attach note images'); this.picker.dataset.noteAction = 'pick-images';
    this.attach.type = 'button'; this.attach.dataset.noteAction = 'attach-images'; this.attach.onclick = () => this.picker.click();
    this.picker.onchange = () => { const files = [...this.picker.files ?? []]; this.picker.value = ''; void this.addFiles(files); };
    if (options.editable) this.element.append(this.picker);
    this.render();
  }
  get busy(): boolean { return this.importing; }
  get count(): number { return this.items.length; }
  get dirty(): boolean { return this.importing || this.items.some(item => item.file) || JSON.stringify(this.items.map(item => item.image.path)) !== this.baseline; }
  get paths(): string[] { return this.items.filter(item => !item.file).map(item => item.image.path); }
  get files(): AttachmentFileData[] { return this.items.flatMap(item => item.file ? [item.file] : []); }
  disable(value: boolean): void {
    this.attach.disabled = value || this.importing || this.count >= DOCFOO_NOTE_IMAGE_LIMIT;
    for (const button of this.grid.querySelectorAll<HTMLButtonElement>('[data-note-action=remove-image]')) button.disabled = value || this.importing;
    this.picker.disabled = value || this.importing;
  }
  bindEditor(editor: HTMLElement): void {
    editor.onpaste = event => {
      const files = filesFromTransfer(event.clipboardData);
      if (!files.length) return;
      event.preventDefault(); event.stopPropagation(); void this.addFiles(files);
    };
    editor.ondragover = event => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; editor.classList.add('docfoo-note-dragging');
    };
    editor.ondragleave = event => { if (!(event.relatedTarget instanceof Node) || !editor.contains(event.relatedTarget)) editor.classList.remove('docfoo-note-dragging'); };
    editor.ondrop = event => { event.preventDefault(); event.stopPropagation(); editor.classList.remove('docfoo-note-dragging'); void this.addFiles(filesFromTransfer(event.dataTransfer)); };
  }
  async addFiles(files: File[]): Promise<void> {
    if (this.disposed || this.importing || !this.options.editable || this.picker.disabled || !files.length) return;
    this.importing = true; this.disable(false); this.options.changed(); this.options.error('');
    try {
      if (files.length + this.items.length > DOCFOO_NOTE_IMAGE_LIMIT) throw new Error('Attach at most 16 note images.');
      if (files.some(file => !imageAttachment(file.name) && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) throw new Error('Notes accept PNG, JPEG, or WebP images only.');
      if (files.some(file => file.size > DOCFOO_NOTE_IMAGE_MAX_BYTES)) throw new Error('Note images must be at most 10 MB each.');
      if (files.reduce((sum, file) => sum + file.size, 0) + this.items.reduce((sum, item) => sum + (item.image.bytes ?? 0), 0) > DOCFOO_NOTE_TOTAL_IMAGE_BYTES) throw new Error('Note images must total at most 64 MB.');
      const payload = await attachmentPayload(files);
      const inspected = await this.options.send('docfoo:note-images-inspect', { documentId: this.options.documentId, files: payload }) as Array<{ name: string; bytes: number; mimeType: string }>;
      if (this.disposed) return;
      const additions: Item[] = [];
      for (const [index, file] of payload.entries()) {
        const info = inspected[index];
        if (!info || !['image/png', 'image/jpeg', 'image/webp'].includes(info.mimeType)) throw new Error('Could not validate this note image.');
        const url = `data:${info.mimeType};base64,${file.data}`, image = node('img'); image.src = url;
        await image.decode();
        if (this.disposed) return;
        additions.push({ image: { path: `draft:${crypto.randomUUID()}`, name: info.name, bytes: info.bytes }, file, url });
      }
      this.items.push(...additions); this.render();
    } catch (error) { if (!this.disposed) this.options.error(error instanceof Error ? error.message : String(error)); }
    finally { this.importing = false; if (!this.disposed) { this.disable(false); this.options.changed(); } }
  }
  private render(): void {
    this.element.hidden = !this.items.length; this.grid.replaceChildren();
    for (const item of this.items) {
      const figure = node('figure', 'docfoo-note-image'), button = node('button', 'docfoo-note-image-open'), image = node('img'), caption = node('figcaption', '', item.image.name);
      caption.title = item.image.name;
      button.type = 'button'; button.title = `Enlarge ${item.image.name}`; button.setAttribute('aria-label', button.title);
      image.alt = item.image.name; image.decoding = 'async'; button.append(image); figure.append(button, caption); this.grid.append(figure);
      const ready = (url: string) => { if (this.disposed || !figure.isConnected) return; image.src = url; button.disabled = false; button.onclick = () => this.enlarge(url, item.image.name, button); };
      button.disabled = true;
      if (item.url) { image.src = item.url; button.disabled = false; button.onclick = () => this.enlarge(item.url!, item.image.name, button); }
      else void this.options.send('docfoo:note-image', { documentId: this.options.documentId, noteId: this.options.note?.id, path: item.image.path }).then(raw => {
        const value = raw as { data: string; mimeType: string };
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(value.mimeType)) throw new Error('Unsupported note image.');
        item.url = `data:${value.mimeType};base64,${value.data}`; ready(item.url);
      }).catch(error => {
        if (this.disposed || !figure.isConnected) return;
        caption.textContent = `${item.image.name} — unavailable: ${error instanceof Error ? error.message : String(error)}`; caption.classList.add('docfoo-error');
      });
      if (this.options.editable) {
        const remove = node('button', 'docfoo-note-image-remove', '×'); remove.type = 'button'; remove.dataset.noteAction = 'remove-image'; remove.setAttribute('aria-label', `Remove ${item.image.name}`);
        remove.onclick = () => { this.items = this.items.filter(candidate => candidate !== item); this.render(); this.options.changed(); }; figure.append(remove);
      }
    }
    this.disable(false);
  }
  private enlarge(url: string, name: string, returnFocus: HTMLElement): void {
    this.closePreview(false);
    const viewer = node('section', 'docfoo-note-image-viewer'), header = node('div', 'docfoo-note-image-viewer-header'), title = node('h3', '', name), close = docfooPopupAction('close', 'Close image'), image = node('img');
    viewer.setAttribute('role', 'dialog'); viewer.setAttribute('aria-label', `Note image: ${name}`); viewer.tabIndex = -1;
    image.src = url; image.alt = name; close.type = 'button'; close.dataset.noteAction = 'close-image';
    close.onclick = () => this.closePreview();
    header.append(title, close); viewer.append(header, image); this.preview = viewer; this.previewFocus = returnFocus; document.body.append(viewer); close.focus({ preventScroll: true });
  }
  closePreview(focus = true): boolean {
    if (!this.preview) return false;
    this.preview.remove(); this.preview = undefined;
    if (focus && this.previewFocus?.isConnected) this.previewFocus.focus({ preventScroll: true });
    this.previewFocus = undefined; return true;
  }
  dispose(): void { this.disposed = true; this.closePreview(false); }
}
