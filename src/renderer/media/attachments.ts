import { ATTACHMENT_MAX_COUNT, ATTACHMENT_TOTAL_MAX_BYTES, attachmentMaxBytes, attachmentSizeError, imageAttachment, documentFormat, type AttachmentFileData } from '../../shared/media/attachments.js';
import type { ChatFile } from '../../shared/media/chat-files.js';
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const item = document.createElement(tag); item.className = cls; item.textContent = text; return item; };
type Send = (name: string, payload?: unknown) => Promise<unknown>;
type Open = (title: string, create: (body: HTMLElement) => void, cls?: string) => void;

export function filesFromTransfer(data: DataTransfer | null): File[] { return data ? [...data.files] : []; }
export async function attachmentPayload(files: readonly File[]): Promise<AttachmentFileData[]> {
  if (!files.length || files.length > ATTACHMENT_MAX_COUNT) throw new Error('Attach between 1 and 16 files.');
  let total = 0;
  const names = files.map(file => {
    let name = file.name || 'Pasted file.txt';
    const image = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[file.type];
    if (image && !imageAttachment(name) && !documentFormat(name)) name = `${name}.${image}`;
    if (file.size > attachmentMaxBytes(name)) throw new Error(attachmentSizeError(name));
    total += file.size; if (total > ATTACHMENT_TOTAL_MAX_BYTES) throw new Error('Attachments must total at most 64 MB.'); return name;
  });
  const result: AttachmentFileData[] = [];
  for (const [index,file] of files.entries()) { const bytes = new Uint8Array(await file.arrayBuffer()); let binary = ''; for (let at=0;at<bytes.length;at+=32768) binary += String.fromCharCode(...bytes.subarray(at,at+32768)); result.push({name:names[index]!,data:btoa(binary)}); }
  return result;
}
export class ChatFileCards {
  constructor(private send: Send, private open: Open, private notify: (text: string) => void) {}
  cards(files: readonly ChatFile[], botId: string, onRemove?: (file: ChatFile) => Promise<void>): HTMLElement {
    const root = node('div','chat-files'); root.setAttribute('aria-label','Chat files');
    for (const file of files) {
      const card = node('section','chat-file-card'),badge=node('span',`chat-file-badge file-${file.kind}`,file.kind==='text'?'TXT':file.kind.toUpperCase()),info=node('div','chat-file-info'),name=node('button','chat-file-name',file.name),size=node('small','',`${file.bytes<1000?`${file.bytes} B`:file.bytes<1_000_000?`${(file.bytes/1000).toFixed(1)} KB`:`${(file.bytes/1_000_000).toFixed(1)} MB`} · ${file.kind==='text'?'Text file':file.kind.toUpperCase()}`),save=node('button','secondary chat-file-save','Save');
      card.dataset.fileId=file.id;name.type=save.type='button';name.title=file.kind==='text'?`Preview ${file.name}`:`Open ${file.name} in its default application`;save.setAttribute('aria-label',`Save ${file.name}`);info.append(name,size);card.append(badge,info,save);root.append(card);
      const action=async(button:HTMLButtonElement,callback:()=>Promise<void>)=>{button.disabled=true;try{await callback();}catch(error){this.notify(error instanceof Error?error.message:String(error));}finally{button.disabled=false;}};
      name.onclick=()=>void action(name,async()=>{if(file.kind!=='text'){await this.send('chat-file:open',{botId,id:file.id});return;}const value=await this.send('chat-file:read',{botId,id:file.id}) as {text:string};this.open(file.name,body=>{const text=node('pre','chat-file-preview',value.text);text.tabIndex=0;body.append(text);},'chat-file-dialog');});
      save.onclick=()=>void action(save,async()=>{if(await this.send('chat-file:save',{botId,id:file.id}))this.notify('File saved.');});
      if(onRemove){
        card.classList.add('removable');const remove=node('button','chat-file-remove');remove.type='button';remove.title=`Remove ${file.name}`;remove.setAttribute('aria-label',`Remove ${file.name}`);
        remove.innerHTML='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>';
        remove.onclick=()=>void action(remove,()=>onRemove(file));card.append(remove);
      }
    }
    return root;
  }
}
