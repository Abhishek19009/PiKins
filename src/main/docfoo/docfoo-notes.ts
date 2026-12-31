import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DocfooDocument } from '../../shared/docfoo/docfoo.js';
import type { DocfooStudyDocument } from '../../shared/docfoo/docfoo-comments.js';
import { validDocfooAnchor } from '../../shared/docfoo/docfoo-comments.js';
import { DOCFOO_NOTE_TEXT_LIMIT, DOCFOO_NOTE_IMAGE_LIMIT, DOCFOO_NOTE_IMAGE_MAX_BYTES, DOCFOO_NOTE_TOTAL_IMAGE_BYTES, nativeDocfooNoteAnchor, type DocfooNote, type DocfooNoteImage, type DocfooNotesState } from '../../shared/docfoo/docfoo-notes.js';
import { attachmentName } from '../../shared/media/attachments.js';
import { docfooDocumentRevision } from './docfoo-comments.js';
import { imageFormat } from '../media/media-format.js';

const JSON_MAX_BYTES = 32 * 1024 * 1024;
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const isNote = (value: unknown): value is Record<string, unknown> & { id: string; text: string } => {
  const item = object(value);
  return !!item && typeof item.id === 'string' && !!item.id.trim() && typeof item.text === 'string' && (item.type === undefined || item.type === '' || item.type === 'NOTE');
};
const images = (note: Record<string, unknown>): Array<Record<string, unknown> & { path: string }> => (Array.isArray(note.images) ? note.images : []).filter((item): item is Record<string, unknown> & { path: string } => !!object(item) && typeof item.path === 'string' && item.path.length <= 1000);
const ownedImage = (relative: string) => /^notes-images\/pikins-[a-f0-9-]{36}\.(png|jpg|webp)$/.test(relative);

