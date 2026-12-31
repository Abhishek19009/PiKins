import { IMAGE_MAX_BYTES } from './media.js';
import type { ChatFile } from './chat-files.js';

export const DOCUMENT_FORMATS = ['pdf', 'pptx', 'docx', 'xlsx'] as const;
export type DocumentFormat = typeof DOCUMENT_FORMATS[number];
export const ATTACHMENT_MAX_COUNT = 16;
export const DOCUMENT_MAX_BYTES = 25_000_000;
export const TEXT_FILE_MAX_BYTES = 1_000_000;
export const ATTACHMENT_TEXT_MAX_BYTES = 100_000;
export const ATTACHMENT_TOTAL_TEXT_MAX_BYTES = 800_000;
export const ATTACHMENT_TOTAL_MAX_BYTES = 64_000_000;
export interface AttachmentFileData { name: string; data: string; }
export interface AttachmentContent { text: string; names: string[]; images: Array<{ type: 'image'; data: string; mimeType: string }>; files?: ChatFile[]; }
export function documentFormat(name: string): DocumentFormat | undefined {
  const extension = name.toLowerCase().split('.').pop();
  return DOCUMENT_FORMATS.find(format => format === extension && name.includes('.'));
}
export function imageAttachment(name: string): boolean { return /\.(png|jpe?g|webp)$/i.test(name); }
export function attachmentMaxBytes(name: string): number { return documentFormat(name) ? DOCUMENT_MAX_BYTES : imageAttachment(name) ? IMAGE_MAX_BYTES : TEXT_FILE_MAX_BYTES; }
export function attachmentName(name: string): string {
  let clean = name.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_').replace(/[. ]+$/g,'').slice(0,150) || 'Attachment.txt';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean)) clean = '_' + clean.slice(0,149);
  return clean;
}
export function attachmentSizeError(name: string): string { return `${name}: maximum ${documentFormat(name) ? '25 MB per document' : imageAttachment(name) ? '10 MB per image' : '1 MB per text file'}.`; }
