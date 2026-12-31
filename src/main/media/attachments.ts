import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_MAX_COUNT, ATTACHMENT_TOTAL_MAX_BYTES, attachmentMaxBytes, attachmentName, attachmentSizeError, imageAttachment, type AttachmentContent } from '../../shared/media/attachments.js';
import { IMAGE_MAX_COUNT, type ChatImage } from '../../shared/media/media.js';
import { attachmentFiles, fileAttachment, type ChatFile } from '../../shared/media/chat-files.js';
import type { ChatFiles } from './chat-files.js';
import type { Media } from './media.js';

export function withoutAttachmentFile(value: AttachmentContent, id: string): AttachmentContent {
  const files = value.files ?? attachmentFiles(value.text), selected = files.find(file => file.id === id);
  if (!selected) throw new Error('This file is no longer in the attachment draft.');
  let removed = 0;
  const text = value.text.replace(/(?:\n\n)?(<user_attachment name="[^"]*">[\s\S]*?<\/user_attachment>)/g, (match, snippet: string) => {
    if (!attachmentFiles(snippet).some(file => file.id === id)) return match;
    removed++; return '';
  });
  const names = [...value.names];
  for (let i = 0; i < Math.max(1,removed); i++) { const index = names.indexOf(selected.name); if (index >= 0) names.splice(index,1); }
  return {...value,text:text.trim(),names,files:files.filter(file => file.id !== id)};
}
export class Attachments {
  constructor(private files: ChatFiles, private media: Media) {}
  async paths(botId: string, paths: readonly string[]): Promise<AttachmentContent> {
    this.count(paths.length); let total = 0;
    for (const file of paths) { const stat = statSync(file); if (!stat.isFile()) throw new Error('Attach regular files only.'); if (stat.size > attachmentMaxBytes(file)) throw new Error(attachmentSizeError(path.basename(file))); total += stat.size; }
    this.total(total);
    const loaded = []; for (const file of paths) loaded.push({name:path.basename(file),bytes:await readFile(file)});
    return this.bytes(botId,loaded);
  }
  async data(botId: string, input: unknown): Promise<AttachmentContent> {
    if (!Array.isArray(input)) throw new Error('Invalid attachment files.'); this.count(input.length);
    let total = 0; const files: Array<{name:string;bytes:Buffer}> = [];
    for (const value of input) {
      if (!value || typeof value !== 'object' || typeof value.name !== 'string' || !value.name || value.name.length > 150 || typeof value.data !== 'string' || value.data.length > Math.ceil(attachmentMaxBytes(value.name)*4/3)+4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)) throw new Error('Invalid attachment data.');
      const bytes = Buffer.from(value.data,'base64'); total += bytes.length; this.total(total); files.push({name:value.name,bytes});
    }
    return this.bytes(botId,files);
  }
  private count(count: number): void { if (!count || count > ATTACHMENT_MAX_COUNT) throw new Error('Attach between 1 and 16 files.'); }
  private total(total: number): void { if (total > ATTACHMENT_TOTAL_MAX_BYTES) throw new Error('Attachments must total at most 64 MB per message.'); }
  private async bytes(botId: string, input: Array<{name:string;bytes:Buffer}>): Promise<AttachmentContent> {
    const files: ChatFile[] = [], refs: ChatImage[] = [], images: AttachmentContent['images'] = [], names: string[] = [];
    try {
      for (const item of input) {
        const name = attachmentName(item.name);
        if (item.bytes.length > attachmentMaxBytes(name)) throw new Error(attachmentSizeError(name));
        if (imageAttachment(name)) {
          if (images.length >= IMAGE_MAX_COUNT) throw new Error('Attach at most 8 images.');
          const ref = await this.media.put(item.bytes,name,{},false); refs.push(ref); this.media.trackDraft([ref]);
          images.push({type:'image',data:item.bytes.toString('base64'),mimeType:ref.mimeType}); names.push(ref.name);
        } else { const ref = this.files.put(botId,name,item.bytes); files.push(ref); names.push(ref.name); }
      }
      return {text:files.map(fileAttachment).join('\n\n'),names,images,files};
    } catch (error) { this.files.release(botId,files); this.media.releaseDraft(refs); throw error; }
  }
}
