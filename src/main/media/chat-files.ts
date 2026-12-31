import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attachmentName, attachmentMaxBytes, attachmentSizeError, documentFormat } from '../../shared/media/attachments.js';
import { validChatFile, validFileId, type ChatFile } from '../../shared/media/chat-files.js';
import { canonicalDataRoot, dataDirectory, assertDataDirectory, type DataRoot } from '../app/app-data-path.js';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function textFile(bytes: Buffer): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  let text: string;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { throw new Error('Unsupported binary or text encoding. Use UTF-8 or BOM-marked UTF-16 text.'); }
  if (/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text)) throw new Error('Unsupported binary file. Attach PDF, PPTX, DOCX, XLSX, images, or a text-based file.');
  return text;
}
export function validateFileBytes(name: string, bytes: Buffer): ChatFile['kind'] {
  if (bytes.length > attachmentMaxBytes(name)) throw new Error(attachmentSizeError(name));
  const format = documentFormat(name);
  if (!format) { textFile(bytes); return 'text'; }
  if (format === 'pdf' ? !bytes.subarray(0,1024).includes(Buffer.from('%PDF-')) : bytes.length < 4 || !bytes.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x03,0x04]))) throw new Error(`${name} is not a valid ${format.toUpperCase()} file.`);
  return format;
}
export class ChatFiles {
  readonly root: string;
  private drafts = new Map<string, number>();
  private readonly dataRoot: string;
  constructor(dataRoot: DataRoot) {
    this.dataRoot = canonicalDataRoot(dataRoot);
    this.root = dataDirectory(this.dataRoot, 'chat-files');
    for (const bot of readdirSync(this.root)) if (validFileId(bot)) {
      const directory = this.folder(bot);
      if (!existsSync(directory)) continue;
      for (const item of readdirSync(directory)) {
        if (/^\.view-[a-f0-9-]{36}$/.test(item)) this.removeView(bot,item.slice(6));
        if (/^[a-f0-9-]{36}\.json$/.test(item)) try { const saved = this.record(bot,item.slice(0,-5)); if (saved.persisted === false) this.remove(bot,saved.id); } catch {  }
      }
    }
  }
  private folder(botId: string): string {
    if (!validFileId(botId)) throw new Error('Chat files are available only to ordinary bots.');
    const folder = path.join(this.root,botId);
    for (const item of [this.root,folder]) if (existsSync(item) && (lstatSync(item).isSymbolicLink() || !lstatSync(item).isDirectory())) throw new Error('Chat file folders cannot be links.');
    assertDataDirectory(this.dataRoot, folder);
    return folder;
  }
  file(botId: string, id: string, suffix: 'json' | 'original' = 'original'): string {
    if (!validFileId(id)) throw new Error('Invalid chat file ID.');
    const file = path.join(this.folder(botId),`${id}.${suffix}`);
    if (existsSync(file) && (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile())) throw new Error('Chat files cannot be links or directories.');
    return file;
  }
  private record(botId: string, id: string): ChatFile & { persisted?: boolean } {
    const file = this.file(botId,id,'json');
    if (lstatSync(file).size > 16000) throw new Error('Invalid chat file metadata.');
    const value: unknown = JSON.parse(readFileSync(file,'utf8'));
    if (!validChatFile(value) || value.id !== id) throw new Error('Invalid chat file metadata.');
    return value;
  }
  private save(botId: string, value: ChatFile & { persisted: boolean }): void {
    const file = this.file(botId,value.id,'json'), temp = `${file}.${randomUUID()}.tmp`;
    try { writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'}); renameSync(temp,file); } finally { rmSync(temp,{force:true}); }
  }
  put(botId: string, name: string, bytes: Buffer, persisted = false): ChatFile {
    name = attachmentName(name); const kind = validateFileBytes(name,bytes);
    mkdirSync(this.folder(botId),{recursive:true,mode:0o700});
    const ref: ChatFile = {id:randomUUID(),name,kind,bytes:bytes.length,sha256:hash(bytes)};
    try { writeFileSync(this.file(botId,ref.id),bytes,{mode:0o600,flag:'wx'}); this.save(botId,{...ref,persisted}); } catch (error) { this.remove(botId,ref.id); throw error; }
    if (!persisted) this.drafts.set(ref.id,0); return ref;
  }
  read(botId: string, ref: ChatFile): Buffer {
    if (!validChatFile(ref)) throw new Error('Invalid file reference.');
    const saved = this.record(botId,ref.id), file = this.file(botId,ref.id);
    if (saved.sha256 !== ref.sha256 || saved.name !== ref.name || saved.kind !== ref.kind || saved.bytes !== ref.bytes || lstatSync(file).size !== ref.bytes) throw new Error('Chat file is unavailable or changed.');
    const bytes = readFileSync(file); if (hash(bytes) !== ref.sha256) throw new Error('Chat file checksum failed.'); return bytes;
  }
  get(botId: string, id: string, available: readonly ChatFile[]): ChatFile {
    const ref = available.find(file => file.id === id); if (!ref) throw new Error('This file is not in this bot’s current chat. Attach it here first.');
    this.read(botId,ref); return ref;
  }
  track(botId: string, refs: readonly ChatFile[]): void { for (const ref of refs) { this.read(botId,ref); if (this.drafts.has(ref.id)) this.drafts.set(ref.id,this.drafts.get(ref.id)!+1); } }
  release(botId: string, refs: readonly ChatFile[]): void { for (const ref of refs) { const count = this.drafts.get(ref.id); if (count !== undefined) { if (count <= 1) this.remove(botId,ref.id); else this.drafts.set(ref.id,count-1); } } }
  retain(botId: string, refs: readonly ChatFile[]): void { for (const ref of refs) { this.read(botId,ref); this.save(botId,{...ref,persisted:true}); this.drafts.delete(ref.id); } }
  viewPath(botId: string, ref: ChatFile): string {
    const bytes = this.read(botId,ref), directory = path.join(this.folder(botId),`.view-${ref.id}`);
    if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw new Error('File view cannot be a link.');
    mkdirSync(directory,{recursive:true,mode:0o700}); const file = path.join(directory,ref.name);
    if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('File view cannot be a link.');
    writeFileSync(file,bytes,{mode:0o600}); return file;
  }
  private removeView(botId: string, id: string): void { try { rmSync(path.join(this.folder(botId),`.view-${id}`),{recursive:true,force:true}); } catch {  } }
  private remove(botId: string, id: string): void { for (const suffix of ['original','json'] as const) rmSync(this.file(botId,id,suffix),{force:true}); this.removeView(botId,id); this.drafts.delete(id); }
  sweep(botId: string, available: readonly ChatFile[]): void {
    const folder = this.folder(botId); if (!existsSync(folder)) return;
    const keep = new Set(available.map(ref => ref.id));
    for (const file of readdirSync(folder)) if (/^[a-f0-9-]{36}\.json$/.test(file)) { const id = file.slice(0,-5); if (!keep.has(id) && !this.drafts.has(id)) this.remove(botId,id); }
  }
}
