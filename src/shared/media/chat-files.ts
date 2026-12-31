import { attachmentName, documentFormat, DOCUMENT_MAX_BYTES, TEXT_FILE_MAX_BYTES, type DocumentFormat } from './attachments.js';

export interface ChatFile { id: string; name: string; kind: DocumentFormat | 'text'; bytes: number; sha256: string; }
export const validFileId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export function validChatFile(input: unknown): input is ChatFile {
  if (!input || typeof input !== 'object') return false;
  const v = input as ChatFile;
  return validFileId(v.id) && typeof v.name === 'string' && !!v.name && attachmentName(v.name) === v.name &&
    (v.kind === 'text' ? documentFormat(v.name) === undefined : documentFormat(v.name) === v.kind) && ['text','pdf','pptx','docx','xlsx'].includes(v.kind) &&
    Number.isSafeInteger(v.bytes) && v.bytes >= 0 && v.bytes <= (v.kind === 'text' ? TEXT_FILE_MAX_BYTES : DOCUMENT_MAX_BYTES) && /^[a-f0-9]{64}$/.test(v.sha256);
}
export function fileAttachment(file: ChatFile): string {
  return `<user_attachment name="${file.name}">\nPiKins file reference: ${JSON.stringify(file)}\nUse read_attachment with this file's id to inspect it; document_execute can use a copy as input.\n</user_attachment>`;
}
export function attachmentFiles(text: string): ChatFile[] {
  const result: ChatFile[] = [];
  for (const match of text.matchAll(/<user_attachment name="([^"\r\n]*)">\r?\nPiKins file reference: ([^\r\n]+)\r?\n[\s\S]*?<\/user_attachment>/g)) {
    try { const file: unknown = JSON.parse(match[2]!); if (validChatFile(file) && file.name === match[1] && !result.some(v => v.id === file.id)) result.push(file); } catch {  }
  }
  return result;
}