function entry(root: string, relative: string): string {
  if (!relative || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part)) || path.isAbsolute(relative)) throw new Error('Invalid native notes path.');
  let target = root;
  for (const part of relative.split('/')) {
    target = path.join(target, part);
    try { if (lstatSync(target).isSymbolicLink()) throw new Error('Native notes paths must not contain symbolic links.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return target;
}
function load(root: string): { map: Record<string, unknown>; token: string | null } {
  const file = entry(root, 'notes.json');
  let bytes: Buffer;
  try {
    if (!statSync(file).isFile() || statSync(file).size > JSON_MAX_BYTES) throw new Error('notes.json must be a regular JSON file of at most 32 MB.');
    bytes = readFileSync(file);
    if (bytes.length > JSON_MAX_BYTES) throw new Error('notes.json exceeds the 32 MB storage safety limit.');
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { map: {}, token: null }; throw error; }
  const map = object(JSON.parse(bytes.toString('utf8')));
  if (!map) throw new Error('notes.json must contain a JSON object. The existing file has not been changed.');
  return { map, token: digest(bytes) };
}
function resourceNotes(map: Record<string, unknown>, file: string): unknown[] {
  const value = Object.hasOwn(map, file) ? map[file] : undefined;
  if (value !== undefined && !Array.isArray(value)) throw new Error('This document’s native notes entry is not an array. The existing file has not been changed.');
  return (value as unknown[] | undefined) ?? [];
}
function projection(records: unknown[]): DocfooNotesState {
  return { notes: records.filter(isNote).map(note => {
    const metadata = object(note.piKins);
    return {
      id: note.id, text: note.text, originalText: typeof note.originalText === 'string' ? note.originalText : '',
      created: typeof note.created === 'number' && Number.isFinite(note.created) ? note.created : 0,
      ...(typeof note.updated === 'number' && Number.isFinite(note.updated) ? { updated: note.updated } : {}),
      ...(Number.isSafeInteger(note.sourceLine) && Number(note.sourceLine) > 0 ? { sourceLine: Number(note.sourceLine) } : {}),
      images: images(note).map(image => ({ path: image.path, name: typeof image.name === 'string' ? image.name.slice(0, 150) : image.path.split('/').at(-1) || 'Note image', ...(Number.isSafeInteger(image.bytes) && Number(image.bytes) > 0 ? { bytes: Number(image.bytes) } : {}) })),
      ...(validDocfooAnchor(metadata?.textAnchor) && metadata.textAnchor.text === note.originalText ? { textAnchor: metadata.textAnchor } : {}),
      version: digest(JSON.stringify(note)),
    };
  }) };
}
function write(root: string, map: Record<string, unknown>, token: string | null): void {
  const body = JSON.stringify(map, null, 2) + '\n';
  if (Buffer.byteLength(body) > JSON_MAX_BYTES) throw new Error('Native notes exceed the 32 MB storage safety limit.');
  const temporary = entry(root, `notes.json.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, body, { flag: 'wx', mode: 0o600 });
    if (load(root).token !== token) throw new Error('notes.json changed in another application. Reopen Notes and retry; nothing was overwritten.');
    renameSync(temporary, entry(root, 'notes.json'));
  } finally { rmSync(temporary, { force: true }); }
}
function imageFile(root: string, relative: string): string {
  if (!relative.startsWith('notes-images/')) throw new Error('Note images must be stored inside the workspace’s notes-images folder.');
  const file = entry(root, relative);
  if (!statSync(file).isFile() || statSync(file).size > DOCFOO_NOTE_IMAGE_MAX_BYTES) throw new Error('Note images must be regular files of at most 10 MB.');
  return file;
}

export function docfooNoteImageFiles(input: unknown): Array<{ name: string; bytes: Buffer; mimeType: string; width: number; height: number }> {
  if (!Array.isArray(input) || input.length > DOCFOO_NOTE_IMAGE_LIMIT) throw new Error('Attach at most 16 note images.');
  let total = 0;
  return input.map(raw => {
    const file = object(raw);
    if (!file || typeof file.name !== 'string' || !file.name || file.name.length > 150 || typeof file.data !== 'string' || file.data.length > Math.ceil(DOCFOO_NOTE_IMAGE_MAX_BYTES * 4 / 3) + 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.data)) throw new Error('Invalid note image data. Use PNG, JPEG, or WebP images of at most 10 MB.');
    const bytes = Buffer.from(file.data, 'base64'), format = imageFormat(bytes);
    total += bytes.length;
    if (total > DOCFOO_NOTE_TOTAL_IMAGE_BYTES) throw new Error('Note images must total at most 64 MB.');
    return { name: attachmentName(file.name), bytes, ...format };
  });
}

export class DocfooNotes {
  constructor(private hooks: { document: (id: unknown) => DocfooStudyDocument; read: (document: DocfooStudyDocument) => DocfooDocument }) {}
  private context(id: unknown) {
    const document = this.hooks.document(id), source = this.hooks.read(document);
    return { document, source, root: realpathSync(document.library) };
  }
  state(id: unknown): DocfooNotesState {
    const { root, document } = this.context(id);
    return projection(resourceNotes(load(root).map, document.file));
  }
  inspectImages(id: unknown, files: unknown) {
    this.context(id);
    return docfooNoteImageFiles(files).map(({ bytes, ...image }) => ({ ...image, bytes: bytes.length }));
  }
  image(id: unknown, noteId: unknown, relative: unknown): { data: string; mimeType: string } {
    const { root, document } = this.context(id), records = resourceNotes(load(root).map, document.file);
    const note = records.find(item => isNote(item) && item.id === noteId);
    if (!isNote(note) || typeof relative !== 'string' || !images(note).some(image => image.path === relative)) throw new Error('Image is not attached to this native note.');
    const bytes = readFileSync(imageFile(root, relative));
    return { data: bytes.toString('base64'), mimeType: imageFormat(bytes).mimeType };
  }
  async save(id: unknown, input: unknown): Promise<DocfooNotesState> {
    const { root, document, source } = this.context(id), value = object(input);
    if (!value || typeof value.text !== 'string' || value.text.length > DOCFOO_NOTE_TEXT_LIMIT) throw new Error('Write a note of at most 20,000 characters.');
    const loaded = load(root), records = resourceNotes(loaded.map, document.file);
    const matches = records.filter(item => isNote(item) && item.id === value.id);
    const existing = value.id === undefined ? undefined : matches.length === 1 && isNote(matches[0]) ? matches[0] : undefined;
    if (value.id !== undefined && !existing) throw new Error('This native note no longer exists or its ID is ambiguous. Reopen Notes.');
    if (existing && value.version !== digest(JSON.stringify(existing))) throw new Error('This note changed in another application. Reopen Notes before editing it; nothing was overwritten.');
    if (!existing && (!validDocfooAnchor(value.anchor) || value.anchor.revision !== docfooDocumentRevision(source.markdown))) throw new Error('Select text again in the current document before adding a note. Reopen it if the source changed.');
    const previous = existing ? images(existing) : [];
    if (!Array.isArray(value.imagePaths) || value.imagePaths.some(item => typeof item !== 'string' || !previous.some(image => image.path === item)) || new Set(value.imagePaths).size !== value.imagePaths.length) throw new Error('Retain only images already attached to this note.');
    const retained = previous.filter(image => (value.imagePaths as unknown[]).includes(image.path)), files = docfooNoteImageFiles(value.files ?? []);
    if (retained.length + files.length > DOCFOO_NOTE_IMAGE_LIMIT) throw new Error('Attach at most 16 note images.');
    if (!value.text.trim() && !retained.length && !files.length) throw new Error('Write some note text or attach an image.');
    let total = files.reduce((sum, file) => sum + file.bytes.length, 0);
    for (const image of retained) {
      try { total += statSync(imageFile(root, image.path)).size; }
      catch { total += typeof image.bytes === 'number' && Number.isFinite(image.bytes) && image.bytes > 0 ? image.bytes : 0; }
    }
    if (total > DOCFOO_NOTE_TOTAL_IMAGE_BYTES) throw new Error('Note images must total at most 64 MB.');
    const createdImages: DocfooNoteImage[] = [];
    try {
      if (files.length) mkdirSync(entry(root, 'notes-images'), { recursive: true, mode: 0o700 });
      for (const file of files) {
        const extension = file.mimeType === 'image/jpeg' ? 'jpg' : file.mimeType === 'image/webp' ? 'webp' : 'png';
        const relative = `notes-images/pikins-${randomUUID()}.${extension}`;
        writeFileSync(entry(root, relative), file.bytes, { flag: 'wx', mode: 0o600 });
        createdImages.push({ path: relative, name: file.name, bytes: file.bytes.length });
      }
      const now = Date.now(), note: Record<string, unknown> = { ...existing, id: existing?.id ?? randomUUID(), type: 'NOTE', filePath: document.file, text: value.text, created: existing?.created ?? now, updated: now };
      const unprojected = existing && Array.isArray(existing.images) ? existing.images.filter(image => !previous.includes(image as typeof previous[number])) : [];
      note.images = [...retained, ...unprojected, ...createdImages];
      if (!existing && validDocfooAnchor(value.anchor)) {
        note.originalText = value.anchor.text;
        note.piKins = { textAnchor: { ...value.anchor } };
        const native = nativeDocfooNoteAnchor(source.markdown, value.anchor.text);
        if (native) { note.anchor = native; note.sourceLine = native.startLine + 1; }
        else if (Number.isSafeInteger(value.sourceLine) && Number(value.sourceLine) > 0 && Number(value.sourceLine) <= source.markdown.split('\n').length) note.sourceLine = value.sourceLine;
      }
      if (existing) records[records.indexOf(existing)] = note; else records.push(note);
      loaded.map[document.file] = records;
      write(root, loaded.map, loaded.token);
    } catch (error) {
      for (const image of createdImages) try { rmSync(entry(root, image.path), { force: true }); } catch {  }
      throw error;
    }
    this.cleanup(root, previous.filter(image => !retained.includes(image)).map(image => image.path));
    return projection(records);
  }
  async remove(id: unknown, noteId: unknown, version: unknown): Promise<DocfooNotesState> {
    const { root, document } = this.context(id), loaded = load(root), records = resourceNotes(loaded.map, document.file);
    const matches = records.filter(item => isNote(item) && item.id === noteId), note = matches.length === 1 ? matches[0] : undefined;
    if (!isNote(note)) throw new Error('This native note no longer exists or its ID is ambiguous.');
    if (version !== digest(JSON.stringify(note))) throw new Error('This note changed in another application. Reopen Notes before deleting it.');
    const remaining = records.filter(item => item !== note);
    loaded.map[document.file] = remaining; write(root, loaded.map, loaded.token);
    this.cleanup(root, images(note).map(image => image.path));
    return projection(remaining);
  }
  private cleanup(root: string, candidates: string[]): void {
    try {
      const map = load(root).map, referenced = new Set(Object.values(map).flatMap(value => Array.isArray(value) ? value.flatMap(note => object(note) ? images(note).map(image => image.path) : []) : []));
      for (const relative of candidates) if (ownedImage(relative) && !referenced.has(relative)) try { rmSync(entry(root, relative), { force: true }); } catch {  }
    } catch {  }
  }
}
