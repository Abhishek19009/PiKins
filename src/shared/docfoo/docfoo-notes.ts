import { resolveDocfooAnchor, validDocfooAnchor, type DocfooTextAnchor } from './docfoo-comments.js';
import { IMAGE_MAX_BYTES } from '../media/media.js';

export const DOCFOO_NOTE_TEXT_LIMIT = 20_000;
export const DOCFOO_NOTE_IMAGE_LIMIT = 16;
export const DOCFOO_NOTE_IMAGE_MAX_BYTES = IMAGE_MAX_BYTES;
export const DOCFOO_NOTE_TOTAL_IMAGE_BYTES = 64_000_000;

export interface DocfooNoteImage { path: string; name: string; bytes?: number; }
export interface DocfooNote {
  id: string;
  text: string;
  originalText: string;
  created: number;
  updated?: number;
  sourceLine?: number;
  images: DocfooNoteImage[];
  textAnchor?: DocfooTextAnchor;
  version: string;
}
export interface DocfooNotesState { notes: DocfooNote[]; }
export interface DocfooNativeAnchor { startLine: number; startCol: number; endLine: number; endCol: number; }

export function resolveDocfooNote(text: string, revision: string, note: Pick<DocfooNote, 'originalText' | 'textAnchor'>): { start: number; end: number } | undefined {
  if (validDocfooAnchor(note.textAnchor) && note.textAnchor.text === note.originalText) return resolveDocfooAnchor(text, revision, note.textAnchor);
  const quote = note.originalText;
  if (!quote.trim()) return;
  const start = text.indexOf(quote);
  return start < 0 || text.indexOf(quote, start + 1) !== -1 ? undefined : { start, end: start + quote.length };
}

export function nativeDocfooNoteAnchor(markdown: string, quote: string): DocfooNativeAnchor | undefined {
  if (!quote) return;
  const start = markdown.indexOf(quote);
  if (start < 0 || markdown.indexOf(quote, start + 1) !== -1) return;
  const coordinate = (offset: number) => {
    const before = markdown.slice(0, offset);
    return { line: (before.match(/\n/g) ?? []).length, col: offset - (before.lastIndexOf('\n') + 1) };
  };
  const from = coordinate(start), through = coordinate(start + quote.length);
  return { startLine: from.line, startCol: from.col, endLine: through.line, endCol: through.col };
}
